const assert = require("node:assert/strict");
const test = require("node:test");

const { VoucherRevenueSyncScheduler } = require("../src/schedulers");

function voucherRecord(id, usedAt) {
  return {
    id,
    routerScriptId: `*${id}`,
    username: id,
    profile: "VCR-1D",
    amount: 40000,
    costPrice: 25000,
    commission: 15000,
    usedAt,
    period: "2026-11",
  };
}

test("sinkronisasi menyimpan semua transaksi sebelum menghapus script yang melewati retensi", async () => {
  const oldRecord = voucherRecord("lama", "2026-11-03T00:00:00.000Z");
  const recentRecord = voucherRecord("baru", "2026-11-05T18:00:00.000Z");
  const stored = new Set();
  let cleanupRecords = [];
  const scheduler = new VoucherRevenueSyncScheduler({
    getVoucherUsageRecords: async () => [oldRecord, recentRecord],
    deleteVoucherUsageRecords: async (records) => {
      cleanupRecords = records;
      return { removed: records.length, skipped: 0, failed: 0 };
    },
  }, {
    getTimezone: () => "Asia/Jakarta",
    storeVoucherRevenueEntries: async (records) => {
      records.forEach((record) => stored.add(record.id));
      return { saved: records.length, observed: records.length, total: stored.size, batchesUpdated: 0 };
    },
    hasVoucherRevenueEntries: (ids) => ids.every((id) => stored.has(id)),
  }, { push() {} });

  const result = await scheduler.processSync({
    retentionHours: 24,
    now: new Date("2026-11-06T00:00:00.000Z"),
  });

  assert.equal(result.saved, 2);
  assert.deepEqual(cleanupRecords.map((record) => record.id), ["lama"]);
  assert.equal(result.cleanup.removed, 1);
});

test("script MikroTik tidak dihapus ketika verifikasi database gagal", async () => {
  let cleanupCalled = false;
  const scheduler = new VoucherRevenueSyncScheduler({
    getVoucherUsageRecords: async () => [voucherRecord("belum-aman", "2026-11-01T00:00:00.000Z")],
    deleteVoucherUsageRecords: async () => {
      cleanupCalled = true;
      return { removed: 1, skipped: 0, failed: 0 };
    },
  }, {
    getTimezone: () => "Asia/Jakarta",
    storeVoucherRevenueEntries: async () => ({ saved: 1, observed: 1, total: 0, batchesUpdated: 0 }),
    hasVoucherRevenueEntries: () => false,
  }, { push() {} });

  await assert.rejects(
    () => scheduler.processSync({ retentionHours: 0, now: new Date("2026-11-06T00:00:00.000Z") }),
    /Verifikasi penyimpanan/,
  );
  assert.equal(cleanupCalled, false);
});

test("sinkronisasi rutin mengarsipkan voucher hilang meskipun script pemakaian sudah dibersihkan", async () => {
  const { DataManager } = require("../src/app");
  const { MikrotikService } = require("../src/app");
  const manager = new DataManager({ push() {} });
  manager.saveVoucherBatches = async () => {};
  manager.voucherBatches.set("batch-lama", { batchId: "batch-lama", vouchers: [
    { username: "sudah", password: "tersimpan", used: true, usageStatus: "USED" },
    { username: "belum", used: false },
  ] });
  const service = new MikrotikService({ push() {} });
  service.getVoucherUsageRecords = async () => [];
  service.withConnection = async (operation) => operation({ menu: () => ({ print: async () => [] }) });
  const scheduler = new VoucherRevenueSyncScheduler(service, manager, { push() {} });
  const result = await scheduler.processSync();
  assert.equal(result.archived, 1);
  assert.equal(manager.getVoucherBatches("all", { scope: "archived" })[0].vouchers[0].password, "tersimpan");
  assert.equal(manager.getVoucherBatches("all", { scope: "active" })[0].vouchers[0].username, "belum");
  const repeated = await scheduler.processSync();
  assert.equal(repeated.archived, 0);
});

test("kegagalan membaca MikroTik tidak mengarsipkan voucher", async () => {
  let writes = 0;
  const batch = { batchId: "batch", vouchers: [{ username: "sudah", used: true }] };
  const scheduler = new VoucherRevenueSyncScheduler({
    getVoucherUsageRecords: async () => [],
    getHotspotVoucherBatches: async () => { throw new Error("koneksi putus"); },
  }, {
    getTimezone: () => "Asia/Jakarta",
    storeVoucherRevenueEntries: async () => ({ saved: 0 }),
    hasVoucherRevenueEntries: () => true,
    getVoucherBatches: () => [batch],
    getVoucherRevenueEntries: () => [],
    storeVoucherBatches: async () => { writes += 1; },
  }, { push() {} });
  await assert.rejects(() => scheduler.processSync(), /koneksi putus/);
  assert.equal(writes, 0);
  assert.equal(batch.vouchers[0].archived, undefined);
});

test("bukti login lama disimpan sebelum dibersihkan dan voucher gratis diarsipkan tanpa penjualan", async () => {
  const { DataManager, MikrotikService } = require("../src/app");
  const manager = new DataManager({ push() {} });
  manager.settings.timezone = "Asia/Jakarta";
  const persisted = new Map();
  manager.upsertVoucherRevenueEntries = async (entries) => {
    entries.forEach((entry) => persisted.set(entry.id, structuredClone(entry)));
  };
  manager.saveVoucherBatches = async () => {};
  manager.sequelize = { transaction: async (operation) => operation({}) };
  manager.voucherBatches.set("batch-aabbcc", { batchId: "batch-aabbcc", profile: "GRATIS", vouchers: [
    { username: "gratis", used: false },
    { username: "belum-dipakai", used: false },
  ] });

  const service = new MikrotikService({ push() {} });
  const scripts = [
    { ".id": "*1", name: "nov/03/2026-|-08:00:00-|-gratis-|-GRATIS-|-batch-aabbcc", comment: "reminder-bot-voucher-usage" },
    {
      ".id": "*2",
      name: [
        "nov/03/2026", "08:00:00", "bayar", "40000", "", "", "1d", "BERBAYAR", "vc|batch-ddeeff|", "hotspot", "25000", "15000",
      ].join("-|-"),
      comment: "mikhmon",
    },
  ];
  const profiles = [
    { name: "GRATIS", "on-login": ':put (",rem,0,1d,0,,Disable,0,")' },
    { name: "BERBAYAR", "on-login": ':put (",remc,25000,1d,40000,,Disable,15000,")' },
  ];
  service.withConnection = async (operation) => operation({ menu: (path) => ({
    print: async () => ({
      "/ip/hotspot/user": [], "/ip/hotspot/user/profile": profiles, "/system/script": scripts,
    })[path].slice(),
    remove: async (id) => {
      assert.equal(persisted.size, 2);
      scripts.splice(scripts.findIndex((script) => script[".id"] === id), 1);
    },
  }) });

  const routerBatches = await service.getHotspotVoucherBatches({ knownBatches: manager.getVoucherBatches() });
  assert.equal(routerBatches[0].vouchers.find((voucher) => voucher.username === "gratis").archived, true);
  const liveStats = await service.getVoucherProfileStats();
  assert.equal(liveStats.profiles.find((row) => row.profile === "GRATIS").used, 1);

  const freeProfileScript = profiles[0]["on-login"];
  profiles[0]["on-login"] = ':put (",remc,1000,1d,2000,,Disable,1000,")';
  const liveRevenue = await service.getVoucherRevenueReport({ period: "2026-11", timeZone: "Asia/Jakarta" });
  assert.deepEqual(liveRevenue.entries.map((record) => record.username), ["bayar"]);
  profiles[0]["on-login"] = freeProfileScript;

  const scheduler = new VoucherRevenueSyncScheduler(service, manager, { push() {} });
  const result = await scheduler.processSync({ retentionHours: 0, now: new Date("2026-11-06T00:00:00.000Z") });
  assert.equal(result.cleanup.removed, 2);
  assert.equal(result.archived, 1);
  assert.equal(manager.getVoucherBatches("all", { scope: "archived" })[0].vouchers[0].username, "gratis");
  assert.equal(manager.getVoucherBatches("all", { scope: "active" })[0].vouchers[0].username, "belum-dipakai");
  assert.deepEqual(manager.getVoucherRevenueEntries().map((record) => record.username), ["bayar"]);
  assert.equal(manager.getVoucherRevenueReport("2026-11").summary.quantity, 1);
  assert.equal(manager.getVoucherRevenueReport("2026-11").summary.revenue, 40000);

  const { profiles: stats } = await service.getVoucherProfileStats({ knownUsageEntries: manager.getVoucherUsageEntries() });
  assert.equal(stats.find((row) => row.profile === "GRATIS").used, 1);
  assert.equal((await scheduler.processSync()).archived, 0);
});
