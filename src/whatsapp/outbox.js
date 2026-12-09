const { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, randomUUID } = require("node:crypto");
const { DataTypes, Op, fn, col, UniqueConstraintError } = require("sequelize");
const { isValidPhoneNumber, normalizePhoneNumber } = require("../utils");

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const CLAIM_TIME = 10 * MINUTE;
const PAGE_SIZE = 25;
const WAIT_FOR_TRANSPORT = new Set([
  "WHATSAPP_PROVIDER_UNAVAILABLE", "WHATSAPP_PROVIDER_DISABLED", "WHATSAPP_OUTBOUND_PAUSED",
  "WHATSAPP_AUTOMATIC_SAFETY_PAUSE", "WHATSAPP_NUMBER_CHECK_FAILED", "WHATSAPP_QUEUE_CANCELLED",
  "WHATSAPP_OUTBOX_VALIDATION_UNAVAILABLE",
]);
const PERMANENT_ERRORS = new Map([
  ["INVALID_PHONE_NUMBER", "Nomor WhatsApp tidak valid."],
  ["WHATSAPP_NUMBER_NOT_REGISTERED", "Nomor tujuan tidak terdaftar di WhatsApp."],
  ["WHATSAPP_MESSAGE_REJECTED", "WhatsApp menolak pesan."],
  ["WHATSAPP_REACHOUT_RESTRICTED", "WhatsApp membatasi pengiriman ke penerima ini."],
]);
const WAITING = ["queued", "processing", "sending"];
const RECEIPTS = ["accepted", "delivered", "read"];
const TTL_BY_TYPE = { payment: 7 * DAY, "ap-down": DAY, reminder: 3 * DAY };
const publicFields = ["id", "phone", "type", "status", "reason", "attempts", "createdAt", "expiresAt", "updatedAt"];

class WhatsAppOutbox {
  static defineModel(sequelize) {
    return sequelize.define("WhatsAppOutbox", {
      id: { type: DataTypes.STRING(64), primaryKey: true },
      phone: { type: DataTypes.STRING(32), allowNull: false },
      type: { type: DataTypes.STRING(60), allowNull: false },
      status: { type: DataTypes.STRING(20), allowNull: false },
      payload: DataTypes.TEXT,
      attempts: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
      expiresAt: { type: DataTypes.DATE, allowNull: false },
      nextAttemptAt: { type: DataTypes.DATE, allowNull: false },
      claimUntil: DataTypes.DATE,
      providerMessageId: DataTypes.STRING,
      reason: DataTypes.STRING,
    }, {
      tableName: "whatsapp_outbox",
      indexes: [{ fields: ["status", "nextAttemptAt"] }, { fields: ["providerMessageId"] }],
    });
  }

  constructor({ model, secret, clock = Date.now, canSend, send, validate, write, onOutcome, activityLog }) {
    this.model = model;
    this.clock = clock;
    this.canSend = canSend;
    this.send = send;
    this.validate = validate;
    this.write = write || ((operation) => operation());
    this.onOutcome = onOutcome;
    this.activityLog = activityLog;
    this.key = createHmac("sha256", secret).update("reminder-bot:whatsapp-outbox:v1").digest();
    this.running = null;
    this.draining = null;
    this.timer = null;
    this.stopping = false;
    this.recentReceipts = new Map();
  }

  start() {
    if (this.timer) return;
    const pump = () => this.drain().catch(() => {
      this.activityLog?.push("error", "whatsapp.outbox", "Pemrosesan kotak keluar WhatsApp gagal.");
    });
    this.timer = setInterval(pump, 5_000);
    this.timer.unref();
    void pump();
  }

  stop() {
    this.stopping = true;
    clearInterval(this.timer);
  }

  async whenIdle() {
    await Promise.allSettled([this.running, this.draining]);
  }

  encrypt(id, payload) {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", this.key, iv);
    cipher.setAAD(Buffer.from(id));
    const ciphertext = Buffer.concat([cipher.update(JSON.stringify(payload), "utf8"), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), ciphertext]).toString("base64");
  }

  decrypt(row) {
    const data = Buffer.from(row.payload, "base64");
    const decipher = createDecipheriv("aes-256-gcm", this.key, data.subarray(0, 12));
    decipher.setAAD(Buffer.from(row.id));
    decipher.setAuthTag(data.subarray(12, 28));
    return JSON.parse(Buffer.concat([decipher.update(data.subarray(28)), decipher.final()]).toString("utf8"));
  }

  result(row) {
    const deliveryStatus = WAITING.includes(row.status) ? "queued" : row.status;
    return {
      status: RECEIPTS.includes(deliveryStatus) ? "success" : deliveryStatus,
      provider: "baileys",
      deliveryStatus,
      deliveryConfirmed: deliveryStatus === "delivered" || deliveryStatus === "read",
      outboxId: row.id,
      messageId: row.providerMessageId || null,
    };
  }

  buildRow(number, message, options) {
    const phone = normalizePhoneNumber(number);
    const context = options.context || {};
    const type = context.type || "manual";
    const id = options.dedupeKey
      ? createHash("sha256").update(JSON.stringify([type, options.dedupeKey, phone])).digest("hex")
      : randomUUID();
    const now = this.clock();
    const expiresAt = new Date(options.expiresAt ?? (now + (TTL_BY_TYPE[type] || DAY)));
    if (!Number.isFinite(expiresAt.getTime())) throw new Error("Batas waktu kirim WhatsApp tidak valid.");
    if (!isValidPhoneNumber(phone)) {
      return { id, phone, type, status: "failed", reason: PERMANENT_ERRORS.get("INVALID_PHONE_NUMBER"), expiresAt, nextAttemptAt: new Date(now) };
    }
    const payload = this.encrypt(id, {
      message, context, minDelayMs: options.minDelayMs, maxDelayMs: options.maxDelayMs,
    });
    return { id, phone, type, status: "queued", payload, expiresAt, nextAttemptAt: new Date(now) };
  }

  async submit(number, message, options = {}) {
    const values = this.buildRow(number, message, options);
    let row;
    try {
      row = await this.write(() => this.model.create(values));
    } catch (error) {
      if (!(error instanceof UniqueConstraintError)) throw error;
      return this.result(await this.model.findByPk(values.id));
    }
    if (row.status === "failed" || options.queueOnly || this.running || this.stopping || !await this.transportReady()) {
      return this.result(row);
    }
    return this.trySend(row);
  }

  async submitBatch(messages) {
    const rows = messages.map(({ phoneNumber, message, options }) => this.buildRow(phoneNumber, message, options));
    if (rows.length === 0) return [];
    await this.write(() => this.model.bulkCreate(rows, { ignoreDuplicates: true }));
    const saved = await this.model.findAll({ where: { id: rows.map((row) => row.id) } });
    const byId = new Map(saved.map((row) => [row.id, row]));
    return rows.map((row) => this.result(byId.get(row.id)));
  }

  async transportReady() {
    try {
      return await this.canSend();
    } catch {
      return false;
    }
  }

  trySend(row, background = false) {
    if (this.running || this.stopping) return this.result(row);
    this.running = this.attempt(row, background).finally(() => { this.running = null; });
    return this.running;
  }

  async change(id, attempts, statuses, fields) {
    const [changed] = await this.write(() => this.model.update(fields, {
      where: { id, attempts, status: { [Op.in]: statuses } },
    }));
    return changed === 1;
  }

  async notifyOutcome(context, result, details) {
    try {
      await this.onOutcome?.(context, result, details);
    } catch {
      this.activityLog?.push("warn", "whatsapp.outbox", "Hasil pengiriman tercatat di kotak keluar. Riwayat terkait gagal diperbarui.");
    }
  }

  async attempt(row, background) {
    const { id, phone, attempts } = row;
    const attempt = attempts + 1;
    const claimed = await this.change(id, attempts, ["queued"], {
      attempts: attempt, status: "processing", claimUntil: new Date(this.clock() + CLAIM_TIME), reason: null,
    });
    if (!claimed) return this.result(await this.model.findByPk(id));

    let payload;
    let wireStarted = false;
    const finish = async (status, reason = null, providerMessageId = null) => {
      const readyAgain = status === "queued";
      const changed = await this.change(id, attempt, ["processing", "sending"], {
        status, reason, providerMessageId, claimUntil: null,
        ...(readyAgain ? { nextAttemptAt: new Date(this.clock() + 10_000) } : { payload: null }),
      });
      if (changed && providerMessageId && this.recentReceipts.has(providerMessageId)) {
        await this.applyReceipt(this.recentReceipts.get(providerMessageId));
        this.recentReceipts.delete(providerMessageId);
      }
      const result = this.result(await this.model.findByPk(id));
      if (changed && payload && !readyAgain) {
        await this.notifyOutcome(payload.context, result, { background, phone, message: payload.message });
      }
      return result;
    };
    try {
      payload = this.decrypt(row);
    } catch {
      return finish("review", "Isi pesan tidak dapat dibaca.");
    }

    const beforeSend = async () => {
      if (this.stopping) throw Object.assign(new Error(), { code: "WHATSAPP_QUEUE_CANCELLED" });
      let obsolete = "Batas waktu kirim telah lewat.";
      if (Number(row.expiresAt) > this.clock()) {
        try {
          obsolete = await this.validate({ phone, context: payload.context });
        } catch {
          throw Object.assign(new Error(), { code: "WHATSAPP_OUTBOX_VALIDATION_UNAVAILABLE" });
        }
      }
      if (obsolete) throw Object.assign(new Error(obsolete), { code: "WHATSAPP_OUTBOX_EXPIRED" });
      if (Number(row.expiresAt) <= this.clock()) {
        throw Object.assign(new Error("Batas waktu kirim telah lewat."), { code: "WHATSAPP_OUTBOX_EXPIRED" });
      }
      if (this.stopping || !await this.transportReady()) {
        throw Object.assign(new Error(), { code: "WHATSAPP_OUTBOUND_PAUSED" });
      }
      wireStarted = await this.change(id, attempt, ["processing"], { status: "sending" });
      if (!wireStarted) throw Object.assign(new Error(), { code: "WHATSAPP_QUEUE_CANCELLED" });
    };

    let delivery;
    try {
      delivery = await this.send(phone, payload.message, {
        beforeSend, minDelayMs: payload.minDelayMs, maxDelayMs: payload.maxDelayMs,
        instanceId: payload.context?.instanceId,
        maxAttempts: 1, context: { type: row.type, outboxId: id },
      });
    } catch (error) {
      if (error.code === "WHATSAPP_OUTBOX_EXPIRED") return finish("expired", error.message);
      if (PERMANENT_ERRORS.has(error.code)) return finish("failed", PERMANENT_ERRORS.get(error.code));
      if (WAIT_FOR_TRANSPORT.has(error.code) && (!wireStarted || error.whatsappNotSubmitted === true)) {
        return finish("queued", error.code === "WHATSAPP_OUTBOX_VALIDATION_UNAVAILABLE"
          ? "Menunggu data untuk memeriksa pesan." : "Menunggu pengiriman WhatsApp siap.");
      }
      if (!wireStarted && attempt < 3) return finish("queued", "Pemeriksaan sebelum kirim belum berhasil.");
      return finish("review", wireStarted
        ? "Status penerimaan WhatsApp belum bisa dipastikan."
        : "Pemeriksaan sebelum kirim gagal berulang kali.");
    }
    const messageId = delivery?.providerMessageId || delivery?.messageId || null;
    if (!messageId || !RECEIPTS.includes(delivery?.deliveryStatus)) {
      return finish("review", "WhatsApp belum memberikan konfirmasi penerimaan.", messageId);
    }
    return finish(delivery.deliveryStatus, null, messageId);
  }

  async drain() {
    if (this.draining || this.stopping) return this.draining;
    this.draining = this.drainDue().finally(() => { this.draining = null; });
    return this.draining;
  }

  async drainDue() {
    const now = new Date(this.clock());
    await this.write(async () => {
      await this.model.update({ status: "queued", claimUntil: null }, {
        where: { status: "processing", claimUntil: { [Op.lte]: now } },
      });
      await this.model.update({ status: "review", payload: null, claimUntil: null, reason: "Bot terputus saat WhatsApp memproses pesan." }, {
        where: { status: "sending", claimUntil: { [Op.lte]: now } },
      });
      await this.model.update({ status: "review", reason: "Konfirmasi dari perangkat penerima belum masuk." }, {
        where: { status: "accepted", updatedAt: { [Op.lte]: new Date(this.clock() - DAY) } },
      });
    });
    const expiredRows = await this.model.findAll({ where: { status: "queued", expiresAt: { [Op.lte]: now } }, limit: 100 });
    for (const row of expiredRows) {
      const changed = await this.change(row.id, row.attempts, ["queued"], {
        status: "expired", payload: null, reason: "Batas waktu kirim telah lewat.",
      });
      if (changed) {
        let context;
        try { context = this.decrypt(row).context; } catch { continue; }
        await this.notifyOutcome(context, this.result({ ...row.get({ plain: true }), status: "expired" }), { background: true });
      }
    }
    for (let count = 0; count < 20 && !this.stopping && !this.running && await this.transportReady(); count += 1) {
      const row = await this.model.findOne({
        where: { status: "queued", nextAttemptAt: { [Op.lte]: new Date(this.clock()) }, expiresAt: { [Op.gt]: new Date(this.clock()) } },
        order: [["createdAt", "ASC"], ["id", "ASC"]],
      });
      if (!row || this.running) break;
      await this.trySend(row, true);
    }
  }

  async applyReceipt({ messageId, deliveryStatus }) {
    const status = deliveryStatus === "failed" ? "review" : deliveryStatus;
    const allowed = { delivered: ["accepted", "review"], read: ["accepted", "review", "delivered"], review: ["accepted"] };
    if (!allowed[status]) return false;
    const [changed] = await this.write(() => this.model.update({
      status, reason: status === "review" ? "WhatsApp melaporkan kegagalan setelah pesan diterima." : null,
    }, {
      where: { providerMessageId: messageId, status: { [Op.in]: allowed[status] } },
    }));
    return changed > 0;
  }

  async handleDeliveryStatus(update) {
    if (!update?.messageId || !["delivered", "read", "failed"].includes(update.deliveryStatus)) return;
    if (await this.applyReceipt(update) || !this.running) return;
    this.recentReceipts.set(update.messageId, update);
    if (this.recentReceipts.size > 100) this.recentReceipts.delete(this.recentReceipts.keys().next().value);
  }

  async list(filter = "all", page = 1) {
    const where = {
      queued: { status: { [Op.in]: WAITING } }, review: { status: "review" },
      failed: { status: "failed" }, expired: { status: "expired" }, all: {},
    }[filter] || {};
    const [rows, counts] = await Promise.all([
      this.model.findAll({ where, attributes: publicFields, raw: true,
        order: [["createdAt", "DESC"], ["id", "DESC"]], limit: PAGE_SIZE + 1, offset: (page - 1) * PAGE_SIZE }),
      this.model.findAll({ attributes: ["status", [fn("COUNT", col("id")), "count"]], group: ["status"], raw: true }),
    ]);
    return {
      items: rows.slice(0, PAGE_SIZE), hasNext: rows.length > PAGE_SIZE,
      counts: Object.fromEntries(counts.map((row) => [row.status, Number(row.count)])),
    };
  }

  async getStates(ids) {
    if (ids.length === 0) return new Map();
    const rows = await this.model.findAll({ where: { id: ids }, attributes: ["id", "status", "providerMessageId", "reason"] });
    return new Map(rows.map((row) => [row.id, { ...this.result(row), reason: row.reason }]));
  }
}

module.exports = WhatsAppOutbox;
