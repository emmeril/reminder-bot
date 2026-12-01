const assert = require("node:assert/strict");
const test = require("node:test");
const { Sequelize } = require("sequelize");
const WhatsAppOutbox = require("../src/whatsapp/outbox");

async function fixture(t, overrides = {}) {
  const sequelize = new Sequelize({ dialect: "sqlite", storage: ":memory:", logging: false });
  t.after(() => sequelize.close());
  const model = WhatsAppOutbox.defineModel(sequelize);
  await sequelize.sync();
  const calls = [];
  let ready = false;
  let now = Date.parse("2026-12-01T10:00:00Z");
  const options = {
    model,
    secret: "test-outbox-key",
    clock: () => now,
    canSend: async () => ready,
    validate: async () => null,
    send: async (phone, message, { beforeSend }) => {
      await beforeSend();
      calls.push({ phone, message });
      return { provider: "baileys", deliveryStatus: "accepted", messageId: "wa-1" };
    },
    ...overrides,
  };
  return {
    model, calls, create: () => new WhatsAppOutbox(options),
    setReady: () => { ready = true; },
    advance: (ms) => { now += ms; },
  };
}

const phone = "6281234567890";

test("menyimpan semua pesan sebelum kirim, memulihkan antrean setelah restart, dan deduplikasi kejadian", async (t) => {
  const f = await fixture(t);
  const initial = f.create();
  const options = { context: { type: "payment", transactionId: "payment-1" }, dedupeKey: "payment:1" };
  const queued = await initial.submit(phone, "isi privat", options);
  const duplicate = await initial.submit(phone, "isi privat", options);
  assert.equal(queued.deliveryStatus, "queued");
  assert.equal(duplicate.outboxId, queued.outboxId);
  const stored = await f.model.findByPk(queued.outboxId);
  assert.doesNotMatch(stored.payload, /isi privat/);
  assert.deepEqual(f.calls, []);

  f.setReady();
  const restarted = f.create();
  await restarted.drain();
  await restarted.drain();
  assert.deepEqual(f.calls, [{ phone, message: "isi privat" }]);
  await restarted.handleDeliveryStatus({ messageId: "wa-1", deliveryStatus: "delivered" });
  const list = await restarted.list("all", 1);
  assert.equal(list.items[0].status, "delivered");
  assert.equal(Object.hasOwn(list.items[0], "payload"), false);
  assert.equal((await f.model.findByPk(queued.outboxId)).payload, null);
});

test("melewati pesan yang sudah tidak relevan sebelum provider mengirim", async (t) => {
  const f = await fixture(t, { validate: async () => "Pelanggan sudah memperpanjang paket." });
  const outbox = f.create();
  const result = await outbox.submit(phone, "Pengingat paket");
  f.setReady();
  await outbox.drain();
  assert.equal((await f.model.findByPk(result.outboxId)).status, "expired");
  assert.deepEqual(f.calls, []);
});

test("pengiriman yang terputus setelah melewati batas kirim masuk pemeriksaan", async (t) => {
  let submissions = 0;
  const f = await fixture(t, { send: async (_phone, _message, { beforeSend }) => {
    await beforeSend();
    submissions += 1;
    throw new Error("Socket closed");
  } });
  const outbox = f.create();
  f.setReady();
  const result = await outbox.submit(phone, "Broadcast");
  await outbox.drain();
  assert.equal(result.deliveryStatus, "review");
  assert.equal(submissions, 1);
});

test("kode putus yang diketahui sebelum kirim dijadwalkan ulang", async (t) => {
  let tries = 0;
  const f = await fixture(t, { send: async (_phone, _message, { beforeSend }) => {
    tries += 1;
    if (tries === 1) throw Object.assign(new Error("Disconnected"), { code: "WHATSAPP_PROVIDER_UNAVAILABLE" });
    await beforeSend();
    return { deliveryStatus: "delivered", messageId: "wa-2" };
  } });
  f.setReady();
  const outbox = f.create();
  const result = await outbox.submit(phone, "Pesan manual");
  assert.equal(result.deliveryStatus, "queued");
  f.advance(10 * 60 * 1000);
  await outbox.drain();
  assert.equal((await f.model.findByPk(result.outboxId)).status, "delivered");
  assert.equal(tries, 2);
});

test("broadcast disimpan sekaligus dan kedaluwarsa walaupun koneksi masih dijeda", async (t) => {
  const f = await fixture(t);
  const outbox = f.create();
  const expiresAt = Date.parse("2026-12-01T10:00:15Z");
  const batch = [phone, "6281234567891"].map((phoneNumber) => ({
    phoneNumber, message: "Info", options: { expiresAt, dedupeKey: "broadcast-1", context: { type: "broadcast" } },
  }));
  const first = await outbox.submitBatch(batch);
  const duplicate = await outbox.submitBatch(batch);
  assert.deepEqual(first, duplicate);
  assert.equal((await outbox.list("queued")).items.length, 2);
  f.advance(20_000);
  await outbox.drain();
  assert.equal((await outbox.list("expired")).items.length, 2);
  assert.deepEqual(f.calls, []);
});

test("klaim yang terputus pulih sesuai titik pengiriman yang sudah dicatat", async (t) => {
  const f = await fixture(t);
  const outbox = f.create();
  const beforeWire = await outbox.submit(phone, "A");
  const afterWire = await outbox.submit("6281234567891", "B");
  const claimUntil = new Date("2026-12-01T10:00:01Z");
  await f.model.update({ status: "processing", claimUntil }, { where: { id: beforeWire.outboxId } });
  await f.model.update({ status: "sending", claimUntil }, { where: { id: afterWire.outboxId } });
  f.advance(2000);
  f.setReady();
  await f.create().drain();
  assert.deepEqual(f.calls, [{ phone, message: "A" }]);
  assert.equal((await f.model.findByPk(afterWire.outboxId)).status, "review");
});
