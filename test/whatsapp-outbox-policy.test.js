const assert = require("node:assert/strict");
const test = require("node:test");
const { PAYMENT_TYPES, REMINDER_KINDS } = require("../src/config");
const { getHotspotFingerprint, validateOutboxMessage } = require("../src/whatsapp/outbox-policy");

const phone = "6281234567890";
const contactId = "1";
const host = "ap-1.example";
const activeUntil = "2099-01-11T10:00:00.000Z";
const paidAt = "2099-01-01T10:00:00.000Z";

function validate(type, context = {}, dependencies = {}) {
  return validateOutboxMessage(
    { phone, context: { type, contactId, ...context } },
    {
      dataManager: { getContact: () => ({ id: contactId, phoneNumber: phone }) },
      ...dependencies,
    }
  );
}

test("kotak keluar melewati pesan bila kontak dihapus atau nomor WhatsApp berubah", async () => {
  const changed = await validate("manual", {}, {
    dataManager: { getContact: () => ({ phoneNumber: "6282222222222" }) },
  });
  const removed = await validate("manual", {}, { dataManager: { getContact: () => null } });
  assert.match(changed, /nomor.*berubah/i);
  assert.match(removed, /kontak/i);
  assert.equal(await validate("manual", {}, {
    dataManager: { getContact: () => ({ phoneNumber: "+62 812-3456-7890" }) },
  }), null);
});

test("pengingat masa aktif kedaluwarsa ketika jadwal paket diganti", async () => {
  const context = { reminderKind: REMINDER_KINDS.ACTIVE_PERIOD_EXPIRY, activePeriodUntil: activeUntil };
  const dataManager = { getContact: () => ({ phoneNumber: phone, hotspotReactivationAt: activeUntil }) };
  assert.equal(await validate("reminder", context, { dataManager }), null);
  dataManager.getContact = () => ({ phoneNumber: phone, hotspotReactivationAt: paidAt });
  assert.match(await validate("reminder", context, { dataManager }), /paket/i);
});

test("pengingat tagihan yang sudah lunas atau melewati batas tunggakan kedaluwarsa", async () => {
  const context = { reminderKind: REMINDER_KINDS.BILLING, reminderDateTime: paidAt };
  const reminderScheduler = { getReminderBilling: () => ({ totalPeriods: 0, debtCount: 0 }) };
  assert.match(await validate("reminder", context, { reminderScheduler }), /lunas/i);
  reminderScheduler.getReminderBilling = () => ({ totalPeriods: 3, debtCount: 2 });
  assert.match(await validate("reminder", context, { reminderScheduler }), /tunggakan/i);
  reminderScheduler.getReminderBilling = () => ({ totalPeriods: 1, debtCount: 0 });
  assert.equal(await validate("reminder", context, { reminderScheduler }), null);

  const dataManager = {
    getContact: () => ({ phoneNumber: phone }),
    hydrateContact: () => ({ currentPaymentStatus: "PAID", hasDebt: false }),
  };
  assert.match(await validate("billing-reminder", {}, { dataManager }), /jatuh tempo|lunas/i);
});

test("notifikasi AP hanya berlaku selama kejadian dan status DOWN yang sama", async () => {
  const incidentId = "incident-1";
  const context = { host, incidentId };
  const dataManager = {
    getContact: () => ({ phoneNumber: phone, linkedApHost: host.toUpperCase() }),
    models: { ApDownIncident: { findByPk: async () => ({ incidentId, netwatchSince: new Date(paidAt) }) } },
  };
  const mikrotikService = { getNetwatchStatus: async () => [{ host, status: "Down", since: paidAt }] };
  assert.equal(await validate("ap-down", context, { dataManager, mikrotikService }), null);
  mikrotikService.getNetwatchStatus = async () => [{ host, status: "Down", since: activeUntil }];
  assert.match(await validate("ap-down", context, { dataManager, mikrotikService }), /kejadian/i);
  mikrotikService.getNetwatchStatus = async () => [{ host, status: "up" }];
  assert.match(await validate("ap-down", context, { dataManager, mikrotikService }), /pulih/i);
  dataManager.models.ApDownIncident.findByPk = async () => ({ incidentId: "incident-2" });
  assert.match(await validate("ap-down", context, { dataManager, mikrotikService }), /kejadian/i);
});

test("status AP yang belum tersedia menunda pengiriman", async () => {
  const incidentId = "incident-1";
  const dataManager = {
    getContact: () => ({ phoneNumber: phone, linkedApHost: host }),
    models: { ApDownIncident: { findByPk: async () => ({ incidentId }) } },
  };
  const context = { host, incidentId };
  const mikrotikService = { getNetwatchStatus: async () => [] };
  await assert.rejects(validate("ap-down", context, { dataManager, mikrotikService }), /status AP/i);
  mikrotikService.getNetwatchStatus = async () => { throw new Error("credential should stay private"); };
  await assert.rejects(validate("ap-down", context, { dataManager, mikrotikService }), {
    message: "Status AP belum bisa diperiksa.",
  });
});

test("konfirmasi paket diverifikasi terhadap pembelian tercatat dan pembatalan pembayaran", async () => {
  const transactionId = "ACT-1";
  const context = { transactionId, paymentType: PAYMENT_TYPES.ACTIVE_PERIOD, activeUntil };
  const purchase = { id: transactionId, activeUntil };
  const dataManager = {
    getContact: () => ({ id: contactId, phoneNumber: phone, activePeriodPurchases: [purchase] }),
    getPaymentGatewayTransaction: () => null,
  };
  assert.equal(await validate("payment", context, { dataManager }), null);
  dataManager.getPaymentGatewayTransaction = () => ({ status: "PARTIALLY_REFUNDED" });
  assert.match(await validate("payment", context, { dataManager }), /pembayaran/i);
  dataManager.getPaymentGatewayTransaction = () => null;
  dataManager.getContact = () => ({ id: contactId, phoneNumber: phone, activePeriodPurchases: [] });
  assert.match(await validate("payment", context, { dataManager }), /pembelian/i);
});

test("kredensial lama tidak dikirim setelah kata sandi WiFi atau portal berubah", async () => {
  const hotspot = { username: "subscriber", password: "original-password", profile: "standard" };
  const portal = { username: "subscriber", password: "original-hash" };
  const dataManager = {
    getContact: () => ({ id: contactId, phoneNumber: phone }),
    getCustomerPortalData: () => ({ hotspot }),
    getCustomerPortalAccountByContactId: () => ({ account: portal }),
  };
  const context = { portalHash: portal.password, hotspotFingerprint: getHotspotFingerprint(hotspot) };
  assert.equal(await validate("customer-account-credentials", context, { dataManager }), null);
  assert.match(context.hotspotFingerprint, /^[A-Za-z0-9_-]{43}$/);
  hotspot.password = "new-password";
  assert.match(await validate("customer-account-credentials", context, { dataManager }), /akun WiFi/i);
  hotspot.password = "original-password";
  portal.password = "new-hash";
  assert.match(await validate("customer-account-credentials", context, { dataManager }), /akun portal/i);
});
