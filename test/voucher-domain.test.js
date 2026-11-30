const assert = require("node:assert/strict");
const test = require("node:test");

const {
  VOUCHER_CHARACTER_SETS,
  VOUCHER_EXPIRY_MODES,
  buildVoucherProfileScripts,
  buildVoucherRevenueReport,
  getVoucherValiditySeconds,
  normalizeVoucherGenerationPayload,
  normalizeVoucherProfilePayload,
  parseVoucherBatchComment,
  parseVoucherProfileMetadata,
  parseVoucherUsageRecord,
} = require("../src/modules/vouchers/domain");

test("durasi voucher harus positif, terbatas, dan mendukung kombinasi satuan", () => {
  assert.equal(getVoucherValiditySeconds("1w2d3h4m5s"), 788645);
  for (const value of ["0s", "1.5h", "-1d", "99999999999999999999w", "40000d"]) {
    assert.throws(() => getVoucherValiditySeconds(value), /Masa berlaku voucher/);
  }
});

test("domain voucher membaca metadata profile dan komentar batch lama maupun baru", () => {
  assert.deepEqual(
    parseVoucherProfileMetadata(':put (",remc,25000,1d,40000,,Enable,15000,")'),
    {
      expiredMode: "remc",
      validity: "1d",
      costPrice: 25000,
      sellingPrice: 40000,
      lockUser: true,
      commission: 15000,
    }
  );
  assert.deepEqual(parseVoucherBatchComment("voucher-batch-1 Reward"), {
    batchId: "batch-1",
    comment: "Reward",
  });
  assert.deepEqual(parseVoucherBatchComment("vc|batch-2|Standar"), {
    batchId: "batch-2",
    comment: "Standar",
  });
});

test("domain voucher menormalkan profile dan permintaan pembuatan tanpa bergantung pada HTTP", () => {
  const profile = normalizeVoucherProfilePayload({
    name: "Voucher Harian",
    expiredMode: "remc",
    validity: "1d",
    sharedUsers: 1,
    sellingPrice: 40000,
    costPrice: 25000,
    lockUser: true,
  });
  const generation = normalizeVoucherGenerationPayload({
    generationType: "BULK",
    quantity: 10,
    credentialMode: "SEPARATE",
    characterSet: "LOWER",
    codeLength: 6,
    prefix: "vc-",
    profile: profile.name,
    server: "all",
    dataUnit: "GB",
  });

  assert.equal(profile.name, "Voucher-Harian");
  assert.equal(profile.commission, 15000);
  assert.equal(generation.quantity, 10);
  assert.equal(generation.profile, "Voucher-Harian");
  assert.equal(VOUCHER_CHARACTER_SETS[generation.characterSet].includes("0"), false);
  assert.throws(() => normalizeVoucherProfilePayload({ ...profile, expiredMode: "constructor" }), /Aturan kedaluwarsa/);
  assert.throws(
    () => normalizeVoucherGenerationPayload({ generationType: "BULK", quantity: 501, profile: "VCR" }),
    /Jumlah voucher/
  );
});

test("script profile hanya mencatat pendapatan untuk mode yang mendukung riwayat", () => {
  const base = {
    name: "VCR-1D",
    validity: "1d",
    sellingPrice: 40000,
    costPrice: 25000,
    commission: 15000,
    lockUser: false,
  };
  const recorded = buildVoucherProfileScripts({ ...base, expiredMode: "remc" });
  const unrecorded = buildVoucherProfileScripts({ ...base, expiredMode: "rem" });

  assert.match(recorded.onLogin, /system script add/);
  assert.match(recorded.onLogin, /comment="mikhmon"/);
  assert.match(unrecorded.onLogin, /comment="reminder-bot-voucher-usage"/);
  assert.doesNotMatch(unrecorded.onLogin, /comment="mikhmon"/);
  assert.equal(VOUCHER_EXPIRY_MODES.remc.label, "Hapus dan catat pendapatan");
  assert.equal(VOUCHER_EXPIRY_MODES.ntfc.label, "Batasi dan catat pendapatan");
});

test("catatan pemakaian dan ringkasan pendapatan mempunyai ID stabil", () => {
  const script = {
    ".id": "*1",
    name: "nov/03/2026-|-08:00:00-|-voucher-1-|-40000-|-10.0.0.2-|-AA:BB-|-1d-|-VCR-1D-|-vc|batch-1|Reward-|-hotspot-|-25000-|-15000",
    owner: "nov2026",
    source: "nov/03/2026",
    comment: "mikhmon",
  };
  const first = parseVoucherUsageRecord(script, new Map(), "Asia/Jakarta");
  const second = parseVoucherUsageRecord({ ...script }, new Map(), "Asia/Jakarta");
  const report = buildVoucherRevenueReport([first], "2026-11");

  assert.equal(first.id, second.id);
  assert.equal(first.batchId, "batch-1");
  assert.equal(report.summary.revenue, 40000);
  assert.equal(report.summary.costPrice, 25000);
  assert.equal(report.summary.commission, 15000);
  assert.equal(report.summary.quantity, 1);
});

test("laporan voucher memakai rentang tanggal lokal yang inklusif", () => {
  const entries = [
    { id: "before", username: "before", profile: "VCR", amount: 10000, usedAt: "2026-11-02T16:59:59.000Z" },
    { id: "start", username: "start", profile: "VCR", amount: 20000, usedAt: "2026-11-02T17:00:00.000Z" },
    { id: "end", username: "end", profile: "VCR", amount: 30000, usedAt: "2026-11-03T16:59:59.000Z" },
    { id: "after", username: "after", profile: "VCR", amount: 40000, usedAt: "2026-11-03T17:00:00.000Z" },
  ];

  const report = buildVoucherRevenueReport(entries, {
    dateFrom: "2026-11-03",
    dateTo: "2026-11-03",
    timeZone: "Asia/Jakarta",
  });

  assert.deepEqual(report.entries.map((entry) => entry.id), ["end", "start"]);
  assert.equal(report.summary.revenue, 50000);
  assert.equal(report.dateFrom, "2026-11-03");
  assert.equal(report.dateTo, "2026-11-03");
  assert.throws(
    () => buildVoucherRevenueReport(entries, { dateFrom: "2026-11-04", dateTo: "2026-11-03" }),
    /Tanggal mulai laporan voucher tidak boleh melewati tanggal akhir/
  );
});
