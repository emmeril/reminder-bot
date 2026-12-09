const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const dashboardScriptPaths = [
  "../public/dashboard/state.js",
  "../public/dashboard/ui.js",
  "../public/dashboard/customer-revenue.js",
  "../public/dashboard/selectors.js",
  "../public/dashboard/data.js",
  "../public/dashboard/actions.js",
  "../public/app.js",
];

function readDashboardSource() {
  return dashboardScriptPaths
    .map((relativePath) => fs.readFileSync(path.join(__dirname, relativePath), "utf8"))
    .join("\n");
}

function createDashboardApp(globals = {}) {
  const source = readDashboardSource();
  const dashboardApp = vm.runInNewContext(`${source}\n;dashboardApp`, {
    window: { matchMedia: () => ({ matches: false }) },
    ...globals,
  });
  return dashboardApp();
}

test("formatter input tanggal membiarkan jadwal kosong tetap kosong", () => {
  const app = createDashboardApp();

  assert.equal(app.formatDateInput(null), "");
  assert.equal(app.formatDateInput(undefined), "");
  assert.equal(app.formatDateInput(""), "");
  assert.equal(app.formatTimeInput(null), "");
});

test("form hotspot dapat menampung beberapa MAC IP Binding tanpa alamat IP", () => {
  const app = createDashboardApp();
  app.forms.hotspotAccount = app.blankHotspotAccountForm();
  app.forms.hotspotAccount.newMacAddress = "aa-bb-cc-dd-ee-02";

  app.addHotspotMacAddress();
  assert.deepEqual(Array.from(app.forms.hotspotAccount.macAddresses), ["AA:BB:CC:DD:EE:02"]);

  app.forms.hotspotAccount.newMacAddress = "AA:BB:CC:DD:EE:06";
  app.addHotspotMacAddress();
  assert.deepEqual(Array.from(app.forms.hotspotAccount.macAddresses), [
    "AA:BB:CC:DD:EE:02",
    "AA:BB:CC:DD:EE:06",
  ]);

  app.removeHotspotMacAddress("AA:BB:CC:DD:EE:02");
  assert.deepEqual(Array.from(app.forms.hotspotAccount.macAddresses), ["AA:BB:CC:DD:EE:06"]);
});

test("form hotspot menjelaskan Simple Queue per IP dan status setiap perangkat", () => {
  const app = createDashboardApp();
  app.contacts = [{
    id: "contact-bandwidth",
    mikrotikProfile: "Rumah",
    mikrotikMacAddresses: ["AA:BB:CC:DD:EE:07", "AA:BB:CC:DD:EE:08"],
    ipBindingBandwidthStatus: "PARTIAL",
    ipBindingBandwidthRateLimit: "10M/30M",
    ipBindingBandwidthTargetAddresses: ["10.10.0.7"],
    ipBindingBandwidthPendingMacAddresses: ["AA:BB:CC:DD:EE:08"],
    ipBindingBandwidthDevices: [{
      macAddress: "AA:BB:CC:DD:EE:07",
      address: "10.10.0.7",
      source: "DHCP",
    }],
  }];
  app.forms.hotspotAccount = {
    ...app.blankHotspotAccountForm(),
    contactId: "contact-bandwidth",
    profile: "Rumah",
    macAddresses: ["AA:BB:CC:DD:EE:07", "AA:BB:CC:DD:EE:08"],
  };

  assert.equal(app.getIpBindingDeviceStatus("AA:BB:CC:DD:EE:07"), "10.10.0.7 · DHCP");
  assert.equal(app.getIpBindingDeviceStatus("AA:BB:CC:DD:EE:08"), "Menunggu IP dari DHCP atau Hotspot");
  assert.deepEqual(
    Object.fromEntries(Object.entries(app.getIpBindingBandwidthSummary())),
    {
      status: "PARTIAL",
      text: "Rate limit 10M/30M aktif pada 1 perangkat; 1 perangkat masih menunggu IP.",
    }
  );
});

test("tabel hotspot memisahkan profile dan ringkasan IP Binding", () => {
  const app = createDashboardApp();
  const contact = {
    mikrotikMacAddresses: ["AA:BB:CC:DD:EE:07", "AA:BB:CC:DD:EE:08"],
    ipBindingBandwidthStatus: "PARTIAL",
    ipBindingBandwidthPendingMacAddresses: ["AA:BB:CC:DD:EE:08"],
  };

  assert.equal(app.getIpBindingCountLabel(contact), "2 perangkat");
  assert.equal(app.getIpBindingTableStatus(contact), "1 menunggu IP");
  assert.equal(app.getIpBindingCountLabel({ mikrotikMacAddresses: [] }), "Belum ada");
  assert.equal(app.getIpBindingTableStatus({ ipBindingBandwidthStatus: "ACTIVE" }), "Queue per IP aktif");
});

test("mode akses membedakan status akun hotspot dan IP Binding", () => {
  const app = createDashboardApp();
  const contact = {
    id: "contact-access-mode",
    mikrotikUsername: "pelanggan_mode",
    mikrotikProfile: "Rumah",
    mikrotikMacAddresses: ["AA:BB:CC:DD:EE:07"],
    hotspotProvisioningStatus: "ACTIVE",
    hotspotAccessMode: "IP_BINDING_ONLY",
  };

  assert.equal(app.getHotspotUserAccessLabel(contact), "Nonaktif");
  assert.equal(app.getIpBindingAccessLabel(contact), "Aktif");
  assert.equal(app.canSendHotspotAccount(contact), false);

  contact.hotspotAccessMode = "HOTSPOT_ONLY";
  assert.equal(app.getHotspotUserAccessLabel(contact), "Aktif");
  assert.equal(app.getIpBindingAccessLabel(contact), "Nonaktif");

  contact.hotspotProvisioningStatus = "DISABLED";
  assert.equal(app.getHotspotUserAccessLabel(contact), "Nonaktif");
  assert.equal(app.getIpBindingAccessLabel(contact), "Nonaktif");
});

test("modal mode akses menyediakan empat pilihan dan tombol tabel", () => {
  const html = fs.readFileSync(path.join(__dirname, "../public/index.html"), "utf8");

  assert.match(html, /@click="openHotspotAccessModeModal\(contact, \$event\.currentTarget\)"[\s\S]*?>Mode akses</);
  assert.match(html, /value="HOTSPOT_ONLY"/);
  assert.match(html, /value="IP_BINDING_ONLY"/);
  assert.match(html, /value="BOTH"/);
  assert.match(html, /value="DISABLED"/);
  assert.match(html, /Tambahkan MAC address melalui Atur akses/);
});

test("status paket mengikuti masa aktif dan masa tenggang pada batas waktu tepat", () => {
  const app = createDashboardApp();
  const contact = {
    subscriptionType: "RECURRING",
    hotspotReactivationEnabled: true,
    hotspotReactivationAt: "2026-11-10T02:30:00.000Z",
    hotspotGraceEndsAt: "2026-11-13T02:30:00.000Z",
    packageActive: false,
    currentPaymentStatus: "UNPAID",
  };

  assert.equal(app.getPrepaidPackageStatus(contact, "2026-11-10T02:29:59.999Z"), "ACTIVE");
  assert.equal(app.getPrepaidPackageStatus(contact, "2026-11-10T02:30:00.000Z"), "GRACE");
  assert.equal(app.getPrepaidPackageStatus(contact, "2026-11-13T02:29:59.999Z"), "GRACE");
  assert.equal(app.getPrepaidPackageStatus(contact, "2026-11-13T02:30:00.000Z"), "INACTIVE");

  assert.equal(app.getPrepaidPackageStatus({ ...contact, hotspotGraceEndsAt: null }, "2026-11-10T02:30:00.000Z"), "INACTIVE");
  assert.equal(app.getPrepaidPackageStatus({ ...contact, hotspotReactivationEnabled: false }, "2026-11-11T02:30:00.000Z"), "INACTIVE");
  assert.equal(app.getPrepaidPackageStatus({ ...contact, hotspotReactivationAt: null }, "2026-11-11T02:30:00.000Z"), "NONE");
  assert.equal(app.getPrepaidPackageStatus({
    ...contact,
    hotspotReactivationAt: null,
    hotspotReactivationEnabled: false,
    hotspotGraceEndsAt: null,
    activePeriodPurchases: [
      { status: "PAID", activeUntil: "2026-11-10T02:30:00.000Z" },
    ],
  }, "2026-11-13T02:30:00.000Z"), "INACTIVE");
  assert.equal(app.getPrepaidPackageStatus({
    ...contact,
    hotspotReactivationAt: null,
    activePeriodPurchases: [{ status: "UNPAID", activeUntil: "2026-11-10T02:30:00.000Z" }],
  }, "2026-11-13T02:30:00.000Z"), "NONE");
});
test("tabel hotspot menampilkan dan mengurutkan batas masa tenggang secara responsif", () => {
  const app = createDashboardApp();
  const contact = {
    id: "hotspot-grace-date",
    name: "Pelanggan Masa Tenggang",
    phoneNumber: "6281234567890",
    subscriptionType: "RECURRING",
    hotspotReactivationEnabled: true,
    hotspotReactivationAt: "2026-11-10T02:30:00.000Z",
    hotspotGraceDays: 3,
    hotspotGraceEndsAt: "2026-11-13T02:30:00.000Z",
  };
  assert.equal(
    app.getHotspotGracePeriodLabel(contact),
    app.formatDateTime(contact.hotspotGraceEndsAt)
  );
  assert.equal(
    app.getHotspotGracePeriodLabel({ ...contact, hotspotGraceDays: 0, hotspotGraceEndsAt: null }),
    "Tanpa masa tenggang"
  );
  assert.equal(
    app.getHotspotGracePeriodLabel({ ...contact, hotspotReactivationAt: null }),
    "Belum ada masa aktif"
  );

  app.contacts = [contact];
  app.filters.contactHotspot.search = app.formatDateTime(contact.hotspotGraceEndsAt).split(",")[0];
  assert.equal(app.filteredHotspotContacts.length, 1);
  app.toggleSort("contactHotspot", "graceAt");
  assert.equal(app.sorts.contactHotspot.key, "graceAt");
  assert.ok(app.mobileSortFields.contactHotspot.some(([key]) => key === "graceAt"));

  const html = fs.readFileSync(path.join(__dirname, "../public/index.html"), "utf8");
  assert.match(html, /getSortAria\('contactHotspot', 'graceAt'\)/);
  assert.match(html, /data-label="Batas Masa Tenggang"/);
  assert.match(html, /x-text="getHotspotGracePeriodLabel\(contact\)"/);
  assert.match(html, /colspan="14"[^>]*x-text="contacts.length/);
});

test("prabayar tidak menyediakan aktivasi manual tanpa pembelian paket", () => {
  const app = createDashboardApp();
  for (const status of ["DEACTIVATED", "ACTIVE", "DISABLED"]) {
    assert.equal(app.canReactivateHotspot({ hotspotProvisioningStatus: status }), false);
  }
});
test("form jadwal memakai tanggal dan waktu dari modal khusus", () => {
  const app = createDashboardApp();

  assert.equal(app.buildHotspotReactivationAt({ date: "2026-10-20", time: "08:30" }), "2026-10-20 08:30");
  app.forms.hotspotSchedule = { mode: "NONE", date: "", time: "00:00" };
  assert.equal(app.getHotspotScheduleSummary(), "Tidak ada perubahan otomatis pada akun hotspot.");
});

test("simpan jadwal mengirim pilihan modal dan menutup form setelah berhasil", async () => {
  const app = createDashboardApp();
  let request = null;
  let notification = "";
  let closed = false;
  app.hotspotScheduleModal = {
    open: true,
    loading: false,
    contact: {
      id: "contact-schedule",
      mikrotikUsername: "pelanggan_jadwal",
      mikrotikProfile: "50M",
    },
  };
  app.forms.hotspotSchedule = {
    contactId: "contact-schedule",
    mode: "DEACTIVATE",
    date: "2026-10-20",
    time: "08:30",
  };
  app.withProcessing = async (_message, action) => action();
  app.clearFormError = () => {};
  app.setFormError = (_key, error) => { throw error; };
  app.api = async (url, options) => {
    request = { url, payload: JSON.parse(options.body) };
    return {};
  };
  app.closeHotspotScheduleModal = () => { closed = true; };
  app.notify = (message) => { notification = message; };
  app.loadContacts = async () => {};
  app.loadStatus = async () => {};
  app.loadLogs = async () => {};

  await app.saveHotspotSchedule();

  assert.equal(request.url, "/api/contacts/contact-schedule/hotspot");
  assert.equal(request.payload.hotspotReactivationEnabled, false);
  assert.equal(request.payload.hotspotReactivationAt, "2026-10-20 08:30");
  assert.equal(closed, true);
  assert.equal(notification, "Jadwal penonaktifan berhasil disimpan.");
});

test("aksi tagihan memakai satu tombol dan menampilkan pilihan di modal", () => {
  const html = fs.readFileSync(path.join(__dirname, "../public/index.html"), "utf8");
  const styles = fs.readFileSync(path.join(__dirname, "../public/styles.css"), "utf8");

  assert.match(html, /billing-action-trigger[^>]*>[\s\S]*?hasBillingActions\(contact\) \? 'Kelola' : 'Tidak tersedia'/);
  assert.match(html, /class="billing-action-dialog w-full max-w-md/);
  assert.match(html, /id="billing-action-dialog"[\s\S]*?role="dialog"[\s\S]*?aria-modal="true"/);
  assert.match(html, /@keydown\.escape\.window="closeBillingActionModal\(\)"/);
  assert.match(html, /@keydown\.tab="trapModalFocus\(\$event, 'billing-action-dialog'\)"/);
  assert.match(html, /billing-action-section-heading[\s\S]*?Pilih tindakan/);
  const currentBillingButton = html.match(/billing-action-primary-row">[\s\S]*?(<button[\s\S]*?<\/button>)/)?.[1] || "";
  assert.doesNotMatch(currentBillingButton, /x-show=/);
  assert.match(currentBillingButton, /:disabled="!canPayCurrentBilling\(billingActionModal\.contact\)"/);
  assert.match(currentBillingButton, /getCurrentBillingActionLabel\(billingActionModal\.contact\)/);
  assert.match(html, /billing-action-primary-row[\s\S]*?aria-label="Kirim pengingat WhatsApp"[\s\S]*?>Kirim WhatsApp</);
  assert.match(html, /billing-action-quick-row[\s\S]*?:aria-label="getFullPaymentActionLabel\(billingActionModal\.contact\)"[\s\S]*?getFullPaymentActionLabel\(billingActionModal\.contact\)/);
  assert.match(html, /Tandai belum bayar/);
  assert.match(html, /getArrearsPaymentLabel\(billingActionModal\.contact\)/);
  assert.match(html, /getArrearsPaymentSubmitLabel\(billingActionModal\.contact\)/);
  assert.doesNotMatch(html, /<details[^>]*customer-payment-menu/);
  assert.match(styles, /\.billing-action-option \{[^}]*width: fit-content;[^}]*justify-self: end;[^}]*border-radius: 999px;/);
  assert.match(styles, /\.billing-action-submit \{[^}]*width: fit-content;[^}]*justify-self: end;[^}]*border-radius: 999px;/);
  assert.match(styles, /\.billing-action-option:hover > i \{ color: #fff; \}/);
  assert.match(styles, /\.billing-action-option:disabled, \.billing-action-option:disabled:hover \{[^}]*cursor: not-allowed;/);
  assert.match(styles, /\.billing-action-submit > i, \.billing-action-submit:hover > i \{ color: #fff; \}/);
  assert.match(styles, /\.billing-action-option-reminder \{[^}]*background: #15803d;/);
  assert.match(styles, /\.billing-action-quick-row \{[^}]*justify-content: flex-end;/);
});

test("tombol tagihan manual tidak ditawarkan pada pelanggan prabayar", () => {
  const app = createDashboardApp();
  for (const debtCount of [0, 1, 2, 3]) {
    assert.equal(app.canSendBillingReminder({ subscriptionType: "RECURRING", debtCount, hasDebt: debtCount > 0 }), false);
  }
});
test("riwayat bulan lama tidak menjadi tunggakan pada paket prabayar", () => {
  const app = createDashboardApp();
  app.billingPeriod = "2026-11";
  const periods = app.getDebtPeriods({
    subscriptionType: "RECURRING",
    billingCycle: "PREPAID",
    createdAt: "2026-10-01T00:00:00.000Z",
    paymentMonths: {
      "2026-10": { status: "UNPAID", paidAmount: 0 },
      "2026-11": { status: "PAID", paidAmount: 100_000 },
    },
  });
  assert.deepEqual(Array.from(periods, period => period.key), []);
});
test("aksi beli paket prabayar tersedia tanpa menuntut adanya tunggakan", async () => {
  const html = fs.readFileSync(path.join(__dirname, "../public/index.html"), "utf8");
  const styles = fs.readFileSync(path.join(__dirname, "../public/styles.css"), "utf8");
  const storedRequests = new Map();
  const app = createDashboardApp({
    crypto: { randomUUID: () => "12345678-1234-1234-1234-123456789abc" },
    sessionStorage: {
      getItem: (key) => storedRequests.get(key) || null,
      setItem: (key, value) => storedRequests.set(key, value),
      removeItem: (key) => storedRequests.delete(key),
    },
  });
  const contact = {
    id: "contact-active-period-ui",
    subscriptionType: "RECURRING",
    monthlyPaymentAmount: 100000,
    hasDebt: true,
    billingPausedForArrears: false,
    hotspotProvisioningStatus: "DISABLED",
    mikrotikUsername: "pelanggan_masa_aktif",
    mikrotikProfile: "50M",
  };

  assert.match(html, /@click="purchaseActivePeriod\(billingActionModal\.contact\)"/);
  assert.match(html, /getActivePeriodPurchaseLabel\(billingActionModal\.contact\)/);
  assert.match(styles, /\.billing-action-active-period \.billing-action-option \{ width: 100%; \}/);
  assert.equal(app.canPurchaseActivePeriod(contact), true);
  assert.equal(app.canPurchaseActivePeriod({ ...contact, hasDebt: false }), true);
  assert.equal(app.canEnableHotspot(contact), false);

  let confirmation = null;
  let request = null;
  let notification = "";
  let refreshCount = 0;
  app.closeBillingActionModal = () => {};
  app.openDeleteConfirm = (options) => { confirmation = options; };
  app.api = async (url, options = {}) => {
    if (options.method !== "POST") return { status: "NOT_FOUND" };
    request = { url, method: options.method, payload: JSON.parse(options.body) };
    return {
      purchase: { activeUntil: "2026-11-28T03:00:00.000Z" },
      notificationQueued: true,
    };
  };
  app.notify = (message) => { notification = message; };
  app.loadContacts = async () => { refreshCount += 1; };
  app.loadStatus = async () => { refreshCount += 1; };
  app.loadLogs = async () => { refreshCount += 1; };

  app.purchaseActivePeriod(contact);
  assert.equal(confirmation, null);
  app.billingActionModal.paymentMethod = "bank_transfer";
  app.purchaseActivePeriod(contact);
  assert.match(confirmation.description, /Transfer Bank/);
  assert.equal(confirmation.title, "Beli masa aktif satu bulan?");
  assert.match(confirmation.description, /tanpa membuat tunggakan/);
  assert.equal(confirmation.processingMessage, "Mencatat pembelian masa aktif...");

  await confirmation.action();

  assert.deepEqual(request, {
    url: "/api/contacts/contact-active-period-ui/active-period-purchase",
    method: "POST",
    payload: { requestId: "ACT-12345678-1234-1234-1234-123456789abc", paymentMethod: "bank_transfer" },
  });
  assert.equal(storedRequests.size, 0);
  assert.match(notification, /Masa aktif tercatat sampai/);
  assert.match(notification, /Bukti pembayaran sedang dikirim/);
  assert.equal(refreshCount, 3);
});

test("pelanggan prabayar membeli paket tanpa tunggakan kalender", () => {
  const html = fs.readFileSync(path.join(__dirname, "../public/index.html"), "utf8");
  const app = createDashboardApp();
  const contact = {
    id: "contact-prepaid-package-ui",
    subscriptionType: "RECURRING",
    billingCycle: "PREPAID",
    monthlyPaymentAmount: 100000,
    hasDebt: false,
    packageActive: true,
    hotspotReactivationAt: "2026-12-05T03:00:00.000Z",
    hotspotProvisioningStatus: "ACTIVE",
    mikrotikUsername: "pelanggan_paket",
    mikrotikProfile: "50M",
  };

  assert.equal(app.canPurchaseActivePeriod(contact), true);
  assert.equal(app.canPayCurrentBilling(contact), false);
  assert.equal(app.canEnableHotspot({ ...contact, packageActive: false, hotspotProvisioningStatus: "DISABLED" }), false);
  assert.equal(app.canEnableHotspot({ ...contact, packageActive: true, hotspotProvisioningStatus: "DISABLED" }), true);
  assert.deepEqual(Array.from(app.getDebtPeriods(contact)), []);
  assert.equal(app.getActivePeriodPurchaseLabel(contact), "Tambah paket 1 bulan");
  assert.match(app.getActivePeriodPurchaseHelp(contact), /Masa aktif baru ditambahkan/);
  assert.match(html, /Kelola paket prabayar/);
  assert.match(html, /x-model="forms\.settings\.prepaidPackagePaymentMessageTemplate"/);
  assert.match(html, /x-model="forms\.settings\.prepaidPackageReminderMessageTemplate"/);
});

test("pengaturan hanya menampilkan template masa aktif paket prabayar", () => {
  const html = fs.readFileSync(path.join(__dirname, "../public/index.html"), "utf8");
  const app = createDashboardApp();
  assert.match(html, /Pengingat masa aktif paket/);
  assert.match(html, /x-model="forms\.settings\.prepaidPackageReminderMessageTemplate"/);
  assert.doesNotMatch(html, /pelanggan pascabayar yang masih menunggak/);
  assert.doesNotMatch(html, /x-model="forms\.settings\.activePeriodReminderMessageTemplate"/);
  assert.equal(app.forms.settings.prepaidPackageReminderMessageTemplate, "");
});
test("pengaturan notifikasi menampilkan enam template aktif tanpa field pascabayar", () => {
  const html = fs.readFileSync(path.join(__dirname, "../public/index.html"), "utf8");
  const app = createDashboardApp();
  const panel = html.match(/<section id="settings-messages-panel"[\s\S]*?<\/section>/)?.[0];
  assert.ok(panel);
  const activeTemplates = [
    "prepaidPackagePaymentMessageTemplate",
    "prepaidPackageReminderMessageTemplate",
    "paymentHotspotAccountMessageTemplate",
    "paymentIpBindingAccessMessageTemplate",
    "customerAccountMessageTemplate",
    "apDownMessageTemplate",
  ];
  const obsoleteTemplates = [
    "billingReminderMessageTemplate",
    "gracePeriodReminderMessageTemplate",
    "paymentMessageTemplateArrearsOnly",
    "paymentMessageTemplateCurrentOnly",
    "paymentMessageTemplateFullPaid",
    "activePeriodReminderMessageTemplate",
    "paymentMessageTemplateActivePeriod",
  ];
  assert.equal((panel.match(/notification-template-card tone-/g) || []).length, activeTemplates.length);
  for (const key of activeTemplates) {
    assert.match(panel, new RegExp('x-model="forms\\.settings\\.' + key + '"'));
    assert.equal(app.forms.settings[key], "");
  }
  for (const key of obsoleteTemplates) {
    assert.doesNotMatch(panel, new RegExp(key));
    assert.equal(Object.hasOwn(app.forms.settings, key), false);
  }
  assert.doesNotMatch(panel, /tunggakan|pascabayar|periode tagihan|tagihan tertunggak/i);
});

test("simpan pengaturan memperbarui pesan reminder sebelum menampilkan sukses", async () => {
  const app = createDashboardApp();
  const template = "Halo {{name}}, masa tenggang berakhir {{isolationDate}}.";
  const message = "Halo Budi, masa tenggang berakhir 10 November 2026.";
  const requests = [];
  const notifications = [];
  let completeSave;
  let completeReminderLoad;
  const saveResponse = new Promise((resolve) => { completeSave = resolve; });
  const reminderResponse = new Promise((resolve) => { completeReminderLoad = resolve; });
  let request = null;
  let saveCompleted = false;
  let statusReloaded = false;
  app.settingsDirty = true;
  app.reminders = [{ id: "reminder-1", contactName: "Budi", message: "Pesan lama" }];
  app.forms.settings.prepaidPackageReminderMessageTemplate = template;
  app.clearFormError = () => {};
  app.setFormError = (_key, error) => { throw error; };
  app.withProcessing = async (_message, action) => action();
  app.api = async (url, options = {}) => {
    requests.push(url);
    if (url === "/api/settings") {
      request = { url, method: options.method, payload: JSON.parse(options.body) };
      await saveResponse;
      saveCompleted = true;
      return {};
    }
    assert.equal(url, "/api/reminders");
    assert.equal(saveCompleted, true);
    return reminderResponse;
  };
  app.notify = (message) => { notifications.push(message); };
  app.loadStatus = async () => {
    assert.equal(saveCompleted, true);
    statusReloaded = true;
  };

  const saving = app.saveSettings();
  assert.deepEqual(requests, ["/api/settings"]);
  assert.equal(statusReloaded, false);
  assert.equal(app.settingsDirty, true);
  assert.deepEqual(notifications, []);

  completeSave();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(requests, ["/api/settings", "/api/reminders"]);
  assert.equal(statusReloaded, true);
  assert.equal(app.reminders[0].message, "Pesan lama");
  assert.deepEqual(notifications, []);

  completeReminderLoad([{ id: "reminder-1", contactName: "Budi", message }]);
  await saving;

  assert.equal(request.url, "/api/settings");
  assert.equal(request.method, "PUT");
  assert.equal(request.payload.prepaidPackageReminderMessageTemplate, template);
  assert.equal(app.paginatedReminders[0].message, message);
  assert.equal(app.settingsDirty, false);
  assert.deepEqual(notifications, ["Pengaturan diperbarui."]);
});

test("simpan pengaturan yang gagal mempertahankan form dan pesan reminder", async () => {
  const app = createDashboardApp();
  const template = "Halo {{name}}, masa tenggang berakhir {{isolationDate}}.";
  const requests = [];
  const notifications = [];
  app.settingsDirty = true;
  app.forms.settings.prepaidPackageReminderMessageTemplate = template;
  app.reminders = [{ id: "reminder-1", contactName: "Budi", message: "Pesan lama" }];
  app.withProcessing = async (_message, action) => action();
  app.api = async (url) => {
    requests.push(url);
    throw new Error("Pengaturan gagal disimpan.");
  };
  app.notify = (message) => { notifications.push(message); };

  await app.saveSettings();

  assert.deepEqual(requests, ["/api/settings"]);
  assert.deepEqual(notifications, []);
  assert.equal(app.settingsDirty, true);
  assert.equal(app.forms.settings.prepaidPackageReminderMessageTemplate, template);
  assert.equal(app.paginatedReminders[0].message, "Pesan lama");
  assert.match(app.formErrors.settings, /Pengaturan gagal disimpan\./);
});

test("pengaturan menyediakan template Hotspot dan IP Binding setelah pembayaran", () => {
  const html = fs.readFileSync(path.join(__dirname, "../public/index.html"), "utf8");
  const app = createDashboardApp();

  assert.match(html, /Akun WiFi setelah pembayaran \(Hotspot\)/);
  assert.match(html, /Akses WiFi otomatis \(IP Binding\)/);
  assert.match(html, /x-model="forms\.settings\.paymentHotspotAccountMessageTemplate"/);
  assert.match(html, /<code>{{hotspotStatus}}<\/code>/);
  assert.match(html, /<code>{{ipBindingStatus}}<\/code>/);
  assert.match(html, /<code>{{ipBindingTitle}}<\/code>/);
  assert.match(html, /x-model="forms\.settings\.paymentIpBindingAccessMessageTemplate"/);
  assert.match(html, /<code>{{hotspotAccountDetails}}<\/code>/);
  assert.equal(app.forms.settings.paymentHotspotAccountMessageTemplate, "");
  assert.equal(app.forms.settings.paymentIpBindingAccessMessageTemplate, "");
});

test("menu template memakai variabel pengiriman personal dan broadcast", () => {
  const html = fs.readFileSync(path.join(__dirname, "../public/index.html"), "utf8");
  const app = createDashboardApp();
  app.forms.settings.companyName = "Emmeril Hotspot";
  app.forms.settings.supportSignature = "CS Emmeril";

  const message = app.applyTemplateContent(
    "Halo {{name}} ({{phoneNumber}}) dari {{companyName}} / {{companyNameUpper}}. {{supportSignature}}",
    { name: "Aldi", phoneNumber: "6281234567890" },
    "2026-11-05T01:00:00.000Z"
  );

  assert.match(html, /pengiriman personal dan broadcast/);
  assert.match(html, /<code>{{phoneNumber}}<\/code>/);
  assert.match(html, /<code>{{companyName}}<\/code>/);
  assert.match(html, /<code>{{supportSignature}}<\/code>/);
  assert.equal(
    message,
    "Halo Aldi (6281234567890) dari Emmeril Hotspot / EMMERIL HOTSPOT. CS Emmeril"
  );
});

test("file template tidak memakai variabel lama yang tidak dapat dirender", () => {
  const templateDirectory = path.join(__dirname, "../templates");
  const contents = fs.readdirSync(templateDirectory)
    .filter((name) => name.endsWith(".txt"))
    .map((name) => fs.readFileSync(path.join(templateDirectory, name), "utf8"))
    .join("\n");

  assert.doesNotMatch(contents, /{{\s*(?:nama|bulan|tanggal)\s*}}/i);
});

test("aksi pelanggan prabayar selalu membeli paket satu bulan", () => {
  const app = createDashboardApp();
  const contact = { subscriptionType: "RECURRING", monthlyPaymentAmount: 75000, packageActive: false };
  assert.equal(app.canPayCurrentBilling(contact), false);
  assert.equal(app.getCurrentBillingActionLabel(contact), "Beli paket 1 bulan · Rp\u00a075.000");
  assert.equal(app.getActivePeriodPurchaseLabel({ ...contact, packageActive: true }), "Tambah paket 1 bulan");
});
test("form pelanggan menampilkan prabayar saja dan label siklus selalu prabayar", () => {
  const app = createDashboardApp();
  const html = fs.readFileSync(path.join(__dirname, "../public/index.html"), "utf8");
  assert.equal(app.getBillingCycleLabel({ billingCycle: "PREPAID" }), "Bulanan prabayar");
  assert.equal(app.getBillingCycleLabel({}), "Bulanan prabayar");
  assert.equal(app.getBillingCycleBadgeClass({ billingCycle: "PREPAID" }), "border-moss/15 bg-moss/10 text-moss");
  assert.equal(app.blankContactForm().billingCycle, "PREPAID");
  app.forms.contact = { name: "Pelanggan Baru", phoneNumber: "6281234567000", linkedApHost: "", billingCycle: "PREPAID" };
  assert.equal(app.getContactCreatePayload().billingCycle, "PREPAID");
  assert.doesNotMatch(html, /Pascabayar, bayar bulan sebelumnya/);
  assert.doesNotMatch(html, /x-model="forms\.contact\.billingCycle"/);
  assert.doesNotMatch(html, /x-model="forms\.contactEdit\.billingCycle"/);
});
test("form pelanggan mengirim metode pembayaran dan mengosongkan pilihan setelah disimpan", async () => {
  const app = createDashboardApp();
  Object.assign(app.forms.contact, { name: "Pelanggan Baru", phoneNumber: "6281234567000", paymentMethod: "cash" });
  app.api = async (url, options) => {
    assert.equal(url, "/api/contacts");
    assert.equal(options.method, "POST");
    const payload = JSON.parse(options.body);
    assert.equal(payload.paymentMethod, "cash");
    return payload;
  };
  app.notify = () => {};

  await app.createContact();

  assert.equal(app.forms.contact.paymentMethod, "");
});
test("tombol pembayaran prabayar menyebut paket dan harga", () => {
  const app = createDashboardApp();
  const html = fs.readFileSync(path.join(__dirname, "../public/index.html"), "utf8");
  const styles = fs.readFileSync(path.join(__dirname, "../public/styles.css"), "utf8");
  const contact = { subscriptionType: "RECURRING", monthlyPaymentAmount: 75000, packageActive: false };
  assert.equal(app.getCurrentBillingActionLabel(contact), "Beli paket 1 bulan · Rp\u00a075.000");
  assert.match(html, /getActivePeriodPurchaseLabel/);
  assert.match(styles, /\.billing-action-option \{[^}]*white-space: normal;/);
});
test("pengaturan memiliki tab masa tenggang isolir", () => {
  const app = createDashboardApp();
  const html = fs.readFileSync(path.join(__dirname, "../public/index.html"), "utf8");

  app.selectSettingsTab("isolation");
  assert.equal(app.activeSettingsTab, "isolation");
  assert.match(html, /id="settings-isolation-tab"/);
  assert.match(html, /x-model\.number="forms\.settings\.hotspotIsolationGraceDays"/);
  assert.match(html, /Lama masa tenggang \(hari\)/);
});

test("form notifikasi prabayar hanya menampilkan variabel masa aktif yang relevan", () => {
  const html = fs.readFileSync(path.join(__dirname, "../public/index.html"), "utf8");
  const panel = html.match(/<section id="settings-messages-panel"[\s\S]*?<\/section>/)?.[0];
  assert.ok(panel);
  assert.match(panel, /\{\{activeUntil\}\}/);
  assert.match(panel, /\{\{paymentAmount\}\}/);
  assert.match(panel, /\{\{hotspotAccountDetails\}\}/);
  assert.doesNotMatch(panel, /\{\{graceDays\}\}|\{\{isolationDate\}\}|\{\{renewalStatusInfo\}\}/);
});

test("filter jatuh tempo hanya menampilkan jadwal pelanggan bulanan", () => {
  const app = createDashboardApp();
  const html = fs.readFileSync(path.join(__dirname, "../public/index.html"), "utf8");

  assert.equal(app.getDueStatusLabel("NOT_SCHEDULED"), "Perlu Dijadwalkan");
  assert.equal(app.getDueDateLabel({ dueStatus: "NOT_SCHEDULED" }), "Jadwal belum tersedia");
  assert.match(html, /billingDueStatusOptions/);
  assert.doesNotMatch(html, /ONE_TIME|Sekali berlangganan|Tanpa jadwal bulanan/);
  assert.match(html, /x-text="getDueDateLabel\(contact\)"/);
});

test("monitor jaringan menggabungkan AP dengan pelanggan terkait", () => {
  const app = createDashboardApp();
  app.contacts = [
    { id: "one", name: "Satu", linkedApHost: "ap-a.local" },
    { id: "two", name: "Dua", linkedApHost: "" },
  ];
  app.apMonitors = [
    {
      id: "*1",
      host: "ap-a.local",
      status: "UP",
      availableInNetwatch: true,
      linkStatus: "LINKED",
      customerCount: 1,
      linkedContacts: [{ id: "one", name: "Satu", phoneNumber: "628111111111" }],
    },
    {
      id: "*2",
      host: "ap-b.local",
      status: "DOWN",
      availableInNetwatch: true,
      linkStatus: "UNLINKED",
      customerCount: 0,
      linkedContacts: [],
    },
    {
      id: "missing-reference",
      host: "ap-lama.local",
      status: "UP",
      availableInNetwatch: false,
      linkStatus: "UNLINKED",
      customerCount: 0,
      linkedContacts: [],
    },
  ];

  assert.deepEqual(JSON.parse(JSON.stringify(app.networkMonitorSummary)), {
    netwatch: 2,
    up: 1,
    down: 1,
    unlinkedMonitors: 1,
    linkedCustomers: 1,
    unlinkedCustomers: 1,
    missingReferences: 0,
  });
  assert.equal(app.getApCustomerSummary(app.apMonitors[0]), "Satu");
  app.filters.monitorAp.linkStatus = "LINKED";
  assert.deepEqual(app.filteredApMonitors.map(({ host }) => host), ["ap-a.local"]);

  app.selectMenu = (key) => { app.activeMenu = key; };
  app.showApCustomers(app.apMonitors[0]);
  assert.equal(app.activeMenu, "contacts");
  assert.equal(app.activeContactTab, "data");
  assert.equal(app.filters.contacts.search, "ap-a.local");
});

test("tampilan monitor jaringan menyediakan ringkasan dan filter sinkronisasi", () => {
  const html = fs.readFileSync(path.join(__dirname, "../public/index.html"), "utf8");

  assert.match(html, /Ringkasan status jaringan/);
  assert.match(html, /x-text="networkMonitorSummary\.up"/);
  assert.match(html, /x-text="networkMonitorSummary\.down"/);
  assert.match(html, />AP UP<\/span>/);
  assert.match(html, />AP DOWN<\/span>/);
  assert.match(html, /AP tanpa pelanggan/);
  assert.match(html, /x-model="filters\.monitorAp\.linkStatus"/);
  assert.match(html, /getApCustomerSummary\(ap\)/);
  assert.match(html, /Tabel status AP dan pelanggan terkait/);
  assert.match(html, /x-for="ap in selectableApMonitors"/);
});

test("ringkasan menempatkan status di kiri dan kondisi utama di kanan", () => {
  const app = createDashboardApp({
    window: { matchMedia: () => ({ matches: false }), scrollTo: () => {} },
  });
  const html = fs.readFileSync(path.join(__dirname, "../public/index.html"), "utf8");
  const styles = fs.readFileSync(path.join(__dirname, "../public/styles.css"), "utf8");
  const script = readDashboardSource();

  assert.ok(html.indexOf("status-panel") < html.indexOf("overview-summary-region"));
  assert.match(html, /Kondisi hari ini/);
  assert.match(html, /x-text="currentDateLabel"/);
  assert.match(html, /@click="selectMenu\(metric\.menu\)"/);
  assert.match(html, /:aria-label="'Buka ' \+ metric\.label"/);
  assert.doesNotMatch(html, /metric\.label\.includes\('bayar'\)/);
  assert.match(styles, /\.page-grid\.overview-workspace \{ grid-template-columns: minmax\(300px, 1fr\) minmax\(0, 2fr\);/);
  assert.match(styles, /\.overview-workspace > \.status-panel,[\s\S]*?\.overview-workspace > \.quick-panel \{[^}]*width: 100%;[^}]*height: 100%;/);
  assert.match(styles, /@media \(max-width: 767px\)[\s\S]*?\.page-grid\.overview-workspace \{ grid-template-columns: minmax\(0, 1fr\);/);
  assert.match(script, /label: "Layanan aktif"[^\n]*menu: "hotspot-accounts"/);
  assert.match(script, /label: "Pesan hari ini"[^\n]*data\.summary\.sentToday/);
  assert.match(script, /label: "AP bermasalah"[^\n]*menu: "monitor-ap"/);

  app.selectMenu("payment-amount");
  assert.equal(app.activeMenu, "contacts");
  assert.equal(app.activeContactTab, "billing");
  app.selectMenu("hotspot-accounts");
  assert.equal(app.activeMenu, "contacts");
  assert.equal(app.activeContactTab, "hotspot");
});

test("pembayaran tunggakan mengirim nominal custom admin", async () => {
  const app = createDashboardApp();
  const contact = {
    id: "contact-partial-payment",
    debtAmount: 200_000,
    paymentStatus: "UNPAID",
    currentPaymentStatus: "UNPAID",
  };
  let request = null;
  let notification = "";
  let modalClosed = false;
  app.contacts = [contact];
  app.arrearsPaymentAmounts = { [contact.id]: 100_000 };
  app.withProcessing = async (_message, action) => action();
  app.api = async (url, options) => {
    request = { url, payload: JSON.parse(options.body) };
    return {
      paymentAmount: 100_000,
      remainingDebtAmount: 100_000,
      notificationSent: false,
    };
  };
  app.notify = (message) => { notification = message; };
  app.loadContacts = async () => {};
  app.loadReminders = async () => {};
  app.loadStatus = async () => {};
  app.closeBillingActionModal = () => { modalClosed = true; };

  await app.payArrears(contact);

  assert.equal(request.url, "/api/contacts/contact-partial-payment/payment");
  assert.deepEqual(request.payload, {
    status: "UNPAID",
    paymentType: "ARREARS-ONLY",
    paymentAmount: 100_000,
  });
  assert.match(notification, /Pembayaran Rp\s?100\.000 dicatat/);
  assert.match(notification, /Sisa tunggakan Rp\s?100\.000/);
  assert.equal(modalClosed, true);
  assert.equal(app.arrearsPaymentAmounts[contact.id], undefined);
});

test("laporan pendapatan menghitung pembayaran lunas dan sebagian tanpa bulan jeda", () => {
  const app = createDashboardApp();
  app.revenueDateFrom = "2026-10-10";
  app.revenueDateTo = "2026-10-12";
  app.contacts = [
    {
      id: "revenue-paid",
      name: "Pelanggan Lunas",
      phoneNumber: "628111111111",
      monthlyPaymentAmount: 100000,
      paymentMonths: {
        "2026-10": { status: "PAID", paidDate: "2026-10-10T03:00:00.000Z", paymentType: "CURRENT-ONLY", paymentMethod: "cash" },
      },
    },
    {
      id: "revenue-partial",
      name: "Pelanggan Sebagian",
      phoneNumber: "628222222222",
      monthlyPaymentAmount: 100000,
      paymentMonths: {
        "2026-10": { status: "UNPAID", paidAmount: 40000, lastPaymentDate: "2026-10-11T03:00:00.000Z", paymentType: "ARREARS-ONLY", paymentMethod: "bank_transfer" },
      },
    },
    {
      id: "revenue-recorded-amount",
      name: "Pelanggan Tarif Berubah",
      phoneNumber: "628333333333",
      monthlyPaymentAmount: 150000,
      paymentMonths: {
        "2026-10": { status: "PAID", paidAmount: 120000, paidDate: "2026-10-12T03:00:00.000Z", paymentType: "CURRENT-ONLY" },
      },
    },
    {
      id: "revenue-paused",
      name: "Periode Jeda",
      phoneNumber: "628444444444",
      monthlyPaymentAmount: 100000,
      paymentMonths: {
        "2026-10": { status: "PAID", paidAmount: 100000, billingPaused: true },
      },
    },
    {
      id: "revenue-outside-range",
      name: "Pelanggan Di Luar Rentang",
      phoneNumber: "628555555556",
      monthlyPaymentAmount: 90000,
      paymentMonths: {
        "2026-09": { status: "PAID", paidAmount: 90000, paidDate: "2026-10-09T03:00:00.000Z" },
      },
    },
  ];

  assert.equal(app.revenueEntries.length, 3);
  assert.equal(app.revenueTotal, 260000);
  assert.deepEqual({ ...app.revenuePaymentTotals }, { cash: 100000, bank_transfer: 40000, midtrans: 0, unknown: 120000 });
  assert.equal(app.revenuePaidCount, 2);
  assert.equal(app.revenuePartialTotal, 40000);
  assert.equal(app.revenueAverage, 86667);
  assert.equal(app.revenueEntries.find((entry) => entry.contactId === "revenue-recorded-amount").amount, 120000);

  app.filters.revenue.paymentMethod = "bank_transfer";
  assert.equal(app.filteredRevenueEntries.length, 1);
  assert.equal(app.filteredRevenueEntries[0].name, "Pelanggan Sebagian");
});

test("laporan pendapatan memasukkan pembelian masa aktif pada bulan transaksi", () => {
  const app = createDashboardApp();
  app.revenueDateFrom = "2026-10-28";
  app.revenueDateTo = "2026-10-28";
  app.contacts = [{
    id: "revenue-active-period",
    name: "Pelanggan Masa Aktif",
    phoneNumber: "628555555555",
    paymentMonths: {},
    activePeriodPurchases: [{
      id: "ACT-REPORT-1",
      amount: 100000,
      purchasedAt: "2026-10-28T03:00:00.000Z",
      activeUntil: "2026-11-28T03:00:00.000Z",
    }],
  }];

  assert.equal(app.revenueEntries.length, 1);
  assert.equal(app.revenueEntries[0].id, "active-period-revenue-active-period-ACT-REPORT-1");
  assert.equal(app.revenueEntries[0].paymentType, "ACTIVE-PERIOD");
  assert.equal(app.revenueEntries[0].amount, 100000);
  assert.equal(app.revenueEntries[0].activeUntil, "2026-11-28T03:00:00.000Z");
  assert.equal(app.revenueTotal, 100000);
});

test("laporan pendapatan menghitung satu kali salinan bulanan dari pembelian masa aktif", () => {
  const app = createDashboardApp();
  app.revenueDateFrom = "2026-10-01";
  app.revenueDateTo = "2026-12-01";
  const purchasedAt = "2026-12-01T07:21:41.567Z";
  app.contacts = [{
    id: "prepaid-revenue",
    name: "Pelanggan Prabayar",
    monthlyPaymentAmount: 150000,
    paymentMonths: {
      "2026-10": { status: "PAID", paymentType: "ACTIVE-PERIOD", paidDate: "2026-10-01T07:00:00.000Z", paidAmount: 25000 },
      "2026-11": { status: "PAID", paymentType: "CURRENT-ONLY", paidDate: purchasedAt, paidAmount: 50000 },
      "2026-12": { status: "PAID", paymentType: "ACTIVE-PERIOD", paidDate: "2026-12-01T14:21:41.567+07:00", paidAmount: 150000 },
    },
    activePeriodPurchases: [
      { id: "first", purchasedAt, amount: 120000, activeUntil: "2027-01-04T03:24:32.854Z" },
      { id: "second", purchasedAt: "2026-12-01T08:00:00.000Z", amount: 100000 },
    ],
  }];

  assert.deepEqual(Array.from(app.revenueEntries, (entry) => entry.id).sort(), [
    "active-period-prepaid-revenue-first",
    "active-period-prepaid-revenue-second",
    "billing-prepaid-revenue-2026-10",
    "billing-prepaid-revenue-2026-11",
  ]);
  assert.equal(app.revenueTotal, 295000);
  assert.equal(app.revenuePaidCount, 4);
});

test("ekspor laporan pendapatan membuat CSV aman dari formula spreadsheet", async () => {
  let downloaded = false;
  let removed = false;
  let revokedUrl = "";
  let createdBlob = null;
  const link = {
    href: "",
    download: "",
    click() { downloaded = true; },
    remove() { removed = true; },
  };
  const app = createDashboardApp({
    Blob,
    URL: {
      createObjectURL(blob) {
        createdBlob = blob;
        return "blob:revenue-report";
      },
      revokeObjectURL(url) { revokedUrl = url; },
    },
    document: {
      createElement: () => link,
      body: { appendChild: () => {} },
    },
  });
  app.revenueDateFrom = "2026-10-01";
  app.revenueDateTo = "2026-10-31";
  app.contacts = [{
    id: "revenue-export",
    name: "=Pelanggan Formula",
    phoneNumber: "628555555555",
    monthlyPaymentAmount: 100000,
    paymentMonths: {
      "2026-10": { status: "PAID", paidAmount: 100000, paidDate: "2026-10-13T03:00:00.000Z", paymentType: "CURRENT-ONLY" },
    },
  }];
  app.notify = () => {};

  app.exportRevenueReport();

  const csv = await createdBlob.text();
  assert.equal(downloaded, true);
  assert.equal(removed, true);
  assert.equal(revokedUrl, "blob:revenue-report");
  assert.equal(link.download, "laporan-pendapatan-2026-10-01-sampai-2026-10-31.csv");
  assert.match(csv, /"'=Pelanggan Formula"/);
  assert.match(csv, /"100000"/);
  assert.match(csv, /"Metode Pembayaran"/);
  assert.match(csv, /"Belum tercatat"/);
});

test("laporan pendapatan voucher dimuat dan difilter terpisah dari pelanggan", async () => {
  const app = createDashboardApp();
  app.revenueDateFrom = "2026-11-01";
  app.revenueDateTo = "2026-11-30";
  app.api = async (url, options) => {
    assert.equal(url, "/api/mikrotik/voucher-revenue?from=2026-11-01&to=2026-11-30");
    assert.equal(options.timeoutMs, 45_000);
    assert.match(options.timeoutMessage, /MikroTik belum merespons laporan voucher/);
    return {
      dateFrom: "2026-11-01",
      dateTo: "2026-11-30",
      summary: { revenue: 50000, costPrice: 30000, commission: 20000, quantity: 2, profiles: 2 },
      profileSummary: [
        { profile: "VCR-1D", quantity: 1, revenue: 40000 },
        { profile: "VCR-4H", quantity: 1, revenue: 10000 },
      ],
      entries: [
        { id: "*1", username: "voucher-satu", profile: "VCR-1D", amount: 40000, costPrice: 25000, commission: 15000, usedAt: "2026-11-03T01:00:00.000Z", validity: "1d", address: "10.0.0.2", macAddress: "AA:BB" },
        { id: "*2", username: "voucher-dua", profile: "VCR-4H", amount: 10000, costPrice: 5000, commission: 5000, usedAt: "2026-11-02T02:00:00.000Z", validity: "4h", address: "10.0.0.3", macAddress: "CC:DD" },
      ],
    };
  };
  app.notify = () => {};

  await app.loadVoucherRevenue({ silent: true });

  assert.deepEqual({ ...app.voucherRevenue.summary }, { revenue: 50000, costPrice: 30000, commission: 20000, quantity: 2, profiles: 2 });
  assert.deepEqual(Array.from(app.voucherRevenueProfiles), ["VCR-1D", "VCR-4H"]);
  app.filters.voucherRevenue.profile = "VCR-4H";
  assert.equal(app.filteredVoucherRevenueEntries.length, 1);
  assert.equal(app.filteredVoucherRevenueEntries[0].username, "voucher-dua");
  app.filters.voucherRevenue.profile = "ALL";
  app.filters.voucherRevenue.search = "voucher-satu";
  assert.equal(app.filteredVoucherRevenueEntries[0].username, "voucher-satu");
});

test("laporan voucher keluar dari status memuat ketika MikroTik melewati batas waktu", async () => {
  const app = createDashboardApp({ AbortController, setTimeout, clearTimeout });
  app.revenueDateFrom = "2026-11-01";
  app.revenueDateTo = "2026-11-30";
  app.api = async (_url, options) => {
    throw new Error(options.timeoutMessage);
  };

  await app.loadVoucherRevenue({ silent: true });

  assert.equal(app.loading.voucherRevenue, false);
  assert.match(app.voucherRevenueError, /Periksa koneksi lalu tekan Muat ulang/);
});

test("pagination laporan voucher berpindah halaman sesuai jumlah data", () => {
  const app = createDashboardApp();
  app.voucherRevenue.entries = Array.from({ length: 25 }, (_value, index) => ({
    id: `voucher-${index + 1}`,
    username: `voucher-${index + 1}`,
    profile: "VCR-1D",
  }));

  app.setPage("voucherRevenue", 2);

  assert.equal(app.filters.voucherRevenue.page, 2);
  assert.deepEqual(Array.from(app.paginatedVoucherRevenueEntries, (entry) => entry.id), [
    "voucher-11",
    "voucher-12",
    "voucher-13",
    "voucher-14",
    "voucher-15",
    "voucher-16",
    "voucher-17",
    "voucher-18",
    "voucher-19",
    "voucher-20",
  ]);
  app.setPage("voucherRevenue", 3);
  assert.equal(app.paginationLabel("voucherRevenue", 25), "Menampilkan 21-25 dari 25 data");
});

test("ekspor laporan voucher membuat berkas CSV tersendiri", async () => {
  let createdBlob = null;
  const link = { href: "", download: "", click() {}, remove() {} };
  const app = createDashboardApp({
    Blob,
    URL: {
      createObjectURL(blob) { createdBlob = blob; return "blob:voucher-revenue"; },
      revokeObjectURL() {},
    },
    document: { createElement: () => link, body: { appendChild() {} } },
  });
  app.revenueDateFrom = "2026-11-01";
  app.revenueDateTo = "2026-11-30";
  app.voucherRevenue.entries = [{
    id: "*1",
    username: "=voucher-formula",
    profile: "VCR-1D",
    amount: 40000,
    costPrice: 25000,
    commission: 15000,
    period: "2026-11",
    usedAt: "2026-11-03T01:00:00.000Z",
    validity: "1d",
    address: "10.0.0.2",
    macAddress: "AA:BB",
  }];
  app.notify = () => {};

  app.exportVoucherRevenueReport();

  const csv = await createdBlob.text();
  assert.equal(link.download, "laporan-pendapatan-voucher-2026-11-01-sampai-2026-11-30.csv");
  assert.match(csv, /"'=voucher-formula"/);
  assert.match(csv, /"40000"/);
  assert.match(csv, /"HPP"/);
  assert.match(csv, /"25000"/);
  assert.match(csv, /"Keuntungan"/);
});

test("sidebar dan panel laporan pendapatan tersedia dengan filter serta ekspor", () => {
  const html = fs.readFileSync(path.join(__dirname, "../public/index.html"), "utf8");
  const script = readDashboardSource();

  assert.match(script, /key: "revenue"[^\n]*label: "Laporan Pendapatan"/);
  assert.match(html, /activeMenu === 'revenue'/);
  assert.match(html, /Laporan pendapatan/);
  assert.match(html, /Pendapatan pelanggan/);
  assert.match(html, /Pendapatan voucher/);
  assert.match(html, /Total pendapatan pelanggan/);
  assert.match(html, /Total harga jual/);
  assert.match(html, /<span class="metric-label">Keuntungan<\/span>/);
  assert.match(html, /Pembayaran tercatat/);
  assert.match(html, /Pembayaran lunas/);
  assert.doesNotMatch(html, /<span class="metric-label">Pembayaran sebagian<\/span>/);
  assert.doesNotMatch(html, /<span class="metric-label">Rata-rata pembayaran<\/span>/);
  assert.equal((html.match(/x-model="revenueDateFrom"/g) || []).length, 2);
  assert.equal((html.match(/x-model="revenueDateTo"/g) || []).length, 2);
  assert.doesNotMatch(html, /x-model="revenuePeriod"/);
  assert.doesNotMatch(html, /x-model="filters\.revenue\.status"/);
  const methodFilter = html.match(/<select x-model="filters\.revenue\.paymentMethod"[\s\S]*?<\/select>/)?.[0] || "";
  assert.deepEqual([...methodFilter.matchAll(/<option value="([^"]+)">/g)].map((option) => option[1]), [
    "ALL", "cash", "bank_transfer", "midtrans",
  ]);
  assert.match(html, /exportRevenueReport\(\)/);
  assert.match(html, /exportVoucherRevenueReport\(\)/);
  assert.match(html, /Belum ada pendapatan pelanggan pada rentang tanggal ini/);
  assert.match(html, /Belum ada pemakaian voucher yang tercatat pada rentang tanggal ini/);
  assert.match(html, /x-show\.important="loading\.voucherRevenue && !voucherRevenue\.entries\.length"/);
  assert.match(html, /x-show\.important="!loading\.voucherRevenue && !voucherRevenueError && !filteredVoucherRevenueEntries\.length"/);
  assert.doesNotMatch(html, /voucher-revenue-volume/);
  const voucherRevenueTable = html.match(/<table class="[^"]*voucher-revenue-table[^"]*">[\s\S]*?<\/table>/)?.[0] || "";
  assert.doesNotMatch(voucherRevenueTable, />Perangkat</);
});

test("rentang tanggal laporan divalidasi sebelum laporan voucher dimuat", async () => {
  const app = createDashboardApp();
  let apiCalls = 0;
  app.activeRevenueTab = "vouchers";
  app.revenueDateFrom = "2026-11-30";
  app.revenueDateTo = "2026-11-01";
  app.api = async () => { apiCalls += 1; };

  app.handleRevenueDateRangeChange();
  await Promise.resolve();

  assert.equal(app.revenueRangeError, "Tanggal mulai tidak boleh melewati tanggal akhir.");
  assert.equal(apiCalls, 0);

  app.revenueDateTo = "2026-11-30";
  app.api = async () => {
    apiCalls += 1;
    return { dateFrom: "2026-11-30", dateTo: "2026-11-30", summary: {}, entries: [] };
  };
  app.handleRevenueDateRangeChange();
  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(app.revenueRangeError, "");
  assert.equal(apiCalls, 1);
});

test("Kelola tetap terbuka untuk pengaturan nominal saat pembelian paket belum tersedia", () => {
  const app = createDashboardApp();
  const contact = {
    id: "paket", subscriptionType: "RECURRING", mikrotikUsername: "paket",
    mikrotikProfile: "50M", monthlyPaymentAmount: 75000,
    hotspotProvisioningStatus: "ACTIVE",
  };
  assert.equal(app.hasBillingActions(contact), true);
  assert.equal(app.hasBillingPaymentActions(contact), true);
  assert.equal(app.hasBillingActions({ ...contact, mikrotikProfile: "" }), true);
  assert.equal(app.hasBillingPaymentActions({ ...contact, mikrotikProfile: "" }), false);
  assert.equal(app.hasBillingActions({ ...contact, monthlyPaymentAmount: 0 }), true);
  assert.equal(app.hasBillingPaymentActions({ ...contact, monthlyPaymentAmount: 0 }), false);
  assert.equal(app.hasBillingActions({ id: "baru", monthlyPaymentAmount: 0 }), true);
  assert.equal(app.hasBillingActions(null), false);
});
test("label dan warna paket konsisten di Hotspot serta Tagihan tanpa menganggap tenggang sudah lunas", () => {
  const app = createDashboardApp();
  const now = Date.now();
  const base = {
    subscriptionType: "RECURRING",
    hotspotReactivationEnabled: true,
    currentPaymentStatus: "UNPAID",
    paymentType: "ARREARS-ONLY",
  };
  const cases = [
    [{ ...base, hotspotReactivationAt: new Date(now + 60000).toISOString() }, "Paket aktif", "bg-moss/10 text-moss"],
    [{ ...base, hotspotReactivationAt: new Date(now - 60000).toISOString(), hotspotGraceEndsAt: new Date(now + 60000).toISOString() }, "Masa tenggang", "bg-amber-100 text-amber-800"],
    [{ ...base, hotspotReactivationAt: new Date(now - 60000).toISOString(), hotspotGraceEndsAt: new Date(now - 1000).toISOString() }, "Paket tidak aktif", "bg-red-50 text-red-800"],
    [{ ...base, hotspotReactivationAt: null }, "Belum ada paket", "bg-slate-200/70 text-slate-700"],
  ];

  for (const [contact, label, statusClass] of cases) {
    assert.equal(app.getReactivationLabel(contact), label);
    assert.equal(app.getCurrentPaymentLabel(contact), label);
    assert.equal(app.getReactivationClass(contact), statusClass);
    assert.equal(app.getCurrentPaymentClass(contact), statusClass);
    assert.equal(contact.currentPaymentStatus, "UNPAID");
  }

  const expiredPurchase = {
    ...base,
    hotspotReactivationAt: null,
    hotspotReactivationEnabled: false,
    activePeriodPurchases: [{ status: "PAID", activeUntil: new Date(now - 3600000).toISOString() }],
  };
  assert.equal(app.getCurrentPaymentLabel(expiredPurchase), "Paket tidak aktif");
  assert.equal(app.getReactivationLabel(expiredPurchase), "Paket tidak aktif");

  const html = fs.readFileSync(path.join(__dirname, "../public/index.html"), "utf8");
  const ui = fs.readFileSync(path.join(__dirname, "../public/dashboard/ui.js"), "utf8");
  assert.match(html, /data-label="Status Paket"/);
  assert.match(html, /getCurrentPaymentClass\(contact\)/);
  const packageStatusCell = html.split('data-label="Status Paket"')[1].split('data-label="Pembayaran Terakhir"')[0];
  assert.match(packageStatusCell, /x-text="getCurrentPaymentLabel\(contact\)"/);
  assert.doesNotMatch(packageStatusCell, /<small|Perlu perpanjangan|getPrepaidRenewalHint/);
  assert.doesNotMatch(html, /Perlu perpanjangan/);
  assert.match(ui, /\["hotspot", "billing"\]\.includes\(this.activeContactTab\)/);
});
test("modal aksi tagihan memindahkan fokus lalu mengembalikannya saat ditutup", () => {
  let bodyLocked = false;
  let closeFocused = false;
  let triggerFocused = false;
  const trigger = { id: "billing-action-trigger-contact-billing-modal", focus() { triggerFocused = true; } };
  const document = {
    activeElement: trigger,
    body: {
      classList: {
        add() { bodyLocked = true; },
        remove() { bodyLocked = false; },
      },
    },
    getElementById(id) {
      if (id === "billing-action-close") return { focus() { closeFocused = true; } };
      if (id === trigger.id) return trigger;
      return null;
    },
  };
  const app = createDashboardApp({ document });
  app.$nextTick = (callback) => callback();
  const contact = {
    id: "contact-billing-modal",
    subscriptionType: "RECURRING",
    mikrotikUsername: "modal",
    mikrotikProfile: "50M",
    monthlyPaymentAmount: 75000,
    hotspotProvisioningStatus: "ACTIVE",
    packageActive: false,
  };

  app.openBillingActionModal(contact, trigger);
  assert.equal(app.billingActionModal.open, true);
  assert.equal(app.billingActionModal.contact.id, contact.id);
  assert.equal(bodyLocked, true);
  assert.equal(closeFocused, true);

  app.closeBillingActionModal();
  assert.equal(app.billingActionModal.open, false);
  assert.equal(bodyLocked, false);
  assert.equal(triggerFocused, true);
});

test("menu template memakai modal bersama untuk tambah dan edit", () => {
  const html = fs.readFileSync(path.join(__dirname, "../public/index.html"), "utf8");

  assert.match(html, /id="template-add-button"[^>]*@click="openTemplateCreateModal\(\$event\.currentTarget\)"/);
  assert.match(html, /@click="openTemplateEditModal\(template, \$event\.currentTarget\)"/);
  assert.match(html, /id="template-dialog"[\s\S]*?role="dialog"[\s\S]*?aria-modal="true"/);
  assert.match(html, /@keydown\.escape\.window="closeTemplateModal\(\)"/);
  assert.match(html, /@keydown\.tab="trapModalFocus\(\$event, 'template-dialog'\)"/);
  assert.match(html, /@submit\.prevent="saveTemplate\(\)"/);
  assert.match(html, /templateModal\.mode === 'edit' \? 'Simpan perubahan' : 'Simpan template'/);
  assert.doesNotMatch(html, /@submit\.prevent="createTemplate\(\)"/);
});

test("modal template mengisi data edit, memindahkan fokus, dan mengembalikan fokus", () => {
  let bodyLocked = false;
  let contentFocused = false;
  let triggerFocused = false;
  const trigger = { id: "template-edit-0", focus() { triggerFocused = true; } };
  const document = {
    body: {
      classList: {
        add() { bodyLocked = true; },
        remove() { bodyLocked = false; },
      },
    },
    getElementById(id) {
      if (id === "template-content-input") return { focus() { contentFocused = true; } };
      if (id === trigger.id) return trigger;
      return null;
    },
  };
  const app = createDashboardApp({ document });
  app.$nextTick = (callback) => callback();

  app.openTemplateEditModal({ name: "Tagihan.txt", content: "Halo {{name}}" }, trigger);
  assert.equal(app.templateModal.open, true);
  assert.equal(app.templateModal.mode, "edit");
  assert.equal(app.forms.template.name, "Tagihan.txt");
  assert.equal(app.forms.template.content, "Halo {{name}}");
  assert.equal(contentFocused, true);
  assert.equal(bodyLocked, true);

  app.closeTemplateModal();
  assert.equal(app.templateModal.open, false);
  assert.equal(bodyLocked, false);
  assert.equal(triggerFocused, true);
});

test("simpan template memilih endpoint tambah dan edit yang sesuai", async () => {
  const app = createDashboardApp();
  const requests = [];
  const notifications = [];
  let closed = 0;
  let reminderLoads = 0;
  app.withProcessing = async (_message, action) => action();
  app.api = async (url, options) => {
    requests.push({ url, method: options.method, body: JSON.parse(options.body) });
    return options.method === "PUT" ? { remindersUpdated: 2 } : {};
  };
  app.loadTemplates = async () => true;
  app.loadReminders = async () => { reminderLoads += 1; };
  app.notify = (message) => notifications.push(message);
  app.closeTemplateModal = () => { closed += 1; };

  app.templateModal = { open: true, loading: false, mode: "create", originalName: "", returnFocusId: "" };
  app.forms.template = { name: " Info pelanggan ", content: " Halo {{name}} " };
  await app.saveTemplate();

  app.templateModal = { open: true, loading: false, mode: "edit", originalName: "Info pelanggan.txt", returnFocusId: "" };
  app.forms.template = { name: "Info pelanggan.txt", content: " Pesan diperbarui " };
  await app.saveTemplate();

  assert.deepEqual(requests, [
    {
      url: "/api/templates",
      method: "POST",
      body: { name: "Info pelanggan", content: " Halo {{name}} " },
    },
    {
      url: "/api/templates/Info%20pelanggan.txt",
      method: "PUT",
      body: { content: " Pesan diperbarui " },
    },
  ]);
  assert.deepEqual(notifications, ["Template ditambahkan.", "Template diperbarui. 2 jadwal reminder disinkronkan."]);
  assert.equal(reminderLoads, 1);
  assert.equal(closed, 2);
});

test("simpan template menolak nama atau isi yang kosong", async () => {
  const app = createDashboardApp();
  let apiCalled = false;
  app.api = async () => { apiCalled = true; };
  app.setFormError = (key, message) => { app.formErrors[key] = message; };

  app.forms.template = { name: "", content: "Pesan" };
  await app.saveTemplate();
  assert.equal(app.formErrors.template, "Nama file template wajib diisi.");

  app.forms.template = { name: "Tagihan", content: "   " };
  await app.saveTemplate();
  assert.equal(app.formErrors.template, "Isi template wajib diisi.");
  assert.equal(apiCalled, false);
});

test("tombol aksi data, tagihan, dan hotspot memakai bentuk bersama", () => {
  const html = fs.readFileSync(path.join(__dirname, "../public/index.html"), "utf8");
  const styles = fs.readFileSync(path.join(__dirname, "../public/styles.css"), "utf8");

  assert.match(html, /customer-data-actions customer-row-actions/);
  assert.match(html, /customer-billing-actions customer-row-actions/);
  assert.match(html, /customer-hotspot-action-grid[^\"]*customer-row-actions/);
  assert.match(html, /customer-hotspot-account-actions[^\"]*customer-row-actions/);
  assert.match(html, /customer-hotspot-service-actions[^\"]*customer-row-actions/);
  assert.match(html, /data-label="Langganan"/);
  assert.match(html, /data-label="Langganan"[^>]*>\s*<span[^>]*:class="getBillingCycleBadgeClass\(contact\)"[^>]*x-text="getBillingCycleLabel\(contact\)"/);
  assert.doesNotMatch(html, /getSubscriptionTypeLabel/);
  assert.match(html, /data-label="Nomor HP"/);
  assert.match(html, /data-label="Status Jatuh Tempo"/);
  assert.match(html, /data-label="Sumber Nominal"/);
  assert.match(html, /data-label="Status Paket"/);
  assert.match(html, /data-label="Pembayaran Terakhir"/);
  assert.doesNotMatch(html, /data-label="Tunggakan"/);
  assert.match(html, /data-label="Akun Hotspot"/);
  assert.match(html, /data-label="Akun IP Binding"/);
  assert.match(html, /data-label="User Hotspot"/);
  assert.match(html, /data-label="Profile"/);
  assert.match(html, /data-label="IP Binding"/);
  assert.match(html, /data-label="Status Jadwal"/);
  assert.match(html, /data-label="Jadwal Layanan"/);
  assert.match(html, /data-label="IP Access Point"/);
  assert.match(html, /data-label="Status AP"/);
  assert.match(html, /data-label="Aksi Akun"/);
  assert.match(html, /data-label="Aksi Layanan"/);
  assert.match(html, /<td colspan="10"[^>]*Tidak ada tagihan yang cocok/);
  assert.match(html, /<td colspan="14"[^>]*Tidak ada akun hotspot yang cocok/);
  assert.match(html, /getSortLabel\('contactHotspot', 'name', 'Pelanggan'\)[\s\S]*getSortLabel\('contactHotspot', 'phone', 'Nomor HP'\)[\s\S]*getSortLabel\('contactHotspot', 'username', 'User Hotspot'\)/);
  assert.match(styles, /\.panel-shell \.customer-row-actions button \{[^}]*min-height: 36px !important;[^}]*border-radius: 9px !important;[^}]*font-size: 10px !important;/);
  assert.match(styles, /\.panel-shell \.customer-row-actions button \{[^}]*min-height: 44px !important;[^}]*font-size: 11px !important;/);
  assert.match(styles, /\.customer-due-status \{[^}]*white-space: nowrap;/);
  assert.match(styles, /\.customer-billing-table th:nth-child\(3\) \{ width: 10%; \}/);
  assert.match(styles, /\.customer-hotspot-status, \.customer-schedule-status \{[^}]*white-space: nowrap;/);
  assert.match(styles, /\.customer-hotspot-table \{ min-width: 2160px; \}/);
  assert.match(styles, /\.customer-hotspot-table th:nth-child\(6\) \{ width: 6%; \}/);
  assert.match(styles, /\.customer-hotspot-table th:nth-child\(7\) \{ width: 6%; \}/);
  assert.match(styles, /\.customer-hotspot-account-actions button \{[^}]*gap: 7px;[^}]*padding-inline: 12px !important;/);
  assert.match(styles, /\.customer-hotspot-table th:nth-child\(12\) \{ width: 5%; \}/);
  const columnWidths = [...styles.matchAll(/\.customer-hotspot-table th:nth-child\((\d+)\) \{ width: (\d+)%; \}/g)]
    .map((match) => ({ column: Number(match[1]), width: Number(match[2]) }));
  assert.equal(columnWidths.length, 14, "seluruh kolom hotspot harus memiliki lebar");
  assert.deepEqual(columnWidths.map(({ column }) => column), Array.from({ length: 14 }, (_, index) => index + 1));
  assert.equal(columnWidths.reduce((sum, { width }) => sum + width, 0), 100, "lebar kolom tidak boleh melebihi tabel");
  assert.ok(columnWidths[12].width >= 10, "kolom Aksi Akun harus cukup lebar untuk tombol");
  assert.ok(columnWidths[13].width >= 10, "kolom Aksi Layanan harus cukup lebar untuk Mode akses");
});

test("nominal pada tabel hanya teks rupiah, pengeditan melalui tab modal Kelola", () => {
  const html = fs.readFileSync(path.join(__dirname, "../public/index.html"), "utf8");
  const styles = fs.readFileSync(path.join(__dirname, "../public/styles.css"), "utf8");
  const nominalColumn = html.split('data-label="Nominal Bulanan"')[1].split('data-label="Sumber Nominal"')[0];
  assert.match(nominalColumn, /class="customer-monthly-amount tabular-nums" x-text="formatRupiah\(contact\.monthlyPaymentAmount\)"/);
  assert.doesNotMatch(nominalColumn, /<input|customer-amount-actions|saveContactPaymentAmount/);
  assert.match(html, /role="tablist" aria-label="Kelola tagihan pelanggan"/);
  assert.match(html, /id="billing-action-tab-actions"[^>]*role="tab"[^>]*aria-controls="billing-action-panel-actions"/);
  assert.match(html, /id="billing-action-tab-amount"[^>]*role="tab"[^>]*aria-controls="billing-action-panel-amount"/);
  assert.match(html, /id="billing-action-panel-amount"[^>]*role="tabpanel"[^>]*@submit\.prevent="saveBillingActionAmount\(\)"/);
  assert.match(html, /x-model="billingActionModal\.amountDraft"/);
  assert.match(html, /@click="resetBillingActionAmount\(\)"/);
  assert.match(html, /x-text="getPaymentAmountSourceLabel\(billingActionModal\.contact\)"/);
  assert.match(styles, /\.customer-monthly-amount \{[^}]*font-weight: 700;/);
  assert.match(styles, /\.customer-billing-table th:nth-child\(6\) \{ width: 12%; \}/);
  assert.match(styles, /\.billing-action-tabs \{[^}]*grid-template-columns: repeat\(2, minmax\(0, 1fr\)\)/);
  assert.match(styles, /@media \(max-width: 767px\) \{[\s\S]*?\.billing-amount-buttons \{ display: grid; grid-template-columns: minmax\(0, 1fr\); \}/);
  assert.match(html, /\/public\/styles\.css\?v=__DASHBOARD_STYLES_VERSION__/);
});

test("pembayaran terakhir memakai transaksi valid, bukan tanggal perkiraan", () => {
  const app = createDashboardApp();
  const paid = {
    id: "paid", name: "Pelanggan Dibayar", phoneNumber: "628111111112",
    billingCycle: "PREPAID", monthlyPaymentAmount: 75000, dueStatus: "NOT_SCHEDULED",
    activePeriodPurchases: [
      { id: "oct", status: "PAID", purchasedAt: "2026-10-25T03:00:00.000Z" },
      { id: "nov", status: "PAID", purchasedAt: "2026-11-06T03:00:00.000Z" },
      { id: "refunded", status: "REFUNDED", purchasedAt: "2026-12-06T03:00:00.000Z" },
      { id: "invalid", status: "PAID", purchasedAt: "not-a-date" },
    ],
    paymentMonths: {
      "2026-09": { status: "PAID", paidDate: "2026-09-05T03:00:00.000Z" },
      "2026-12": { status: "UNPAID", paidDate: "2026-12-31T03:00:00.000Z" },
    },
    paymentStatus: "PAID", paymentDate: "2026-10-01T03:00:00.000Z",
  };
  const unpaid = {
    id: "unpaid", name: "Pelanggan Baru", phoneNumber: "628111111113",
    billingCycle: "PREPAID", monthlyPaymentAmount: 100000, dueStatus: "NOT_SCHEDULED",
    activePeriodPurchases: [], paymentMonths: {}, paymentStatus: "UNPAID",
  };
  assert.equal(app.getContactLastPaymentAt(paid), "2026-11-06T03:00:00.000Z");
  assert.equal(app.getContactLastPaymentAt(unpaid), null);
  assert.equal(app.getContactLastPaymentLabel(unpaid), "Belum ada pembayaran");
  assert.match(app.getContactLastPaymentLabel(paid), /2026/);
  assert.equal(app.getContactLastPaymentAt({
    paymentMonths: { "2026-08": { status: "PAID", paidDate: "2026-08-01T03:00:00.000Z" } },
  }), "2026-08-01T03:00:00.000Z");

  app.contacts = [paid, unpaid];
  assert.equal(app.mobileSortFields.contactBilling.some(([key, label]) => key === "lastPayment" && label === "Pembayaran terakhir"), true);
  assert.equal(app.billingStatusFilterOptions.some(({ value }) => String(value).startsWith("DEBT|")), false);
  app.filters.contactBilling.search = "Belum ada pembayaran";
  assert.deepEqual(Array.from(app.filteredBillingContacts, (contact) => contact.id), ["unpaid"]);
  app.filters.contactBilling.search = "";
  app.sorts.contactBilling = { key: "lastPayment", direction: "desc" };
  assert.deepEqual(Array.from(app.filteredBillingContacts, (contact) => contact.id), ["paid", "unpaid"]);
});

test("filter tagihan dan hotspot dapat direset tanpa mengubah jumlah baris", () => {
  const app = createDashboardApp();
  const html = fs.readFileSync(path.join(__dirname, "../public/index.html"), "utf8");
  const billingPanel = html.slice(html.indexOf('id="customer-billing-panel"'), html.indexOf('id="customer-hotspot-panel"'));
  const hotspotPanel = html.slice(html.indexOf('id="customer-hotspot-panel"'), html.indexOf('id="contact-modal"'));

  app.filters.contactBilling = { search: "Nayya", billingCycle: "POSTPAID", status: "DEBT|YES", dueStatus: "OVERDUE", page: 3, pageSize: 25 };
  assert.equal(app.hasContactBillingFilters, true);
  app.resetContactBillingFilters();
  assert.deepEqual(app.filters.contactBilling, { search: "", billingCycle: "ALL", status: "ALL", dueStatus: "ALL", page: 1, pageSize: 25 });
  assert.equal(app.hasContactBillingFilters, false);

  app.filters.contactHotspot = { search: "bintang", status: "ACTIVE", page: 2, pageSize: 50 };
  assert.equal(app.hasContactHotspotFilters, true);
  app.resetContactHotspotFilters();
  assert.deepEqual(app.filters.contactHotspot, { search: "", status: "ALL", page: 1, pageSize: 50 });
  assert.equal(app.hasContactHotspotFilters, false);

  assert.match(html, /@click="resetContactBillingFilters\(\)"/);
  assert.match(html, /@click="resetContactHotspotFilters\(\)"/);
  assert.match(html, /Jumlah tagihan per halaman/);
  assert.match(html, /Jumlah akun hotspot per halaman/);
  assert.match(billingPanel, /table-filter-bar[\s\S]*filters\.contactBilling\.pageSize[\s\S]*resetContactBillingFilters/);
  assert.match(hotspotPanel, /table-filter-bar[\s\S]*filters\.contactHotspot\.pageSize[\s\S]*resetContactHotspotFilters/);
  assert.doesNotMatch(billingPanel, /customer-page-size-control/);
  assert.doesNotMatch(hotspotPanel, /customer-page-size-control/);
});

test("filter operasional memakai seluruh nilai yang tampil pada tabel", () => {
  const app = createDashboardApp();
  const html = fs.readFileSync(path.join(__dirname, "../public/index.html"), "utf8");
  const styles = fs.readFileSync(path.join(__dirname, "../public/styles.css"), "utf8");
  app.forms.settings.profileMonthlyAmounts = { Bisnis: 150000 };
  app.apMonitors = [{ host: "ap-kantor.local", status: "UP" }];
  app.contacts = [
    {
      id: "filter-postpaid",
      name: "Pelanggan Kantor",
      phoneNumber: "628111111111",
      billingCycle: "POSTPAID",
      linkedApHost: "ap-kantor.local",
      dueDate: "2026-11-10T03:00:00.000Z",
      dueStatus: "OVERDUE",
      monthlyPaymentAmount: 150000,
      monthlyPaymentAmountCustomized: false,
      currentPaymentStatus: "PAID",
      currentPaymentType: "FULL-PAID",
      hasDebt: true,
      debtCount: 1,
      debtNote: "Masih ada hutang Oktober 2026.",
      mikrotikUsername: "kantor-hotspot",
      mikrotikProfile: "Bisnis",
      mikrotikMacAddresses: ["AA:BB:CC:DD:EE:FF"],
      ipBindingBandwidthStatus: "ACTIVE",
      hotspotProvisioningStatus: "ACTIVE",
      hotspotAccessMode: "BOTH",
      hotspotReactivationEnabled: true,
      hotspotReactivationAt: "2026-12-10T03:00:00.000Z",
    },
    {
      id: "filter-prepaid",
      name: "Pelanggan Rumah",
      phoneNumber: "628222222222",
      billingCycle: "PREPAID",
      linkedApHost: "",
      dueStatus: "NOT_SCHEDULED",
      monthlyPaymentAmount: 90000,
      currentPaymentStatus: "UNPAID",
      hasDebt: false,
      mikrotikMacAddresses: [],
      hotspotProvisioningStatus: "NONE",
    },
  ];

  app.filters.contacts.search = "pelanggan kantor";
  assert.deepEqual(app.filteredContacts.map((contact) => contact.id), ["filter-postpaid"]);
  app.filters.contacts.search = "";
  app.filters.contacts.apStatus = "NOT_LINKED";
  assert.deepEqual(app.filteredContacts.map((contact) => contact.id), ["filter-prepaid"]);

  app.filters.contactBilling.search = "mengikuti tarif profile";
  assert.deepEqual(app.filteredBillingContacts.map((contact) => contact.id), ["filter-postpaid"]);
  app.filters.contactBilling.search = "";
  app.filters.contactBilling.search = "pelanggan kantor";
  assert.deepEqual(app.filteredBillingContacts.map((contact) => contact.id), ["filter-postpaid"]);
  app.filters.contactBilling.search = "";
  app.filters.contactBilling.dueStatus = "NOT_SCHEDULED";
  assert.deepEqual(app.filteredBillingContacts.map((contact) => contact.id), ["filter-prepaid"]);

  app.filters.contactHotspot.search = "queue per ip aktif";
  assert.deepEqual(app.filteredHotspotContacts.map((contact) => contact.id), ["filter-postpaid"]);
  app.filters.contactHotspot.search = "";
  app.filters.contactHotspot.status = "IP_BINDING|Aktif";
  assert.deepEqual(app.filteredHotspotContacts.map((contact) => contact.id), ["filter-postpaid"]);

  app.reminders = [
    {
      id: "reminder-grace",
      contactName: "Pelanggan Kantor",
      phoneNumber: "628111111111",
      billingCycle: "POSTPAID",
      deliveryScheduleType: "GRACE_PERIOD",
      deliveryDateTime: "2026-11-09T03:00:00.000Z",
      reminderDateTime: "2026-11-10T03:00:00.000Z",
      templateName: "MasaTenggang.txt",
      message: "Pengingat sebelum isolir.",
    },
    {
      id: "reminder-due",
      contactName: "Pelanggan Rumah",
      phoneNumber: "628222222222",
      billingCycle: "PREPAID",
      deliveryScheduleType: "BILLING_DUE",
      deliveryDateTime: "2026-11-15T03:00:00.000Z",
      reminderDateTime: "2026-11-15T03:00:00.000Z",
      templateName: "PaketPrabayar.txt",
      message: "Paket akan berakhir.",
    },
  ];
  app.filters.reminders.search = "pengingat masa tenggang";
  assert.deepEqual(app.filteredReminders.map((reminder) => reminder.id), ["reminder-grace"]);
  app.filters.reminders.search = "";
  app.filters.reminders.deliveryType = "BILLING_DUE";
  assert.deepEqual(app.filteredReminders.map((reminder) => reminder.id), ["reminder-due"]);

  app.sent = [
    { id: "sent-delivered", contactName: "Pelanggan Kantor", phoneNumber: "628111111111", deliveryStatus: "DELIVERED", sentAt: "2026-11-06T03:00:00.000Z", message: "Pesan diterima." },
    { id: "sent-failed", contactName: "Pelanggan Rumah", phoneNumber: "628222222222", deliveryStatus: "FAILED", sentAt: "2026-11-05T03:00:00.000Z", message: "Pesan gagal." },
  ];
  assert.deepEqual(Array.from(app.sentDeliveryStatuses), ["DELIVERED", "FAILED"]);
  app.filters.sent.status = "DELIVERED";
  assert.deepEqual(app.filteredSent.map((item) => item.id), ["sent-delivered"]);

  assert.doesNotMatch(html, /x-model="filters\.contacts\.billingCycle"/);
  assert.doesNotMatch(html, /x-model="filters\.contactBilling\.billingCycle"/);
  assert.match(html, /hotspotTableStatusOptions/);
  assert.match(html, /reminderDeliveryTypeOptions/);
  assert.match(html, /sentDeliveryStatuses/);
  assert.match(styles, /\.filter-inline\.table-filter-bar \{[^}]*display: grid;/);
  assert.match(styles, /\.table-filter-field input, \.table-filter-field select \{[^}]*min-height: 44px;/);
});

test("waktu reminder prabayar membedakan jadwal pengiriman dan masa aktif berakhir", () => {
  const app = createDashboardApp();
  const html = fs.readFileSync(path.join(__dirname, "../public/index.html"), "utf8");
  const script = readDashboardSource();
  const periodUntil = "2026-11-10T12:08:22.960Z";
  const legacyDue = "2026-11-12T12:08:22.960Z";
  const graceEndsAt = "2026-11-13T12:08:22.960Z";
  const prepaidGrace = {
    deliveryScheduleType: "GRACE_PERIOD",
    billingCycle: "PREPAID",
    reminderKind: "ACTIVE_PERIOD_EXPIRY",
    deliveryDateTime: legacyDue,
    reminderDateTime: periodUntil,
    activePeriodUntil: periodUntil,
    gracePeriodCreatedAt: periodUntil,
    gracePeriodEndsAt: graceEndsAt,
  };

  assert.match(html, /Waktu pengiriman/);
  assert.equal(app.getReminderDeliveryLabel(prepaidGrace), "Pengingat masa tenggang");
  assert.equal(app.getReminderDeliveryLabel({ deliveryScheduleType: "BILLING_DUE", billingCycle: "PREPAID" }), "Pengingat masa aktif paket");
  assert.equal(app.getReminderDeliveryLabel({ deliveryScheduleType: "STANDARD", reminderKind: "ACTIVE_PERIOD_EXPIRY" }), "Pengingat masa aktif paket");
  assert.equal(app.getReminderDeliveryLabel({ deliveryScheduleType: "RETRY", billingCycle: "PREPAID" }), "Percobaan ulang");
  assert.equal(app.getReminderDeliveryLabel({ deliveryScheduleType: "BILLING_DUE", billingCycle: "POSTPAID" }), "Jatuh tempo tagihan");
  assert.equal(app.getReminderDeliveryLabel({ deliveryScheduleType: "STANDARD" }), "Waktu reminder");
  assert.equal(app.getReminderReferenceLabel(prepaidGrace), "Batas masa tenggang");
  assert.equal(app.getReminderReferenceDate(prepaidGrace), graceEndsAt);
  assert.equal(app.getReminderReferenceDate({ ...prepaidGrace, gracePeriodEndsAt: null }), null);
  assert.equal(app.getReminderReferenceLabel({ ...prepaidGrace, deliveryScheduleType: "RETRY" }), "Batas masa tenggang");
  assert.equal(app.getReminderReferenceDate({ ...prepaidGrace, deliveryScheduleType: "RETRY" }), graceEndsAt);
  const firstStageRetry = { ...prepaidGrace, deliveryScheduleType: "RETRY", gracePeriodCreatedAt: null };
  assert.equal(app.getReminderReferenceDate(firstStageRetry), periodUntil);
  assert.equal(app.getReminderReferenceLabel(firstStageRetry), "Masa aktif paket berakhir");
  const prepaidInitial = { ...prepaidGrace, deliveryScheduleType: "STANDARD" };
  assert.equal(app.getReminderReferenceDate(prepaidInitial), periodUntil);
  assert.equal(app.getReminderReferenceLabel(prepaidInitial), "Masa aktif paket berakhir");
  assert.equal(app.getReminderReferenceLabel({ deliveryScheduleType: "BILLING_DUE", billingCycle: "POSTPAID" }), "Jatuh tempo tagihan");
  assert.equal(app.getReminderReferenceDate({ billingCycle: "PREPAID", reminderDateTime: legacyDue }), legacyDue);
  const scheduleSection = html.match(/<section x-show="activeMenu === 'reminders'"[\s\S]*?<\/section>/)?.[0] || "";
  assert.match(scheduleSection, /reminder-schedule-table/);
  assert.match(scheduleSection, /getSortAria\('reminders', 'reminderType'\)/);
  assert.match(scheduleSection, /getSortAria\('reminders', 'deliveryAt'\)/);
  assert.match(scheduleSection, /getSortAria\('reminders', 'referenceAt'\)/);
  assert.match(scheduleSection, /colspan="7"/);
  assert.match(scheduleSection, /data-label="Jenis pengingat"[\s\S]*?getReminderDeliveryLabel\(reminder\)/);
  assert.match(scheduleSection, /data-label="Waktu pengiriman"[\s\S]*?<time[^>]*formatDateTime\(reminder\.deliveryDateTime \|\| reminder\.reminderDateTime\)/);
  const referenceCell = scheduleSection.match(/<td[^>]*data-label="Batas layanan"[\s\S]*?<\/td>/)?.[0] || "";
  assert.match(referenceCell, /<time[^>]*formatDateTime\(getReminderReferenceDate\(reminder\)\)/);
  assert.doesNotMatch(referenceCell, /<span|getReminderReferenceLabel|Masa aktif paket berakhir|Batas masa tenggang/);
  assert.match(scheduleSection, /getSortLabel\('reminders', 'referenceAt', 'Batas layanan'\)/);
  assert.doesNotMatch(scheduleSection, /getReminderReferenceLabel\(reminder\) \+ ': ' \+ formatDateTime/);
  assert.match(scheduleSection, /break-words leading-relaxed/);
  assert.doesNotMatch(html, /'Jatuh tempo tagihan: ' \+ formatDateTime\(reminder\.reminderDateTime\)/);
  assert.match(script, /const deliveryDateTime = reminder\.deliveryDateTime \|\| reminder\.reminderDateTime;/);
  assert.match(script, /this\.isToday\(deliveryDateTime\)/);
});

test("kolom pengingat terpisah dapat diurutkan pada desktop dan mobile", () => {
  const app = createDashboardApp();
  const styles = fs.readFileSync(path.join(__dirname, "../public/styles.css"), "utf8");
  app.reminders = [
    {
      id: "grace", contactName: "Alea", billingCycle: "PREPAID",
      deliveryScheduleType: "GRACE_PERIOD",
      deliveryDateTime: "2026-11-15T03:00:00.000Z",
      reminderDateTime: "2026-11-10T03:00:00.000Z",
      activePeriodUntil: "2026-11-10T03:00:00.000Z",
      gracePeriodEndsAt: "2026-11-13T03:00:00.000Z",
    },
    {
      id: "expiry", contactName: "Bima", billingCycle: "PREPAID",
      deliveryScheduleType: "STANDARD",
      deliveryDateTime: "2026-11-11T03:00:00.000Z",
      reminderDateTime: "2026-11-11T03:00:00.000Z",
      activePeriodUntil: "2026-11-11T03:00:00.000Z",
    },
  ];

  const sortOptions = Array.from(app.getMobileSortOptions("reminders"), (option) => option.value);
  assert.ok(sortOptions.includes("reminderType:asc"));
  assert.ok(sortOptions.includes("referenceAt:desc"));

  app.toggleSort("reminders", "deliveryAt");
  assert.equal(app.getSortAria("reminders", "deliveryAt"), "ascending");
  assert.deepEqual(Array.from(app.filteredReminders, (item) => item.id), ["expiry", "grace"]);

  app.changeMobileSort("reminders", "referenceAt:asc");
  assert.deepEqual(Array.from(app.filteredReminders, (item) => item.id), ["expiry", "grace"]);

  app.changeMobileSort("reminders", "reminderType:asc");
  assert.deepEqual(Array.from(app.filteredReminders, (item) => item.id), ["expiry", "grace"]);

  assert.match(styles, /\.reminder-schedule-table \{ min-width: 1240px; \}/);
  assert.match(styles, /@media \(max-width: 767px\) \{\s*\.reminder-schedule-table \{ min-width: 0; \}/);
});

test("filter jenis waktu mengikuti label pengingat prabayar tanpa mengubah kode filter", () => {
  const app = createDashboardApp();
  app.reminders = [
    { id: "expiry", deliveryScheduleType: "STANDARD", billingCycle: "PREPAID", reminderDateTime: "2026-11-10T12:00:00.000Z" },
    { id: "grace", deliveryScheduleType: "GRACE_PERIOD", billingCycle: "PREPAID", reminderDateTime: "2026-11-10T12:00:00.000Z", deliveryDateTime: "2026-11-12T12:00:00.000Z" },
    { id: "retry", deliveryScheduleType: "RETRY", billingCycle: "PREPAID", reminderDateTime: "2026-11-10T12:00:00.000Z", deliveryDateTime: "2026-11-11T12:00:00.000Z" },
  ];

  assert.deepEqual(Array.from(app.reminderDeliveryTypeOptions, ({ value, label }) => [value, label]), [
    ["STANDARD", "Pengingat masa aktif paket"],
    ["GRACE_PERIOD", "Pengingat masa tenggang"],
    ["RETRY", "Percobaan ulang"],
  ]);

  app.filters.reminders.deliveryType = "GRACE_PERIOD";
  assert.deepEqual(Array.from(app.filteredReminders, (reminder) => reminder.id), ["grace"]);
  app.filters.reminders.search = "batas masa tenggang";
  assert.deepEqual(Array.from(app.filteredReminders, (reminder) => reminder.id), ["grace"]);
});

test("menu jadwal hanya memantau reminder otomatis tanpa CRUD manual", () => {
  let scrolledToTop = false;
  const app = createDashboardApp({
    window: {
      matchMedia: () => ({ matches: false }),
      scrollTo: ({ top }) => { scrolledToTop = top === 0; },
    },
  });
  const html = fs.readFileSync(path.join(__dirname, "../public/index.html"), "utf8");
  const script = readDashboardSource();
  const server = fs.readFileSync(path.join(__dirname, "../src/app.js"), "utf8");
  const remindersSection = html.match(/<section x-show="activeMenu === 'reminders'"[\s\S]*?<\/section>/)?.[0] || "";

  assert.match(remindersSection, /Jadwal dibuat otomatis dari siklus pembayaran dan masa aktif pelanggan\./);
  assert.match(remindersSection, /Ubah jadwal melalui data pelanggan\./);
  assert.match(html, /@click="selectMenu\('reminders'\)"[\s\S]*?<strong>Lihat jadwal<\/strong>/);
  assert.doesNotMatch(remindersSection, /Buat Reminder|data-label="Aksi"|openReminderEditModal|removeReminder/);
  assert.doesNotMatch(html, /reminderCreateModal|reminderEditModal/);
  assert.equal(typeof app.openReminderCreateModal, "undefined");
  assert.equal(typeof app.openReminderEditModal, "undefined");
  assert.equal(typeof app.removeReminder, "undefined");
  app.mobileSidebarOpen = true;
  app.selectMenu("reminders");
  assert.equal(app.activeMenu, "reminders");
  assert.equal(app.mobileSidebarOpen, false);
  assert.equal(scrolledToTop, true);
  assert.doesNotMatch(script, /method:\s*"(?:POST|PUT|DELETE)"[\s\S]{0,160}\/api\/reminders/);
  assert.doesNotMatch(server, /this\.app\.(?:post|put|delete)\("\/api\/reminders/);
});

test("baris akun pelanggan membuka modal ganti password melalui ikon chevron", () => {
  const html = fs.readFileSync(path.join(__dirname, "../public/customer.html"), "utf8");
  const script = fs.readFileSync(path.join(__dirname, "../public/customer.js"), "utf8");

  assert.match(html, /class="portal-account-trigger"[^>]*openPasswordModal\('portal'\)/);
  assert.match(html, /Akun pelanggan:[\s\S]*?fa-chevron-right/);
  assert.doesNotMatch(html, /Ganti password login/);
  assert.match(html, /Ganti Password Akun Pelanggan/);
  assert.match(script, /this\.\$refs\.portalPasswordTrigger/);
  assert.match(script, /trigger\?\.focus\(\)/);
});

test("menu voucher mendukung pembuatan satu akun dan batch", async () => {
  const app = createDashboardApp();
  const html = fs.readFileSync(path.join(__dirname, "../public/index.html"), "utf8");
  const styles = fs.readFileSync(path.join(__dirname, "../public/interface.css"), "utf8");
  const script = readDashboardSource();
  let request = null;
  let reloadedUsers = false;

  assert.equal(app.navMenus.some((menu) => menu.key === "vouchers"), true);
  assert.equal(app.forms.voucher.generationType, "SINGLE");
  assert.equal(app.forms.voucher.quantity, 10);
  assert.match(html, /Voucher hotspot/);
  assert.match(html, /value="SINGLE"/);
  assert.match(html, /value="BULK"/);
  assert.match(html, /@click="copyVoucherCredentials\(\)"/);
  assert.match(html, /@click="printVouchers\(\)"/);
  assert.match(html, /@click="printRewardVouchers\(\)"/);
  assert.match(html, /<button type="button" @click="removeVoucher\(voucher\)"/);
  assert.match(html, /@click="resetVoucherDevice\(voucher\)"/);
  assert.match(html, /getVoucherDeviceLabel\(voucher\)/);
  assert.match(html, /:aria-label="'Hapus voucher ' \+ voucher\.username"/);
  assert.match(html, /voucher-card-used/);
  assert.match(html, /voucher-usage-badge/);
  assert.match(html, /getVoucherUsageLabel\(voucher\)/);
  assert.match(html, /x-model\.trim\.debounce\.250ms="voucherBatchFilters\.search"/);
  assert.match(html, /x-model="voucherBatchFilters\.usage"/);
  assert.match(html, /<option value="ALL"[\s\S]*?Semua riwayat batch/);
  assert.match(html, /x-for="\(voucher, index\) in paginatedVoucherBatchVouchers"/);
  assert.match(html, /voucher-filter-reset[\s\S]*?fa-filter-circle-xmark mr-2[\s\S]*?Reset filter/);
  assert.match(html, />Belum digunakan<\/option>/);
  assert.match(html, />Sudah digunakan<\/option>/);
  assert.match(html, /id="delete-confirm-dialog"[\s\S]*?role="dialog"[\s\S]*?aria-modal="true"/);
  assert.match(html, /@keydown\.tab="trapModalFocus\(\$event, 'delete-confirm-dialog'\)"/);
  assert.match(script, /voucher-print-root/);
  assert.match(html, /getVoucherPriceLabel\(\)/);
  assert.match(html, /<dt>Masa berlaku<\/dt><dd x-text="getVoucherValidityLabel\(\)"><\/dd>/);
  assert.match(html, /<dt>Nilai reward<\/dt><dd>GRATIS<\/dd>/);
  assert.match(html, /Gunakan voucher untuk masuk WiFi\.<br><strong>Huruf besar dan kecil harus sesuai\.<\/strong>/);
  assert.match(html, /Riwayat batch/);
  assert.match(html, /@change="selectVoucherBatch\(selectedVoucherBatchId\)"/);
  assert.match(html, /Profile voucher/);
  assert.match(html, /Masa berlaku mulai dihitung saat voucher pertama kali login/);
  assert.match(html, /x-show="voucherCreateModal\.open"/);
  assert.match(html, /x-show="voucherProfileModal\.open"/);
  assert.match(html, /role="dialog" aria-modal="true" aria-labelledby="voucher-create-title"/);
  assert.match(html, /role="dialog" aria-modal="true" aria-labelledby="voucher-profile-title"/);
  assert.match(html, /x-show="activeVoucherTab === 'profiles'" class="voucher-profile-page"/);
  assert.match(html, /x-show="activeVoucherTab === 'stats'" class="voucher-stats-page"/);
  assert.match(html, /Jumlah voucher per profile/);
  assert.match(html, /Voucher terpakai/);
  assert.match(html, /Belum terpakai/);
  assert.match(html, /Profile voucher baru/);
  assert.match(styles, /\.voucher-workspace \{[\s\S]*?grid-template-columns:/);
  assert.match(styles, /@media \(max-width: 620px\) \{[\s\S]*?\.voucher-fields\.two-columns/);
  assert.match(styles, /@media print \{[\s\S]*?body\.voucher-print-mode/);
  assert.match(styles, /grid-template-columns: repeat\(3, minmax\(0, 1fr\)\);[\s\S]*?grid-template-rows: repeat\(5, minmax\(0, 1fr\)\)/);
  assert.match(styles, /voucher-print-page-grid \.voucher-card dd \{[\s\S]*?font-size: 14px/);
  assert.match(styles, /voucher-reward-card dd \{[\s\S]*?font-size: 13px/);
  assert.match(styles, /\.voucher-delete-button:focus-visible/);
  assert.match(styles, /\.voucher-card-heading-actions \{[\s\S]*?gap: 10px;[\s\S]*?margin-left: 10px/);
  assert.match(styles, /\.voucher-card-heading \{[\s\S]*?gap: 14px/);
  assert.match(styles, /\.voucher-card-heading > span \{[\s\S]*?padding-right: 4px/);
  assert.match(styles, /\.voucher-usage-badge\.status-used/);
  assert.match(styles, /\.voucher-list-tools \{[\s\S]*?grid-template-columns:/);
  assert.match(styles, /\.voucher-list-field \{[\s\S]*?gap: 9px/);
  assert.match(styles, /\.voucher-filter-reset \{[\s\S]*?min-height: 44px[\s\S]*?padding: 10px 18px !important/);
  assert.match(styles, /@media \(max-width: 620px\) \{[\s\S]*?\.voucher-list-tools \{[\s\S]*?grid-template-columns: 1fr/);

  app.voucherResult = {
    profile: "VCR-1H",
    sellingPrice: 25000,
    vouchers: Array.from({ length: 31 }, (_, index) => ({ username: `voucher-${index + 1}` })),
  };
  app.voucherProfiles = [{ name: "VCR-1H", validity: "1d" }];
  assert.deepEqual(Array.from(app.getVoucherPrintPages(), (page) => page.length), [15, 15, 1]);
  assert.deepEqual(Array.from(app.getVoucherRewardPrintPages(), (page) => page.length), [15, 15, 1]);
  assert.match(app.getVoucherPriceLabel(), /25\.000/);
  assert.equal(app.getVoucherValidityLabel(), "1 hari");
  assert.equal(app.getVoucherValidityLabel({ profile: "VCR-1H", validity: "1w2d4h" }), "1 minggu 2 hari 4 jam");
  assert.equal(app.getVoucherUsageStatus({ usageStatus: "USED" }), "USED");
  assert.equal(app.getVoucherUsageLabel({ used: true }), "Sudah digunakan");
  assert.equal(app.getVoucherUsageLabel({ usageStatus: "UNUSED" }), "Belum digunakan");
  assert.equal(app.getVoucherUsageLabel({ usageStatus: "MISSING" }), "Tidak ditemukan di MikroTik");

  app.voucherBatches = [{
    batchId: "batch-satu",
    profile: "VCR-1H",
    comment: "Batch pagi",
    vouchers: [
      { username: "voucher-belum", password: "kode-belum", usageStatus: "UNUSED" },
      { username: "voucher-hilang", password: "kode-hilang", usageStatus: "MISSING" },
    ],
  }, {
    batchId: "batch-dua",
    profile: "VCR-4H",
    comment: "Batch malam",
    vouchers: [
      { username: "voucher-sudah", password: "kode-sudah", macAddress: "AA:BB:CC:DD:EE:FF", usageStatus: "USED" },
    ],
  }];
  app.selectVoucherBatch("ALL");
  assert.equal(app.filteredVoucherBatchVouchers.length, 3);
  app.voucherBatchFilters.search = "SUDAH";
  assert.deepEqual(Array.from(app.filteredVoucherBatchVouchers, (voucher) => voucher.username), ["voucher-sudah"]);
  app.voucherBatchFilters.search = "AA:BB:CC";
  assert.deepEqual(Array.from(app.filteredVoucherBatchVouchers, (voucher) => voucher.username), ["voucher-sudah"]);
  app.voucherBatchFilters.search = "";
  app.voucherBatchFilters.usage = "UNUSED";
  assert.deepEqual(Array.from(app.filteredVoucherBatchVouchers, (voucher) => voucher.username), ["voucher-belum"]);
  app.voucherBatchFilters.usage = "USED";
  assert.deepEqual(Array.from(app.filteredVoucherBatchVouchers, (voucher) => voucher.username), ["voucher-sudah"]);
  app.resetVoucherBatchFilters();
  assert.equal(app.hasVoucherBatchFilters, false);
  assert.equal(app.filteredVoucherBatchVouchers.length, 3);
  assert.equal(app.getVoucherCardBatchLabel(app.filteredVoucherBatchVouchers[0]), "Batch pagi");
  app.selectVoucherBatch("batch-dua");
  assert.deepEqual(Array.from(app.filteredVoucherBatchVouchers, (voucher) => voucher.username), ["voucher-sudah"]);

  app.api = async (url) => {
    assert.equal(url, "/api/mikrotik/voucher-stats");
    return {
      summary: { total: 12, used: 7, unused: 5 },
      profiles: [{ profile: "VCR-1H", total: 12, used: 7, unused: 5 }],
    };
  };
  app.notify = () => {};
  await app.loadVoucherStats({ silent: true });
  assert.deepEqual({ ...app.voucherStats.summary }, { total: 12, used: 7, unused: 5 });
  assert.equal(app.voucherStats.profiles[0].profile, "VCR-1H");

  app.forms.voucher = {
    ...app.forms.voucher,
    generationType: "SINGLE",
    username: "voucher-ui",
    password: "password-ui",
    profile: "100M",
    server: "all",
  };
  app.withProcessing = async (_message, action) => action();
  app.api = async (url, options) => {
    request = { url, payload: JSON.parse(options.body) };
    return {
      batchId: "batch-ui",
      quantity: 1,
      profile: "100M",
      server: "all",
      vouchers: [{ username: "voucher-ui", password: "password-ui" }],
    };
  };
  app.loadHotspotUsers = async () => { reloadedUsers = true; };
  app.loadVoucherStats = async () => {};
  app.notify = () => {};

  await app.createVouchers();

  assert.equal(request.url, "/api/mikrotik/vouchers");
  assert.equal(request.payload.quantity, 1);
  assert.equal(request.payload.username, "voucher-ui");
  assert.equal(app.voucherResult.quantity, 1);
  assert.equal(app.voucherBatches.length, 3);
  assert.equal(app.selectedVoucherBatchId, "batch-ui");
  assert.equal(app.voucherBatches[0].batchId, "batch-ui");
  assert.equal(app.forms.voucher.username, "");
  assert.equal(app.forms.voucher.password, "");
  assert.equal(reloadedUsers, true);
});

test("pembuatan banyak voucher memakai pekerjaan latar belakang", async () => {
  const app = createDashboardApp();
  const requests = [];
  app.forms.voucher = {
    ...app.forms.voucher,
    generationType: "BULK",
    quantity: 450,
    profile: "100M",
    server: "all",
  };
  app.withProcessing = async (_message, action) => action();
  app.api = async (url, options = {}) => {
    requests.push({ url, method: options.method || "GET" });
    if (url === "/api/mikrotik/voucher-jobs") {
      return {
        id: "job-voucher-ui",
        status: "COMPLETED",
        total: 450,
        progress: 450,
        result: {
          batchId: "batch-bulk-ui",
          quantity: 450,
          profile: "100M",
          server: "all",
          vouchers: Array.from({ length: 450 }, (_, index) => ({
            username: `bulk-${index + 1}`,
            password: `bulk-${index + 1}`,
          })),
        },
      };
    }
    throw new Error(`Endpoint tidak dikenal: ${url}`);
  };
  app.loadHotspotUsers = async () => {};
  app.loadVoucherStats = async () => {};
  app.notify = () => {};

  await app.createVouchers();

  assert.deepEqual(requests, [{ url: "/api/mikrotik/voucher-jobs", method: "POST" }]);
  assert.equal(app.voucherResult.batchId, "batch-bulk-ui");
  assert.equal(app.voucherResult.quantity, 450);
  assert.equal(app.getVoucherJobMessage({ phase: "CREATING", progress: 125, total: 450 }), "Membuat voucher 125 dari 450 di MikroTik...");
});

test("respons HTML dari proxy tidak ditampilkan mentah sebagai pesan error", async () => {
  let notification = "";
  const app = createDashboardApp({
    fetch: async () => ({
      status: 524,
      ok: false,
      headers: { get: () => "text/html" },
      text: async () => "<!DOCTYPE html><html><title>524 timeout</title></html>",
    }),
  });
  app.notify = (message) => { notification = message; };

  await assert.rejects(() => app.api("/api/test"), /Permintaan terlalu lama diproses/);
  assert.doesNotMatch(notification, /doctype|<html/i);
});

test("API browser membatalkan permintaan yang melewati batas waktu", async () => {
  let aborted = false;
  const app = createDashboardApp({
    AbortController,
    setTimeout,
    clearTimeout,
    fetch: async (_path, options) => new Promise((_resolve, reject) => {
      options.signal.addEventListener("abort", () => {
        aborted = true;
        const error = new Error("Request aborted");
        error.name = "AbortError";
        reject(error);
      }, { once: true });
    }),
  });
  app.notify = () => {};

  await assert.rejects(() => app.api("/api/test", {
    silent: true,
    timeoutMs: 5,
    timeoutMessage: "Permintaan uji melewati batas waktu.",
  }), /Permintaan uji melewati batas waktu/);
  assert.equal(aborted, true);
});

test("broadcast massal menampilkan status antrean dan penerimaan secara terpisah", async () => {
  const app = createDashboardApp();
  const requests = [];
  let notification = "";
  app.forms.broadcast = { title: "Info", templateName: "", message: "Pesan" };
  app.withProcessing = async (_message, action) => action();
  app.api = async (url, options = {}) => {
    requests.push({ url, method: options.method || "GET" });
    return {
      id: "job-broadcast-ui",
      type: "CONTACT_BROADCAST",
      status: "COMPLETED",
      progress: 3,
      total: 3,
      result: [
        { phoneNumber: "628111111111", status: "accepted" },
        { phoneNumber: "628222222222", status: "failed" },
        { phoneNumber: "628333333333", status: "queued" },
      ],
    };
  };
  app.loadLogs = async () => {};
  app.notify = (message) => { notification = message; };

  await app.sendBroadcast();

  assert.deepEqual(requests, [{ url: "/api/notifications/broadcast", method: "POST" }]);
  assert.equal(notification, "Broadcast selesai diproses. 1 dalam antrean, 1 diproses WhatsApp, 1 gagal.");
  assert.equal(app.getOperationJobMessage({ type: "CONTACT_BROADCAST", progress: 7, total: 10 }), "Mengirim pesan 7 dari 10 pelanggan...");
  assert.equal(app.getOperationJobMessage({ type: "MIKROTIK_BACKUP", phase: "CREATING_BACKUP" }), "Membuat file backup MikroTik...");
});

test("ikon X voucher membuka konfirmasi lalu menghapus akun dari MikroTik dan riwayat", async () => {
  const app = createDashboardApp();
  let confirmation = null;
  let request = null;
  let reloadOptions = null;
  let statsReloaded = false;
  let usersReloaded = false;
  let notification = "";
  app.voucherResult = {
    batchId: "batch-ui-delete",
    quantity: 2,
    vouchers: [
      { username: "voucher-hapus", password: "rahasia" },
      { username: "voucher-sisa", password: "rahasia" },
    ],
  };
  app.selectedVoucherBatchId = "batch-ui-delete";
  app.openDeleteConfirm = (options) => { confirmation = options; };
  app.api = async (url, options) => {
    request = { url, method: options.method };
    return { batchRemoved: false, remaining: 1 };
  };
  app.loadVoucherBatches = async (options) => { reloadOptions = options; };
  app.loadVoucherStats = async () => { statsReloaded = true; };
  app.loadHotspotUsers = async () => { usersReloaded = true; };
  app.notify = (message) => { notification = message; };

  app.removeVoucher(app.voucherResult.vouchers[0]);

  assert.equal(confirmation.title, "Hapus voucher?");
  assert.match(confirmation.description, /voucher-hapus/);
  assert.equal(confirmation.confirmLabel, "Hapus voucher");
  await confirmation.action();
  assert.deepEqual(request, {
    url: "/api/mikrotik/voucher-batches/batch-ui-delete/vouchers/voucher-hapus",
    method: "DELETE",
  });
  assert.equal(reloadOptions.silent, true);
  assert.equal(reloadOptions.batchId, "batch-ui-delete");
  assert.equal(statsReloaded, true);
  assert.equal(usersReloaded, true);
  assert.equal(notification, "Voucher voucher-hapus berhasil dihapus.");
});

test("hapus voucher arsip memperbarui daftar tanpa meminta data ke MikroTik", async () => {
  const app = createDashboardApp();
  const batchId = "batch-arsip";
  app.voucherBatches = [{
    batchId,
    vouchers: [{ username: "voucher lama", archived: true }, { username: "voucher aktif" }],
  }];
  app.selectVoucherTab("archived");
  app.selectVoucherBatch(batchId);

  let confirmation;
  app.openDeleteConfirm = (options) => { confirmation = options; };
  app.api = async (url, options) => {
    assert.equal(url, "/api/mikrotik/voucher-batches/batch-arsip/vouchers/voucher%20lama?scope=archived");
    assert.equal(options.method, "DELETE");
    return { batchRemoved: false, remaining: 1 };
  };
  app.loadVoucherBatches = async () => assert.fail("Riwayat arsip tidak perlu disinkronkan");
  app.loadHotspotUsers = async () => assert.fail("Akun hotspot tidak perlu dimuat ulang");
  app.loadVoucherStats = async () => assert.fail("Statistik voucher tidak perlu dimuat ulang");
  let notification;
  app.notify = (message) => { notification = message; };

  app.removeVoucher(app.voucherBatchVouchers[0]);

  assert.equal(confirmation.title, "Hapus dari arsip?");
  assert.match(confirmation.description, /Catatan pendapatan tetap tersimpan/);
  await confirmation.action();
  assert.equal(app.selectedVoucherBatchId, "ALL");
  assert.equal(app.voucherBatchVouchers.length, 0);
  assert.deepEqual(app.voucherBatches[0].vouchers, [{ username: "voucher aktif" }]);
  assert.equal(notification, "Voucher voucher lama dihapus dari arsip.");
});

test("bulk delete voucher memakai pilihan lintas halaman dan mempertahankan voucher yang gagal", async () => {
  const app = createDashboardApp();
  app.activeMenu = "vouchers";
  app.voucherPageSize = 1;
  app.voucherBatches = [
    { batchId: "batch-a", vouchers: [{ username: "voucher-sama", archived: true }] },
    { batchId: "batch-b", vouchers: [{ username: "voucher-sama", archived: true }, { username: "aktif" }] },
  ];
  app.selectVoucherTab("archived");
  app.toggleVoucherPageSelection();
  app.setVoucherPage(2);
  app.toggleVoucherPageSelection();
  assert.equal(app.selectedVouchers.length, 2);

  let confirmation;
  app.openDeleteConfirm = (options) => { confirmation = options; };
  app.api = async (url, options) => {
    assert.equal(url, "/api/mikrotik/voucher-batches/bulk-delete");
    assert.equal(options.method, "POST");
    assert.deepEqual(JSON.parse(options.body), {
      scope: "archived",
      vouchers: [
        { batchId: "batch-a", username: "voucher-sama" },
        { batchId: "batch-b", username: "voucher-sama" },
      ],
    });
    return { id: "job-hapus" };
  };
  app.waitForOperationJob = async (job) => {
    assert.equal(job.id, "job-hapus");
    return {
      deleted: [{ batchId: "batch-a", username: "voucher-sama" }],
      failed: [{ batchId: "batch-b", username: "voucher-sama", error: "Coba lagi." }],
    };
  };
  app.loadHotspotUsers = async () => assert.fail("Arsip tidak memakai MikroTik");
  app.loadVoucherStats = async () => assert.fail("Arsip tidak memakai MikroTik");
  app.notify = () => {};
  app.removeSelectedVouchers();
  assert.match(confirmation.title, /2 voucher/);
  assert.match(confirmation.description, /Catatan pendapatan tetap tersimpan/);
  await confirmation.action();
  assert.deepEqual(Array.from(app.voucherBatchVouchers, (voucher) => voucher.batchId), ["batch-b"]);
  assert.deepEqual(Array.from(app.selectedVouchers, (voucher) => voucher.batchId), ["batch-b"]);
  assert.equal(app.voucherBulkFailures[0].error, "Coba lagi.");
  assert.equal(app.voucherPage, 1);
  app.selectVoucherTab("create");
  assert.equal(app.selectedVouchers.length, 0);
  assert.deepEqual(Array.from(app.voucherBatchVouchers, (voucher) => voucher.username), ["aktif"]);
});

test("reset perangkat voucher melepas MAC melalui konfirmasi dan memuat ulang batch", async () => {
  const app = createDashboardApp();
  let confirmation = null;
  let request = null;
  let reloadOptions = null;
  let notification = "";
  const voucher = {
    batchId: "batch-ui-reset",
    username: "voucher-reset",
    macAddress: "AA:BB:CC:DD:EE:FF",
  };
  app.voucherBatches = [{
    batchId: "batch-ui-reset",
    lockUser: true,
    vouchers: [voucher],
  }];
  app.selectVoucherBatch("ALL");
  app.openDeleteConfirm = (options) => { confirmation = options; };
  app.api = async (url, options) => {
    request = { url, method: options.method };
    return { activeSessionsKilled: 1 };
  };
  app.loadVoucherBatches = async (options) => { reloadOptions = options; };
  app.loadHotspotUsers = async () => {};
  app.notify = (message) => { notification = message; };

  assert.equal(app.getVoucherMacAddress(voucher), "AA:BB:CC:DD:EE:FF");
  assert.equal(app.getVoucherDeviceLabel(voucher), "AA:BB:CC:DD:EE:FF");
  assert.equal(app.getVoucherDeviceLabel({ batchId: "batch-ui-reset" }), "Belum terkunci");
  app.resetVoucherDevice(voucher);

  assert.equal(confirmation.title, "Reset perangkat voucher?");
  assert.match(confirmation.description, /Masa berlaku dan riwayat pemakaian tidak berubah/);
  assert.equal(confirmation.confirmLabel, "Reset perangkat");
  await confirmation.action();
  assert.deepEqual(request, {
    url: "/api/mikrotik/voucher-batches/batch-ui-reset/vouchers/voucher-reset/reset-device",
    method: "POST",
  });
  assert.equal(reloadOptions.silent, true);
  assert.equal(reloadOptions.batchId, "ALL");
  assert.equal(notification, "Perangkat voucher voucher-reset berhasil direset.");
});

test("tombol voucher membuka modal dan penutupan mengembalikan fokus", async () => {
  const focused = [];
  const elements = new Map([
    ["voucher-create-button", { focus: () => focused.push("voucher-create-button") }],
    ["voucher-profile-button", { focus: () => focused.push("voucher-profile-button") }],
    ["voucher-create-dialog", { querySelector: () => ({ focus: () => focused.push("voucher-create-input") }) }],
    ["voucher-profile-dialog", { focus: () => focused.push("voucher-profile-dialog") }],
  ]);
  const app = createDashboardApp({ document: { getElementById: (id) => elements.get(id) || null } });
  app.$nextTick = (callback) => callback();
  app.voucherProfiles = [{ name: "4Jam", voucherReady: true }];
  app.mikrotikServers = ["hotspot1"];

  await app.openVoucherCreateModal({ id: "voucher-create-button" });
  assert.equal(app.voucherCreateModal.open, true);
  assert.equal(focused.at(-1), "voucher-create-input");
  app.closeVoucherCreateModal();
  assert.equal(app.voucherCreateModal.open, false);
  assert.equal(focused.at(-1), "voucher-create-button");

  await app.openVoucherProfileModal({ id: "voucher-profile-button" });
  assert.equal(app.voucherProfileModal.open, true);
  assert.equal(focused.at(-1), "voucher-profile-dialog");
  app.closeVoucherProfileModal();
  assert.equal(app.voucherProfileModal.open, false);
  assert.equal(focused.at(-1), "voucher-profile-button");
});

test("profile voucher dapat dibuat dan dipilih untuk batch baru", async () => {
  const app = createDashboardApp();
  let request = null;
  app.withProcessing = async (_message, action) => action();
  app.loadVoucherProfiles = async () => {
    app.voucherProfiles = [{ name: "VCR-4JAM", voucherReady: true }];
  };
  app.notify = () => {};
  app.forms.voucherProfile = {
    ...app.forms.voucherProfile,
    name: "VCR-4JAM",
    validity: "4h",
    expiredMode: "rem",
  };
  app.api = async (url, options) => {
    request = { url, payload: JSON.parse(options.body) };
    return { ...request.payload, voucherReady: true };
  };

  await app.saveVoucherProfile();

  assert.equal(request.url, "/api/mikrotik/voucher-profiles");
  assert.equal(request.payload.validity, "4h");
  assert.equal(request.payload.expiredMode, "rem");
  assert.equal(app.forms.voucher.profile, "VCR-4JAM");
  assert.equal(app.forms.voucherProfile.name, "");
});

test("akun pelanggan tidak mengisi profile dari saran username voucher", () => {
  const app = createDashboardApp();
  app.mikrotikProfiles = [{ name: "Paket-Uji" }];
  app.hotspotUsers = [
    { username: "voucher", profile: "Voucher-Uji", password: "voucher-pass" },
    { username: "pelanggan", profile: "Paket-Uji", password: "customer-pass" },
  ];
  app.forms.hotspotAccount.username = "voucher";
  app.syncHotspotUserToForm("hotspotAccount");
  assert.equal(app.forms.hotspotAccount.profile, "");
  assert.equal(app.forms.hotspotAccount.password, "");
  app.forms.hotspotAccount.username = "pelanggan";
  app.syncHotspotUserToForm("hotspotAccount");
  assert.equal(app.forms.hotspotAccount.profile, "Paket-Uji");
  assert.equal(app.forms.hotspotAccount.password, "customer-pass");
});

test("tombol hapus profile voucher meminta konfirmasi dan menyegarkan pilihan setelah berhasil", async () => {
  const app = createDashboardApp();
  const profile = { id: "*A", name: "VCR-UJI", canDelete: true, router: "primary" };
  const monthly = { id: "*B", name: "Bulanan", canDelete: false };
  app.voucherProfiles = [profile, monthly];
  app.mikrotikProfiles = [{ name: profile.name }, monthly];
  app.forms.voucher.profile = profile.name;
  app.voucherStatsLoadedAt = Date.now();
  let confirmation;
  const requests = [];
  const notifications = [];
  app.openDeleteConfirm = (options) => { confirmation = options; };
  app.notify = (message) => { notifications.push(message); };
  app.api = async (url, options) => {
    requests.push({ url, method: options.method, payload: JSON.parse(options.body) });
    return { name: profile.name, schedulerRemoved: true };
  };

  app.removeVoucherProfile(monthly);
  assert.equal(confirmation, undefined);
  app.removeVoucherProfile(profile);
  assert.equal(confirmation.title, "Hapus profile voucher?");
  assert.match(confirmation.description, /VCR-UJI/);
  assert.equal(confirmation.fallbackFocusId, "voucher-profile-button");
  assert.deepEqual(requests, []);
  await confirmation.action();
  assert.deepEqual(requests, [{
    url: "/api/mikrotik/voucher-profiles/*A",
    method: "DELETE",
    payload: { name: profile.name, router: "primary" },
  }]);
  assert.equal(app.voucherProfiles.length, 1);
  assert.equal(app.mikrotikProfiles.length, 1);
  assert.equal(app.forms.voucher.profile, "");
  assert.equal(app.voucherStatsLoadedAt, 0);
  assert.match(notifications[0], /VCR-UJI berhasil dihapus/);
});

test("keuntungan profile voucher dihitung otomatis dari harga jual dikurangi HPP", () => {
  const app = createDashboardApp();
  app.forms.voucherProfile.costPrice = 2000;
  app.forms.voucherProfile.sellingPrice = 3000;

  app.updateVoucherProfileProfit();

  assert.equal(app.forms.voucherProfile.commission, 1000);
  app.forms.voucherProfile.sellingPrice = 1500;
  app.updateVoucherProfileProfit();
  assert.equal(app.forms.voucherProfile.commission, 0);
});

test("riwayat voucher memilih kembali batch yang tersimpan di MikroTik", async () => {
  const app = createDashboardApp();
  app.api = async () => [{
    batchId: "batch-baru",
    createdAt: "2026-11-02T12:00:00.000Z",
    quantity: 2,
    profile: "30H-2user",
    server: "all",
    vouchers: [
      { username: "voucher-1", password: "password-1" },
      { username: "voucher-2", password: "password-2" },
    ],
  }, {
    batchId: "batch-lama",
    createdAt: "2026-11-01T12:00:00.000Z",
    quantity: 1,
    profile: "12JAM",
    server: "all",
    vouchers: [{ username: "voucher-lama", password: "password-lama" }],
  }];

  await app.loadVoucherBatches({ silent: true, batchId: "batch-lama" });

  assert.equal(app.voucherBatches.length, 2);
  assert.equal(app.selectedVoucherBatchId, "batch-lama");
  assert.equal(app.voucherResult.vouchers[0].username, "voucher-lama");
  app.selectVoucherBatch("batch-baru");
  assert.equal(app.voucherResult.quantity, 2);
  assert.match(app.getVoucherBatchLabel(app.voucherResult), /2 voucher/);
});

test("sorting tabel berputar dari menaik, menurun, lalu kembali ke urutan awal", () => {
  const app = createDashboardApp();
  const rows = [
    { name: "Zeta", amount: 20, date: "2026-11-03T00:00:00.000Z" },
    { name: "Alfa", amount: 5, date: "2026-11-01T00:00:00.000Z" },
    { name: "Kosong", amount: 10, date: null },
  ];
  const valueGetters = {
    name: (row) => row.name,
    amount: (row) => row.amount,
    date: (row) => app.getSortTimestamp(row.date),
  };

  app.filters.contacts.page = 3;
  app.toggleSort("contacts", "name");
  assert.equal(app.filters.contacts.page, 1);
  assert.equal(app.getSortAria("contacts", "name"), "ascending");
  assert.match(app.getSortIcon("contacts", "name"), /fa-sort-up/);
  assert.deepEqual(app.sortTableItems(rows, "contacts", valueGetters).map((row) => row.name), ["Alfa", "Kosong", "Zeta"]);

  app.toggleSort("contacts", "name");
  assert.equal(app.getSortAria("contacts", "name"), "descending");
  assert.deepEqual(app.sortTableItems(rows, "contacts", valueGetters).map((row) => row.name), ["Zeta", "Kosong", "Alfa"]);

  app.toggleSort("contacts", "name");
  assert.equal(app.getSortAria("contacts", "name"), "none");
  assert.deepEqual(app.sortTableItems(rows, "contacts", valueGetters).map((row) => row.name), ["Zeta", "Alfa", "Kosong"]);

  app.toggleSort("contacts", "date");
  assert.deepEqual(app.sortTableItems(rows, "contacts", valueGetters).map((row) => row.name), ["Alfa", "Zeta", "Kosong"]);
  app.toggleSort("contacts", "date");
  assert.deepEqual(app.sortTableItems(rows, "contacts", valueGetters).map((row) => row.name), ["Zeta", "Alfa", "Kosong"]);
});

test("profile dan statistik voucher memakai sorting numerik dan teks yang sama", () => {
  const app = createDashboardApp();
  app.voucherProfiles = [
    { name: "Paket 10", validity: "10h", voucherReady: true },
    { name: "Paket 2", validity: "2h", voucherReady: false },
  ];
  app.voucherStats.profiles = [
    { profile: "Paket 10", total: 10, used: 8, unused: 2 },
    { profile: "Paket 2", total: 2, used: 1, unused: 1 },
  ];

  app.toggleSort("voucherProfiles", "name");
  assert.deepEqual(app.sortedVoucherProfiles.map((profile) => profile.name), ["Paket 2", "Paket 10"]);
  app.toggleSort("voucherStats", "total");
  assert.deepEqual(app.sortedVoucherStatsProfiles.map((row) => row.total), [2, 10]);
});

test("semua kolom tabel target dapat diurutkan kecuali kolom aksi", () => {
  const html = fs.readFileSync(path.join(__dirname, "../public/index.html"), "utf8");
  const styles = fs.readFileSync(path.join(__dirname, "../public/styles.css"), "utf8");
  const expectedControls = {
    contacts: 5,
    contactBilling: 9,
    contactHotspot: 12,
    voucherProfiles: 4,
    voucherStats: 5,
    revenue: 7,
    voucherRevenue: 7,
    monitorAp: 8,
    reminders: 7,
    sent: 4,
  };

  for (const [tableKey, expected] of Object.entries(expectedControls)) {
    const matches = html.match(new RegExp(`toggleSort\\('${tableKey}'`, "g")) || [];
    assert.equal(matches.length, expected, `jumlah kontrol sort ${tableKey}`);
  }
  assert.doesNotMatch(html, /toggleSort\([^\n]*(?:Aksi|action)/i);
  assert.match(html, /:aria-sort="getSortAria\('contacts', 'name'\)"/);
  assert.match(styles, /\.table-sort-button\s*\{[^}]*min-height:\s*44px/s);
  assert.match(styles, /\.table-sort-button:focus-visible/);
});

test("kirim backup manual melaporkan keberhasilan kedua file dan memperbarui log", async () => {
  const app = createDashboardApp();
  const calls = [];
  const messages = [];
  app.withProcessing = async (_message, action) => action();
  app.api = async (url, options) => {
    calls.push({ url, method: options.method });
    return { id: "job-backup", type: "MANUAL_BACKUPS", status: "QUEUED" };
  };
  app.waitForOperationJob = async () => ({
    files: [
      { kind: "mikrotik", status: "sent", sentCount: 2, failedCount: 0 },
      { kind: "database", status: "sent", sentCount: 2, failedCount: 0 },
    ],
  });
  app.loadLogs = async () => {};
  app.loadStatus = async () => {};
  app.notify = (message) => messages.push(message);
  await app.sendBackupsNow();
  assert.deepEqual(calls, [{ url: "/api/backups/send", method: "POST" }]);
  assert.equal(messages.length, 1);
  assert.match(messages[0], /MikroTik: terkirim ke 2 tujuan/);
  assert.match(messages[0], /Database aplikasi: terkirim ke 2 tujuan/);
  assert.equal(app.loading.backups, false);
  assert.equal(app.formErrors.settings, "");
  assert.equal(
    app.getOperationJobMessage({ type: "MANUAL_BACKUPS", phase: "CREATING_DATABASE", progress: 2, total: 4 }),
    "Membuat backup database aplikasi..."
  );
  assert.equal(
    app.getOperationJobMessage({ type: "MANUAL_BACKUPS", phase: "SENDING_DATABASE", progress: 3, total: 4 }),
    "Mengirim backup database aplikasi ke Telegram (3/4)..."
  );
});

test("kirim backup manual menampilkan kegagalan database walau MikroTik terkirim", async () => {
  const app = createDashboardApp();
  let notification = "";
  app.withProcessing = async (_message, action) => action();
  app.api = async () => ({ id: "job-backup" });
  app.waitForOperationJob = async () => ({
    files: [
      { kind: "mikrotik", status: "sent", sentCount: 1, failedCount: 0 },
      { kind: "database", status: "failed", sentCount: 0, failedCount: 0, error: "SQLite tidak tersedia" },
    ],
  });
  app.loadLogs = async () => {};
  app.loadStatus = async () => {};
  app.notify = (message) => { notification = message; };
  await app.sendBackupsNow();
  assert.match(notification, /MikroTik: terkirim ke 1 tujuan/);
  assert.match(notification, /Database aplikasi: gagal dibuat/);
  assert.match(app.formErrors.settings, /SQLite tidak tersedia/);
});

test("kirim backup manual menangani Telegram yang belum dikonfigurasi", async () => {
  const app = createDashboardApp();
  app.withProcessing = async (_message, action) => action();
  app.api = async () => { throw new Error("Telegram belum dikonfigurasi"); };
  await app.sendBackupsNow();
  assert.match(app.formErrors.settings, /Telegram belum dikonfigurasi/);
  assert.equal(app.loading.backups, false);
});

test("Simpan Pengaturan menyimpan settings dan penerima admin yang diubah dalam satu aksi", async () => {
  const app = createDashboardApp();
  const requests = [];
  const notifications = [];
  app.forms.recipients = "628111111111\n628222222222";
  app.recipientsDirty = true;
  app.settingsDirty = true;
  app.withProcessing = async (_message, action) => action();
  app.api = async (url, options) => {
    requests.push({ url, method: options.method, body: JSON.parse(options.body) });
    return {};
  };
  app.loadRecipients = async () => {};
  app.loadStatus = async () => {};
  app.loadReminders = async () => {};
  app.notify = (message) => notifications.push(message);

  await app.saveSettings();

  assert.deepEqual(requests.map((request) => request.url), ["/api/settings", "/api/admin-recipients"]);
  assert.equal(requests[0].method, "PUT");
  assert.equal(requests[1].method, "PUT");
  assert.deepEqual(requests[1].body, { recipients: "628111111111\n628222222222" });
  assert.deepEqual(notifications, ["Pengaturan diperbarui."]);
  assert.equal(app.settingsDirty, false);
  assert.equal(app.recipientsDirty, false);
  assert.equal(app.formErrors.settings, "");
  assert.equal(app.formErrors.recipients, "");
});

test("Simpan Pengaturan tidak menimpa nomor admin ketika daftar belum diedit", async () => {
  const app = createDashboardApp();
  app.forms.recipients = "";
  app.recipientsDirty = false;
  const requests = [];
  app.withProcessing = async (_message, action) => action();
  app.api = async (url) => { requests.push(url); return {}; };
  app.loadStatus = async () => {};
  app.loadReminders = async () => {};
  app.notify = () => {};
  await app.saveSettings();
  assert.deepEqual(requests, ["/api/settings"]);
});

test("kegagalan simpan settings tidak mencoba menyimpan nomor admin dan menjaga editannya", async () => {
  const app = createDashboardApp();
  app.recipientsDirty = true;
  app.settingsDirty = true;
  app.forms.recipients = "628123456789";
  const requests = [];
  app.withProcessing = async (_message, action) => action();
  app.api = async (url) => {
    requests.push(url);
    throw new Error("Settings ditolak");
  };
  await app.saveSettings();
  assert.deepEqual(requests, ["/api/settings"]);
  assert.equal(app.recipientsDirty, true);
  assert.equal(app.settingsDirty, true);
  assert.equal(app.forms.recipients, "628123456789");
  assert.match(app.formErrors.settings, /Settings ditolak/);
});

test("gagal simpan penerima admin mempertahankan editan untuk dicoba ulang", async () => {
  const app = createDashboardApp();
  app.recipientsDirty = true;
  app.settingsDirty = true;
  app.forms.recipients = "628987654321";
  app.withProcessing = async (_message, action) => action();
  const requests = [];
  let failRecipients = true;
  app.api = async (url) => {
    requests.push(url);
    if (url === "/api/admin-recipients" && failRecipients) {
      throw new Error("Tidak bisa mengirim data penerima");
    }
    return {};
  };
  app.loadStatus = async () => {};
  app.loadReminders = async () => {};
  app.loadRecipients = async () => {};
  app.notify = () => {};
  await app.saveSettings();
  assert.deepEqual(requests, ["/api/settings", "/api/admin-recipients"]);
  assert.equal(app.settingsDirty, false);
  assert.equal(app.recipientsDirty, true);
  assert.equal(app.forms.recipients, "628987654321");
  assert.match(app.formErrors.settings, /Pengaturan lain tersimpan, tetapi penerima admin gagal disimpan/);
  assert.match(app.formErrors.recipients, /Tidak bisa mengirim data penerima/);

  failRecipients = false;
  await app.saveSettings();
  assert.equal(app.settingsDirty, false);
  assert.equal(app.recipientsDirty, false);
  assert.equal(app.formErrors.settings, "");
  assert.equal(app.formErrors.recipients, "");
});

test("memuat daftar admin tidak menghapus perubahan nomor yang belum disimpan", async () => {
  const app = createDashboardApp();
  app.api = async (url) => {
    assert.equal(url, "/api/admin-recipients");
    return ["628111111111"];
  };
  app.recipientsDirty = true;
  app.forms.recipients = "628222222222";
  await app.loadRecipients();
  assert.equal(app.forms.recipients, "628222222222");
  app.recipientsDirty = false;
  await app.loadRecipients();
  assert.equal(app.forms.recipients, "628111111111");
});


test("Simpan Pengaturan juga menyimpan ikon tanpa tombol simpan tambahan", async () => {
  const app = createDashboardApp();
  const payload = "data:image/png;base64,AAA=";
  const requests = [];
  app.branding.dirty = true;
  app.branding.pendingDataUrl = payload;
  app.forms.settings.appBrandName = "Emmeril Hotspot";
  app.withProcessing = async (_message, action) => action();
  app.api = async (url, options) => {
    requests.push({ url, method: options.method, body: options.body ? JSON.parse(options.body) : null });
    if (url === "/api/settings/icon") return { hasIcon: true, version: "abc123" };
    return {};
  };
  app.loadStatus = async () => {};
  app.loadReminders = async () => {};
  app.notify = () => {};

  await app.saveSettings();
  assert.deepEqual(requests.map((item) => item.url), ["/api/settings", "/api/settings/icon"]);
  assert.equal(requests[0].body.appBrandName, "Emmeril Hotspot");
  assert.deepEqual(requests[1], { url: "/api/settings/icon", method: "PUT", body: { dataUrl: payload } });
  assert.equal(app.branding.hasIcon, true);
  assert.equal(app.branding.version, "abc123");
  assert.equal(app.branding.pendingDataUrl, "");
  assert.equal(app.branding.dirty, false);
  assert.equal(app.formErrors.appIcon, "");
});

test("gagal menyimpan ikon mempertahankan pratinjau dan bisa dicoba lagi", async () => {
  const app = createDashboardApp();
  const payload = "data:image/png;base64,AAAB";
  app.branding.dirty = true;
  app.branding.pendingDataUrl = payload;
  let failures = 1;
  app.withProcessing = async (_message, action) => action();
  app.api = async (url) => {
    if (url === "/api/settings/icon") {
      if (failures--) throw new Error("Penyimpanan tidak tersedia");
      return { hasIcon: true, version: "brand-v2" };
    }
    return {};
  };
  app.loadStatus = async () => {};
  app.loadReminders = async () => {};
  app.notify = () => {};

  await app.saveSettings();
  assert.equal(app.branding.dirty, true);
  assert.equal(app.branding.pendingDataUrl, payload);
  assert.match(app.formErrors.appIcon, /Penyimpanan tidak tersedia/);
  assert.match(app.formErrors.settings, /ikon aplikasi gagal disimpan/);

  await app.saveSettings();
  assert.equal(app.branding.dirty, false);
  assert.equal(app.branding.hasIcon, true);
  assert.equal(app.formErrors.appIcon, "");
});

test("tombol Hapus ikon menggunakan API DELETE saat Simpan Pengaturan", async () => {
  const app = createDashboardApp();
  const calls = [];
  app.branding.hasIcon = true;
  app.branding.version = "old-icon";
  app.removeAppIcon();
  assert.equal(app.branding.removePending, true);
  assert.equal(app.branding.dirty, true);
  app.withProcessing = async (_message, action) => action();
  app.api = async (url, options) => {
    calls.push([url, options.method]);
    if (url === "/api/settings/icon") return { hasIcon: false, version: "" };
    return {};
  };
  app.loadStatus = async () => {};
  app.loadReminders = async () => {};
  app.notify = () => {};
  await app.saveSettings();
  assert.deepEqual(calls, [["/api/settings", "PUT"], ["/api/settings/icon", "DELETE"]]);
  assert.equal(app.branding.hasIcon, false);
  assert.equal(app.branding.dirty, false);
});

test("laporan pelanggan membedakan metode tiap transaksi dan tidak menebak riwayat lama", () => {
  const app = createDashboardApp();
  app.revenueDateFrom = "2026-10-01";
  app.revenueDateTo = "2026-10-31";
  app.contacts = [{
    id: "payment-method-report",
    name: "Pelanggan Paket",
    paymentMonths: {},
    activePeriodPurchases: [
      { id: "bank", paymentProvider: "manual", paymentMethod: "bank_transfer" },
      { id: "cash", paymentProvider: "manual", paymentMethod: "cash" },
      { id: "old", paymentProvider: "manual" },
      { id: "online", paymentProvider: "midtrans" },
    ].map((purchase) => ({
      ...purchase,
      amount: 100000,
      purchasedAt: "2026-10-13T03:00:00.000Z",
      activeUntil: "2026-11-13T03:00:00.000Z",
    })),
  }];
  assert.equal(app.revenueTotal, 400000);
  assert.deepEqual({ ...app.revenuePaymentTotals }, { cash: 100000, bank_transfer: 100000, midtrans: 100000, unknown: 100000 });
  for (const [method, label] of [
    ["bank_transfer", "Transfer Bank"],
    ["cash", "Tunai (Cash)"],
    ["midtrans", "Online (Midtrans)"],
  ]) {
    app.filters.revenue.paymentMethod = method;
    assert.equal(app.filteredRevenueEntries.length, 1);
    assert.equal(app.getRevenuePaymentMethodLabel(app.filteredRevenueEntries[0].paymentMethod), label);
  }
  app.filters.revenue.paymentMethod = "ALL";
  assert.equal(app.filteredRevenueEntries.length, 4);
  assert.ok(app.filteredRevenueEntries.some((entry) => entry.paymentMethod === "unknown"));
  app.filters.revenue.search = "Tunai";
  assert.equal(app.filteredRevenueEntries.length, 1);
  assert.equal(app.filteredRevenueEntries[0].paymentMethod, "cash");
});
