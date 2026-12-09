const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const test = require("node:test");
const { Sequelize, DataTypes } = require("sequelize");
const { CONFIG } = require("../src/config");
const BaileysManager = require("../src/baileys-manager");
const DataManager = require("../src/modules/data-manager/service");
const NotificationBot = require("../src/modules/notifications/service");
const WhatsAppOutbox = require("../src/whatsapp/outbox");

const adminPhone = "6281234567890";
const adminJid = `${adminPhone}@s.whatsapp.net`;

function createGate() {
  let open;
  const waiting = new Promise((resolve) => { open = resolve; });
  return { open, waiting };
}

async function fixture(t) {
  for (const [key, value] of Object.entries({
    BAILEYS_ENABLED: true,
    BAILEYS_INSTANCES: ["primary", "backup"],
    BAILEYS_AUTH_STORAGES: { primary: ":memory:primary", backup: ":memory:backup" },
    SESSION_SECRET: "test-revenue-command-outbox",
  })) {
    const previous = CONFIG[key];
    CONFIG[key] = value;
    t.after(() => { CONFIG[key] = previous; });
  }

  const sequelize = new Sequelize({ dialect: "sqlite", storage: ":memory:", logging: false });
  const activityLog = { push() {} };
  const data = new DataManager(activityLog);
  data.sequelize = sequelize;
  data.models = {
    Setting: sequelize.define("Setting", { id: { type: DataTypes.STRING, primaryKey: true } }),
    Role: sequelize.define("Role", {
      phoneNumber: { type: DataTypes.STRING, primaryKey: true },
      role: { type: DataTypes.STRING, allowNull: false },
    }),
    WhatsAppOutbox: WhatsAppOutbox.defineModel(sequelize),
  };
  data.roles.set(adminPhone, "admin");
  data.settings.timezone = "Asia/Jakarta";
  data.settings.waRandomDelayMinSeconds = 0;
  data.settings.waRandomDelayMaxSeconds = 0;
  await sequelize.sync();

  const bot = new NotificationBot(data, activityLog);
  await bot.configureOutbox({});
  const sent = [];
  const sockets = new Map();
  const lidMapping = new Map();
  const baileys = await import("baileys");

  t.after(async () => {
    await bot.shutdown();
    BaileysManager.connections.clear();
    BaileysManager.activeInstanceId = null;
    await sequelize.close();
  });

  for (const instanceId of ["primary", "backup"]) {
    const connection = BaileysManager.getConnection(instanceId);
    const socket = {
      ev: new EventEmitter(),
      end() {},
      signalRepository: { lidMapping: { getPNForLID: async (lid) => lidMapping.get(lid) } },
      onWhatsApp: async (phone) => [{ exists: true, jid: `${phone}@s.whatsapp.net` }],
      async sendMessage(jid, { text }) {
        sent.push({ instanceId, jid, text });
        const key = { id: `reply-${sent.length}`, remoteJid: jid, fromMe: true };
        socket.ev.emit("messages.update", [{ key, update: { status: baileys.WAMessageStatus.SERVER_ACK } }]);
        return { key, message: { conversation: text } };
      },
    };
    connection.baileys = { ...baileys, default: () => socket };
    connection.waWebVersion = [2, 3000, 0];
    connection.authStore = {};
    connection.autoSafetyGuard.setLimits({ minGlobalGapMs: 0, recipientCooldownMs: 0 });
    await connection.connect();
    connection.updateConnection({ connected: true, state: "READY" });
    connection.enableOutbound();
    sockets.set(instanceId, socket);
  }

  let nextMessageId = 0;
  async function receive(text, { instanceId = "primary", type = "notify", key = {}, content } = {}) {
    const events = sockets.get(instanceId).ev;
    const messages = [{
      key: { id: `command-${++nextMessageId}`, fromMe: false, remoteJid: adminJid, ...key },
      message: content || { conversation: text },
    }];
    await Promise.all(events.listeners("messages.upsert").map((handler) => handler({ type, messages })));
    await bot.outbox.whenIdle();
  }

  return { bot, data, lidMapping, receive, sent };
}

test("laporan pelanggan memakai tanggal pembayaran, menjumlahkan cicilan, dan menghitung pembelian paket satu kali", async (t) => {
  const { data, receive, sent } = await fixture(t);
  data.contacts.set("customer-1", {
    monthlyPaymentAmount: 100000,
    paymentMonths: {
      "2026-09": { status: "PAID", paymentMethod: "bank_transfer", paidDate: "2026-11-30T17:00:00Z" },
      "2026-10": { status: "UNPAID", paymentMethod: "cash", paidAmount: 20000, lastPaymentDate: "2026-12-03T01:00:00Z" },
      "2026-11": { status: "PAID", paidAmount: 75000, paidDate: "2026-11-30T16:59:59Z" },
      "2026-12": { status: "PAID", paymentType: "ACTIVE-PERIOD", paidAmount: 40000, paidDate: "2026-12-06T01:00:00Z" },
      "2027-01": { status: "PAID", billingPaused: true, paidAmount: 25000, paidDate: "2026-12-08T01:00:00Z" },
      "2027-02": { status: "PAID", paidAmount: 30000, paidDate: "2026-12-08T01:00:00Z" },
    },
    activePeriodPurchases: [{ amount: 40000, paymentProvider: "midtrans", paymentMethod: "bank_transfer", purchasedAt: "2026-12-06T08:00:00+07:00" }],
  });

  await receive("  /PENDAPATAN pelanggan 2026-12  ");

  assert.equal(sent.length, 1);
  assert.equal(sent[0].jid, adminJid);
  assert.match(sent[0].text, /Pendapatan pelanggan/);
  assert.match(sent[0].text, /2026-12-01.*2026-12-31/);
  assert.match(sent[0].text, /Total pendapatan Rp\s?190\.000/);
  assert.match(sent[0].text, /Tunai \(Cash\) Rp\s?20\.000/);
  assert.match(sent[0].text, /Transfer Bank Rp\s?100\.000/);
  assert.match(sent[0].text, /Online \(Midtrans\) Rp\s?40\.000/);
  assert.match(sent[0].text, /Riwayat tanpa metode pembayaran Rp\s?30\.000/);
  assert.match(sent[0].text, /Transaksi lunas 3/);
  assert.doesNotMatch(sent[0].text, /Pembayaran sebagian/i);
});

test("laporan voucher merangkum hanya pemakaian yang mencatat pendapatan dalam rentang tanggal", async (t) => {
  const { data, receive, sent } = await fixture(t);
  const sale = { profile: "VCR-1D", amount: 15000, costPrice: 10000, commission: 5000 };
  data.voucherRevenueEntries.set("sold", { ...sale, usedAt: "2026-12-04T17:05:00Z" });
  data.voucherRevenueEntries.set("usage-only", { ...sale, usedAt: "2026-12-05T06:00:00Z", usageOnly: true });
  data.voucherRevenueEntries.set("outside", { ...sale, usedAt: "2026-12-07T17:00:00Z" });

  await receive("/pendapatan voucher 2026-12-05 2026-12-07");

  assert.equal(sent.length, 1);
  assert.match(sent[0].text, /Pendapatan voucher/);
  assert.match(sent[0].text, /Total pendapatan Rp\s?15\.000/);
  assert.match(sent[0].text, /Modal \(HPP\) Rp\s?10\.000/);
  assert.match(sent[0].text, /Komisi Rp\s?5\.000/);
  assert.match(sent[0].text, /Voucher tercatat 1/);
});

test("hanya pesan langsung baru dari nomor admin yang dapat meminta laporan", async (t) => {
  const { data, receive, sent } = await fixture(t);
  const command = "/pendapatan pelanggan 2026-12";
  await receive(command, { key: { remoteJid: "628999999999@s.whatsapp.net", remoteJidAlt: adminJid } });
  await receive(command, { key: { remoteJid: "12036300001@g.us", participant: adminJid } });
  await receive(command, { key: { remoteJid: "status@broadcast", participant: adminJid } });
  await receive(command, { key: { remoteJid: `${adminPhone}@lid` } });
  await receive(command, { key: { fromMe: true } });
  await receive(command, { type: "append" });
  await receive("/perintah-lain");

  assert.equal(await data.models.WhatsAppOutbox.count(), 0);
  assert.deepEqual(sent, []);
});

test("pengirim dengan LID mendapat satu balasan dari instance yang menerima pesan", async (t) => {
  const { lidMapping, receive, sent } = await fixture(t);
  lidMapping.set("12345@lid", adminJid);
  const options = { instanceId: "backup", key: { id: "same-id", remoteJid: "12345@lid" } };
  await receive("/pendapatan voucher 2026-12", options);
  await receive("/pendapatan voucher 2026-12", options);

  assert.equal(sent.length, 1);
  assert.equal(sent[0].instanceId, "backup");
  assert.equal(sent[0].jid, adminJid);
  assert.match(sent[0].text, /Voucher tercatat 0/);
});

test("jeda pengiriman mengantrikan laporan dan pencabutan akses menggagalkan pengiriman", async (t) => {
  const { bot, data, receive, sent } = await fixture(t);
  bot.outboundPaused = true;
  await receive("/pendapatan pelanggan 2026-12");
  const queued = await data.models.WhatsAppOutbox.findOne();
  assert.equal(queued?.status, "queued");

  data.roles.delete(adminPhone);
  bot.outboundPaused = false;
  await bot.outbox.drain();

  assert.equal((await queued.reload()).status, "expired");
  assert.deepEqual(sent, []);
});

test("perintah dengan tanggal tidak sah atau terbalik mendapat petunjuk penggunaan", async (t) => {
  const { receive, sent } = await fixture(t);
  await receive("", {
    key: { remoteJid: "12345@lid", remoteJidAlt: adminJid },
    content: { extendedTextMessage: { text: "/pendapatan voucher 2026-02-29 2026-03-02" } },
  });
  await receive("/pendapatan pelanggan 2026-12-08 2026-12-02");

  assert.equal(sent.length, 2);
  for (const reply of sent) {
    assert.match(reply.text, /Tanggal laporan tidak valid/);
    assert.match(reply.text, /\/pendapatan pelanggan/);
    assert.match(reply.text, /\/pendapatan voucher/);
  }
});

test("perintah tanpa tanggal mengikuti bulan berjalan di zona waktu pengaturan", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-11-30T17:00:00Z") });
  const { receive, sent } = await fixture(t);

  await receive("/pendapatan pelanggan");

  assert.equal(sent.length, 1);
  assert.match(sent[0].text, /2026-12-01.*2026-12-31/);
  assert.match(sent[0].text, /Total pendapatan Rp\s?0/);
  assert.match(sent[0].text, /Online \(Midtrans\) Rp\s?0/);
  assert.doesNotMatch(sent[0].text, /Riwayat tanpa metode pembayaran/);
  assert.doesNotMatch(sent[0].text, /Pembayaran sebagian/i);
});

test("perubahan daftar admin baru berlaku setelah database berhasil menyimpannya", async (t) => {
  const { data } = await fixture(t);
  const newAdmin = "628999999999";
  const saving = createGate();
  const release = createGate();
  data.models.Role.addHook("beforeBulkCreate", "pause-write", async () => {
    saving.open();
    await release.waiting;
    throw new Error("Gagal simpan daftar admin");
  });

  const pendingChange = assert.rejects(data.setAdminRecipients([newAdmin]), /Gagal simpan daftar admin/);
  await saving.waiting;
  const authorizedDuringSave = data.isAdminRecipient(newAdmin);
  release.open();
  await pendingChange;

  assert.equal(authorizedDuringSave, false);
  assert.equal(data.isAdminRecipient(newAdmin), false);
  assert.equal(data.isAdminRecipient(adminPhone), true);
  data.models.Role.removeHook("beforeBulkCreate", "pause-write");
  await data.setAdminRecipients([newAdmin]);
  assert.equal(data.isAdminRecipient(newAdmin), true);
  assert.equal(data.isAdminRecipient(adminPhone), false);
});

test("laporan voucher menunggu mutasi penyimpanan yang sedang berjalan", async (t) => {
  const { data, receive, sent } = await fixture(t);
  const saving = createGate();
  const release = createGate();
  const mutation = assert.rejects(data.withDataMutation(async () => {
    data.voucherRevenueEntries.set("pending", {
      profile: "VCR", amount: 15000, usedAt: "2026-12-03T02:00:00Z",
    });
    saving.open();
    await release.waiting;
    throw new Error("Gagal simpan voucher");
  }), /Gagal simpan voucher/);

  await saving.waiting;
  const pendingReply = receive("/pendapatan voucher 2026-12");
  await new Promise(setImmediate);
  release.open();
  await Promise.all([mutation, pendingReply]);
  assert.equal(sent.length, 1);
  assert.match(sent[0].text, /Voucher tercatat 0/);
});
