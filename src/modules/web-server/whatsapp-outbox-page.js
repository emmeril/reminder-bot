const { escapeHtml, formatDateTime } = require("../../utils");

const OUTBOX_PATH = "/transport/outbox";

const FILTERS = {
  all: "Semua pesan",
  queued: "Dalam antrean",
  review: "Perlu diperiksa",
  failed: "Gagal",
  expired: "Kedaluwarsa",
};

const STATUSES = {
  queued: "Dalam antrean",
  processing: "Sedang diperiksa",
  sending: "Sedang dikirim",
  accepted: "Diterima WhatsApp",
  delivered: "Sampai ke perangkat",
  read: "Dibaca",
  review: "Perlu diperiksa",
  failed: "Gagal",
  expired: "Kedaluwarsa",
};

const MESSAGE_TYPES = {
  "account-credentials": "Kredensial akun",
  "admin-broadcast": "Broadcast admin",
  "admin-revenue": "Laporan pendapatan admin",
  "ap-down": "Gangguan AP",
  "billing-reminder": "Pengingat tagihan",
  broadcast: "Broadcast pelanggan",
  "contact-broadcast": "Broadcast pelanggan",
  "customer-account-credentials": "Kredensial akun",
  "hotspot-credentials": "Kredensial hotspot",
  "hotspot-provisioning": "Aktivasi hotspot",
  manual: "Pesan manual",
  payment: "Konfirmasi pembayaran",
  purchase: "Konfirmasi pembelian paket",
  reminder: "Pengingat",
  test: "Pesan uji",
};

const numberFormat = new Intl.NumberFormat("id-ID");

function normalizeFilter(filter) {
  return typeof filter === "string" && Object.hasOwn(FILTERS, filter) ? filter : "all";
}

function pageLink(filter, page = 1) {
  const params = new URLSearchParams();
  if (filter !== "all") params.set("filter", filter);
  if (page > 1) params.set("page", String(page));
  return params.size ? `${OUTBOX_PATH}?${escapeHtml(params.toString())}` : OUTBOX_PATH;
}

function numberLabel(value) {
  return numberFormat.format(Math.max(0, Number(value) || 0));
}

function maskPhone(value) {
  const digits = String(value || "").replace(/\D/g, "");
  return digits.length > 4 ? `•••• ${digits.slice(-4)}` : "Nomor tidak tersedia";
}

function renderTime(value, timeZone) {
  const date = value ? new Date(value) : null;
  if (!date || !Number.isFinite(date.getTime())) return "Tidak tersedia";
  return `<time datetime="${date.toISOString()}">${escapeHtml(formatDateTime(date, timeZone))}</time>`;
}

function renderMessage(item, timeZone) {
  const status = Object.hasOwn(STATUSES, item.status) ? item.status : "unknown";
  const type = Object.hasOwn(MESSAGE_TYPES, item.type) ? MESSAGE_TYPES[item.type] : "Pesan WhatsApp";
  const reason = item.reason ? `<p class="outbox-reason">${escapeHtml(String(item.reason))}</p>` : "";
  return `
    <li class="outbox-message">
      <div class="outbox-message-status">
        <strong class="outbox-status outbox-status-${status}">${STATUSES[status] || "Status tidak tersedia"}</strong>
        ${reason}
      </div>
      <div class="outbox-message-recipient">
        <strong>${type}</strong>
        <span class="outbox-meta">${maskPhone(item.phone)}</span>
      </div>
      <dl class="outbox-message-history">
        <div><dt>Dibuat</dt><dd>${renderTime(item.createdAt, timeZone)}</dd></div>
        ${item.expiresAt ? `<div><dt>Batas kirim</dt><dd>${renderTime(item.expiresAt, timeZone)}</dd></div>` : ""}
        <div><dt>Percobaan</dt><dd>${numberLabel(item.attempts)}</dd></div>
      </dl>
    </li>`;
}

function renderFilters(counts, filter) {
  const total = Object.keys(STATUSES).reduce((sum, status) => sum + (Number(counts[status]) || 0), 0);
  const entries = Object.entries(FILTERS).map(([value, label]) => ({
    value, label, count: numberLabel(value === "all" ? total : counts[value]),
  }));
  return `<nav class="outbox-filters" aria-label="Filter status pesan">
    ${entries.map(({ value, label, count }) => `
      <a class="outbox-filter" href="${pageLink(value)}"${filter === value ? ' aria-current="page"' : ""}>
        ${label} <span>${count}</span>
      </a>`).join("")}
  </nav>
  <form class="outbox-mobile-filter" action="${OUTBOX_PATH}" method="get">
    <label for="outbox-status-filter">Filter status</label>
    <div>
      <select id="outbox-status-filter" name="filter">
        ${entries.map(({ value, label, count }) => `<option value="${value}"${filter === value ? " selected" : ""}>${label} (${count})</option>`).join("")}
      </select>
      <button class="outbox-button" type="submit">Tampilkan</button>
    </div>
  </form>`;
}

function renderPagination(filter, page, hasNext) {
  if (page === 1 && !hasNext) return "";
  return `<nav class="outbox-pagination" aria-label="Halaman daftar pesan">
    ${page > 1 ? `<a class="outbox-button" href="${pageLink(filter, page - 1)}">Sebelumnya</a>` : ""}
    <span>Halaman ${numberLabel(page)}</span>
    ${hasNext ? `<a class="outbox-button" href="${pageLink(filter, page + 1)}">Berikutnya</a>` : ""}
  </nav>`;
}

function renderWhatsAppOutbox({
  items = [], counts = {}, filter = "all", page = 1, hasNext = false,
  timeZone = "Asia/Jakarta", transportReady = false, loadError = false, stylesVersion = "",
} = {}) {
  const currentFilter = normalizeFilter(filter);
  const currentPage = Number.isSafeInteger(Number(page)) ? Math.max(1, Number(page)) : 1;
  const refreshLink = pageLink(currentFilter, currentPage);
  const transportStatus = transportReady ? "WhatsApp siap mengirim" : "WhatsApp belum siap mengirim";
  const stylesheet = `/public/whatsapp-outbox.css${stylesVersion ? `?v=${encodeURIComponent(stylesVersion)}` : ""}`;
  let content;
  if (loadError) {
    content = `<div class="outbox-state outbox-state-error" role="alert">
      <h2>Kotak keluar gagal dimuat</h2>
      <p>Muat ulang halaman untuk mengambil status pesan terbaru.</p>
    </div>`;
  } else if (items.length === 0) {
    if (currentPage > 1) {
      content = `<div class="outbox-state"><h2>Halaman ini kosong</h2>
        <p>Kembali ke halaman pertama untuk melihat daftar terbaru.</p>
        <a class="outbox-button" href="${pageLink(currentFilter)}">Halaman pertama</a>
      </div>`;
    } else if (currentFilter !== "all") {
      content = `<div class="outbox-state"><h2>Tidak ada pesan pada status ini</h2>
        <a class="outbox-button" href="${OUTBOX_PATH}">Lihat semua pesan</a>
      </div>`;
    } else {
      content = `<div class="outbox-state"><h2>Belum ada pesan tercatat</h2>
        <p>Pesan WhatsApp berikutnya akan muncul di sini beserta statusnya.</p>
      </div>`;
    }
  } else {
    content = `<ul class="outbox-message-list" role="list" aria-label="Daftar pesan WhatsApp" tabindex="0">
      ${items.map((item) => renderMessage(item, timeZone)).join("")}
    </ul>`;
  }

  return `<!doctype html>
<html lang="id">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>Kotak keluar WhatsApp</title>
    <link rel="stylesheet" href="${stylesheet}">
  </head>
  <body>
    <a class="outbox-skip" href="#kotak-keluar">Langsung ke kotak keluar</a>
    <header class="outbox-header">
      <nav class="outbox-shell outbox-navigation" aria-label="Navigasi admin">
        <a class="outbox-home" href="/dashboard">Dashboard</a>
        <a href="/transport">Status WhatsApp</a>
      </nav>
    </header>
    <main id="kotak-keluar" class="outbox-shell outbox-main">
      <div class="outbox-heading">
        <div>
          <h1>Kotak keluar WhatsApp</h1>
          <p class="outbox-transport">${transportStatus}</p>
        </div>
        <a class="outbox-button" href="${refreshLink}">Muat ulang</a>
      </div>
      <section class="outbox-panel" aria-label="Antrean dan riwayat pesan">
        ${loadError ? "" : renderFilters(counts, currentFilter)}
        ${content}
        ${loadError ? "" : renderPagination(currentFilter, currentPage, hasNext)}
      </section>
    </main>
  </body>
</html>`;
}

module.exports = { renderWhatsAppOutbox };
