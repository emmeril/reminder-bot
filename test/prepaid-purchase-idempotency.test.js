const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");

const { DataManager, WebServer } = require("../src/app");
const AuthManager = require("../src/auth-manager");
const { CONFIG } = require("../src/config");
const { addMonthsSafely } = require("../src/utils");

async function fixture(t) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "prepaid-idempotency-"));
  const originalStorage = CONFIG.DB_STORAGE;
  CONFIG.DB_STORAGE = path.join(directory, "db.sqlite");
  const log = { push() {}, list: () => [] };
  const manager = new DataManager(log);
  await manager.initDatabase();
  t.after(async () => {
    await manager.close();
    CONFIG.DB_STORAGE = originalStorage;
    await fs.rm(directory, { recursive: true, force: true });
  });
  const contact = {
    id: "prepaid-test",
    name: "Pelanggan Paket",
    phoneNumber: "6281234567890",
    subscriptionType: "RECURRING",
    billingCycle: "PREPAID",
    monthlyPaymentAmount: 100000,
    mikrotikUsername: "pelanggan_paket",
    mikrotikProfile: "50M",
    hotspotProvisioningStatus: "ACTIVE",
    hotspotReactivationAt: new Date(Date.now() + 7 * 86400000).toISOString(),
    activePeriodPurchases: [],
    paymentMonths: {},
  };
  manager.contacts.set(contact.id, contact);
  manager.syncActivePeriodExpiryReminder = () => ({ changed: 0 });
  await manager.saveContacts();
  let notificationCalls = 0;
  const web = new WebServer({
    sendPaymentNotification: async () => { notificationCalls += 1; },
  }, manager, {}, log, {}, new AuthManager(log), {}, {});
  return { manager, web, contact, directory, notificationCalls: () => notificationCalls };
}

test("retry pembelian manual mengembalikan transaksi lama tanpa menambah masa aktif dua kali", async (t) => {
  const { manager, web, contact, notificationCalls } = await fixture(t);
  const requestId = "ACT-11111111-1111-4111-8111-111111111111";
  const first = await web.purchaseActivePeriod(contact.id, requestId, "bank_transfer");
  const second = await web.purchaseActivePeriod(contact.id, requestId, "cash");
  assert.equal(first.purchase.paymentMethod, "bank_transfer");
  assert.equal(second.purchase.paymentMethod, "bank_transfer");
  assert.equal(first.purchase.id, requestId);
  assert.equal(second.purchase.id, requestId);
  assert.equal(second.reused, true);
  assert.equal(second.purchase.activeUntil, first.purchase.activeUntil);
  assert.equal(manager.getContact(contact.id).activePeriodPurchases.length, 1);
  const status = await web.getActivePeriodPurchaseStatus(contact.id, requestId);
  assert.equal(status.status, "COMPLETED");

  await Promise.all([web.dispatchActivePeriodNotifications(), web.dispatchActivePeriodNotifications()]);
  assert.equal(notificationCalls(), 1);
  assert.equal((await manager.getActivePeriodPurchaseRequest(contact.id, requestId)).notificationStatus, "SENT");
});

test("dua request berbeda untuk pelanggan sama tidak dapat memulai pembelian ketika status belum pasti", async (t) => {
  const { manager, web, contact } = await fixture(t);
  const firstId = "ACT-22222222-2222-4222-8222-222222222222";
  const secondId = "ACT-33333333-3333-4333-8333-333333333333";
  assert.equal(await manager.beginActivePeriodPurchaseRequest(contact.id, firstId), true);
  await manager.markActivePeriodPurchaseForReview(contact.id, firstId);
  await assert.rejects(() => web.purchaseActivePeriod(contact.id, secondId, "cash"), (error) => {
    assert.equal(error.statusCode, 409);
    return true;
  });
  assert.equal(manager.getContact(contact.id).activePeriodPurchases.length, 0);
});

test("setelah respons hilang, pembelian tersimpan dipulihkan dari ID yang sama", async (t) => {
  const { manager, web, contact } = await fixture(t);
  const requestId = "ACT-44444444-4444-4444-8444-444444444444";
  assert.equal(await manager.beginActivePeriodPurchaseRequest(contact.id, requestId), true);
  const activeFrom = new Date(contact.hotspotReactivationAt);
  const activeUntil = addMonthsSafely(activeFrom, 1, manager.getTimezone());
  await manager.recordActivePeriodPurchase(contact.id, {
    id: requestId,
    purchasedAt: new Date().toISOString(),
    activeFrom: activeFrom.toISOString(),
    activeUntil: activeUntil.toISOString(),
  });
  const status = await web.getActivePeriodPurchaseStatus(contact.id, requestId);
  assert.equal(status.status, "COMPLETED");
  const repeated = await web.purchaseActivePeriod(contact.id, requestId);
  assert.equal(repeated.reused, true);
  assert.equal(manager.getContact(contact.id).activePeriodPurchases.length, 1);
});

test("reservasi transaksi dan riwayat pembelian tetap ada setelah database dibuka ulang", async (t) => {
  const { manager, web, contact } = await fixture(t);
  const requestId = "ACT-55555555-5555-4555-8555-555555555555";
  const result = await web.purchaseActivePeriod(contact.id, requestId, "cash");
  const reopened = new DataManager({ push() {} });
  await reopened.initDatabase();
  await reopened.loadFromDatabase();
  try {
    assert.equal((await reopened.getActivePeriodPurchaseRequest(contact.id, requestId)).status, "COMPLETED");
    assert.equal(reopened.getContact(contact.id).activePeriodPurchases.length, 1);
    assert.equal(reopened.getContact(contact.id).activePeriodPurchases[0].activeUntil, result.purchase.activeUntil);
    assert.equal(reopened.getContact(contact.id).activePeriodPurchases[0].paymentMethod, "cash");
  } finally {
    await reopened.close();
  }
});

test("metode pembayaran manual wajib valid sebelum reservasi pembelian", async (t) => {
  const { manager, web, contact } = await fixture(t);
  const requestId = "ACT-77777777-7777-4777-8777-777777777777";
  for (const method of [undefined, "", "midtrans", "other"]) {
    await assert.rejects(() => web.purchaseActivePeriod(contact.id, requestId, method), (error) => {
      assert.equal(error.statusCode, 400);
      return true;
    });
  }
  assert.equal(manager.getContact(contact.id).activePeriodPurchases.length, 0);
  assert.equal((await web.getActivePeriodPurchaseStatus(contact.id, requestId)).status, "NOT_FOUND");
  const result = await web.purchaseActivePeriod(contact.id, requestId, "bank_transfer");
  assert.equal(result.purchase.paymentMethod, "bank_transfer");
});

test("metode pembayaran pertama pelanggan tetap tersimpan setelah database dibuka ulang", async (t) => {
  const { manager } = await fixture(t);
  const withoutRate = await manager.addContact({
    name: "Pelanggan Transfer",
    phoneNumber: "6281234567891",
    paymentMethod: "bank_transfer",
  });
  const withRate = await manager.addContact({
    name: "Pelanggan Tunai",
    phoneNumber: "6281234567892",
    monthlyPaymentAmount: 100000,
    paymentMethod: "cash",
  });

  const reopened = new DataManager({ push() {} });
  await reopened.initDatabase();
  try {
    await reopened.loadFromDatabase();
    const storedWithoutRate = reopened.getContact(withoutRate.id);
    assert.equal(Object.values(storedWithoutRate.paymentMonths)[0].paymentMethod, "bank_transfer");
    assert.equal(storedWithoutRate.activePeriodPurchases.length, 0);
    assert.equal(reopened.getContact(withRate.id).activePeriodPurchases[0].paymentMethod, "cash");
  } finally {
    await reopened.close();
  }
});

test("pendaftaran pelanggan menolak metode pembayaran manual yang tidak valid", async (t) => {
  const { manager } = await fixture(t);
  const phoneNumber = "6281234567891";
  await assert.rejects(() => manager.addContact({ name: "Pelanggan Uji", phoneNumber, paymentMethod: "midtrans" }), {
    statusCode: 400,
  });
  assert.equal(manager.findContactByPhone(phoneNumber), undefined);
});
