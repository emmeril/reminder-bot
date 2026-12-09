const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { afterEach, test } = require("node:test");

const AuthManager = require("../src/auth-manager");
const { MidtransService, WebServer } = require("../src/app");
const { ReminderScheduler } = require("../src/schedulers");
const { CONFIG, PAYMENT_STATUS, PAYMENT_TYPES } = require("../src/config");

const originalAuthConfig = {
  WEB_API_KEY: CONFIG.WEB_API_KEY,
  TELEGRAM_BOT_TOKEN: CONFIG.TELEGRAM_BOT_TOKEN,
  TELEGRAM_CHAT_IDS: CONFIG.TELEGRAM_CHAT_IDS,
  DB_STORAGE: CONFIG.DB_STORAGE,
  AUTH_USERNAME: CONFIG.AUTH_USERNAME,
  AUTH_PASSWORD: CONFIG.AUTH_PASSWORD,
  SESSION_SECRET: CONFIG.SESSION_SECRET,
  SESSION_COOKIE_SECURE: CONFIG.SESSION_COOKIE_SECURE,
  PUBLIC_ORIGIN: CONFIG.PUBLIC_ORIGIN,
  HOST: CONFIG.HOST,
  PORT: CONFIG.PORT,
  MIDTRANS_ENABLED: CONFIG.MIDTRANS_ENABLED,
  MIDTRANS_IS_PRODUCTION: CONFIG.MIDTRANS_IS_PRODUCTION,
  MIDTRANS_SERVER_KEY: CONFIG.MIDTRANS_SERVER_KEY,
  MIDTRANS_FINISH_URL: CONFIG.MIDTRANS_FINISH_URL,
  AUTH_MAX_LOGIN_ATTEMPTS: CONFIG.AUTH_MAX_LOGIN_ATTEMPTS,
  AUTH_LOGIN_LOCKOUT: CONFIG.AUTH_LOGIN_LOCKOUT,
};
const openServers = [];

afterEach(async () => {
  Object.assign(CONFIG, originalAuthConfig);
  await Promise.all(openServers.splice(0).map((server) => new Promise((resolve, reject) => {
    server.closeAllConnections?.();
    server.close((error) => (error ? reject(error) : resolve()));
  })));
});

async function startServer(dataManager = {}, notificationBot = {}, mikrotikService = {}, hotspotReactivationScheduler = {}, midtransService = null, voucherRevenueSyncScheduler = null, reminderScheduler = null) {
  const activityLog = { push() {}, list: () => [] };
  const authManager = new AuthManager(activityLog);
  if (!mikrotikService.getHotspotProfiles) mikrotikService.getHotspotProfiles = async () => [];
  const server = new WebServer(
    {
      getTransportStatus: async () => ({}),
      getStatus: () => ({}),
      setProvider: async () => ({}),
      reconnect: async () => ({}),
      testConnection: async () => ({}),
      checkPhoneNumber: async (phoneNumber) => ({ phoneNumber, registered: true }),
      sendMessage: async () => ({ provider: "baileys", messageId: "test" }),
      ...notificationBot,
    },
    {
      getSettings: () => ({ dashboardTitle: "Test" }),
      getTimezone: () => "Asia/Jakarta",
      ...dataManager,
    },
    {},
    activityLog,
    reminderScheduler || { isProcessing: false, processDueReminders: async () => {} },
    authManager,
    mikrotikService,
    { isProcessing: false, ...hotspotReactivationScheduler },
    midtransService,
    voucherRevenueSyncScheduler
  ).app.listen(0, "127.0.0.1");
  openServers.push(server);
  await new Promise((resolve) => server.once("listening", resolve));
  const address = server.address();
  return `http://127.0.0.1:${address.port}`;
}

async function login(baseUrl) {
  Object.assign(CONFIG, {
    AUTH_USERNAME: "operator",
    AUTH_PASSWORD: "test-password",
    SESSION_SECRET: "test-session-secret",
  });
  const response = await fetch(`${baseUrl}/api/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username: "operator", password: "test-password" }),
  });
  assert.equal(response.status, 200);
  return response.headers.get("set-cookie").split(";", 1)[0];
}

test("halaman login memakai aset lokal dan mengirim CSP", async () => {
  const baseUrl = await startServer();
  const response = await fetch(`${baseUrl}/login`);
  const html = await response.text();

  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-security-policy"), /default-src 'self'/);
  assert.doesNotMatch(html, /https:\/\//);
  assert.match(html, /\/vendor\/alpine\.min\.js/);
});

test("versi CSS kotak keluar berubah ketika isi stylesheet berubah", async (t) => {
  const originalPublicPath = CONFIG.PUBLIC_PATH;
  const publicPath = await fs.mkdtemp(path.join(os.tmpdir(), "reminder-outbox-styles-"));
  CONFIG.PUBLIC_PATH = publicPath;
  t.after(async () => {
    CONFIG.PUBLIC_PATH = originalPublicPath;
    await fs.rm(publicPath, { recursive: true, force: true });
  });
  const baseUrl = await startServer();
  const cookie = await login(baseUrl);
  const versions = [];

  for (const css of ["body { color: black; }", "body { color: green; }"]) {
    await fs.writeFile(path.join(publicPath, "whatsapp-outbox.css"), css);
    const page = await fetch(`${baseUrl}/transport/outbox`, { headers: { cookie } });
    assert.equal(page.status, 200);
    assert.equal(page.headers.get("cache-control"), "no-store");
    const version = crypto.createHash("sha256").update(css).digest("hex").slice(0, 12);
    const stylesheet = `/public/whatsapp-outbox.css?v=${version}`;
    assert.ok((await page.text()).includes(`href="${stylesheet}"`));

    const response = await fetch(`${baseUrl}${stylesheet}`);
    assert.equal(response.status, 200);
    assert.match(response.headers.get("cache-control"), /immutable/);
    assert.equal(await response.text(), css);
    versions.push(version);
  }
  assert.notEqual(...versions);
});

test("halaman login membedakan akses administrator dan pelanggan", async () => {
  const baseUrl = await startServer({
    getSettings: () => ({ dashboardTitle: "Dashboard Test", companyName: "ISP Test" }),
  });
  const [adminResponse, customerResponse] = await Promise.all([
    fetch(`${baseUrl}/login`),
    fetch(`${baseUrl}/pelanggan/login`),
  ]);
  const [adminHtml, customerHtml] = await Promise.all([
    adminResponse.text(),
    customerResponse.text(),
  ]);

  assert.equal(adminResponse.status, 200);
  assert.equal(customerResponse.status, 200);
  assert.match(adminHtml, /Akses administrator/);
  assert.match(adminHtml, /Masuk sebagai admin/);
  assert.match(adminHtml, /username administrator/);
  assert.match(customerHtml, /Login Pelanggan/);
  assert.match(customerHtml, /Masuk ke portal pelanggan/);
  assert.match(customerHtml, /placeholder="Masukkan username"/);
  assert.match(customerHtml, /placeholder="Masukkan password"/);
  assert.doesNotMatch(customerHtml, /Username akun pelanggan/);
  assert.doesNotMatch(customerHtml, /Password akun pelanggan/);
  assert.match(customerHtml, /Akun ini berbeda dari akun hotspot/);
  assert.doesNotMatch(customerHtml, /Login administrator/);
  assert.doesNotMatch(adminHtml, /Akun ini berbeda dari akun hotspot/);
});

test("dashboard memakai fingerprint CSS terbaru agar cache immutable tidak menyimpan tampilan lama", async () => {
  const baseUrl = await startServer();
  const cookie = await login(baseUrl);
  const response = await fetch(baseUrl + "/dashboard", { headers: { cookie } });
  const html = await response.text();
  const styles = await fs.readFile(path.join(CONFIG.PUBLIC_PATH, "styles.css"));
  const version = crypto.createHash("sha256").update(styles).digest("hex").slice(0, 12);

  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.ok(html.includes('href="/public/styles.css?v=' + version + '"'));
  assert.doesNotMatch(html, /__DASHBOARD_STYLES_VERSION__/);

  const cssResponse = await fetch(baseUrl + "/public/styles.css?v=" + version);
  assert.equal(cssResponse.status, 200);
  assert.equal(cssResponse.headers.get("cache-control"), "public, max-age=31536000, immutable");
  assert.match(await cssResponse.text(), /\.customer-hotspot-table th:nth-child\(14\) \{ width: 10%; \}/);
});

test("aset dashboard berversi disimpan di cache dan aset tanpa versi divalidasi ulang", async () => {
  const baseUrl = await startServer();
  for (const scriptPath of [
    "app.js",
    "dashboard/state.js",
    "dashboard/ui.js",
    "dashboard/customer-revenue.js",
    "dashboard/selectors.js",
    "dashboard/data.js",
    "dashboard/actions.js",
    "styles.css",
    "interface.css",
  ]) {
    const response = await fetch(`${baseUrl}/public/${scriptPath}?v=test`);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "public, max-age=31536000, immutable");
    const unversioned = await fetch(`${baseUrl}/public/${scriptPath}`);
    assert.equal(unversioned.headers.get("cache-control"), "public, max-age=0, must-revalidate");
    const revalidated = await fetch(`${baseUrl}/public/${scriptPath}`, {
      cache: "no-cache",
      headers: { "if-none-match": unversioned.headers.get("etag") },
    });
    assert.equal(revalidated.status, 304);
  }
});

test("pencarian akun hotspot memerlukan autentikasi dan memisahkan lookup terbatas dari daftar lengkap", async () => {
  const lookups = [];
  let fullReads = 0;
  const baseUrl = await startServer({}, {}, {
    getHotspotUsers: async () => { fullReads += 1; return [{ username: "semua" }]; },
    searchHotspotUsers: async (query, limit) => {
      lookups.push({ query, limit });
      return [{ username: "rumah" }];
    },
  });
  const url = `${baseUrl}/api/mikrotik/hotspot-users?limit=30&q=rumah`;
  assert.equal((await fetch(url)).status, 401);
  assert.equal(lookups.length, 0);
  const cookie = await login(baseUrl);
  const response = await fetch(url, { headers: { cookie } });
  assert.equal(response.status, 200);
  assert.deepEqual((await response.json()).data, [{ username: "rumah" }]);
  assert.deepEqual(lookups, [{ query: "rumah", limit: "30" }]);
  assert.equal(fullReads, 0);
  const full = await fetch(`${baseUrl}/api/mikrotik/hotspot-users`, { headers: { cookie } });
  assert.equal((await full.json()).data[0].username, "semua");
  assert.equal(fullReads, 1);
});

test("endpoint sesi Hotspot aktif hanya dapat dibaca administrator", async () => {
  let reads = 0;
  const snapshot = { users: [{ id: "*1", username: "online", address: "192.0.2.1", profile: "Harian" }], router: "primary", checkedAt: "2026-11-17T00:00:00.000Z" };
  const baseUrl = await startServer({}, {}, {
    getActiveHotspotUsers: async () => { reads += 1; return snapshot; },
  });
  const url = `${baseUrl}/api/mikrotik/active-users`;
  assert.equal((await fetch(url)).status, 401);
  assert.equal(reads, 0);
  const cookie = await login(baseUrl);
  const response = await fetch(url, { headers: { cookie } });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.deepEqual((await response.json()).data, snapshot);
  assert.equal(reads, 1);
});

test("API reminder hanya menyediakan akses baca untuk jadwal otomatis", async () => {
  const baseUrl = await startServer({ getSortedReminders: () => [] });
  const cookie = await login(baseUrl);
  const readResponse = await fetch(`${baseUrl}/api/reminders`, {
    headers: { cookie },
  });

  assert.equal(readResponse.status, 200);

  for (const [method, pathname] of [
    ["POST", "/api/reminders"],
    ["PUT", "/api/reminders/reminder-1"],
    ["DELETE", "/api/reminders/reminder-1"],
  ]) {
    const response = await fetch(`${baseUrl}${pathname}`, {
      method,
      headers: { cookie, "content-type": "application/json" },
      body: method === "DELETE" ? undefined : JSON.stringify({}),
    });
    assert.equal(response.status, 404);
  }
});

test("API reminder menampilkan template terbaru setelah simpan tanpa mengubah snapshot dan riwayat", async () => {
  let settings = { hotspotIsolationGraceDays: 3 };
  const dueAt = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
  const reminders = [
    { id: "active", contactId: "regular", reminderKind: "ACTIVE_PERIOD_EXPIRY", templateName: "PaketPrabayar" },
    { id: "prepaid", contactId: "prepaid", reminderKind: "ACTIVE_PERIOD_EXPIRY", templateName: "PaketPrabayar" },
    { id: "paid", contactId: "paid", reminderKind: "BILLING", templateName: "Penagihan.txt", message: "*Status pembayaran: LUNAS*" },
    { id: "custom", contactId: "regular", reminderKind: "ACTIVE_PERIOD_EXPIRY", templateName: "Khusus.txt", messageSource: "Khusus {{name}}" },
    { id: "processing", contactId: "regular", reminderKind: "ACTIVE_PERIOD_EXPIRY", templateName: "PaketPrabayar", processingAt: dueAt },
    { id: "attempted", contactId: "regular", reminderKind: "ACTIVE_PERIOD_EXPIRY", templateName: "PaketPrabayar", deliveryAttemptedAt: dueAt },
  ].map((reminder) => ({
    reminderDateTime: dueAt,
    message: "Salinan lama",
    messageSource: "Salinan lama",
    ...reminder,
  }));
  const snapshot = structuredClone(reminders);
  const history = [{ ...reminders[0], id: "sent", message: "Pesan yang sudah terkirim" }];
  const dataManager = {
    getSettings: () => settings,
    getTimezone: () => "Asia/Jakarta",
    updateSettings: async (payload) => (settings = { ...settings, ...payload }),
    getSortedReminders: () => reminders,
    getSentReminders: () => history,
    getResolvedReminderContact: (reminder) => ({
      name: "Pelanggan",
      billingCycle: "PREPAID",
      subscriptionType: "RECURRING",
      currentPaymentStatus: reminder.contactId === "paid" ? "PAID" : "UNPAID",
      monthlyPaymentAmount: 0,
    }),
  };
  const scheduler = new ReminderScheduler({}, dataManager, { push() {} });
  const baseUrl = await startServer(dataManager, {}, {}, {}, null, null, scheduler);
  const cookie = await login(baseUrl);
  const saved = await fetch(`${baseUrl}/api/settings`, {
    method: "PUT",
    headers: { cookie, "content-type": "application/json" },
    body: JSON.stringify({
      prepaidPackageReminderMessageTemplate: "Prabayar baru {{name}}",
      gracePeriodReminderMessageTemplate: "Masa tenggang baru {{name}}",
    }),
  });
  assert.equal(saved.status, 200);

  const response = await fetch(`${baseUrl}/api/reminders`, { headers: { cookie } });
  assert.equal(response.status, 200);
  const { data } = await response.json();
  const messages = Object.fromEntries(data.map((reminder) => [reminder.id, reminder.message]));
  assert.equal(messages.active, "Prabayar baru Pelanggan");
  assert.equal(messages.prepaid, "Prabayar baru Pelanggan");
  assert.equal(messages.custom, "Khusus Pelanggan");
  assert.equal(messages.paid, "*Status pembayaran: LUNAS*");
  assert.equal(messages.processing, "Salinan lama");
  assert.equal(messages.attempted, "Salinan lama");
  assert.deepEqual(reminders, snapshot);

  const historyResponse = await fetch(`${baseUrl}/api/reminders/sent`, { headers: { cookie } });
  assert.equal(historyResponse.status, 200);
  assert.deepEqual((await historyResponse.json()).data, history);
});

test("permintaan favicon tidak menghasilkan error 404 di browser", async () => {
  const baseUrl = await startServer();
  const response = await fetch(`${baseUrl}/favicon.ico`);

  assert.equal(response.status, 204);
});

test("API Netwatch menggabungkan AP dengan pelanggan terkait", async () => {
  CONFIG.WEB_API_KEY = "test-api-key";
  const baseUrl = await startServer({
    getContacts: () => [
      { id: "one", name: "Satu", phoneNumber: "628111111111", linkedApHost: "AP-A.LOCAL" },
      { id: "two", name: "Dua", phoneNumber: "628222222222", linkedApHost: "ap-a.local" },
      { id: "missing", name: "Hilang", phoneNumber: "628333333333", linkedApHost: "ap-hilang.local" },
      { id: "none", name: "Belum Terhubung", phoneNumber: "628444444444", linkedApHost: "" },
    ],
  }, {}, {
    getNetwatchStatus: async () => [
      { id: "*1", host: "ap-a.local", status: "UP" },
      { id: "*2", host: "ap-kosong.local", status: "DOWN" },
    ],
  });

  const response = await fetch(`${baseUrl}/api/mikrotik/netwatch`, {
    headers: { "x-api-key": CONFIG.WEB_API_KEY },
  });
  const payload = await response.json();

  assert.equal(response.status, 200);
  const linked = payload.data.find((monitor) => monitor.host === "ap-a.local");
  const unlinked = payload.data.find((monitor) => monitor.host === "ap-kosong.local");
  const missing = payload.data.find((monitor) => monitor.host === "ap-hilang.local");
  assert.equal(linked.customerCount, 2);
  assert.equal(linked.linkStatus, "LINKED");
  assert.deepEqual(linked.linkedContacts.map((contact) => contact.name), ["Dua", "Satu"]);
  assert.equal(unlinked.linkStatus, "UNLINKED");
  assert.equal(missing.status, "MISSING");
  assert.equal(missing.linkStatus, "MISSING");
  assert.equal(missing.availableInNetwatch, false);
});

test("API menyaring profile pelanggan dan menolak penggunaan silang profile voucher", async () => {
  CONFIG.WEB_API_KEY = "test-api-key";
  let mutations = 0;
  const baseUrl = await startServer({
    getContacts: () => [{ mikrotikProfile: "Paket-Uji" }],
    getContact: () => ({ id: "kontak", mikrotikProfile: "Paket-Uji" }),
    addContact: async () => { mutations += 1; },
    prepareContactUpdate: async () => { mutations += 1; },
    updateSettings: async () => { mutations += 1; },
  }, {}, {
    getHotspotProfiles: async () => [
      { name: "Paket-Uji", rateLimit: "10M/10M", isVoucher: false },
      { name: "Voucher-Uji", isVoucher: true },
    ],
    saveVoucherProfile: async () => { mutations += 1; },
  });
  const request = (path, method = "GET", body) => fetch(`${baseUrl}${path}`, {
    method,
    headers: { "x-api-key": "test-api-key", "content-type": "application/json" },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });

  const profiles = await request("/api/mikrotik/profiles");
  assert.deepEqual((await profiles.json()).data, [{ name: "Paket-Uji", rateLimit: "10M/10M" }]);
  const rate = await request("/api/settings", "PUT", { profileMonthlyAmounts: { "VOUCHER-UJI": 10000 } });
  assert.equal(rate.status, 409);
  assert.match((await rate.json()).error, /tarif pelanggan/);
  const assign = { name: "Uji", phoneNumber: "6281234567896", mikrotikUsername: "uji", mikrotikProfile: "voucher-uji" };
  for (const [path, method] of [["/api/contacts", "POST"], ["/api/contacts/kontak", "PUT"], ["/api/contacts/kontak/hotspot", "POST"]]) {
    const rejected = await request(path, method, assign);
    assert.equal(rejected.status, 409);
    assert.match((await rejected.json()).error, /profile voucher/i);
  }
  const conversion = await request("/api/mikrotik/voucher-profiles", "POST", {
    name: "Paket-Uji", originalName: "Paket-Uji", expiredMode: "rem", validity: "1d",
  });
  assert.equal(conversion.status, 409);
  assert.match((await conversion.json()).error, /dipakai pelanggan/);
  assert.equal(mutations, 0);
});

test("API hapus profile voucher menolak akses tanpa autentikasi dan profile pelanggan", async () => {
  CONFIG.WEB_API_KEY = "test-api-key";
  const deletions = [];
  const baseUrl = await startServer({
    getContacts: () => [{ mikrotikProfile: "Uji Pelanggan" }],
  }, {}, {
    deleteVoucherProfile: async (target) => {
      deletions.push(target);
      return { name: target.name, schedulerRemoved: true };
    },
  });
  const request = (name, authorized = true) => fetch(`${baseUrl}/api/mikrotik/voucher-profiles/*A`, {
    method: "DELETE",
    headers: { "content-type": "application/json", ...(authorized ? { "x-api-key": "test-api-key" } : {}) },
    body: JSON.stringify({ name, router: "primary" }),
  });

  assert.equal((await request("Uji Voucher", false)).status, 401);
  const used = await request("Uji Pelanggan");
  assert.equal(used.status, 409);
  assert.match((await used.json()).error, /masih dipakai pelanggan/);
  assert.deepEqual(deletions, []);

  const deleted = await request("Uji Voucher");
  assert.equal(deleted.status, 200);
  assert.deepEqual((await deleted.json()).data, { name: "Uji Voucher", schedulerRemoved: true });
  assert.deepEqual(deletions, [{ id: "*A", name: "Uji Voucher", router: "primary" }]);
});

test("API voucher memuat server dan membuat batch melalui MikroTik", async () => {
  CONFIG.WEB_API_KEY = "test-api-key";
  let receivedPayload = null;
  let removedStoredVoucher = null;
  let resetStoredVoucher = null;
  let receivedHistoryOptions = null;
  let receivedRevenueRange = null;
  const baseUrl = await startServer({
    getVoucherBatch: (batchId) => (batchId === "batch-lama" ? {
      batchId,
      vouchers: [{ username: "lama-1", password: "password-1" }],
    } : null),
    removeVoucherFromBatch: async (batchId, username) => {
      removedStoredVoucher = { batchId, username };
      return { batchId, username, batchRemoved: false, remaining: 1 };
    },
  }, {}, {
    getHotspotServers: async () => ["hotspot-utama"],
    getHotspotVoucherBatches: async (options) => {
      receivedHistoryOptions = options;
      return [{
      batchId: "batch-lama",
      quantity: 2,
      profile: "100M",
      server: "all",
      vouchers: [
        { username: "lama-1", password: "password-1" },
        { username: "lama-2", password: "password-2" },
      ],
      }];
    },
    getVoucherProfileStats: async () => ({
      summary: { total: 2, used: 1, unused: 1 },
      profiles: [{ profile: "100M", total: 2, used: 1, unused: 1 }],
    }),
    getVoucherRevenueReport: async ({ dateFrom, dateTo }) => {
      receivedRevenueRange = { dateFrom, dateTo };
      return {
        dateFrom,
        dateTo,
        summary: { revenue: 40000, costPrice: 25000, commission: 15000, quantity: 1, profiles: 1 },
        profileSummary: [{ profile: "100M", quantity: 1, revenue: 40000, costPrice: 25000, commission: 15000 }],
        entries: [{ id: "*1", username: "voucher-api", profile: "100M", amount: 40000, costPrice: 25000, commission: 15000 }],
      };
    },
    deleteHotspotVoucher: async ({ batchId, username }) => ({
      batchId,
      username,
      removedUsers: 1,
      activeSessionsKilled: 0,
      alreadyAbsent: false,
    }),
    resetHotspotVoucherMac: async ({ batchId, username }) => {
      resetStoredVoucher = { batchId, username };
      return {
        batchId,
        username,
        previousMacAddress: "AA:BB:CC:DD:EE:FF",
        activeSessionsKilled: 1,
        alreadyReset: false,
      };
    },
    createHotspotVouchers: async (payload) => {
      receivedPayload = payload;
      return {
        batchId: "batch-test",
        quantity: 1,
        profile: payload.profile,
        server: payload.server,
        vouchers: [{ username: payload.username, password: payload.password }],
      };
    },
  });
  const headers = { "x-api-key": CONFIG.WEB_API_KEY, "content-type": "application/json" };

  const serverResponse = await fetch(`${baseUrl}/api/mikrotik/hotspot-servers`, { headers });
  const serverPayload = await serverResponse.json();
  assert.equal(serverResponse.status, 200);
  assert.deepEqual(serverPayload.data, ["hotspot-utama"]);

  const historyResponse = await fetch(`${baseUrl}/api/mikrotik/voucher-batches?limit=20`, { headers });
  const historyPayload = await historyResponse.json();
  assert.equal(historyResponse.status, 200);
  assert.equal(historyPayload.data.length, 1);
  assert.equal(historyPayload.data[0].vouchers.length, 2);
  assert.equal(receivedHistoryOptions.limit, 20);

  const allHistoryResponse = await fetch(`${baseUrl}/api/mikrotik/voucher-batches?limit=all`, { headers });
  const allHistoryPayload = await allHistoryResponse.json();
  assert.equal(allHistoryResponse.status, 200);
  assert.equal(allHistoryPayload.data.length, 1);
  assert.equal(receivedHistoryOptions.limit, "all");

  const statsResponse = await fetch(`${baseUrl}/api/mikrotik/voucher-stats`, { headers });
  const statsPayload = await statsResponse.json();
  assert.equal(statsResponse.status, 200);
  assert.deepEqual(statsPayload.data.summary, { total: 2, used: 1, unused: 1 });

  const revenueResponse = await fetch(`${baseUrl}/api/mikrotik/voucher-revenue?from=2026-11-01&to=2026-11-30`, { headers });
  const revenuePayload = await revenueResponse.json();
  assert.equal(revenueResponse.status, 200);
  assert.deepEqual(revenuePayload.data.summary, { revenue: 40000, costPrice: 25000, commission: 15000, quantity: 1, profiles: 1 });
  assert.deepEqual(receivedRevenueRange, { dateFrom: "2026-11-01", dateTo: "2026-11-30" });
  assert.equal(revenuePayload.data.dateFrom, "2026-11-01");
  assert.equal(revenuePayload.data.dateTo, "2026-11-30");

  const resetDeviceResponse = await fetch(`${baseUrl}/api/mikrotik/voucher-batches/batch-lama/vouchers/lama-1/reset-device`, {
    method: "POST",
    headers,
  });
  const resetDevicePayload = await resetDeviceResponse.json();
  assert.equal(resetDeviceResponse.status, 200);
  assert.equal(resetDevicePayload.data.activeSessionsKilled, 1);
  assert.deepEqual(resetStoredVoucher, { batchId: "batch-lama", username: "lama-1" });

  const createResponse = await fetch(`${baseUrl}/api/mikrotik/vouchers`, {
    method: "POST",
    headers,
    body: JSON.stringify({
      generationType: "SINGLE",
      username: "voucher-api",
      password: "password-api",
      profile: "100M",
      server: "hotspot-utama",
    }),
  });
  const createPayload = await createResponse.json();

  assert.equal(createResponse.status, 200);
  assert.equal(createPayload.data.quantity, 1);
  assert.equal(receivedPayload.username, "voucher-api");
  assert.equal(receivedPayload.profile, "100M");

  const deleteResponse = await fetch(`${baseUrl}/api/mikrotik/voucher-batches/batch-lama/vouchers/lama-1`, {
    method: "DELETE",
    headers,
  });
  const deletePayload = await deleteResponse.json();
  assert.equal(deleteResponse.status, 200);
  assert.equal(deletePayload.data.removedUsers, 1);
  assert.deepEqual(removedStoredVoucher, { batchId: "batch-lama", username: "lama-1" });
});

test("API voucher memisahkan arsip dan mempertahankannya ketika MikroTik tidak tersambung", async () => {
  const { DataManager, MikrotikService } = require("../src/app");
  CONFIG.WEB_API_KEY = "test-api-key";
  const manager = new DataManager({ push() {} });
  manager.saveVoucherBatches = async () => {};
  manager.voucherBatches.set("batch-lama", { batchId: "batch-lama", vouchers: [
    { username: "sudah", password: "tersimpan", used: true },
  ] });
  let connected = true;
  const service = new MikrotikService({ push() {} });
  service.withConnection = async (operation) => {
    if (!connected) throw new Error("koneksi putus");
    return operation({ menu: () => ({ print: async () => [] }) });
  };
  const baseUrl = await startServer({
    getVoucherBatches: (...args) => manager.getVoucherBatches(...args),
    storeVoucherBatches: (...args) => manager.storeVoucherBatches(...args),
  }, {}, service);
  const headers = { "x-api-key": CONFIG.WEB_API_KEY };
  for (const online of [true, false]) {
    connected = online;
    const activeResponse = await fetch(`${baseUrl}/api/mikrotik/voucher-batches`, { headers });
    assert.equal(activeResponse.status, 200);
    assert.deepEqual((await activeResponse.json()).data, []);
    for (const scope of ["archived", "all"]) {
      const response = await fetch(`${baseUrl}/api/mikrotik/voucher-batches?scope=${scope}`, { headers });
      assert.equal(response.status, 200);
      const [batch] = (await response.json()).data;
      assert.equal(batch.vouchers[0].archived, true);
      assert.equal(batch.vouchers[0].password, "tersimpan");
    }
  }
  const invalid = await fetch(`${baseUrl}/api/mikrotik/voucher-batches?scope=invalid`, { headers });
  assert.equal(invalid.status, 400);
});

test("API hapus arsip bekerja saat MikroTik offline dan arsip tidak kembali setelah sinkronisasi", async () => {
  const { DataManager } = require("../src/app");
  CONFIG.WEB_API_KEY = "test-api-key";
  const manager = new DataManager({ push() {} });
  const archivedBatch = { batchId: "batch-arsip", vouchers: [
    { username: "voucher-lama", password: "rahasia", archived: true },
  ] };
  const activeBatch = { batchId: "batch-baru", vouchers: [{ username: "voucher-lama", password: "rahasia-baru" }] };
  const usage = { id: "penjualan-lama", batchId: "batch-arsip", username: "voucher-lama", amount: 5000 };
  await manager.storeVoucherBatches([archivedBatch, activeBatch]);
  manager.voucherRevenueEntries.set(usage.id, usage);
  let routerDeletes = 0;
  let connected = false;
  const baseUrl = await startServer({
    getVoucherBatch: (...args) => manager.getVoucherBatch(...args),
    getVoucherBatches: (...args) => manager.getVoucherBatches(...args),
    hasVoucherBatchHistory: () => manager.hasVoucherBatchHistory(),
    storeVoucherBatches: (...args) => manager.storeVoucherBatches(...args),
    removeVoucherFromBatch: (...args) => manager.removeVoucherFromBatch(...args),
  }, {}, {
    getHotspotVoucherBatches: async () => {
      if (!connected) throw new Error("MikroTik offline");
      return [archivedBatch, { ...archivedBatch, vouchers: [{ username: "Voucher-Lama" }] }];
    },
    deleteHotspotVoucher: async () => {
      routerDeletes += 1;
      throw new Error("MikroTik offline");
    },
  });
  const headers = { "x-api-key": CONFIG.WEB_API_KEY };
  const archivedUrl = (batchId) => `${baseUrl}/api/mikrotik/voucher-batches/${batchId}/vouchers/voucher-lama?scope=archived`;
  const activeResponse = await fetch(archivedUrl("batch-baru"), { method: "DELETE", headers });
  assert.equal(activeResponse.status, 409);

  const response = await fetch(archivedUrl("batch-arsip"), { method: "DELETE", headers });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).data.batchRemoved, true);
  assert.equal(routerDeletes, 0);
  assert.equal(manager.getVoucherBatch("batch-arsip"), null);
  assert.deepEqual(manager.getVoucherRevenueEntries(), [usage]);
  assert.deepEqual(manager.getVoucherBatch("batch-baru").vouchers, activeBatch.vouchers);
  await manager.removeVoucherFromBatch("batch-baru", "voucher-lama");

  for (const online of [false, true]) {
    connected = online;
    const history = await fetch(`${baseUrl}/api/mikrotik/voucher-batches?scope=all`, { headers });
    assert.equal(history.status, 200);
    assert.deepEqual((await history.json()).data, []);
  }
});

test("bulk delete voucher menjaga lingkup arsip dan kepemilikan akun MikroTik", async () => {
  const { DataManager, MikrotikService } = require("../src/app");
  CONFIG.WEB_API_KEY = "test-api-key";
  const manager = new DataManager({ push() {} });
  const batchId = "batch-delete";
  const originalBatch = { batchId, vouchers: [
    { username: "arsip-1", archived: true }, { username: "arsip-2", archived: true },
    { username: "aktif-1" }, { username: "aktif-2" }, { username: "dipakai-ulang" },
  ] };
  await manager.storeVoucherBatches([originalBatch]);
  const sale = { id: "sale", batchId, username: "arsip-1", amount: 5000 };
  manager.voucherRevenueEntries.set(sale.id, sale);
  const users = [
    { ".id": "*1", name: "aktif-1", comment: `vc|${batchId}|Uji` },
    { ".id": "*2", name: "aktif-2", comment: `voucher-${batchId} Uji` },
    { ".id": "*3", name: "dipakai-ulang", comment: "vc|batch-lain|Uji" },
  ];
  const removedSessions = [];
  const service = new MikrotikService({ push() {} });
  let connections = 0;
  service.withConnection = async (action) => {
    connections += 1;
    return action({
      menu: (menu) => menu === "/ip/hotspot/user" ? {
        print: async () => users.slice(),
        remove: async (id) => users.splice(users.findIndex((user) => user[".id"] === id), 1),
      } : {
        print: async () => users.map((user) => ({ ".id": user[".id"], user: user.name })),
        remove: async (id) => removedSessions.push(id),
      },
    });
  };
  const baseUrl = await startServer({
    getVoucherBatch: (id) => manager.getVoucherBatch(id),
    removeVouchersFromBatches: (targets) => manager.removeVouchersFromBatches(targets),
  }, {}, service);
  const headers = { "x-api-key": CONFIG.WEB_API_KEY, "content-type": "application/json" };
  const submit = (scope, usernames) => fetch(`${baseUrl}/api/mikrotik/voucher-batches/bulk-delete`, {
    method: "POST", headers,
    body: JSON.stringify({ scope, vouchers: usernames.map((username) => ({ batchId, username })) }),
  });
  const finish = async (response) => {
    assert.equal(response.status, 202);
    let { data: job } = await response.json();
    for (let attempt = 0; attempt < 20 && !["COMPLETED", "FAILED"].includes(job.status); attempt += 1) {
      const status = await fetch(`${baseUrl}/api/jobs/${job.id}`, { headers });
      ({ data: job } = await status.json());
    }
    assert.equal(job.status, "COMPLETED", job.error);
    return job.result;
  };

  assert.equal((await submit("all", ["arsip-1"])).status, 400);
  const archived = await finish(await submit("archived", ["arsip-1", "ARSIP-1", "arsip-2", "aktif-1"]));
  assert.deepEqual(archived.deleted.map((voucher) => voucher.username), ["arsip-1", "arsip-2"]);
  assert.deepEqual(archived.failed.map((voucher) => voucher.username), ["aktif-1"]);
  assert.equal(connections, 0);
  assert.deepEqual(manager.getVoucherRevenueEntries(), [sale]);

  const saveVoucherBatches = manager.saveVoucherBatches;
  manager.saveVoucherBatches = async () => { throw new Error("gagal menyimpan"); };
  const incomplete = await finish(await submit("active", ["aktif-1", "aktif-2"]));
  assert.equal(incomplete.deleted.length, 0);
  assert.equal(incomplete.failed.length, 2);
  assert.match(incomplete.failed[0].error, /Penghapusan riwayat gagal disimpan/);
  assert.equal(manager.getVoucherBatch(batchId).vouchers.length, 3);

  manager.saveVoucherBatches = saveVoucherBatches;
  const active = await finish(await submit("active", ["aktif-1", "aktif-2", "dipakai-ulang"]));
  assert.deepEqual(active.deleted.map((voucher) => voucher.username), ["aktif-1", "aktif-2"]);
  assert.deepEqual(active.failed.map((voucher) => voucher.username), ["dipakai-ulang"]);
  assert.deepEqual(removedSessions, ["*1", "*2"]);
  assert.deepEqual(users.map((user) => user.name), ["dipakai-ulang"]);
  assert.equal(connections, 2);
  await manager.storeVoucherBatches([originalBatch]);
  assert.deepEqual(manager.getVoucherBatch(batchId).vouchers.map((voucher) => voucher.username), ["dipakai-ulang"]);
});

test("API laporan voucher menyinkronkan MikroTik lalu membaca riwayat database", async () => {
  CONFIG.WEB_API_KEY = "test-api-key";
  let syncCalls = 0;
  let requestedRange = null;
  const baseUrl = await startServer({
    getVoucherRevenueEntries: () => [{ id: "tersimpan-1" }],
    getVoucherRevenueReport: (range) => {
      requestedRange = range;
      return {
        dateFrom: range.dateFrom,
        dateTo: range.dateTo,
        summary: { revenue: 40000, costPrice: 25000, commission: 15000, quantity: 1, profiles: 1 },
        profileSummary: [],
        entries: [{ id: "tersimpan-1", username: "voucher-db" }],
      };
    },
  }, {}, {
    getVoucherRevenueReport: async () => {
      throw new Error("laporan tidak boleh dibaca langsung dari MikroTik");
    },
  }, {}, null, {
    processSync: async () => { syncCalls += 1; },
  });

  const response = await fetch(`${baseUrl}/api/mikrotik/voucher-revenue?from=2026-11-01&to=2026-11-30`, {
    headers: { "x-api-key": CONFIG.WEB_API_KEY },
  });
  const payload = await response.json();

  assert.equal(response.status, 200);
  assert.equal(syncCalls, 1);
  assert.deepEqual(requestedRange, {
    period: undefined,
    dateFrom: "2026-11-01",
    dateTo: "2026-11-30",
  });
  assert.equal(payload.data.entries[0].username, "voucher-db");
});

test("pembuatan batch voucher berjalan sebagai pekerjaan latar belakang", async () => {
  CONFIG.WEB_API_KEY = "test-api-key";
  let storedBatch = null;
  const baseUrl = await startServer({
    storeVoucherBatches: async ([batch]) => { storedBatch = batch; },
  }, {}, {
    createHotspotVouchers: async (payload, options = {}) => {
      options.onProgress?.({ phase: "CREATING", completed: 1, total: payload.quantity });
      options.onProgress?.({ phase: "VERIFYING", completed: payload.quantity, total: payload.quantity });
      return {
        batchId: "batch-background",
        quantity: payload.quantity,
        profile: payload.profile,
        server: payload.server,
        vouchers: [{ username: "voucher-background", password: "rahasia" }],
      };
    },
  });
  const headers = { "x-api-key": CONFIG.WEB_API_KEY, "content-type": "application/json" };
  const createResponse = await fetch(`${baseUrl}/api/mikrotik/vouchers`, {
    method: "POST",
    headers,
    body: JSON.stringify({
      generationType: "BULK",
      quantity: 450,
      credentialMode: "SAME",
      codeLength: 6,
      characterSet: "LOWER",
      prefix: "wifi-",
      profile: "100M",
      server: "all",
    }),
  });
  const createdJob = await createResponse.json();

  assert.equal(createResponse.status, 202);
  assert.equal(createdJob.data.total, 450);
  assert.match(createdJob.data.id, /^[0-9a-f-]{36}$/);

  let job = createdJob.data;
  for (let attempt = 0; attempt < 20 && job.status !== "COMPLETED"; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 10));
    const statusResponse = await fetch(
      `${baseUrl}/api/mikrotik/voucher-jobs/${encodeURIComponent(job.id)}`,
      { headers }
    );
    const statusPayload = await statusResponse.json();
    job = statusPayload.data;
  }

  assert.equal(job.status, "COMPLETED");
  assert.equal(job.progress, 450);
  assert.equal(job.result.batchId, "batch-background");
  assert.equal(storedBatch.batchId, "batch-background");
});

test("broadcast dan scheduler manual tidak menahan request HTTP", async () => {
  CONFIG.WEB_API_KEY = "test-api-key";
  const baseUrl = await startServer({
    getContacts: () => [
      { id: "one", name: "Satu", phoneNumber: "628111111111" },
      { id: "two", name: "Dua", phoneNumber: "628222222222" },
    ],
  }, {
    sendContactBroadcast: async (_title, _body, options = {}) => {
      options.onProgress?.({ phase: "SENDING", completed: 1, total: 2 });
      options.onProgress?.({ phase: "SENDING", completed: 2, total: 2 });
      return [
        { phoneNumber: "628111111111", status: "accepted" },
        { phoneNumber: "628222222222", status: "delivered" },
      ];
    },
  });
  const headers = { "x-api-key": CONFIG.WEB_API_KEY, "content-type": "application/json" };

  const broadcastResponse = await fetch(`${baseUrl}/api/notifications/broadcast`, {
    method: "POST",
    headers,
    body: JSON.stringify({ title: "Info", message: "Pesan massal" }),
  });
  const broadcastPayload = await broadcastResponse.json();
  assert.equal(broadcastResponse.status, 202);
  assert.equal(broadcastPayload.data.type, "CONTACT_BROADCAST");

  let broadcastJob = broadcastPayload.data;
  for (let attempt = 0; attempt < 20 && broadcastJob.status !== "COMPLETED"; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 10));
    const response = await fetch(`${baseUrl}/api/jobs/${broadcastJob.id}`, { headers });
    broadcastJob = (await response.json()).data;
  }
  assert.equal(broadcastJob.status, "COMPLETED");
  assert.equal(broadcastJob.progress, 2);
  assert.equal(broadcastJob.result.length, 2);

  const schedulerServer = await startServer({}, {}, {}, {}, null);
  const schedulerResponse = await fetch(`${schedulerServer}/api/scheduler/run`, {
    method: "POST",
    headers,
    body: JSON.stringify({}),
  });
  const schedulerPayload = await schedulerResponse.json();
  assert.equal(schedulerResponse.status, 202);
  assert.equal(schedulerPayload.data.type, "REMINDER_SCHEDULER");
  let schedulerJob = schedulerPayload.data;
  for (let attempt = 0; attempt < 20 && schedulerJob.status !== "COMPLETED"; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 10));
    const response = await fetch(`${schedulerServer}/api/jobs/${schedulerJob.id}`, { headers });
    schedulerJob = (await response.json()).data;
  }
  assert.equal(schedulerJob.status, "COMPLETED");
  assert.deepEqual(schedulerJob.result, { completed: true });
});

test("API pelanggan memvalidasi AP tujuan terhadap Netwatch", async () => {
  CONFIG.WEB_API_KEY = "test-api-key";
  const savedPayloads = [];
  const baseUrl = await startServer({
    addContact: async (payload) => {
      savedPayloads.push(payload);
      return { id: "contact-network", ...payload };
    },
    toPublicContact: (contact) => contact,
  }, {}, {
    getNetwatchStatus: async () => [{ id: "*1", host: "ap-a.local", status: "UP" }],
  });
  const headers = { "x-api-key": CONFIG.WEB_API_KEY, "content-type": "application/json" };

  const validResponse = await fetch(`${baseUrl}/api/contacts`, {
    method: "POST",
    headers,
    body: JSON.stringify({
      name: "Pelanggan",
      phoneNumber: "628111111111",
      linkedApHost: "AP-A.LOCAL",
    }),
  });
  const validPayload = await validResponse.json();
  assert.equal(validResponse.status, 200);
  assert.equal(validPayload.data.linkedApHost, "ap-a.local");

  const invalidResponse = await fetch(`${baseUrl}/api/contacts`, {
    method: "POST",
    headers,
    body: JSON.stringify({
      name: "Pelanggan Salah",
      phoneNumber: "628222222222",
      linkedApHost: "ap-tidak-ada.local",
    }),
  });
  const invalidPayload = await invalidResponse.json();
  assert.equal(invalidResponse.status, 409);
  assert.match(invalidPayload.error, /tidak ditemukan di Netwatch/);
  assert.equal(savedPayloads.length, 1);
});

test("health check publik tidak membocorkan framework dan membawa request ID", async () => {
  const baseUrl = await startServer();
  const response = await fetch(`${baseUrl}/healthz`, {
    headers: { "x-request-id": "probe-123" },
  });
  const payload = await response.json();

  assert.equal(response.status, 200);
  assert.equal(payload.status, "ok");
  assert.equal(response.headers.get("x-request-id"), "probe-123");
  assert.equal(response.headers.get("x-powered-by"), null);
  assert.equal(response.headers.get("cache-control"), "no-store");
});

test("readiness mengembalikan 503 ketika database tidak sehat", async () => {
  const baseUrl = await startServer({
    healthCheck: async () => {
      throw new Error("database unavailable");
    },
  });
  const response = await fetch(`${baseUrl}/readyz`);
  const payload = await response.json();

  assert.equal(response.status, 503);
  assert.equal(payload.status, "not_ready");
});

test("request mutasi dari origin lain ditolak", async () => {
  CONFIG.WEB_API_KEY = "test-api-key";
  const baseUrl = await startServer();
  const response = await fetch(`${baseUrl}/api/settings`, {
    method: "PUT",
    headers: {
      "content-type": "application/json",
      "x-api-key": CONFIG.WEB_API_KEY,
      origin: "https://attacker.example",
    },
    body: JSON.stringify({ dashboardTitle: "Changed" }),
  });
  const payload = await response.json();

  assert.equal(response.status, 403);
  assert.match(payload.error, /Cross-origin/);
});

test("origin publik resmi diterima ketika aplikasi berada di balik reverse proxy", async () => {
  CONFIG.PUBLIC_ORIGIN = "https://wifi.emmeril-hotspot.online";
  const baseUrl = await startServer();
  Object.assign(CONFIG, {
    AUTH_USERNAME: "operator",
    AUTH_PASSWORD: "test-password",
    SESSION_SECRET: "test-session-secret",
  });
  const response = await fetch(`${baseUrl}/api/auth/login`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      origin: CONFIG.PUBLIC_ORIGIN,
    },
    body: JSON.stringify({ username: "operator", password: "test-password" }),
  });

  assert.equal(response.status, 200);
});

test("cookie sesi dapat dipaksa Secure saat TLS berakhir di luar aplikasi", async () => {
  CONFIG.SESSION_COOKIE_SECURE = true;
  const baseUrl = await startServer();
  const cookie = await login(baseUrl);

  assert.match(cookie, /^reminder_bot_session=/);
  const response = await fetch(`${baseUrl}/api/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username: "operator", password: "test-password" }),
  });
  assert.match(response.headers.get("set-cookie"), /; Secure(?:;|$)/);
});

test("WebServer menutup listener dan menandai readiness saat shutdown", async () => {
  Object.assign(CONFIG, { HOST: "127.0.0.1", PORT: 0 });
  const activityLog = { push() {}, list: () => [] };
  const webServer = new WebServer(
    { getStatus: () => ({}) },
    { getSettings: () => ({ dashboardTitle: "Test" }), healthCheck: async () => true },
    {},
    activityLog,
    {},
    new AuthManager(activityLog),
    {},
    {}
  );
  const server = await webServer.start();
  const port = server.address().port;

  const readyResponse = await fetch(`http://127.0.0.1:${port}/readyz`);
  assert.equal(readyResponse.status, 200);

  await webServer.stop(1_000);
  assert.equal(webServer.ready, false);
  assert.equal(webServer.server, null);
});

test("API key dapat membaca identitas auth tanpa sesi dashboard", async () => {
  CONFIG.WEB_API_KEY = "test-api-key";
  const baseUrl = await startServer();

  const response = await fetch(`${baseUrl}/api/auth/me`, {
    headers: { "x-api-key": CONFIG.WEB_API_KEY },
  });
  const payload = await response.json();

  assert.equal(response.status, 200);
  assert.equal(payload.success, true);
  assert.equal(payload.data.username, null);
  assert.equal(payload.data.expiresAt, null);
  assert.equal(payload.data.usingApiKey, true);
});

test("pelanggan login dengan akun portal terpisah dan hanya membaca data miliknya", async () => {
  CONFIG.SESSION_SECRET = "test-session-secret";
  const ownPortalData = {
    customer: { id: "contact-customer", name: "Pelanggan Satu", phoneNumber: "6281234567890" },
    billing: { totalAmount: 200000, history: [] },
    hotspot: { username: "pelanggan_satu", password: "67890", profile: "50M", status: "ACTIVE" },
    account: { username: "akun_pelanggan_satu" },
    company: { name: "Test ISP" },
  };
  const baseUrl = await startServer({
    findCustomerPortalAccount: (username) => (
      String(username).toLowerCase() === "akun_pelanggan_satu"
        ? {
            account: { contactId: "contact-customer", username: "akun_pelanggan_satu", password: "portal-123" },
            pelanggan: { username: "pelanggan_satu", password: "67890" },
            contact: { id: "contact-customer", name: "Pelanggan Satu" },
          }
        : null
    ),
    getCustomerPortalData: (contactId) => (
      contactId === "contact-customer" ? ownPortalData : null
    ),
  });

  const loginResponse = await fetch(`${baseUrl}/api/pelanggan/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username: "akun_pelanggan_satu", password: "portal-123" }),
  });
  const cookie = loginResponse.headers.get("set-cookie").split(";", 1)[0];
  assert.equal(loginResponse.status, 200);
  assert.match(cookie, /^reminder_bot_customer_session=/);

  const accountResponse = await fetch(`${baseUrl}/api/pelanggan/account`, { headers: { cookie } });
  const payload = await accountResponse.json();
  assert.equal(accountResponse.status, 200);
  assert.equal(payload.data.customer.id, "contact-customer");
  assert.equal(payload.data.hotspot.password, "67890");

  const adminCookie = await login(baseUrl);
  const rejected = await fetch(`${baseUrl}/api/pelanggan/account`, { headers: { cookie: adminCookie } });
  assert.equal(rejected.status, 401);
});

test("login pelanggan menolak password akun portal yang salah", async () => {
  CONFIG.SESSION_SECRET = "test-session-secret";
  const baseUrl = await startServer({
    findCustomerPortalAccount: () => ({
      account: { contactId: "contact-customer", username: "akun_pelanggan_satu", password: "portal-123" },
      pelanggan: { username: "pelanggan_satu", password: "67890" },
      contact: { id: "contact-customer", name: "Pelanggan Satu" },
    }),
  });

  const response = await fetch(`${baseUrl}/api/pelanggan/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username: "akun_pelanggan_satu", password: "salah" }),
  });
  const payload = await response.json();

  assert.equal(response.status, 401);
  assert.equal(payload.error, "Username atau password salah.");
  assert.equal(response.headers.get("set-cookie"), null);
});

test("pelanggan dapat mengganti password hotspot dan sesi lain diakhiri", async () => {
  CONFIG.SESSION_SECRET = "test-session-secret";
  let hotspotPassword = "67890";
  const portalPassword = "portal-123";
  const routerPasswords = [];
  const contact = {
    id: "contact-customer",
    name: "Pelanggan Satu",
    phoneNumber: "6281234567890",
    mikrotikUsername: "pelanggan_satu",
    mikrotikProfile: "50M",
  };
  const buildPortalData = () => ({
    customer: { id: contact.id, name: contact.name, phoneNumber: contact.phoneNumber },
    billing: { totalAmount: 200000, history: [] },
    hotspot: { username: contact.mikrotikUsername, password: hotspotPassword, profile: "50M", status: "ACTIVE" },
    account: { username: "akun_pelanggan_satu" },
    company: { name: "Test ISP" },
  });
  const account = () => ({
    account: { contactId: contact.id, username: "akun_pelanggan_satu", password: portalPassword },
    pelanggan: { username: "pelanggan_satu", password: hotspotPassword, contactId: contact.id },
    contact: { ...contact, mikrotikPassword: hotspotPassword },
  });
  const baseUrl = await startServer({
    findCustomerPortalAccount: (username) => String(username).toLowerCase() === "akun_pelanggan_satu" ? account() : null,
    getCustomerPortalAccountByContactId: (contactId) => contactId === contact.id ? account() : null,
    getCustomerPortalData: (contactId) => contactId === contact.id ? buildPortalData() : null,
    updateCustomerHotspotPassword: async (_contactId, currentPassword, newPassword) => {
      assert.equal(currentPassword, hotspotPassword);
      hotspotPassword = newPassword;
      return buildPortalData();
    },
  }, {}, {
    updateHotspotCustomer: async ({ password: nextPassword }) => {
      routerPasswords.push(nextPassword);
      return { username: contact.mikrotikUsername, password: nextPassword, profile: "50M" };
    },
  });

  const customerLogin = async () => {
    const response = await fetch(`${baseUrl}/api/pelanggan/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ username: "akun_pelanggan_satu", password: portalPassword }),
    });
    assert.equal(response.status, 200);
    return response.headers.get("set-cookie").split(";", 1)[0];
  };
  const firstCookie = await customerLogin();
  const secondCookie = await customerLogin();

  const response = await fetch(`${baseUrl}/api/pelanggan/hotspot/password`, {
    method: "PUT",
    headers: { cookie: firstCookie, "content-type": "application/json" },
    body: JSON.stringify({
      currentPassword: "67890",
      newPassword: "baru-67890",
      confirmPassword: "baru-67890",
    }),
  });
  const payload = await response.json();

  assert.equal(response.status, 200);
  assert.equal(payload.data.hotspot.password, "baru-67890");
  assert.deepEqual(routerPasswords, ["baru-67890"]);
  assert.equal(hotspotPassword, "baru-67890");

  const currentSession = await fetch(`${baseUrl}/api/pelanggan/account`, { headers: { cookie: firstCookie } });
  const invalidatedSession = await fetch(`${baseUrl}/api/pelanggan/account`, { headers: { cookie: secondCookie } });
  assert.equal(currentSession.status, 200);
  assert.equal(invalidatedSession.status, 401);

  const hotspotCredentialLogin = await fetch(`${baseUrl}/api/pelanggan/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username: "akun_pelanggan_satu", password: hotspotPassword }),
  });
  assert.equal(hotspotCredentialLogin.status, 401);

  const loginAfterHotspotChange = await customerLogin();
  assert.match(loginAfterHotspotChange, /^reminder_bot_customer_session=/);
});

test("perubahan password hotspot ditolak jika akun dinonaktifkan di MikroTik", async () => {
  CONFIG.SESSION_SECRET = "test-session-secret";
  let routerCalls = 0;
  const contact = {
    id: "contact-hotspot-missing",
    name: "Pelanggan Tanpa Hotspot",
    phoneNumber: "6281234567890",
    mikrotikUsername: "hotspot_hilang",
    mikrotikPassword: "67890",
    mikrotikProfile: "50M",
    hotspotProvisioningStatus: "CHANGED",
    hotspotProvisioningError: 'Data akun "hotspot_hilang" di MikroTik berubah: akun dinonaktifkan.',
  };
  const portalData = {
    customer: { id: contact.id, name: contact.name },
    billing: { history: [] },
    hotspot: null,
    account: { username: "akun_tanpa_hotspot" },
    company: { name: "Test ISP" },
  };
  const account = {
    account: { contactId: contact.id, username: portalData.account.username, password: "portal-123" },
    pelanggan: {
      username: contact.mikrotikUsername,
      password: contact.mikrotikPassword,
      hotspotProvisioningStatus: "CHANGED",
      hotspotProvisioningError: contact.hotspotProvisioningError,
    },
    contact,
  };
  const baseUrl = await startServer({
    findCustomerPortalAccount: () => account,
    getCustomerPortalAccountByContactId: () => account,
    getCustomerPortalData: () => portalData,
  }, {}, {
    updateHotspotCustomer: async () => { routerCalls += 1; },
  });
  const loginResponse = await fetch(`${baseUrl}/api/pelanggan/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username: portalData.account.username, password: "portal-123" }),
  });
  const cookie = loginResponse.headers.get("set-cookie").split(";", 1)[0];

  const response = await fetch(`${baseUrl}/api/pelanggan/hotspot/password`, {
    method: "PUT",
    headers: { cookie, "content-type": "application/json" },
    body: JSON.stringify({ currentPassword: "67890", newPassword: "baru-67890", confirmPassword: "baru-67890" }),
  });
  const payload = await response.json();

  assert.equal(response.status, 404);
  assert.equal(payload.error, "Akun hotspot dinonaktifkan di MikroTik.");
  assert.equal(routerCalls, 0);
});

test("pelanggan dapat mengganti password portal tanpa mengubah password hotspot", async () => {
  CONFIG.SESSION_SECRET = "test-session-secret";
  let portalPassword = "portal-123";
  const hotspotPassword = "hotspot-67890";
  const contact = {
    id: "contact-portal-password",
    name: "Pelanggan Portal",
    phoneNumber: "6281234567890",
    mikrotikUsername: "pelanggan_portal",
    mikrotikPassword: hotspotPassword,
    mikrotikProfile: "50M",
  };
  const portalData = {
    customer: { id: contact.id, name: contact.name, phoneNumber: contact.phoneNumber },
    billing: { totalAmount: 0, history: [] },
    hotspot: { username: contact.mikrotikUsername, password: hotspotPassword, profile: "50M", status: "ACTIVE" },
    account: { username: "akun_pelanggan_portal" },
    company: { name: "Test ISP" },
  };
  const account = () => ({
    account: { contactId: contact.id, username: portalData.account.username, password: portalPassword },
    pelanggan: { username: contact.mikrotikUsername, password: hotspotPassword, contactId: contact.id },
    contact,
  });
  const baseUrl = await startServer({
    findCustomerPortalAccount: (username) => String(username).toLowerCase() === portalData.account.username ? account() : null,
    getCustomerPortalData: (contactId) => contactId === contact.id ? portalData : null,
    updateCustomerPortalPassword: async (contactId, currentPassword, newPassword) => {
      assert.equal(contactId, contact.id);
      assert.equal(currentPassword, portalPassword);
      portalPassword = newPassword;
      return portalData;
    },
  });
  const customerLogin = async (password) => fetch(`${baseUrl}/api/pelanggan/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username: portalData.account.username, password }),
  });
  const firstLogin = await customerLogin("portal-123");
  const secondLogin = await customerLogin("portal-123");
  const firstCookie = firstLogin.headers.get("set-cookie").split(";", 1)[0];
  const secondCookie = secondLogin.headers.get("set-cookie").split(";", 1)[0];

  const response = await fetch(`${baseUrl}/api/pelanggan/account/password`, {
    method: "PUT",
    headers: { cookie: firstCookie, "content-type": "application/json" },
    body: JSON.stringify({
      currentPassword: "portal-123",
      newPassword: "portal-baru",
      confirmPassword: "portal-baru",
    }),
  });
  const payload = await response.json();

  assert.equal(response.status, 200);
  assert.equal(payload.data.account.username, portalData.account.username);
  assert.equal(payload.data.hotspot.password, hotspotPassword);
  assert.equal(portalPassword, "portal-baru");
  assert.equal((await fetch(`${baseUrl}/api/pelanggan/account`, { headers: { cookie: firstCookie } })).status, 200);
  assert.equal((await fetch(`${baseUrl}/api/pelanggan/account`, { headers: { cookie: secondCookie } })).status, 401);
  assert.equal((await customerLogin("portal-123")).status, 401);
  assert.equal((await customerLogin("portal-baru")).status, 200);
  assert.equal((await customerLogin(hotspotPassword)).status, 401);
});

test("percobaan login pelanggan dibatasi per alamat IP meski username berubah", async () => {
  Object.assign(CONFIG, {
    AUTH_MAX_LOGIN_ATTEMPTS: 2,
    AUTH_LOGIN_LOCKOUT: 60_000,
  });
  const baseUrl = await startServer({
    findCustomerPortalAccount: () => null,
  });
  const attempt = (username) => fetch(`${baseUrl}/api/pelanggan/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username, password: "salah" }),
  });

  assert.equal((await attempt("akun-acak-1")).status, 401);
  assert.equal((await attempt("akun-acak-2")).status, 401);
  assert.equal((await attempt("akun-acak-3")).status, 429);
});

test("signature notifikasi Midtrans diverifikasi dengan server key", () => {
  Object.assign(CONFIG, { MIDTRANS_ENABLED: true, MIDTRANS_SERVER_KEY: "midtrans-server-key" });
  const service = new MidtransService();
  const notification = {
    order_id: "RB-ORDER-1",
    status_code: "200",
    gross_amount: "150000.00",
  };
  notification.signature_key = crypto
    .createHash("sha512")
    .update(`${notification.order_id}${notification.status_code}${notification.gross_amount}${CONFIG.MIDTRANS_SERVER_KEY}`)
    .digest("hex");

  assert.equal(service.verifyNotificationSignature(notification), true);
  assert.equal(service.verifyNotificationSignature({ ...notification, signature_key: "invalid" }), false);
});

test("pelanggan membuat pembayaran Midtrans dan webhook melunasi tagihan", async () => {
  Object.assign(CONFIG, {
    SESSION_SECRET: "test-session-secret",
    MIDTRANS_ENABLED: true,
    MIDTRANS_SERVER_KEY: "midtrans-server-key",
    MIDTRANS_FINISH_URL: "https://billing.example.com/pelanggan?payment=finish",
  });
  const contact = { id: "contact-midtrans", name: "Pelanggan Midtrans", phoneNumber: "6281234567890" };
  const portalData = {
    customer: contact,
    billing: {
      periodLabel: "Agustus 2026",
      totalAmount: 200000,
      history: [
        { period: "2026-08", status: PAYMENT_STATUS.UNPAID },
        { period: "2026-07", status: PAYMENT_STATUS.UNPAID },
      ],
    },
    hotspot: { username: "pelanggan_midtrans", password: "hotspot-123", profile: "50M", status: "ACTIVE" },
    account: { username: "akun_midtrans" },
    paymentGateway: { enabled: true, provider: "midtrans", environment: "sandbox" },
    company: { name: "Test ISP" },
  };
  let transaction = null;
  let paymentNotifications = 0;
  const baseUrl = await startServer({
    findCustomerPortalAccount: () => ({
      account: { contactId: contact.id, username: "akun_midtrans", password: "portal-123" },
      contact,
    }),
    getCustomerPortalData: (contactId) => contactId === contact.id ? portalData : null,
    createPaymentGatewayTransaction: async (payload) => {
      transaction = { ...payload, status: "PENDING" };
      return transaction;
    },
    updatePaymentGatewayTransaction: async (_orderId, changes) => Object.assign(transaction, changes),
    getPaymentGatewayTransaction: (orderId) => transaction?.orderId === orderId ? transaction : null,
    completeMidtransPayment: async (orderId, gatewayData) => {
      assert.equal(orderId, transaction.orderId);
      assert.equal(gatewayData.transaction_status, "settlement");
      transaction.status = "PAID";
      return { transaction, contact: { ...contact, paymentStatus: PAYMENT_STATUS.PAID }, alreadyProcessed: false };
    },
  }, {
    sendPaymentNotification: async () => { paymentNotifications += 1; },
  }, {}, {}, {
    isConfigured: () => true,
    createSnapTransaction: async ({ orderId, amount, finishUrl }) => {
      assert.match(orderId, /^RB-/);
      assert.equal(amount, 200000);
      assert.equal(finishUrl, CONFIG.MIDTRANS_FINISH_URL);
      return { token: "snap-token", redirect_url: "https://app.sandbox.midtrans.com/snap/v4/redirection/snap-token" };
    },
    verifyNotificationSignature: () => true,
    getTransactionStatus: async (orderId) => ({
      order_id: orderId,
      gross_amount: "200000.00",
      transaction_status: "settlement",
      transaction_id: "midtrans-transaction",
      payment_type: "bank_transfer",
    }),
  });
  const loginResponse = await fetch(`${baseUrl}/api/pelanggan/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username: "akun_midtrans", password: "portal-123" }),
  });
  const cookie = loginResponse.headers.get("set-cookie").split(";", 1)[0];

  const createResponse = await fetch(`${baseUrl}/api/pelanggan/payments/midtrans`, {
    method: "POST",
    headers: { cookie, "content-type": "application/json" },
  });
  const created = await createResponse.json();
  assert.equal(createResponse.status, 200);
  assert.equal(created.data.amount, 200000);
  assert.equal(created.data.redirectUrl, "https://app.sandbox.midtrans.com/snap/v4/redirection/snap-token");
  assert.deepEqual(transaction.periods, ["2026-08", "2026-07"]);

  const webhookResponse = await fetch(`${baseUrl}/api/payments/midtrans/notification`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ order_id: transaction.orderId, signature_key: "verified-by-stub" }),
  });
  const webhook = await webhookResponse.json();
  assert.equal(webhookResponse.status, 200);
  assert.equal(webhook.data.status, "PAID");
  assert.equal(transaction.status, "PAID");
  assert.equal(paymentNotifications, 1);
});

test("request pembayaran Midtrans serentak menggunakan ulang transaksi pending", async () => {
  Object.assign(CONFIG, {
    MIDTRANS_ENABLED: true,
    MIDTRANS_SERVER_KEY: "midtrans-server-key",
  });
  const contact = { id: "contact-midtrans-idempotent", name: "Pelanggan", phoneNumber: "6281234567890" };
  const portalData = {
    customer: contact,
    billing: {
      periodLabel: "September 2026",
      totalAmount: 100000,
      history: [{ period: "2026-09", status: PAYMENT_STATUS.UNPAID }],
    },
    account: { username: "akun_idempotent" },
  };
  let transaction = null;
  let createCalls = 0;
  let snapCalls = 0;
  const baseUrl = await startServer({
    findCustomerPortalAccount: () => ({
      account: { contactId: contact.id, username: "akun_idempotent", password: "portal-123" },
      contact,
    }),
    getCustomerPortalData: () => portalData,
    findReusablePaymentGatewayTransaction: () => (
      transaction?.status === "PENDING" && transaction.redirectUrl ? transaction : null
    ),
    createPaymentGatewayTransaction: async (payload) => {
      createCalls += 1;
      transaction = { ...payload, status: "PENDING", createdAt: new Date().toISOString() };
      return transaction;
    },
    updatePaymentGatewayTransaction: async (_orderId, changes) => Object.assign(transaction, changes),
  }, {}, {}, {}, {
    isConfigured: () => true,
    createSnapTransaction: async () => {
      snapCalls += 1;
      await new Promise((resolve) => setTimeout(resolve, 20));
      return {
        token: "same-token",
        redirect_url: "https://app.sandbox.midtrans.com/snap/v4/redirection/same-token",
      };
    },
  });
  const loginResponse = await fetch(`${baseUrl}/api/pelanggan/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username: "akun_idempotent", password: "portal-123" }),
  });
  const cookie = loginResponse.headers.get("set-cookie").split(";", 1)[0];

  const responses = await Promise.all([
    fetch(`${baseUrl}/api/pelanggan/payments/midtrans`, { method: "POST", headers: { cookie } }),
    fetch(`${baseUrl}/api/pelanggan/payments/midtrans`, { method: "POST", headers: { cookie } }),
  ]);
  const payloads = await Promise.all(responses.map((response) => response.json()));

  assert.deepEqual(responses.map((response) => response.status), [200, 200]);
  assert.equal(createCalls, 1);
  assert.equal(snapCalls, 1);
  assert.equal(payloads[0].data.orderId, payloads[1].data.orderId);
  assert.deepEqual(payloads.map((payload) => payload.data.reused).sort(), [false, true]);
});

test("webhook refund tetap diverifikasi ketika transaksi lokal sudah PAID", async () => {
  Object.assign(CONFIG, {
    MIDTRANS_ENABLED: true,
    MIDTRANS_SERVER_KEY: "midtrans-server-key",
  });
  const transaction = {
    orderId: "RB-ALREADY-PAID-REFUND",
    contactId: "contact-refund",
    amount: 100000,
    status: "PAID",
  };
  let refundCalls = 0;
  let statusCalls = 0;
  const baseUrl = await startServer({
    getPaymentGatewayTransaction: () => transaction,
    refundMidtransPayment: async (_orderId, gatewayData, options) => {
      refundCalls += 1;
      assert.equal(gatewayData.transaction_status, "refund");
      assert.equal(options.partial, false);
      transaction.status = "REFUNDED";
      return {
        transaction,
        contact: { id: "contact-refund", name: "Pelanggan Refund" },
        alreadyProcessed: false,
        reversedPeriods: ["2026-09"],
      };
    },
  }, {}, {}, {}, {
    isConfigured: () => true,
    verifyNotificationSignature: () => true,
    getTransactionStatus: async () => {
      statusCalls += 1;
      return {
        order_id: transaction.orderId,
        gross_amount: "100000.00",
        transaction_status: "refund",
        transaction_id: "gateway-refund",
      };
    },
  });

  const response = await fetch(`${baseUrl}/api/payments/midtrans/notification`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ order_id: transaction.orderId, signature_key: "verified" }),
  });
  const payload = await response.json();

  assert.equal(response.status, 200);
  assert.equal(payload.data.status, "REFUNDED");
  assert.equal(statusCalls, 1);
  assert.equal(refundCalls, 1);
});

test("status Midtrans yang belum ditemukan tetap pending agar dicoba ulang", async () => {
  Object.assign(CONFIG, {
    MIDTRANS_ENABLED: true,
    MIDTRANS_SERVER_KEY: "midtrans-server-key",
    MIDTRANS_NOT_FOUND_RETRY_WINDOW: 30 * 60 * 1000,
  });
  const transaction = {
    orderId: "RB-NOT-FOUND-RETRY",
    contactId: "contact-not-found-retry",
    amount: 1000,
    periods: ["2026-08"],
    status: "PENDING",
    provider: "midtrans",
    createdAt: new Date().toISOString(),
  };
  const baseUrl = await startServer({
    getPaymentGatewayTransaction: (orderId) => orderId === transaction.orderId ? transaction : null,
    updatePaymentGatewayTransaction: async (_orderId, changes) => Object.assign(transaction, changes),
  }, {}, {}, {}, {
    isConfigured: () => true,
    verifyNotificationSignature: () => true,
    getTransactionStatus: async () => ({
      status_code: "404",
      status_message: "Transaction doesn't exist.",
    }),
  });

  const response = await fetch(`${baseUrl}/api/payments/midtrans/notification`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ order_id: transaction.orderId, signature_key: "verified-by-stub" }),
  });
  const payload = await response.json();

  assert.equal(response.status, 200);
  assert.equal(payload.data.status, "PENDING");
  assert.equal(transaction.status, "PENDING");
  assert.equal(transaction.gatewayStatus, "not_found");
});

test("pembayaran Midtrans memulihkan akun hotspot yang disabled di MikroTik", async () => {
  Object.assign(CONFIG, {
    MIDTRANS_ENABLED: true,
    MIDTRANS_SERVER_KEY: "midtrans-server-key",
  });
  const contact = {
    id: "contact-midtrans-recover",
    name: "Pelanggan Pulih",
    subscriptionType: "RECURRING",
    billingCycle: "PREPAID",
    packageActive: true,
    phoneNumber: "6281234567891",
    mikrotikUsername: "pelanggan_pulih",
    mikrotikProfile: "50M",
    mikrotikPassword: "67891",
    hotspotProvisioningStatus: "DISABLED",
    hotspotSuspendedForArrears: true,
    paymentStatus: "PAID",
    currentPaymentStatus: "PAID",
    hasDebt: false,
  };
  const transaction = {
    orderId: "RB-RECOVER-1",
    contactId: contact.id,
    amount: 100000,
    periods: ["2026-08"],
    status: "PENDING",
    provider: "midtrans",
  };
  const calls = [];
  let routerUsers = [{ username: contact.mikrotikUsername, profile: contact.mikrotikProfile, disabled: true }];
  const baseUrl = await startServer({
    getContact: (id) => id === contact.id ? contact : null,
    getPaymentGatewayTransaction: (orderId) => orderId === transaction.orderId ? transaction : null,
    completeMidtransPayment: async () => {
      const alreadyProcessed = transaction.status === "PAID";
      transaction.status = "PAID";
      return { transaction, contact, alreadyProcessed };
    },
    prepareHotspotLifecycleOperation: async (_id, operation) => {
      calls.push(`prepare:${operation}`);
      return contact;
    },
    updateHotspotProvisioningStatus: async (_id, status) => {
      calls.push(`status:${status}`);
      return { contact };
    },
    markHotspotEnabled: async () => {
      calls.push("mark:enabled");
      contact.hotspotProvisioningStatus = "ACTIVE";
      contact.hotspotSuspendedForArrears = false;
      return contact;
    },
  }, {}, {
    getHotspotUsers: async () => routerUsers,
    setHotspotUserDisabled: async (username, phoneNumber, disabled) => {
      calls.push(`router:${username}:${phoneNumber}:${disabled}`);
      return { username, password: contact.mikrotikPassword, profile: contact.mikrotikProfile, disabled };
    },
    reactivateHotspotUser: async (payload) => {
      calls.push("router:reactivate");
      return { ...payload, created: true };
    },
    verifyHotspotCustomer: async () => {
      calls.push("router:verify");
      return { username: contact.mikrotikUsername };
    },
  }, {}, {
    isConfigured: () => true,
    verifyNotificationSignature: () => true,
    getTransactionStatus: async () => ({
      order_id: transaction.orderId,
      gross_amount: "100000.00",
      transaction_status: "settlement",
      transaction_id: "midtrans-recover-payment",
    }),
  });

  const response = await fetch(`${baseUrl}/api/payments/midtrans/notification`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ order_id: transaction.orderId, signature_key: "verified-by-stub" }),
  });
  const payload = await response.json();

  assert.equal(response.status, 200);
  assert.equal(payload.data.status, "PAID");
  assert.deepEqual(calls, [
    "prepare:ENABLE",
    "status:PROVISIONING",
    `router:${contact.mikrotikUsername}:${contact.phoneNumber}:false`,
    "mark:enabled",
  ]);
  assert.equal(contact.hotspotProvisioningStatus, "ACTIVE");

  routerUsers = [];
  const secondResponse = await fetch(`${baseUrl}/api/payments/midtrans/notification`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ order_id: transaction.orderId, signature_key: "verified-by-stub" }),
  });
  assert.equal(secondResponse.status, 200);
  assert.equal(calls.includes("router:reactivate"), false);
  assert.equal(calls.includes("router:verify"), false);
});

test("password lokal tidak berubah ketika sinkronisasi MikroTik gagal", async () => {
  CONFIG.SESSION_SECRET = "test-session-secret";
  let persistenceCalls = 0;
  const contact = {
    id: "contact-customer",
    name: "Pelanggan Satu",
    phoneNumber: "6281234567890",
    mikrotikUsername: "pelanggan_satu",
    mikrotikProfile: "50M",
  };
  const portalData = {
    customer: { id: contact.id, name: contact.name },
    billing: { history: [] },
    hotspot: { username: "pelanggan_satu", password: "67890", profile: "50M", status: "ACTIVE" },
    account: { username: "akun_pelanggan_satu" },
    company: { name: "Test ISP" },
  };
  const baseUrl = await startServer({
    findCustomerPortalAccount: () => ({ account: { username: "akun_pelanggan_satu", password: "portal-123" }, pelanggan: { username: "pelanggan_satu", password: "67890" }, contact: { ...contact, mikrotikPassword: "67890" } }),
    getCustomerPortalAccountByContactId: () => ({ account: { username: "akun_pelanggan_satu", password: "portal-123" }, pelanggan: { username: "pelanggan_satu", password: "67890" }, contact: { ...contact, mikrotikPassword: "67890" } }),
    getCustomerPortalData: () => portalData,
    updateCustomerHotspotPassword: async () => { persistenceCalls += 1; },
  }, {}, {
    updateHotspotCustomer: async () => { throw new Error("router offline"); },
  });
  const loginResponse = await fetch(`${baseUrl}/api/pelanggan/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username: "akun_pelanggan_satu", password: "portal-123" }),
  });
  const cookie = loginResponse.headers.get("set-cookie").split(";", 1)[0];

  const response = await fetch(`${baseUrl}/api/pelanggan/hotspot/password`, {
    method: "PUT",
    headers: { cookie, "content-type": "application/json" },
    body: JSON.stringify({ currentPassword: "67890", newPassword: "baru-67890", confirmPassword: "baru-67890" }),
  });
  const payload = await response.json();

  assert.equal(response.status, 502);
  assert.match(payload.error, /sinkronisasi MikroTik gagal/);
  assert.equal(persistenceCalls, 0);
});

test("password MikroTik dikembalikan ketika penyimpanan database gagal", async () => {
  CONFIG.SESSION_SECRET = "test-session-secret";
  const routerPasswords = [];
  const contact = {
    id: "contact-customer",
    name: "Pelanggan Satu",
    phoneNumber: "6281234567890",
    mikrotikUsername: "pelanggan_satu",
    mikrotikProfile: "50M",
  };
  const portalData = {
    customer: { id: contact.id, name: contact.name },
    billing: { history: [] },
    hotspot: { username: "pelanggan_satu", password: "67890", profile: "50M", status: "ACTIVE" },
    account: { username: "akun_pelanggan_satu" },
    company: { name: "Test ISP" },
  };
  const account = { account: { username: "akun_pelanggan_satu", password: "portal-123" }, pelanggan: { username: "pelanggan_satu", password: "67890" }, contact: { ...contact, mikrotikPassword: "67890" } };
  const baseUrl = await startServer({
    findCustomerPortalAccount: () => account,
    getCustomerPortalAccountByContactId: () => account,
    getCustomerPortalData: () => portalData,
    updateCustomerHotspotPassword: async () => { throw new Error("database gagal"); },
  }, {}, {
    updateHotspotCustomer: async ({ password }) => {
      routerPasswords.push(password);
      return { username: "pelanggan_satu", password, profile: "50M" };
    },
  });
  const loginResponse = await fetch(`${baseUrl}/api/pelanggan/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username: "akun_pelanggan_satu", password: "portal-123" }),
  });
  const cookie = loginResponse.headers.get("set-cookie").split(";", 1)[0];

  const response = await fetch(`${baseUrl}/api/pelanggan/hotspot/password`, {
    method: "PUT",
    headers: { cookie, "content-type": "application/json" },
    body: JSON.stringify({ currentPassword: "67890", newPassword: "baru-67890", confirmPassword: "baru-67890" }),
  });
  const payload = await response.json();

  assert.equal(response.status, 500);
  assert.match(payload.error, /perubahan MikroTik sudah dibatalkan/);
  assert.deepEqual(routerPasswords, ["baru-67890", "67890"]);
});

test("endpoint pairing code nomor WhatsApp tidak tersedia", async () => {
  const baseUrl = await startServer();
  const response = await fetch(`${baseUrl}/transport/pairing-code`, {
    method: "POST",
    redirect: "manual",
  });

  assert.equal(response.status, 404);
});

test("reset pairing memerlukan konfirmasi eksplisit", async () => {
  let resetCalls = 0;
  const baseUrl = await startServer({
    getSettings: () => ({ dashboardTitle: "Dashboard Baru", appBrandName: "ISP Baru" }),
    getAppBrandIconMeta: () => ({ hasIcon: true, version: "demo" }),
  }, {
    resetPairing: async () => { resetCalls += 1; },
    getTransportStatus: async () => ({
      whatsappProviderEnabled: true,
      deviceReady: true,
      outboundEnabled: true,
      activeInstanceId: "primary",
      instances: [{
        id: "primary",
        role: "primary",
        connected: true,
        canSend: true,
        account: "Reminder Bot",
        currentQR: false,
        detail: "Baileys terhubung",
      }],
    }),
  });
  const cookie = await login(baseUrl);

  const pageResponse = await fetch(`${baseUrl}/transport`, { headers: { cookie } });
  const html = await pageResponse.text();
  assert.equal(pageResponse.status, 200);
  assert.match(html, /name="confirmReset" value="yes" required/);
  assert.match(html, /Hapus sesi dan buat QR baru/);
  assert.match(html, /<strong>ISP Baru<\/strong>/);
  assert.match(html, /<img src="\/branding\/icon" alt=""/);
  assert.match(html, /class="brand-mark has-custom-icon"/);
  assert.match(html, /\.brand-mark\.has-custom-icon\{border:0;border-radius:0;background:transparent\}/);
  const csrfToken = html.match(/name="csrfToken" value="([a-f0-9]+)"/)?.[1];
  assert.match(csrfToken || "", /^[a-f0-9]{64}$/);

  const rejected = await fetch(`${baseUrl}/transport/reset-pairing`, {
    method: "POST",
    redirect: "manual",
    headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
    body: `csrfToken=${csrfToken}&instanceId=primary`,
  });
  assert.equal(rejected.status, 302);
  assert.match(rejected.headers.get("location"), /error=/);
  assert.equal(resetCalls, 0);

  const confirmed = await fetch(`${baseUrl}/transport/reset-pairing`, {
    method: "POST",
    redirect: "manual",
    headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
    body: `csrfToken=${csrfToken}&instanceId=primary&confirmReset=yes`,
  });
  assert.equal(confirmed.status, 302);
  assert.match(confirmed.headers.get("location"), /pairingReset=1/);
  assert.equal(resetCalls, 1);
});

test("riwayat pembayaran bulanan memakai metadata periode yang diminta", async () => {
  CONFIG.WEB_API_KEY = "test-api-key";
  const baseUrl = await startServer({
    getPaymentsByMonth: () => [{
      id: "contact-1",
      name: "Pelanggan",
      phoneNumber: "6281234567890",
      paymentDate: "2026-08-01T00:00:00.000Z",
      paymentStatus: PAYMENT_STATUS.UNPAID,
      paymentMonths: {
        "2026-07": {
          status: PAYMENT_STATUS.PAID,
          paidDate: "2026-07-10T03:00:00.000Z",
          paymentType: PAYMENT_TYPES.CURRENT_ONLY,
        },
      },
    }],
  });

  const response = await fetch(`${baseUrl}/api/payments/2026/7`, {
    headers: { "x-api-key": CONFIG.WEB_API_KEY },
  });
  const payload = await response.json();

  assert.equal(response.status, 200);
  assert.equal(payload.data[0].paymentDate, "2026-07-10T03:00:00.000Z");
  assert.equal(payload.data[0].paymentStatus, PAYMENT_STATUS.PAID);
  assert.equal(payload.data[0].paymentType, PAYMENT_TYPES.CURRENT_ONLY);
});

test("pembayaran per bulan mengirim notifikasi akun WiFi", async () => {
  const contact = {
    id: "contact-payment-month-notification",
    name: "Pelanggan Bulanan",
    phoneNumber: "6281234567890",
    paymentStatus: PAYMENT_STATUS.PAID,
    currentPaymentStatus: PAYMENT_STATUS.PAID,
    paymentType: PAYMENT_TYPES.CURRENT_ONLY,
    monthlyPaymentAmount: 100_000,
    debtAmount: 0,
    hasDebt: false,
    mikrotikUsername: "wifi_bulanan",
    mikrotikPassword: "wifi-123",
    mikrotikProfile: "50M",
    hotspotProvisioningStatus: "ACTIVE",
    hotspotReactivationAt: "2026-11-29T01:00:00.000Z",
  };
  let notificationArguments = null;
  const baseUrl = await startServer({
    getContact: (id) => id === contact.id ? contact : null,
    hydrateContact: (value) => value,
    setPaymentForMonth: async () => contact,
    toPublicContact: (value) => {
      const result = { ...value };
      delete result.mikrotikPassword;
      return result;
    },
  }, {
    sendPaymentNotification: async (...args) => {
      notificationArguments = args;
    },
  });
  const cookie = await login(baseUrl);

  const response = await fetch(`${baseUrl}/api/contacts/${contact.id}/payment-month`, {
    method: "POST",
    headers: { cookie, "content-type": "application/json" },
    body: JSON.stringify({
      year: 2026,
      month: 10,
      status: PAYMENT_STATUS.PAID,
      paymentType: PAYMENT_TYPES.CURRENT_ONLY,
    }),
  });
  const payload = await response.json();

  assert.equal(response.status, 200);
  assert.equal(payload.data.notificationSent, true);
  assert.equal(payload.data.mikrotikUsername, contact.mikrotikUsername);
  assert.equal(payload.data.mikrotikPassword, undefined);
  assert.equal(notificationArguments[0], contact);
  assert.match(notificationArguments[1], /^TRX-/);
  assert.equal(notificationArguments[2], PAYMENT_TYPES.CURRENT_ONLY);
  assert.equal(notificationArguments[3].paymentAmount, 100_000);
  assert.equal(notificationArguments[3].activeUntil, contact.hotspotReactivationAt);
});

test("pembayaran per bulan yang sudah tercatat tidak mengirim notifikasi kedua", async () => {
  const contact = {
    id: "contact-duplicate-payment-month",
    name: "Pelanggan Pembayaran Ganda",
    phoneNumber: "6281234567890",
    paymentStatus: PAYMENT_STATUS.PAID,
    paymentRecorded: false,
    monthlyPaymentAmount: 75_000,
    hotspotProvisioningStatus: "ACTIVE",
    hotspotReactivationAt: "2026-12-08T01:00:00.000Z",
  };
  let notificationCalls = 0;
  const baseUrl = await startServer({
    getContact: (id) => id === contact.id ? contact : null,
    hydrateContact: (value) => value,
    setPaymentForMonth: async () => contact,
    toPublicContact: (value) => ({ ...value }),
  }, {
    sendPaymentNotification: async () => {
      notificationCalls += 1;
    },
  });
  const cookie = await login(baseUrl);

  const response = await fetch(`${baseUrl}/api/contacts/${contact.id}/payment-month`, {
    method: "POST",
    headers: { cookie, "content-type": "application/json" },
    body: JSON.stringify({
      year: 2026,
      month: 10,
      status: PAYMENT_STATUS.PAID,
      paymentType: PAYMENT_TYPES.CURRENT_ONLY,
    }),
  });
  const payload = await response.json();

  assert.equal(response.status, 200);
  assert.equal(payload.data.paymentRecorded, false);
  assert.equal(payload.data.notificationSent, false);
  assert.equal(notificationCalls, 0);
});

test("pembelian masa aktif mengaktifkan hotspot tanpa mengubah tunggakan", async () => {
  Object.assign(CONFIG, {
    AUTH_USERNAME: "operator",
    AUTH_PASSWORD: "test-password",
    SESSION_SECRET: "test-session-secret",
  });
  const calls = [];
  const contact = {
    id: "contact-active-period-route",
    name: "Pelanggan Masa Aktif",
    phoneNumber: "6281234567890",
    subscriptionType: "RECURRING",
    monthlyPaymentAmount: 100000,
    mikrotikUsername: "pelanggan_masa_aktif",
    mikrotikProfile: "50M",
    hotspotProvisioningStatus: "DISABLED",
    billingPausedForArrears: false,
    hotspotSuspendedForArrears: true,
    activePeriodPurchases: [],
  };
  const baseUrl = await startServer({
    getContact: (id) => String(id) === contact.id ? contact : null,
    hydrateContact: (value) => ({
      ...value,
      hasDebt: true,
      debtAmount: 200000,
      billingPausedForArrears: false,
    }),
    prepareHotspotLifecycleOperation: async () => { calls.push("prepare"); },
    updateHotspotProvisioningStatus: async () => { calls.push("status"); },
    markHotspotEnabled: async (id, result, options) => {
      calls.push("persist");
      const purchase = {
        ...options.activePeriodPurchase,
        amount: contact.monthlyPaymentAmount,
        paymentType: PAYMENT_TYPES.ACTIVE_PERIOD,
        status: PAYMENT_STATUS.PAID,
        paymentProvider: "manual",
      };
      Object.assign(contact, {
        hotspotProvisioningStatus: "ACTIVE",
        hotspotSuspendedForArrears: false,
        hotspotManualActivationWithArrears: true,
        hotspotReactivationEnabled: false,
        hotspotReactivationAt: purchase.activeUntil,
        activePeriodPurchases: [purchase],
      });
      return { ...contact, hasDebt: true, debtAmount: 200000 };
    },
    toPublicContact: (value) => value,
  }, {
    sendPaymentNotification: async (value, transactionId, paymentType, options) => {
      calls.push(`notify:${paymentType}:${options.paymentAmount}`);
      assert.equal(value.debtAmount, 200000);
      assert.equal(transactionId.startsWith("ACT-"), true);
    },
  }, {
    setHotspotUserDisabled: async (username, phoneNumber, disabled) => {
      calls.push(`router:${disabled}`);
      return { username, disabled };
    },
  });
  const cookie = await login(baseUrl);

  const response = await fetch(`${baseUrl}/api/contacts/${contact.id}/active-period-purchase`, {
    method: "POST",
    headers: { cookie, "content-type": "application/json" },
    body: JSON.stringify({ requestId: "ACT-66666666-6666-4666-8666-666666666666", paymentMethod: "cash" }),
  });
  const payload = await response.json();

  assert.equal(response.status, 200);
  assert.equal(payload.data.operation, "ACTIVATE");
  assert.equal(payload.data.purchase.amount, 100000);
  assert.equal(payload.data.purchase.paymentMethod, "cash");
  assert.equal(payload.data.contact.debtAmount, 200000);
  assert.equal(payload.data.contact.hotspotManualActivationWithArrears, true);
  assert.equal(payload.data.notificationSent, false);
  assert.equal(payload.data.notificationQueued, true);
  assert.deepEqual(calls, [
    "prepare",
    "status",
    "router:false",
    "persist",
  ]);
});

test("aktivasi biasa ditolak ketika akun masih memiliki tunggakan", async () => {
  Object.assign(CONFIG, {
    AUTH_USERNAME: "operator",
    AUTH_PASSWORD: "test-password",
    SESSION_SECRET: "test-session-secret",
  });
  let routerCalls = 0;
  const contact = {
    id: "contact-arrears-enable-rejected",
    subscriptionType: "RECURRING",
    mikrotikUsername: "pelanggan_menunggak",
    mikrotikProfile: "50M",
    hotspotProvisioningStatus: "DISABLED",
    billingPausedForArrears: false,
  };
  const baseUrl = await startServer({
    getContact: () => contact,
    hydrateContact: (value) => ({ ...value, billingPausedForArrears: false, hasDebt: true }),
  }, {}, {
    setHotspotUserDisabled: async () => { routerCalls += 1; },
  });
  const cookie = await login(baseUrl);

  const response = await fetch(`${baseUrl}/api/contacts/${contact.id}/hotspot/enable`, {
    method: "POST",
    headers: { cookie, "content-type": "application/json" },
    body: JSON.stringify({}),
  });
  const payload = await response.json();

  assert.equal(response.status, 409);
  assert.match(payload.error, /Beli paket satu bulan sebelum mengaktifkan akun prabayar/);
  assert.equal(routerCalls, 0);
});

test("API WhatsApp status memakai auth existing dan endpoint pemilih provider dihapus", async () => {
  CONFIG.WEB_API_KEY = "test-api-key";
  let settings = { dashboardTitle: "Test" };
  const baseUrl = await startServer({
    getSettings: () => ({ ...settings }),
    updateSettings: async (patch) => {
      settings = { ...settings, ...patch };
      return { ...settings };
    },
  }, {
    getTransportStatus: async () => ({
      selectedProvider: "baileys",
      state: "READY",
      deviceReady: true,
      whatsapp: "ready",
    }),
  });
  const headers = { "x-api-key": CONFIG.WEB_API_KEY, "content-type": "application/json" };

  const statusResponse = await fetch(`${baseUrl}/api/whatsapp/status`, { headers });
  const status = await statusResponse.json();
  assert.equal(statusResponse.status, 200);
  assert.equal(status.data.selectedProvider, "baileys");

  const providerResponse = await fetch(`${baseUrl}/api/whatsapp/provider`, {
    method: "POST",
    headers,
    body: JSON.stringify({ provider: "baileys" }),
  });
  assert.equal(providerResponse.status, 404);
});

test("API menolak pelanggan dengan nomor yang tidak terdaftar di WhatsApp", async () => {
  CONFIG.WEB_API_KEY = "test-api-key";
  let addContactCalls = 0;
  const baseUrl = await startServer({
    addContact: async (payload) => {
      addContactCalls += 1;
      return payload;
    },
    toPublicContact: (contact) => contact,
  }, {
    checkPhoneNumber: async (phoneNumber) => ({ phoneNumber, registered: false }),
  });

  const response = await fetch(`${baseUrl}/api/contacts`, {
    method: "POST",
    headers: { "x-api-key": CONFIG.WEB_API_KEY, "content-type": "application/json" },
    body: JSON.stringify({ name: "Tidak Ada WA", phoneNumber: "6281234567890" }),
  });
  const payload = await response.json();

  assert.equal(response.status, 422);
  assert.match(payload.error, /tidak terdaftar di WhatsApp/);
  assert.equal(addContactCalls, 0);
});

test("API menyimpan pelanggan setelah nomor dipastikan terdaftar di WhatsApp", async () => {
  CONFIG.WEB_API_KEY = "test-api-key";
  let validatedPhone = null;
  let savedPayload = null;
  const baseUrl = await startServer({
    addContact: async (payload) => {
      savedPayload = payload;
      return { id: "contact-1", ...payload };
    },
    toPublicContact: (contact) => contact,
  }, {
    checkPhoneNumber: async (phoneNumber) => {
      validatedPhone = phoneNumber;
      return { phoneNumber, registered: true };
    },
  });

  const response = await fetch(`${baseUrl}/api/contacts`, {
    method: "POST",
    headers: { "x-api-key": CONFIG.WEB_API_KEY, "content-type": "application/json" },
    body: JSON.stringify({ name: "Ada WA", phoneNumber: "6281234567890" }),
  });
  const payload = await response.json();

  assert.equal(response.status, 200);
  assert.equal(validatedPhone, "6281234567890");
  assert.equal(savedPayload.phoneNumber, "6281234567890");
  assert.equal(payload.data.id, "contact-1");
});

test("hapus pelanggan menghapus akun hotspot MikroTik sebelum data lokal", async () => {
  CONFIG.WEB_API_KEY = "test-api-key";
  const events = [];
  const contact = {
    id: "contact-delete-hotspot",
    name: "Pelanggan Hapus",
    phoneNumber: "6281234567890",
    mikrotikUsername: "pelanggan_hapus",
    mikrotikPassword: "67890",
    mikrotikProfile: "100M",
    hotspotProvisioningStatus: "ACTIVE",
  };
  const baseUrl = await startServer({
    getContact: (id) => (id === contact.id ? contact : null),
    deleteContact: async (id) => {
      events.push(`local:${id}`);
      return { deletedContact: contact, deletedReminders: 1 };
    },
    toPublicContact: ({ mikrotikPassword: _password, ...publicContact }) => publicContact,
  }, {}, {
    deleteHotspotUser: async (username, phoneNumber) => {
      events.push(`mikrotik:${username}:${phoneNumber}`);
      return { username, removedUsers: 1, activeSessionsKilled: 1 };
    },
  });

  const response = await fetch(`${baseUrl}/api/contacts/${contact.id}`, {
    method: "DELETE",
    headers: { "x-api-key": CONFIG.WEB_API_KEY },
  });
  const payload = await response.json();

  assert.equal(response.status, 200);
  assert.deepEqual(events, [
    "mikrotik:pelanggan_hapus:6281234567890",
    "local:contact-delete-hotspot",
  ]);
  assert.equal(payload.data.hotspot.removedUsers, 1);
  assert.equal(payload.data.hotspot.activeSessionsKilled, 1);
  assert.equal(Object.hasOwn(payload.data.deletedContact, "mikrotikPassword"), false);
});

test("data pelanggan dipertahankan ketika penghapusan akun hotspot gagal", async () => {
  CONFIG.WEB_API_KEY = "test-api-key";
  let localDeleteCalls = 0;
  const contact = {
    id: "contact-delete-failed",
    phoneNumber: "6281234567891",
    mikrotikUsername: "pelanggan_asing",
  };
  const baseUrl = await startServer({
    getContact: () => contact,
    deleteContact: async () => {
      localDeleteCalls += 1;
    },
  }, {}, {
    deleteHotspotUser: async () => {
      throw new Error("Akun terhubung ke pelanggan yang berbeda.");
    },
  });

  const response = await fetch(`${baseUrl}/api/contacts/${contact.id}`, {
    method: "DELETE",
    headers: { "x-api-key": CONFIG.WEB_API_KEY },
  });
  const payload = await response.json();

  assert.equal(response.status, 502);
  assert.match(payload.error, /Data pelanggan belum dihapus/);
  assert.equal(localDeleteCalls, 0);
});

test("akun hotspot, IP Binding, dan No-Admin dipulihkan ketika penghapusan data lokal gagal", async () => {
  CONFIG.WEB_API_KEY = "test-api-key";
  const events = [];
  const contact = {
    id: "contact-delete-rollback",
    phoneNumber: "6281234567892",
    mikrotikUsername: "pelanggan_rollback",
    mikrotikPassword: "67892",
    mikrotikProfile: "50M",
    mikrotikMacAddresses: ["AA:BB:CC:DD:EE:92"],
    hotspotAccessMode: "BOTH",
    hotspotProvisioningStatus: "ACTIVE",
  };
  const baseUrl = await startServer({
    getContact: () => contact,
    deleteContact: async () => {
      events.push("local-delete");
      throw new Error("database gagal");
    },
  }, {}, {
    deleteHotspotUser: async () => {
      events.push("mikrotik-delete");
      return { username: contact.mikrotikUsername, removedUsers: 1, activeSessionsKilled: 0 };
    },
    deleteIpBinding: async ({ macAddress }) => {
      events.push(`binding-delete:${macAddress}`);
      return { removedBindings: 1 };
    },
    deleteIpBindingNoAdminEntries: async (contactId) => {
      events.push(`no-admin-delete:${contactId}`);
    },
    reactivateHotspotUser: async (account) => {
      events.push(`mikrotik-restore:${account.username}`);
      return { ...account, created: true };
    },
    upsertIpBinding: async ({ macAddress, type }) => {
      events.push(`binding-restore:${macAddress}:${type}`);
    },
    syncIpBindingBandwidthForCustomer: async ({ contactId, disabled }) => {
      events.push(`binding-sync:${contactId}:${disabled}`);
    },
  });

  const response = await fetch(`${baseUrl}/api/contacts/${contact.id}`, {
    method: "DELETE",
    headers: { "x-api-key": CONFIG.WEB_API_KEY },
  });
  const payload = await response.json();

  assert.equal(response.status, 500);
  assert.match(payload.error, /sudah dipulihkan/);
  assert.deepEqual(events, [
    "mikrotik-delete",
    "binding-delete:AA:BB:CC:DD:EE:92",
    "no-admin-delete:contact-delete-rollback",
    "local-delete",
    "mikrotik-restore:pelanggan_rollback",
    "binding-restore:AA:BB:CC:DD:EE:92:bypassed",
    "binding-sync:contact-delete-rollback:false",
  ]);
});

test("admin dapat mengirim akun portal dan hotspot pelanggan lewat WhatsApp", async () => {
  const sentMessages = [];
  const rotatedPasswords = [];
  const accountMessageTemplate = [
    "PESAN AKUN CUSTOM {{companyNameUpper}}",
    "Pelanggan: {{name}}",
    "{{portalAccountDetails}}",
    "{{hotspotAccountDetails}}",
    "{{portalAccessGuide}}",
    "Salam, {{supportSignature}}",
  ].join("\n\n");
  const contact = {
    id: "contact-send-account",
    name: "Pelanggan Kirim Akun",
    phoneNumber: "6281234567890",
  };
  const baseUrl = await startServer({
    getContact: (id) => id === contact.id ? contact : null,
    getCustomerPortalAccountByContactId: (id) => id === contact.id ? {
      account: { username: "akun_portal", password: "portal-123" },
      contact,
    } : null,
    getCustomerPortalData: (id) => id === contact.id ? {
      hotspot: { username: "akun_hotspot", password: "hotspot-123", profile: "50M" },
    } : null,
    resetCustomerPortalPassword: async (_id, password) => {
      rotatedPasswords.push(password);
      return { previousHash: "old", currentHash: "new" };
    },
    getSettings: () => ({
      dashboardTitle: "Test",
      companyName: "Test ISP",
      supportSignature: "Admin Test ISP",
      customerAccountMessageTemplate: accountMessageTemplate,
    }),
  }, {
    sendMessage: async (phoneNumber, message, options) => {
      sentMessages.push({ phoneNumber, message, options });
      return { provider: "baileys", messageId: "message-account-1" };
    },
  });
  const cookie = await login(baseUrl);

  const response = await fetch(`${baseUrl}/api/contacts/${contact.id}/account-credentials`, {
    method: "POST",
    headers: { cookie, "content-type": "application/json" },
    body: JSON.stringify({ includePortal: true, includeHotspot: true }),
  });
  const payload = await response.json();

  assert.equal(response.status, 200);
  assert.deepEqual(payload.data.accounts, ["portal", "hotspot"]);
  assert.equal(payload.data.phoneNumber, contact.phoneNumber);
  assert.equal(payload.data.messageId, "message-account-1");
  assert.equal(sentMessages.length, 1);
  assert.equal(sentMessages[0].phoneNumber, contact.phoneNumber);
  assert.match(sentMessages[0].message, /PESAN AKUN CUSTOM TEST ISP/);
  assert.match(sentMessages[0].message, /Pelanggan: Pelanggan Kirim Akun/);
  assert.match(sentMessages[0].message, /Akun Portal Pelanggan/);
  assert.match(sentMessages[0].message, /Username: akun_portal/);
  assert.equal(rotatedPasswords.length, 1);
  assert.match(rotatedPasswords[0], /^[A-Za-z0-9_-]{24}$/);
  assert.ok(sentMessages[0].message.includes(`Password: ${rotatedPasswords[0]}`));
  assert.doesNotMatch(sentMessages[0].message, /Password: portal-123/);
  assert.match(sentMessages[0].message, /Akun WiFi/);
  assert.match(sentMessages[0].message, /Username: akun_hotspot/);
  assert.match(sentMessages[0].message, /Password: hotspot-123/);
  assert.match(sentMessages[0].message, new RegExp(`${baseUrl}/pelanggan/login`));
  assert.match(sentMessages[0].message, /melihat tagihan/);
  assert.match(sentMessages[0].message, /mengganti password/);
  assert.match(sentMessages[0].message, /Salam, Admin Test ISP/);
  assert.equal(sentMessages[0].options.context.type, "customer-account-credentials");
});

test("pengiriman akun hotspot ditolak ketika akun tidak tersedia di MikroTik", async () => {
  let sendCalls = 0;
  const contact = {
    id: "contact-send-disabled-account",
    name: "Pelanggan Hotspot Disabled",
    phoneNumber: "6281234567891",
  };
  const baseUrl = await startServer({
    getContact: (id) => id === contact.id ? contact : null,
    getCustomerPortalAccountByContactId: () => ({
      account: { username: "akun_portal_disabled", password: "portal-123" },
      contact,
    }),
    getCustomerPortalData: () => ({ hotspot: null }),
  }, {
    sendMessage: async () => {
      sendCalls += 1;
      return { provider: "baileys" };
    },
  });
  const cookie = await login(baseUrl);

  const response = await fetch(`${baseUrl}/api/contacts/${contact.id}/account-credentials`, {
    method: "POST",
    headers: { cookie, "content-type": "application/json" },
    body: JSON.stringify({ includePortal: false, includeHotspot: true }),
  });
  const payload = await response.json();

  assert.equal(response.status, 409);
  assert.equal(payload.error, "Akun hotspot tidak tersedia atau sedang dinonaktifkan di MikroTik.");
  assert.equal(sendCalls, 0);
});

test("registrasi hotspot menyimpan PENDING sebelum membuat akun MikroTik", async () => {
  CONFIG.WEB_API_KEY = "test-api-key";
  const events = [];
  const contact = {
    id: "contact-hotspot-1",
    name: "Pelanggan Hotspot",
    phoneNumber: "6281234567890",
    mikrotikUsername: "pelanggan_hotspot",
    mikrotikProfile: "100M",
    mikrotikPassword: "67890",
    hotspotSendCredentials: false,
  };
  const baseUrl = await startServer({
    prepareHotspotRegistration: async () => {
      events.push("db:pending");
      contact.hotspotProvisioningStatus = "PENDING";
      return { contact };
    },
    getContact: () => contact,
    updateHotspotProvisioningStatus: async (_id, status) => {
      events.push(`db:${status.toLowerCase()}`);
      contact.hotspotProvisioningStatus = status;
      return { contact, pelanggan: { username: contact.mikrotikUsername } };
    },
    toPublicContact: (value) => value,
  }, {}, {
    createHotspotCustomer: async () => {
      events.push("mikrotik:create");
      return {
        username: contact.mikrotikUsername,
        password: contact.mikrotikPassword,
        profile: contact.mikrotikProfile,
        name: contact.name,
        phoneNumber: contact.phoneNumber,
        created: true,
      };
    },
    verifyHotspotCustomer: async (registered) => {
      events.push("mikrotik:verify");
      return { username: registered.username };
    },
  });

  const response = await fetch(`${baseUrl}/api/mikrotik/customers`, {
    method: "POST",
    headers: { "x-api-key": CONFIG.WEB_API_KEY, "content-type": "application/json" },
    body: JSON.stringify({
      name: contact.name,
      phoneNumber: contact.phoneNumber,
      profile: contact.mikrotikProfile,
    }),
  });

  assert.equal(response.status, 200);
  assert.deepEqual(events, [
    "db:pending",
    "db:provisioning",
    "mikrotik:create",
    "mikrotik:verify",
    "db:active",
  ]);
});

test("endpoint akun hotspot membuat akun untuk pelanggan yang sudah tersimpan", async () => {
  CONFIG.WEB_API_KEY = "test-api-key";
  const events = [];
  const contact = {
    id: "contact-existing-customer",
    name: "Pelanggan Existing",
    phoneNumber: "6281234567896",
    mikrotikUsername: "",
    mikrotikProfile: "",
    mikrotikPassword: "",
    hotspotProvisioningStatus: "NONE",
  };
  const baseUrl = await startServer({
    getContact: (id) => (String(id) === contact.id ? contact : null),
    prepareContactUpdate: async (_id, payload) => {
      events.push(`db:prepare:${payload.mikrotikUsername}:${payload.mikrotikProfile}`);
      Object.assign(contact, {
        mikrotikUsername: payload.mikrotikUsername,
        mikrotikProfile: payload.mikrotikProfile,
        mikrotikPassword: payload.mikrotikPassword || "67896",
        hotspotProvisioningStatus: "PENDING",
        hotspotProvisioningOperation: "CREATE",
      });
      return { contact, hotspotSyncRequired: true };
    },
    updateHotspotProvisioningStatus: async (_id, status) => {
      events.push(`db:${status.toLowerCase()}`);
      contact.hotspotProvisioningStatus = status;
      return { contact, pelanggan: { username: contact.mikrotikUsername } };
    },
    toPublicContact: (value) => value,
  }, {}, {
    createHotspotCustomer: async (payload) => {
      events.push(`mikrotik:create:${payload.username}`);
      return { ...payload, created: true };
    },
    verifyHotspotCustomer: async (registered) => {
      events.push("mikrotik:verify");
      return { username: registered.username };
    },
  });

  const response = await fetch(`${baseUrl}/api/contacts/${contact.id}/hotspot`, {
    method: "POST",
    headers: { "x-api-key": CONFIG.WEB_API_KEY, "content-type": "application/json" },
    body: JSON.stringify({
      mikrotikUsername: "pelanggan_existing",
      mikrotikProfile: "100M",
      mikrotikPassword: "67896",
      sendCredentials: false,
    }),
  });
  const payload = await response.json();

  assert.equal(response.status, 200);
  assert.equal(payload.data.hotspotSynced, true);
  assert.equal(payload.data.mikrotikUsername, "pelanggan_existing");
  assert.deepEqual(events, [
    "db:prepare:pelanggan_existing:100M",
    "db:provisioning",
    "mikrotik:create:pelanggan_existing",
    "mikrotik:verify",
    "db:active",
  ]);
});

test("endpoint akun hotspot menyimpan jadwal tanpa provisioning ulang", async () => {
  CONFIG.WEB_API_KEY = "test-api-key";
  const contact = {
    id: "contact-hotspot-schedule",
    name: "Pelanggan Jadwal",
    phoneNumber: "6281234567895",
    mikrotikUsername: "pelanggan_jadwal",
    mikrotikProfile: "50M",
    hotspotProvisioningStatus: "ACTIVE",
  };
  let savedPayload = null;
  const baseUrl = await startServer({
    getContact: (id) => (String(id) === contact.id ? contact : null),
    prepareContactUpdate: async (_id, payload) => {
      savedPayload = payload;
      Object.assign(contact, {
        hotspotReactivationEnabled: payload.hotspotReactivationEnabled,
        hotspotReactivationAt: payload.hotspotReactivationAt,
      });
      return { contact, hotspotSyncRequired: false };
    },
    toPublicContact: (value) => value,
  });

  const response = await fetch(`${baseUrl}/api/contacts/${contact.id}/hotspot`, {
    method: "POST",
    headers: { "x-api-key": CONFIG.WEB_API_KEY, "content-type": "application/json" },
    body: JSON.stringify({
      mikrotikUsername: contact.mikrotikUsername,
      mikrotikProfile: contact.mikrotikProfile,
      hotspotReactivationEnabled: true,
      hotspotReactivationAt: "2026-10-20 08:30",
      sendCredentials: false,
    }),
  });
  const payload = await response.json();

  assert.equal(response.status, 200);
  assert.equal(savedPayload.hotspotReactivationEnabled, true);
  assert.equal(savedPayload.hotspotReactivationAt, "2026-10-20 08:30");
  assert.equal(payload.data.hotspotSynced, undefined);
});

test("endpoint akun hotspot menyinkronkan beberapa MAC IP Binding milik pelanggan", async () => {
  CONFIG.WEB_API_KEY = "test-api-key";
  const contact = {
    id: "contact-multi-binding",
    name: "Pelanggan Multi Perangkat",
    phoneNumber: "6281234567810",
    mikrotikUsername: "pelanggan_multi",
    mikrotikProfile: "50M",
    mikrotikMacAddresses: ["AA:BB:CC:DD:EE:02"],
    hotspotProvisioningStatus: "ACTIVE",
  };
  const routerCalls = [];
  const baseUrl = await startServer({
    getContact: (id) => (String(id) === contact.id ? contact : null),
    prepareContactUpdate: async () => ({ contact, hotspotSyncRequired: false }),
    hasContactMikrotikMac: () => false,
    setContactMikrotikMacAddresses: async (_id, macAddresses) => {
      contact.mikrotikMacAddresses = [...macAddresses];
      return contact;
    },
    toPublicContact: (value) => value,
  }, {}, {
    upsertIpBinding: async (payload) => {
      routerCalls.push({ action: "upsert", ...payload });
      return payload;
    },
    deleteIpBinding: async (payload) => {
      routerCalls.push({ action: "delete", ...payload });
      return { ...payload, removedBindings: 1 };
    },
  });

  const response = await fetch(`${baseUrl}/api/contacts/${contact.id}/hotspot`, {
    method: "POST",
    headers: { "x-api-key": CONFIG.WEB_API_KEY, "content-type": "application/json" },
    body: JSON.stringify({
      mikrotikUsername: contact.mikrotikUsername,
      mikrotikProfile: contact.mikrotikProfile,
      mikrotikMacAddresses: ["AA:BB:CC:DD:EE:02", "AA-BB-CC-DD-EE-06"],
    }),
  });
  const payload = await response.json();

  assert.equal(response.status, 200);
  assert.equal(payload.data.hotspotSynced, true);
  assert.deepEqual(contact.mikrotikMacAddresses, ["AA:BB:CC:DD:EE:02", "AA:BB:CC:DD:EE:06"]);
  assert.deepEqual(routerCalls, [{
    action: "upsert",
    macAddress: "AA:BB:CC:DD:EE:06",
    contactId: contact.id,
    type: "bypassed",
  }]);
});

test("kegagalan provisioning mempertahankan pelanggan sebagai FAILED", async () => {
  CONFIG.WEB_API_KEY = "test-api-key";
  const statuses = [];
  const contact = {
    id: "contact-hotspot-failed",
    name: "Pelanggan Gagal",
    phoneNumber: "6281234567891",
    mikrotikUsername: "pelanggan_gagal",
    mikrotikProfile: "100M",
    mikrotikPassword: "67891",
  };
  const baseUrl = await startServer({
    prepareHotspotRegistration: async () => ({ contact }),
    getContact: () => contact,
    updateHotspotProvisioningStatus: async (_id, status, options) => {
      statuses.push({ status, error: options.error });
      contact.hotspotProvisioningStatus = status;
      contact.hotspotProvisioningError = options.error || "";
      return { contact, pelanggan: { username: contact.mikrotikUsername } };
    },
    toPublicContact: (value) => value,
  }, {}, {
    createHotspotCustomer: async () => {
      throw new Error("router tidak terjangkau");
    },
  });

  const response = await fetch(`${baseUrl}/api/mikrotik/customers`, {
    method: "POST",
    headers: { "x-api-key": CONFIG.WEB_API_KEY, "content-type": "application/json" },
    body: JSON.stringify({
      name: contact.name,
      phoneNumber: contact.phoneNumber,
      profile: contact.mikrotikProfile,
    }),
  });
  const payload = await response.json();

  assert.equal(response.status, 502);
  assert.match(payload.error, /Data pelanggan tersimpan/);
  assert.equal(contact.hotspotProvisioningStatus, "FAILED");
  assert.match(contact.hotspotProvisioningError, /router tidak terjangkau/);
  assert.deepEqual(statuses.map((item) => item.status), ["PROVISIONING", "FAILED"]);
});

test("endpoint retry provisioning memakai data pelanggan tersimpan secara idempotent", async () => {
  CONFIG.WEB_API_KEY = "test-api-key";
  const statuses = [];
  const contact = {
    id: "contact-hotspot-retry",
    name: "Pelanggan Retry",
    phoneNumber: "6281234567892",
    mikrotikUsername: "pelanggan_retry",
    mikrotikProfile: "100M",
    mikrotikPassword: "67892",
    hotspotProvisioningStatus: "FAILED",
    hotspotProvisioningError: "koneksi terputus setelah perintah dikirim ke MikroTik",
    hotspotProvisioningOperation: "CREATE",
    hotspotSendCredentials: false,
  };
  const baseUrl = await startServer({
    getContact: () => contact,
    updateHotspotProvisioningStatus: async (_id, status) => {
      statuses.push(status);
      contact.hotspotProvisioningStatus = status;
      return { contact, pelanggan: { username: contact.mikrotikUsername } };
    },
    toPublicContact: (value) => value,
  }, {}, {
    createHotspotCustomer: async (payload) => {
      assert.equal(payload.adoptExisting, true);
      return { ...payload, created: false };
    },
    verifyHotspotCustomer: async (registered) => ({ username: registered.username }),
  });

  const response = await fetch(`${baseUrl}/api/contacts/${contact.id}/hotspot/provision`, {
    method: "POST",
    headers: { "x-api-key": CONFIG.WEB_API_KEY, "content-type": "application/json" },
    body: JSON.stringify({}),
  });
  const payload = await response.json();

  assert.equal(response.status, 200);
  assert.equal(payload.data.created, false);
  assert.equal(payload.data.contact.hotspotProvisioningStatus, "ACTIVE");
  assert.deepEqual(statuses, ["PROVISIONING", "ACTIVE"]);
});

test("edit hotspot menyimpan PENDING sebelum memperbarui akun MikroTik lama", async () => {
  CONFIG.WEB_API_KEY = "test-api-key";
  const events = [];
  const contact = {
    id: "contact-hotspot-edit",
    name: "Pelanggan Edit",
    phoneNumber: "6281234567893",
    mikrotikUsername: "pelanggan_baru",
    mikrotikProfile: "100M",
    mikrotikPassword: "67893",
    hotspotProvisioningStatus: "PENDING",
    hotspotProvisioningOperation: "UPDATE",
    hotspotProvisioningPrevious: {
      username: "pelanggan_lama",
      phoneNumber: "6281234567892",
      profile: "50M",
      password: "67892",
    },
  };
  const baseUrl = await startServer({
    getContact: () => contact,
    prepareContactUpdate: async () => {
      events.push("db:pending-update");
      return { contact, hotspotSyncRequired: true };
    },
    updateHotspotProvisioningStatus: async (_id, status) => {
      events.push(`db:${status.toLowerCase()}`);
      contact.hotspotProvisioningStatus = status;
      if (status === "ACTIVE") {
        contact.hotspotProvisioningOperation = "NONE";
        contact.hotspotProvisioningPrevious = null;
      }
      return { contact, pelanggan: { username: contact.mikrotikUsername } };
    },
    toPublicContact: (value) => value,
  }, {}, {
    updateHotspotCustomer: async (payload) => {
      events.push(`mikrotik:update:${payload.previousUsername}`);
      return {
        username: payload.username,
        password: payload.password,
        profile: payload.profile,
        name: payload.name,
        phoneNumber: payload.phoneNumber,
        updated: true,
      };
    },
    verifyHotspotCustomer: async (registered) => {
      events.push("mikrotik:verify");
      return { username: registered.username };
    },
  });

  const response = await fetch(`${baseUrl}/api/contacts/${contact.id}`, {
    method: "PUT",
    headers: { "x-api-key": CONFIG.WEB_API_KEY, "content-type": "application/json" },
    body: JSON.stringify({
      name: contact.name,
      phoneNumber: contact.phoneNumber,
      mikrotikUsername: contact.mikrotikUsername,
      mikrotikProfile: contact.mikrotikProfile,
    }),
  });
  const payload = await response.json();

  assert.equal(response.status, 200);
  assert.equal(payload.data.hotspotSynced, true);
  assert.deepEqual(events, [
    "db:pending-update",
    "db:provisioning",
    "mikrotik:update:pelanggan_lama",
    "mikrotik:verify",
    "db:active",
  ]);
});

test("retry edit hotspot tetap memakai snapshot username lama", async () => {
  CONFIG.WEB_API_KEY = "test-api-key";
  const statuses = [];
  let previousUsername = null;
  const contact = {
    id: "contact-hotspot-edit-retry",
    name: "Pelanggan Edit Retry",
    phoneNumber: "6281234567894",
    mikrotikUsername: "username_baru",
    mikrotikProfile: "100M",
    mikrotikPassword: "67894",
    hotspotProvisioningStatus: "FAILED",
    hotspotProvisioningOperation: "UPDATE",
    hotspotProvisioningPrevious: {
      username: "username_lama",
      phoneNumber: "6281234567893",
      profile: "50M",
      password: "67893",
    },
  };
  const baseUrl = await startServer({
    getContact: () => contact,
    updateHotspotProvisioningStatus: async (_id, status) => {
      statuses.push(status);
      contact.hotspotProvisioningStatus = status;
      return { contact, pelanggan: { username: contact.mikrotikUsername } };
    },
    toPublicContact: (value) => value,
  }, {}, {
    updateHotspotCustomer: async (payload) => {
      previousUsername = payload.previousUsername;
      return { ...payload, updated: false };
    },
    verifyHotspotCustomer: async (registered) => ({ username: registered.username }),
  });

  const response = await fetch(`${baseUrl}/api/contacts/${contact.id}/hotspot/provision`, {
    method: "POST",
    headers: { "x-api-key": CONFIG.WEB_API_KEY, "content-type": "application/json" },
    body: JSON.stringify({}),
  });

  assert.equal(response.status, 200);
  assert.equal(previousUsername, "username_lama");
  assert.deepEqual(statuses, ["PROVISIONING", "ACTIVE"]);
});

test("retry lifecycle reaktivasi diteruskan ke scheduler, bukan provisioning create", async () => {
  CONFIG.WEB_API_KEY = "test-api-key";
  let schedulerCalls = 0;
  let createCalls = 0;
  const contact = {
    id: "contact-reactivation-retry",
    name: "Pelanggan Reaktivasi",
    phoneNumber: "6281234567899",
    mikrotikUsername: "pelanggan_reaktivasi",
    mikrotikProfile: "100M",
    hotspotProvisioningStatus: "FAILED",
    hotspotProvisioningOperation: "REACTIVATE",
  };
  const baseUrl = await startServer({
    getContact: () => contact,
    hydrateContact: (value) => value,
    toPublicContact: (value) => value,
  }, {}, {
    createHotspotCustomer: async () => {
      createCalls += 1;
    },
  }, {
    reactivateContact: async () => {
      schedulerCalls += 1;
      contact.hotspotProvisioningStatus = "ACTIVE";
      contact.hotspotProvisioningOperation = "NONE";
      return {
        operation: "REACTIVATE",
        username: contact.mikrotikUsername,
        password: "secret",
        contact,
        notification: { sent: false },
      };
    },
  });

  const response = await fetch(`${baseUrl}/api/contacts/${contact.id}/hotspot/provision`, {
    method: "POST",
    headers: { "x-api-key": CONFIG.WEB_API_KEY, "content-type": "application/json" },
    body: JSON.stringify({}),
  });
  const payload = await response.json();

  assert.equal(response.status, 200);
  assert.equal(payload.data.operation, "REACTIVATE");
  assert.equal(payload.data.password, undefined);
  assert.equal(schedulerCalls, 1);
  assert.equal(createCalls, 0);
});

test("admin dapat menonaktifkan akun hotspot di MikroTik tanpa menghapus data", async () => {
  CONFIG.WEB_API_KEY = "test-api-key";
  const contact = {
    id: "contact-disable-hotspot",
    name: "Pelanggan Disable",
    phoneNumber: "6281234567898",
    mikrotikUsername: "pelanggan_disable",
    mikrotikProfile: "100M",
    mikrotikPassword: "67898",
    hotspotProvisioningStatus: "ACTIVE",
    hotspotProvisioningOperation: "NONE",
  };
  const calls = [];
  const baseUrl = await startServer({
    getContact: () => contact,
    prepareHotspotLifecycleOperation: async (_id, operation) => {
      calls.push(`prepare:${operation}`);
      contact.hotspotProvisioningOperation = operation;
      return contact;
    },
    updateHotspotProvisioningStatus: async (_id, status) => {
      calls.push(`status:${status}`);
      contact.hotspotProvisioningStatus = status;
      return { contact };
    },
    markHotspotDisabled: async () => {
      calls.push("mark:disabled");
      contact.hotspotProvisioningStatus = "DISABLED";
      contact.hotspotProvisioningOperation = "NONE";
      return contact;
    },
    toPublicContact: (value) => value,
  }, {}, {
    setHotspotUserDisabled: async (username, phoneNumber, disabled) => {
      calls.push(`router:${username}:${phoneNumber}:${disabled}`);
      return { username, disabled, activeSessionsKilled: 1 };
    },
  });

  const response = await fetch(`${baseUrl}/api/contacts/${contact.id}/hotspot/disable`, {
    method: "POST",
    headers: { "x-api-key": CONFIG.WEB_API_KEY, "content-type": "application/json" },
    body: JSON.stringify({}),
  });
  const payload = await response.json();

  assert.equal(response.status, 200);
  assert.equal(payload.data.operation, "DISABLE");
  assert.equal(payload.data.disabled, true);
  assert.deepEqual(calls, [
    "prepare:DISABLE",
    "status:PROVISIONING",
    "router:pelanggan_disable:6281234567898:true",
    "mark:disabled",
  ]);
});

test("admin dapat memilih IP Binding saja tanpa menonaktifkan layanan pelanggan", async () => {
  CONFIG.WEB_API_KEY = "test-api-key";
  const contact = {
    id: "contact-binding-only",
    name: "Pelanggan Binding",
    phoneNumber: "6281234567808",
    mikrotikUsername: "pelanggan_binding",
    mikrotikProfile: "50M",
    mikrotikMacAddresses: ["AA:BB:CC:DD:EE:08", "AA:BB:CC:DD:EE:0A"],
    hotspotAccessMode: "BOTH",
    hotspotProvisioningStatus: "ACTIVE",
  };
  const calls = [];
  const baseUrl = await startServer({
    getContact: () => contact,
    setContactHotspotAccessMode: async (_id, mode) => {
      calls.push(`db:${mode}`);
      contact.hotspotAccessMode = mode;
      contact.hotspotProvisioningStatus = "ACTIVE";
      return contact;
    },
    toPublicContact: (value) => value,
  }, {}, {
    setHotspotUserDisabled: async (username, phoneNumber, disabled) => {
      calls.push(`user:${username}:${phoneNumber}:${disabled}`);
      return { username, disabled, activeSessionsKilled: 1 };
    },
    upsertIpBinding: async ({ macAddress, contactId, type }) => {
      calls.push(`binding:${macAddress}:${contactId}:${type}`);
      return { macAddress, contactId, type };
    },
  });

  const response = await fetch(`${baseUrl}/api/contacts/${contact.id}/hotspot/access-mode`, {
    method: "POST",
    headers: { "x-api-key": CONFIG.WEB_API_KEY, "content-type": "application/json" },
    body: JSON.stringify({ mode: "IP_BINDING_ONLY" }),
  });
  const payload = await response.json();

  assert.equal(response.status, 200);
  assert.equal(payload.data.operation, "ACCESS_MODE");
  assert.equal(payload.data.contact.hotspotAccessMode, "IP_BINDING_ONLY");
  assert.equal(payload.data.contact.hotspotProvisioningStatus, "ACTIVE");
  assert.deepEqual(calls, [
    "user:pelanggan_binding:6281234567808:true",
    `binding:AA:BB:CC:DD:EE:08:${contact.id}:bypassed`,
    `binding:AA:BB:CC:DD:EE:0A:${contact.id}:bypassed`,
    "db:IP_BINDING_ONLY",
  ]);
});

test("endpoint pembayaran tunggakan lama tidak memproses transaksi ketika sistem hanya prabayar", async () => {
  CONFIG.WEB_API_KEY = "test-api-key";
  let updateArguments = null;
  let notificationArguments = null;
  const contact = {
    id: "contact-partial-api",
    name: "Pelanggan Cicilan",
    phoneNumber: "6281234567803",
    paymentStatus: PAYMENT_STATUS.UNPAID,
    paymentType: null,
    paymentAppliedAmount: 100_000,
    debtAmount: 100_000,
  };
  const baseUrl = await startServer({
    updatePaymentStatus: async (...args) => {
      updateArguments = args;
      return contact;
    },
    toPublicContact: (value) => value,
  }, {
    sendPaymentNotification: async (...args) => {
      notificationArguments = args;
      return { phoneNumber: contact.phoneNumber, transactionId: args[1] };
    },
  });

  const response = await fetch(`${baseUrl}/api/contacts/${contact.id}/payment`, {
    method: "POST",
    headers: { "x-api-key": CONFIG.WEB_API_KEY, "content-type": "application/json" },
    body: JSON.stringify({
      status: PAYMENT_STATUS.UNPAID,
      paymentType: PAYMENT_TYPES.ARREARS_ONLY,
      paymentAmount: 100_000,
    }),
  });
  const payload = await response.json();

  assert.equal(response.status, 400);
  assert.equal(updateArguments, null);
  assert.equal(notificationArguments, null);
  assert.ok(payload.error);
});

test("endpoint pengingat tagihan mengirim untuk pelanggan dengan satu tunggakan", async () => {
  CONFIG.WEB_API_KEY = "test-api-key";
  let sentContact = null;
  const contact = {
    id: "contact-billing-reminder",
    name: "Pelanggan Tunggakan",
    phoneNumber: "6281234567890",
    paymentStatus: "UNPAID",
    currentPaymentStatus: "UNPAID",
    hasDebt: true,
    debtCount: 1,
  };
  const baseUrl = await startServer({
    getContact: () => contact,
    hydrateContact: (value) => value,
    toPublicContact: (value) => value,
  }, {
    sendBillingDebtReminder: async (value) => {
      sentContact = value;
      return {
        phoneNumber: value.phoneNumber,
        debtCount: value.debtCount,
        totalAmount: 200000,
        provider: "baileys",
      };
    },
  });

  const response = await fetch(`${baseUrl}/api/contacts/${contact.id}/billing-reminder`, {
    method: "POST",
    headers: { "x-api-key": CONFIG.WEB_API_KEY, "content-type": "application/json" },
    body: JSON.stringify({}),
  });
  const payload = await response.json();

  assert.equal(response.status, 200);
  assert.equal(sentContact.id, contact.id);
  assert.equal(payload.data.phoneNumber, contact.phoneNumber);
  assert.equal(payload.data.totalAmount, 200000);
});

test("endpoint pengingat tagihan mengirim tagihan jatuh tempo meski belum memiliki tunggakan bulan lalu", async () => {
  CONFIG.WEB_API_KEY = "test-api-key";
  let sentContact = null;
  const contact = {
    id: "overdue-current-billing",
    name: "Pelanggan Jatuh Tempo",
    phoneNumber: "6281234567890",
    paymentStatus: "UNPAID",
    currentPaymentStatus: "UNPAID",
    dueStatus: "OVERDUE",
    hasDebt: false,
    debtCount: 0,
  };
  const baseUrl = await startServer({
    getContact: () => contact,
    hydrateContact: (value) => value,
    toPublicContact: (value) => value,
  }, {
    sendBillingDebtReminder: async (value) => {
      sentContact = value;
      return { phoneNumber: value.phoneNumber, debtCount: 0, totalAmount: 100000, provider: "baileys" };
    },
  });

  const response = await fetch(`${baseUrl}/api/contacts/${contact.id}/billing-reminder`, {
    method: "POST",
    headers: { "x-api-key": CONFIG.WEB_API_KEY, "content-type": "application/json" },
    body: JSON.stringify({}),
  });
  const payload = await response.json();

  assert.equal(response.status, 200);
  assert.equal(sentContact.id, contact.id);
  assert.equal(payload.data.totalAmount, 100000);
});

test("endpoint pengingat tagihan menolak pelanggan lunas atau tagihan yang belum jatuh tempo tanpa tunggakan", async () => {
  CONFIG.WEB_API_KEY = "test-api-key";
  const cases = [
    {
      contact: { id: "paid", paymentStatus: "PAID", currentPaymentStatus: "PAID", hasDebt: false, debtCount: 0 },
      error: /jatuh tempo atau memiliki tunggakan/,
    },
    {
      contact: { id: "no-debt", paymentStatus: "UNPAID", currentPaymentStatus: "UNPAID", dueStatus: "UPCOMING", hasDebt: false, debtCount: 0 },
      error: /jatuh tempo atau memiliki tunggakan/,
    },
    {
      contact: { id: "two-arrears", paymentStatus: "UNPAID", currentPaymentStatus: "UNPAID", hasDebt: true, debtCount: 2 },
      error: /2 tunggakan atau lebih/,
    },
  ];

  for (const item of cases) {
    const baseUrl = await startServer({
      getContact: () => item.contact,
      hydrateContact: (value) => value,
    });
    const response = await fetch(`${baseUrl}/api/contacts/${item.contact.id}/billing-reminder`, {
      method: "POST",
      headers: { "x-api-key": CONFIG.WEB_API_KEY, "content-type": "application/json" },
      body: JSON.stringify({}),
    });
    const payload = await response.json();

    assert.equal(response.status, 400);
    assert.match(payload.error, item.error);
  }
});

test("gagal mengirim akun portal memulihkan hash sebelumnya", async () => {
  const contact = { id: "portal-send-failed", name: "Portal", phoneNumber: "6281234567896" };
  const events = [];
  const baseUrl = await startServer({
    getContact: () => contact,
    getCustomerPortalAccountByContactId: () => ({
      account: { username: "portal", password: "legacy-password" }, contact,
    }),
    getCustomerPortalData: () => ({ hotspot: null }),
    resetCustomerPortalPassword: async (_id, password) => {
      events.push("reset");
      assert.match(password, /^[A-Za-z0-9_-]{24}$/);
      return { previousHash: "old", currentHash: "new" };
    },
    restoreCustomerPortalPassword: async (_id, previous, current) => {
      assert.equal(previous, "old");
      assert.equal(current, "new");
      events.push("restore");
      return true;
    },
  }, {
    sendMessage: async () => {
      events.push("send");
      throw new Error("WA tidak tersedia");
    },
  });
  const cookie = await login(baseUrl);
  const response = await fetch(`${baseUrl}/api/contacts/${contact.id}/account-credentials`, {
    method: "POST", headers: { cookie, "content-type": "application/json" },
    body: JSON.stringify({ includePortal: true }),
  });
  assert.equal(response.status, 400);
  assert.deepEqual(events, ["reset", "send", "restore"]);
});

test("penghapusan pelanggan dengan transaksi aktif tidak menyentuh MikroTik", async () => {
  CONFIG.WEB_API_KEY = "test-api-key";
  const contact = {
    id: "pending-delete", phoneNumber: "6281234567895",
    mikrotikUsername: "pending_delete", mikrotikProfile: "50M",
  };
  let deletedFromRouter = 0;
  let deletedFromDb = 0;
  const baseUrl = await startServer({
    getContact: () => contact,
    assertContactDeletionAllowed: () => {
      const error = new Error("Masih ada transaksi Midtrans aktif");
      error.statusCode = 409;
      throw error;
    },
    deleteContact: async () => { deletedFromDb += 1; },
  }, {}, {
    deleteHotspotUser: async () => { deletedFromRouter += 1; },
  });
  const response = await fetch(`${baseUrl}/api/contacts/${contact.id}`, {
    method: "DELETE", headers: { "x-api-key": CONFIG.WEB_API_KEY },
  });
  assert.equal(response.status, 409);
  assert.equal(deletedFromRouter, 0);
  assert.equal(deletedFromDb, 0);
});

test("endpoint gabungan memerlukan autentikasi dan mengirim dua file ke Telegram", async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "combined-backup-web-"));
  Object.assign(CONFIG, {
    WEB_API_KEY: "test-manual-backups-secret",
    TELEGRAM_BOT_TOKEN: "telegram-test-token",
    TELEGRAM_CHAT_IDS: "123456",
    DB_STORAGE: path.join(directory, "database.sqlite"),
  });
  let routerCleaned = 0;
  const deliveredFiles = [];
  try {
    const baseUrl = await startServer({
      async createBackup() {
        const backupDir = path.join(directory, "backups", "current");
        await fs.mkdir(backupDir, { recursive: true });
        await fs.writeFile(path.join(backupDir, "database.sqlite"), "safe sqlite snapshot");
        return { backupDir };
      },
    }, {
      async sendTelegramFile(chatId, filePath, caption) {
        deliveredFiles.push({
          chatId,
          content: await fs.readFile(filePath, "utf8"),
          caption,
        });
      },
    }, {
      async generateDailyBackupFile() {
        const filePath = path.join(directory, "router.rsc");
        await fs.writeFile(filePath, "router config");
        return {
          filePath,
          fileName: "router.rsc",
          async cleanup() {
            routerCleaned += 1;
            await fs.rm(filePath);
          },
        };
      },
    });

    const unauthorized = await fetch(`${baseUrl}/api/backups/send`, { method: "POST" });
    assert.equal(unauthorized.status, 401);
    const headers = { "x-api-key": CONFIG.WEB_API_KEY, "content-type": "application/json" };
    const response = await fetch(`${baseUrl}/api/backups/send`, {
      method: "POST",
      headers,
      body: JSON.stringify({}),
    });
    assert.equal(response.status, 202);
    let job = (await response.json()).data;
    assert.equal(job.type, "MANUAL_BACKUPS");
    assert.equal(job.total, 2);

    for (let attempt = 0; attempt < 60 && !["COMPLETED", "FAILED"].includes(job.status); attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 20));
      const jobResponse = await fetch(`${baseUrl}/api/jobs/${job.id}`, { headers });
      assert.equal(jobResponse.status, 200);
      job = (await jobResponse.json()).data;
    }

    assert.equal(job.status, "COMPLETED", job.error);
    assert.equal(job.result.files.length, 2);
    assert.deepEqual(job.result.files.map((file) => file.status), ["sent", "sent"]);
    assert.deepEqual(deliveredFiles.map((item) => item.content), ["router config", "safe sqlite snapshot"]);
    assert.equal(routerCleaned, 1);
    assert.equal(await fs.readFile(path.join(directory, "backups", "current", "database.sqlite"), "utf8"), "safe sqlite snapshot");
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test("identitas aplikasi di halaman login aman dan sesuai pengaturan", async () => {
  const baseUrl = await startServer({
    getSettings: () => ({
      dashboardTitle: "WiFi Admin",
      appBrandName: 'ISP <b>Baru</b>',
      appBrandSubtitle: 'Layanan <pelanggan>',
    }),
    getAppBrandIconMeta: () => ({ hasIcon: true, version: "0123456789abcdef0123" }),
  });
  const response = await fetch(`${baseUrl}/login`);
  const html = await response.text();
  assert.equal(response.status, 200);
  assert.match(html, /<title>Login - WiFi Admin<\/title>/);
  assert.match(html, /<strong>ISP &lt;b&gt;Baru&lt;\/b&gt;<\/strong>/);
  assert.match(html, /<small>Layanan &lt;pelanggan&gt;<\/small>/);
  assert.match(html, /<img src="\/branding\/icon"/);
  assert.match(html, /class="brand-icon has-custom-icon"/);
  assert.doesNotMatch(html, /__APP_BRAND_/);
  assert.doesNotMatch(html, /<strong>ISP <b>/);
});

test("ikon aplikasi bisa diunggah admin, dibaca publik, dan dihapus tanpa memutus favicon", async () => {
  const { parseAppIconDataUrl } = require("../src/branding-icon");
  const imageData = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j2Z8AAAAASUVORK5CYII=";
  let icon = null;
  const baseUrl = await startServer({
    getAppBrandIcon: () => icon,
    getAppBrandIconMeta: () => ({ hasIcon: Boolean(icon), version: icon?.version || "" }),
    saveAppBrandIcon: async (dataUrl) => {
      icon = parseAppIconDataUrl(dataUrl);
      return { hasIcon: true, version: icon.version };
    },
    deleteAppBrandIcon: async () => {
      icon = null;
      return { hasIcon: false, version: "" };
    },
  });

  const before = await fetch(`${baseUrl}/favicon.ico`);
  assert.equal(before.status, 204);
  const unauthorized = await fetch(`${baseUrl}/api/settings/icon`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ dataUrl: `data:image/png;base64,${imageData}` }),
  });
  assert.equal(unauthorized.status, 401);

  const cookie = await login(baseUrl);
  const invalid = await fetch(`${baseUrl}/api/settings/icon`, {
    method: "PUT",
    headers: { cookie, "content-type": "application/json" },
    body: JSON.stringify({ dataUrl: "data:image/svg+xml;base64,PHN2Zy8+" }),
  });
  assert.equal(invalid.status, 400);

  const upload = await fetch(`${baseUrl}/api/settings/icon`, {
    method: "PUT",
    headers: { cookie, "content-type": "application/json" },
    body: JSON.stringify({ dataUrl: `data:image/png;base64,${imageData}` }),
  });
  assert.equal(upload.status, 200);
  const uploaded = (await upload.json()).data;
  assert.equal(uploaded.hasIcon, true);
  assert.match(uploaded.version, /^[a-f0-9]{20}$/);

  for (const pathName of ["/branding/icon", "/favicon.ico"]) {
    const response = await fetch(`${baseUrl}${pathName}`);
    assert.equal(response.status, 200);
    assert.match(response.headers.get("content-type"), /^image\/png/);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), Buffer.from(imageData, "base64"));
  }

  const remove = await fetch(`${baseUrl}/api/settings/icon`, { method: "DELETE", headers: { cookie } });
  assert.equal(remove.status, 200);
  assert.equal((await remove.json()).data.hasIcon, false);
  assert.equal((await fetch(`${baseUrl}/branding/icon`)).status, 204);
});

test("aturan keamanan memperbolehkan pratinjau ikon lokal dari blob URL", async () => {
  const baseUrl = await startServer();
  const cookie = await login(baseUrl);
  for (const route of ["/login", "/dashboard"]) {
    const response = await fetch(`${baseUrl}${route}`, { headers: { cookie } });
    assert.equal(response.status, 200);
    const policy = response.headers.get("content-security-policy") || "";
    const imageDirective = policy.split(";").map((part) => part.trim())
      .find((part) => part.startsWith("img-src "));
    assert.equal(imageDirective, "img-src 'self' data: blob:");
    assert.match(policy, /object-src 'none'/);
    assert.doesNotMatch(policy, /script-src[^;]*blob:/);
  }

  const jsResponse = await fetch(`${baseUrl}/public/dashboard/actions.js`);
  assert.equal(jsResponse.status, 200);
  const source = await jsResponse.text();
  assert.match(source, /URL\.createObjectURL\(file\)/);
  assert.match(source, /await image\.decode\(\)/);
  assert.match(source, /Gambar tidak dapat dibaca oleh browser/);
});

test("tanpa ikon khusus login tetap memakai ikon bawaan dengan kelas default", async () => {
  const baseUrl = await startServer({
    getSettings: () => ({ dashboardTitle: "Admin", appBrandName: "Hotspot" }),
    getAppBrandIconMeta: () => ({ hasIcon: false, version: "" }),
  });
  const html = await (await fetch(`${baseUrl}/login`)).text();
  assert.match(html, /<span class="brand-icon"><i class="fa-solid fa-bell"/);
  assert.doesNotMatch(html, /has-custom-icon/);
  assert.doesNotMatch(html, /__APP_BRAND_ICON_CLASS__/);
});

test("identitas dan logo khusus tampil konsisten pada login serta portal pelanggan", async () => {
  const settings = {
    dashboardTitle: "Dashboard",
    companyName: "Perusahaan Asli",
    appBrandName: "WiFi <Emmeril> & Co",
  };
  const dataManager = {
    getSettings: () => settings,
    getAppBrandIconMeta: () => ({ hasIcon: true, version: "version" }),
  };
  const server = { dataManager, renderCustomerBranding: WebServer.prototype.renderCustomerBranding };
  const [login, portal] = await Promise.all([
    WebServer.prototype.renderCustomerLoginPage.call(server),
    WebServer.prototype.renderCustomerPortal.call(server),
  ]);

  for (const html of [login, portal]) {
    assert.match(html, /<link rel="icon" type="image\/png" href="\/branding\/icon">/);
    assert.match(html, /<img src="\/branding\/icon" width="40" height="40" alt="" aria-hidden="true">/);
    assert.match(html, /WiFi &lt;Emmeril&gt; &amp; Co/);
    assert.doesNotMatch(html, /WiFi <Emmeril>/);
    assert.doesNotMatch(html, /__CUSTOMER_APP_|__CUSTOMER_PORTAL_TITLE__/);
    assert.match(html, /has-custom-icon/);
  }

  assert.match(login, /class="portal-login-mark has-custom-icon"/);
  assert.match(login, /<p class="portal-login-company">WiFi &lt;Emmeril&gt; &amp; Co<\/p>/);
  assert.match(portal, /class="portal-brand-icon has-custom-icon"/);
  assert.match(portal, /<strong>WiFi &lt;Emmeril&gt; &amp; Co<\/strong>/);
  assert.match(portal, /<small>Portal Pelanggan<\/small>/);
  const css = await fs.readFile(path.join(__dirname, "../public/interface.css"), "utf8");
  assert.match(css, /\.portal-login-mark\.has-custom-icon,[\s\S]*?background: transparent !important/);
  assert.match(css, /\.portal-brand > \.portal-brand-icon\.has-custom-icon img \{[\s\S]*?object-fit: contain/);
});

test("portal pelanggan tetap menggunakan ikon WiFi bawaan saat belum ada logo khusus", async () => {
  const dataManager = {
    getSettings: () => ({ dashboardTitle: "Portal Hotspot", companyName: "ISP Lokal" }),
    getAppBrandIconMeta: () => ({ hasIcon: false, version: "" }),
  };
  const server = { dataManager, renderCustomerBranding: WebServer.prototype.renderCustomerBranding };
  const [login, portal] = await Promise.all([
    WebServer.prototype.renderCustomerLoginPage.call(server),
    WebServer.prototype.renderCustomerPortal.call(server),
  ]);

  for (const html of [login, portal]) {
    assert.match(html, /<i class="fa-solid fa-wifi" aria-hidden="true"><\/i>/);
    assert.doesNotMatch(html, /has-custom-icon|__CUSTOMER_APP_/);
    assert.match(html, /ISP Lokal/);
  }
  assert.match(login, /class="portal-login-mark"/);
  assert.match(portal, /class="portal-brand-icon"/);
});

test("label Login pelanggan tampil di baris setelah logo pada desktop dan ponsel", async () => {
  const html = await fs.readFile(path.join(__dirname, "../public/customer-login.html"), "utf8");
  const css = await fs.readFile(path.join(__dirname, "../public/customer.css"), "utf8");

  const iconPosition = html.indexOf('class="portal-login-mark__CUSTOMER_APP_ICON_CLASS__"');
  const labelPosition = html.indexOf('<p class="portal-kicker"><i class="fa-solid fa-user"></i> Login pelanggan</p>');
  assert.ok(iconPosition >= 0 && labelPosition > iconPosition, "Ikon aplikasi harus berada sebelum label login");
  assert.match(css, /\.portal-login \.portal-kicker \{ display: flex; align-items: center; gap: 6px;/);
  assert.doesNotMatch(css, /\.portal-login \.portal-kicker \{ display: inline-flex/);
  assert.match(css, /\.portal-login \.portal-kicker \{ margin-top: 12px; padding: 0;/);
  assert.match(html, /customer\.css\?v=20261110-1/);
});
