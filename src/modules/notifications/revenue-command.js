const { getBillingPeriodKey } = require("../../utils");
const { normalizeVoucherRevenueRange } = require("../vouchers/domain");
const { paymentMethodLabels } = require("../../../public/dashboard/customer-revenue");

const rupiah = new Intl.NumberFormat("id-ID", {
  style: "currency",
  currency: "IDR",
  maximumFractionDigits: 0,
});

const usage = [
  "*Laporan pendapatan*",
  "/pendapatan pelanggan",
  "/pendapatan voucher",
  "",
  "Perintah tanpa tanggal menampilkan bulan berjalan. Tambahkan YYYY-MM untuk memilih bulan atau dua tanggal YYYY-MM-DD untuk memilih rentang.",
].join("\n");

function buildRevenueCommandReply(text, dataManager) {
  const [command, report, ...dates] = text.toLowerCase().trim().split(/\s+/);
  if (command !== "/pendapatan") return null;
  if (report !== "pelanggan" && report !== "voucher") return usage;

  let range;
  try {
    let dateOptions;
    if (dates.length === 0) {
      dateOptions = { period: getBillingPeriodKey(new Date(), dataManager.getTimezone()) };
    } else if (dates.length === 1) {
      dateOptions = { period: dates[0] };
    } else if (dates.length === 2) {
      dateOptions = { dateFrom: dates[0], dateTo: dates[1] };
    }
    if (dateOptions) range = normalizeVoucherRevenueRange(dateOptions);
  } catch {
    // Petunjuk yang sama berlaku untuk kedua jenis laporan.
  }
  if (!range) return `Tanggal laporan tidak valid.\n\n${usage}`;

  const { dateFrom, dateTo } = range;
  const lines = [`*Pendapatan ${report}*`, `Periode ${dateFrom} sampai ${dateTo}`, ""];
  if (report === "pelanggan") {
    const { total, byMethod, paidCount } = dataManager.getCustomerRevenueSummary(range);
    lines.push(
      `Total pendapatan ${rupiah.format(total)}`,
      ...Object.entries(paymentMethodLabels).map(([method, label]) => `${label} ${rupiah.format(byMethod[method])}`)
    );
    if (byMethod.unknown > 0) lines.push(`Riwayat tanpa metode pembayaran ${rupiah.format(byMethod.unknown)}`);
    lines.push("", `Transaksi lunas ${paidCount}`);
  } else {
    const { summary } = dataManager.getVoucherRevenueReport(range);
    lines.push(
      `Total pendapatan ${rupiah.format(summary.revenue)}`,
      `Modal (HPP) ${rupiah.format(summary.costPrice)}`,
      `Komisi ${rupiah.format(summary.commission)}`,
      `Voucher tercatat ${summary.quantity}`,
      "",
      "Data dari sinkronisasi MikroTik terakhir.",
    );
  }
  return lines.join("\n");
}

module.exports = buildRevenueCommandReply;
