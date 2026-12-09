const { createHmac } = require("node:crypto");
const {
  BILLING_REMINDER_STOP_DEBT_COUNT,
  CONFIG,
  PAYMENT_STATUS,
  PAYMENT_TYPES,
  REMINDER_KINDS,
} = require("../config");
const { PAYMENT_GATEWAY_STATUS } = require("../midtrans-service");
const {
  HOTSPOT_ACCESS_MODES,
  getContactHotspotAccessMode,
  isHotspotAccountUnavailable,
} = require("../modules/customers/domain");
const {
  normalizeNetworkHost,
  normalizePhoneNumber,
  parseNetwatchSinceDate,
  safeCompareString,
  sanitizeInput,
} = require("../utils");

function getHotspotFingerprint(hotspot, secret = CONFIG.SESSION_SECRET) {
  const username = sanitizeInput(String(hotspot?.username || hotspot?.mikrotikUsername || ""));
  const password = sanitizeInput(String(hotspot?.password || hotspot?.mikrotikPassword || ""));
  const profile = sanitizeInput(String(hotspot?.profile || hotspot?.mikrotikProfile || "")) || "-";
  if (!username || !password) return null;
  return createHmac("sha256", secret)
    .update("whatsapp-outbox-hotspot\0")
    .update(JSON.stringify([username, password, profile]))
    .digest("base64url");
}

function validateReminder(context, contact, phone, { dataManager, reminderScheduler }) {
  const current = context.reminderId ? dataManager.getReminder?.(context.reminderId) : null;
  if (current?.reminderDateTime && context.reminderDateTime
    && Date.parse(current.reminderDateTime) !== Date.parse(context.reminderDateTime)) {
    return "Jadwal pengingat sudah berubah.";
  }
  if (context.reminderKind === REMINDER_KINDS.ACTIVE_PERIOD_EXPIRY || context.activePeriodUntil) {
    const dueAt = context.activePeriodUntil || context.reminderDateTime;
    if (Date.parse(contact.hotspotReactivationAt) !== Date.parse(dueAt)) {
      return "Jadwal masa aktif paket sudah berubah.";
    }
    if (Date.parse(context.gracePeriodEndsAt) <= Date.now()) return "Masa tenggang paket sudah berakhir.";
    return null;
  }

  const billing = reminderScheduler.getReminderBilling({ ...context, phoneNumber: phone });
  if (billing.totalPeriods === 0) return "Tagihan untuk pengingat ini sudah lunas.";
  if (billing.debtCount >= BILLING_REMINDER_STOP_DEBT_COUNT) return "Tunggakan sudah melewati batas pengingat.";
  if (context.totalAmount != null && Number(context.totalAmount) !== billing.totalAmount) return "Jumlah tagihan sudah berubah.";
  return null;
}

function validateBillingReminder(context, contact, dataManager) {
  const billing = dataManager.hydrateContact(contact);
  const debtCount = Number(billing.debtCount ?? billing.debtPeriods?.length ?? 0);
  if (debtCount >= BILLING_REMINDER_STOP_DEBT_COUNT) return "Tunggakan sudah melewati batas pengingat.";
  const currentStatus = String(billing.currentPaymentStatus || billing.paymentStatus || PAYMENT_STATUS.UNPAID).toUpperCase();
  if (!(billing.hasDebt && debtCount > 0)
    && (currentStatus !== PAYMENT_STATUS.UNPAID || String(billing.dueStatus).toUpperCase() !== "OVERDUE")) {
    return "Tidak ada tagihan jatuh tempo atau tunggakan.";
  }
  if (context.billingPeriodKey && context.billingPeriodKey !== billing.billingPeriodKey) {
    return "Periode tagihan sudah berubah.";
  }
  if (context.totalAmount != null) {
    const monthly = Math.max(0, Number(billing.monthlyPaymentAmount) || 0);
    const currentPaidAmount = Math.max(0, Number(billing.paymentMonths?.[billing.billingPeriodKey]?.paidAmount) || 0);
    const currentAmount = currentStatus === PAYMENT_STATUS.PAID ? 0 : Math.max(0, monthly - currentPaidAmount);
    const debtAmount = billing.debtAmount === undefined ? monthly * debtCount : Number(billing.debtAmount) || 0;
    if (Number(context.totalAmount) !== currentAmount + debtAmount) return "Jumlah tagihan sudah berubah.";
  }
  return null;
}

async function validateApDown(context, contact, { dataManager, mikrotikService }) {
  const host = normalizeNetworkHost(context.host);
  if (!host || normalizeNetworkHost(contact.linkedApHost) !== host) return "AP pelanggan sudah berubah.";
  if (dataManager.getSettings?.()?.notifyContactsOnApDown === false) return "Notifikasi AP dinonaktifkan.";

  let incident;
  let monitors;
  try {
    incident = await dataManager.models.ApDownIncident.findByPk(host);
    if (!incident || incident.incidentId !== context.incidentId) return "Kejadian AP ini sudah ditutup atau berubah.";
    monitors = await mikrotikService.getNetwatchStatus();
  } catch {
    throw new Error("Status AP belum bisa diperiksa.");
  }
  const matching = Array.isArray(monitors)
    ? monitors.filter((monitor) => normalizeNetworkHost(monitor.host) === host)
    : [];
  const down = matching.find((monitor) => String(monitor.status).trim().toUpperCase() === "DOWN");
  if (!down) {
    if (matching.some((monitor) => String(monitor.status).trim().toUpperCase() === "UP")) return "AP sudah pulih.";
    throw new Error("Status AP belum bisa diperiksa.");
  }
  const nowSince = parseNetwatchSinceDate(down.since)?.getTime();
  const incidentSince = new Date(incident.netwatchSince || NaN).getTime();
  const firstObserved = new Date(incident.firstObservedAt || NaN).getTime();
  if (Number.isFinite(nowSince)
    && (Number.isFinite(incidentSince) ? nowSince !== incidentSince : nowSince > firstObserved)) {
    return "AP memasuki kejadian gangguan baru.";
  }
  return null;
}

function validatePayment(context, contact, dataManager) {
  const transaction = dataManager.getPaymentGatewayTransaction?.(context.transactionId);
  if ((transaction && transaction.status !== PAYMENT_GATEWAY_STATUS.PAID) || (context.gateway && !transaction)) {
    return "Status pembayaran sudah berubah.";
  }
  if (transaction?.contactId != null && String(transaction.contactId) !== String(context.contactId)) {
    return "Pelanggan untuk pembayaran sudah berubah.";
  }
  if (context.paymentType === PAYMENT_TYPES.ACTIVE_PERIOD) {
    const purchase = (contact.activePeriodPurchases || [])
      .find((entry) => String(entry.id) === String(context.transactionId));
    if (!purchase || (purchase.status && purchase.status !== PAYMENT_STATUS.PAID)) {
      return "Pembelian paket sudah tidak tercatat sebagai lunas.";
    }
    if (context.activeUntil && Date.parse(purchase.activeUntil) !== Date.parse(context.activeUntil)) {
      return "Masa aktif pembelian paket sudah berubah.";
    }
    if (Date.parse(purchase.activeUntil) <= Date.now()) return "Masa aktif dalam notifikasi sudah berakhir.";
  }
  if (Date.parse(context.activeUntil) <= Date.now()) return "Masa aktif dalam notifikasi sudah berakhir.";
  return null;
}

function validateCredentials(context, contact, dataManager, secret) {
  if (context.portalHash) {
    const portal = dataManager.getCustomerPortalAccountByContactId(context.contactId)?.account;
    if (!safeCompareString(portal?.password, context.portalHash)) return "Kredensial akun portal sudah berubah.";
  }
  if (!context.hotspotFingerprint) return null;

  const hotspot = dataManager.getCustomerPortalData?.(context.contactId)?.hotspot;
  const current = context.type === "customer-account-credentials" ? hotspot : {
    username: contact.mikrotikUsername || hotspot?.username,
    password: contact.mikrotikPassword || hotspot?.password,
    profile: contact.mikrotikProfile || hotspot?.profile,
  };
  if ((contact.hotspotProvisioningStatus && isHotspotAccountUnavailable(
    contact.hotspotProvisioningStatus,
    contact.hotspotProvisioningError
  )) || (context.type === "payment" && getContactHotspotAccessMode(contact) === HOTSPOT_ACCESS_MODES.IP_BINDING_ONLY)
    || !safeCompareString(getHotspotFingerprint(current, secret), context.hotspotFingerprint)) {
    return "Kredensial akun WiFi sudah berubah atau akun sudah tidak aktif.";
  }
  return null;
}

async function validateOutboxMessage({ phone, context }, dependencies) {
  if (context?.type === "admin-revenue") {
    return dependencies.dataManager.isAdminRecipient(phone) ? null : "Nomor tujuan sudah tidak terdaftar sebagai admin.";
  }
  if (context?.contactId == null) return null;
  const { dataManager, secret } = dependencies;
  const contact = dataManager.getContact(context.contactId);
  if (!contact) return "Kontak sudah tidak tersedia.";
  if (!normalizePhoneNumber(phone) || normalizePhoneNumber(contact.phoneNumber) !== normalizePhoneNumber(phone)) {
    return "Nomor tujuan kontak sudah berubah.";
  }

  switch (context.type) {
    case "reminder":
      return validateReminder(context, contact, phone, dependencies);
    case "billing-reminder":
      return validateBillingReminder(context, contact, dataManager);
    case "ap-down":
      return validateApDown(context, contact, dependencies);
    case "payment":
      return validatePayment(context, contact, dataManager) || validateCredentials(context, contact, dataManager, secret);
    case "customer-account-credentials":
    case "hotspot-credentials":
      return validateCredentials(context, contact, dataManager, secret);
    default:
      return null;
  }
}

module.exports = { getHotspotFingerprint, validateOutboxMessage };
