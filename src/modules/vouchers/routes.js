const { sanitizeInput } = require("../../utils");
const { normalizeHotspotProfileName, normalizeVoucherProfilePayload } = require("./domain");

function registerVoucherRoutes({
  app,
  requireApiAuth,
  handleApi,
  dataManager,
  mikrotikService,
  voucherRevenueSyncScheduler,
  voucherProfileLock,
  voucherGenerationLock,
  createVoucherGenerationJob,
  createBackgroundJob,
  getBackgroundJob,
  activityLog,
}) {
  const getKnownUsageEntries = () => (
    dataManager.getVoucherUsageEntries?.() ?? dataManager.getVoucherRevenueEntries?.() ?? []
  );

  app.get("/api/mikrotik/voucher-profiles", requireApiAuth, handleApi(async () => (
    mikrotikService.getVoucherProfiles()
  )));

  app.get("/api/mikrotik/voucher-stats", requireApiAuth, handleApi(async () => (
    mikrotikService.getVoucherProfileStats({
      knownUsageEntries: getKnownUsageEntries(),
    })
  )));

  app.get("/api/mikrotik/voucher-revenue", requireApiAuth, handleApi(async (req) => {
    if (!voucherRevenueSyncScheduler || typeof dataManager.getVoucherRevenueReport !== "function") {
      return mikrotikService.getVoucherRevenueReport({
        period: req.query.period,
        dateFrom: req.query.from,
        dateTo: req.query.to,
        timeZone: dataManager.getTimezone(),
      });
    }
    try {
      await voucherRevenueSyncScheduler.processSync();
    } catch (error) {
      const storedEntries = dataManager.getVoucherRevenueEntries();
      if (storedEntries.length === 0) throw error;
      activityLog.push("error", "voucher", "MikroTik tidak dapat disinkronkan; memakai laporan voucher database", {
        error: error.message,
      });
    }
    return dataManager.getVoucherRevenueReport({
      period: req.query.period,
      dateFrom: req.query.from,
      dateTo: req.query.to,
    });
  }));

  app.post("/api/mikrotik/voucher-profiles", requireApiAuth, handleApi(async (req) => (
    voucherProfileLock.runExclusive("mikrotik-voucher-profiles", async () => {
      const request = normalizeVoucherProfilePayload(req.body);
      const names = [request.name, request.originalName].filter(Boolean).map(normalizeHotspotProfileName);
      const usedProfile = dataManager.getContacts().find((contact) => names.includes(normalizeHotspotProfileName(contact.mikrotikProfile)));
      if (usedProfile) {
        throw Object.assign(new Error(`Profile "${usedProfile.mikrotikProfile}" masih dipakai pelanggan.`), { statusCode: 409 });
      }
      if (typeof dataManager.storeVoucherBatches === "function") {
        const legacyBatches = await mikrotikService.getHotspotVoucherBatches({ limit: 100 });
        await dataManager.storeVoucherBatches(legacyBatches);
      }
      const saved = await mikrotikService.saveVoucherProfile(request);
      try {
        await dataManager.rememberVoucherProfiles?.([{ name: saved.name, isVoucher: true }]);
      } catch (error) {
        activityLog.push("warn", "voucher-profile", "Gagal menyimpan jenis profile voucher", { error: error.message });
      }
      return saved;
    })
  )));

  app.delete("/api/mikrotik/voucher-profiles/:id", requireApiAuth, handleApi(async (req) => {
    const name = sanitizeInput(req.body?.name);
    const id = sanitizeInput(req.params.id);
    const router = req.body?.router;
    if (!name || !id || !["primary", "backup"].includes(router)) {
      throw Object.assign(new Error("Target profile voucher tidak lengkap. Muat ulang daftar profile."), { statusCode: 400 });
    }

    return voucherProfileLock.runExclusive("mikrotik-voucher-profiles", () => (
      voucherGenerationLock.runExclusive("mikrotik-vouchers", async () => {
        if (dataManager.getContacts().some((contact) => (
          sanitizeInput(contact.mikrotikProfile).toLowerCase() === name.toLowerCase()
        ))) {
          throw Object.assign(new Error(`Profile "${name}" masih dipakai pelanggan.`), { statusCode: 409 });
        }
        return mikrotikService.deleteVoucherProfile({ id, name, router });
      })
    ));
  }));

  app.get("/api/mikrotik/voucher-batches", requireApiAuth, handleApi(async (req) => {
    const limit = req.query.limit === "all"
      ? "all"
      : Math.min(100, Math.max(1, Number(req.query.limit) || 50));
    const scope = req.query.scope || "active";
    if (!["active", "archived", "all"].includes(scope)) {
      const error = new Error("Lingkup voucher harus active, archived, atau all.");
      error.statusCode = 400;
      throw error;
    }
    try {
      const knownBatches = typeof dataManager.getVoucherBatches === "function"
        ? dataManager.getVoucherBatches("all")
        : [];
      const routerBatches = await mikrotikService.getHotspotVoucherBatches({
        limit: typeof dataManager.storeVoucherBatches === "function" ? "all" : limit,
        knownBatches,
        knownUsageEntries: getKnownUsageEntries(),
        timeZone: dataManager.getTimezone(),
      });
      if (typeof dataManager.storeVoucherBatches === "function") {
        await dataManager.storeVoucherBatches(routerBatches);
        return dataManager.getVoucherBatches(limit, { scope });
      }
      return routerBatches;
    } catch (error) {
      const stored = typeof dataManager.getVoucherBatches === "function"
        ? dataManager.getVoucherBatches(limit, { scope })
        : [];
      const hasStoredHistory = dataManager.hasVoucherBatchHistory?.()
        ?? (dataManager.getVoucherBatches?.("all").length > 0);
      if (stored.length > 0 || hasStoredHistory) {
        activityLog.push("error", "voucher", "MikroTik tidak dapat dibaca; memakai riwayat voucher database", {
          error: error.message,
        });
        return stored;
      }
      throw error;
    }
  }));

  app.post("/api/mikrotik/voucher-jobs", requireApiAuth, handleApi(async (req, res) => {
    const job = createVoucherGenerationJob(req.body);
    res.status(202);
    return job;
  }));

  app.get("/api/mikrotik/voucher-jobs/:jobId", requireApiAuth, handleApi(async (req) => (
    getBackgroundJob(req.params.jobId, "VOUCHER_GENERATION")
  )));

  app.post("/api/mikrotik/vouchers", requireApiAuth, handleApi(async (req, res) => {
    if (String(req.body.generationType || "SINGLE").toUpperCase() === "BULK") {
      const job = createVoucherGenerationJob(req.body);
      res.status(202);
      return job;
    }
    return voucherGenerationLock.runExclusive("mikrotik-vouchers", async () => {
      const batch = await mikrotikService.createHotspotVouchers(req.body);
      if (typeof dataManager.storeVoucherBatches === "function") {
        await dataManager.storeVoucherBatches([batch]);
      }
      return batch;
    });
  }));

  app.post("/api/mikrotik/voucher-batches/bulk-delete", requireApiAuth, handleApi(async (req, res) => {
    const { scope, vouchers } = req.body || {};
    if (!["archived", "active"].includes(scope) || !Array.isArray(vouchers)
      || vouchers.length < 1 || vouchers.length > 500) {
      const error = new Error("Pilih 1–500 voucher dari Arsip atau Voucher aktif.");
      error.statusCode = 400;
      throw error;
    }
    const requested = new Map();
    for (const voucher of vouchers) {
      const batchId = sanitizeInput(voucher?.batchId);
      const username = sanitizeInput(voucher?.username);
      if (!batchId || !username) {
        const error = new Error("ID batch dan username wajib diisi untuk setiap voucher.");
        error.statusCode = 400;
        throw error;
      }
      requested.set(JSON.stringify([batchId, username.toLowerCase()]), { batchId, username });
    }

    const job = createBackgroundJob({
      type: "VOUCHER_DELETE",
      total: requested.size,
      run: (update) => voucherGenerationLock.runExclusive("mikrotik-vouchers", async () => {
        const failed = [];
        const candidates = [];
        const storedBatches = new Map();
        for (const target of requested.values()) {
          if (!storedBatches.has(target.batchId)) {
            const batch = dataManager.getVoucherBatch(target.batchId);
            storedBatches.set(target.batchId, new Map((batch?.vouchers || []).map((voucher) => [
              String(voucher.username || "").toLowerCase(), voucher,
            ])));
          }
          const stored = storedBatches.get(target.batchId).get(target.username.toLowerCase());
          if (!stored || (stored.archived === true) !== (scope === "archived")) {
            failed.push({ ...target, error: "Voucher sudah berpindah tab atau sudah dihapus. Muat ulang riwayat voucher." });
          } else {
            candidates.push({ ...target, username: stored.username });
          }
        }

        let removable = candidates;
        if (scope === "active" && candidates.length) {
          const skipped = failed.length;
          try {
            const result = await mikrotikService.deleteHotspotVouchers(candidates, (completed) => (
              update({ phase: "DELETING", completed: skipped + completed })
            ));
            removable = result.deleted;
            failed.push(...result.failed);
          } catch (error) {
            failed.push(...candidates.map((voucher) => ({ ...voucher, error: error.message })));
            removable = [];
          }
        }

        let deleted = [];
        if (removable.length) {
          update({ phase: "SAVING" });
          try {
            deleted = await dataManager.removeVouchersFromBatches(removable);
          } catch (error) {
            activityLog.push("error", "voucher", "Gagal menyimpan hasil penghapusan voucher", {
              scope,
              error: error.message,
            });
            const message = scope === "archived"
              ? "Penghapusan arsip gagal disimpan. Coba lagi."
              : "Akun sudah tidak ada di MikroTik. Penghapusan riwayat gagal disimpan. Coba lagi.";
            failed.push(...removable.map((voucher) => ({ ...voucher, error: message })));
          }
        }
        activityLog.push(failed.length ? "warn" : "info", "voucher", "Penghapusan beberapa voucher selesai", {
          scope,
          deleted: deleted.length,
          failed: failed.length,
        });
        return { deleted, failed };
      }),
    });
    res.status(202);
    return job;
  }));

  app.delete("/api/mikrotik/voucher-batches/:batchId/vouchers/:username", requireApiAuth, handleApi(async (req) => (
    voucherGenerationLock.runExclusive("mikrotik-vouchers", async () => {
      const batchId = sanitizeInput(req.params.batchId);
      const username = sanitizeInput(req.params.username);
      const storedBatch = typeof dataManager.getVoucherBatch === "function"
        ? dataManager.getVoucherBatch(batchId)
        : null;
      const storedVoucher = storedBatch?.vouchers?.find((voucher) => (
        String(voucher.username || "").toLowerCase() === username.toLowerCase()
      ));
      if (!storedBatch || !storedVoucher) {
        const error = new Error("Voucher tidak ditemukan pada batch yang dipilih.");
        error.statusCode = 404;
        throw error;
      }

      const archived = storedVoucher.archived === true;
      if (req.query.scope === "archived" && !archived) {
        const error = new Error("Voucher ini masih aktif. Muat ulang riwayat voucher.");
        error.statusCode = 409;
        throw error;
      }
      const routerResult = archived
        ? { removedUsers: 0, activeSessionsKilled: 0 }
        : await mikrotikService.deleteHotspotVoucher({ batchId, username });
      const storageResult = await dataManager.removeVoucherFromBatch(batchId, username);
      activityLog.push("info", "voucher", `Voucher ${username} dihapus${archived ? " dari arsip" : ""}`, {
        batchId,
        username,
        removedFromRouter: routerResult.removedUsers > 0,
        activeSessionsKilled: routerResult.activeSessionsKilled,
      });
      return { ...routerResult, ...storageResult };
    })
  )));

  app.post("/api/mikrotik/voucher-batches/:batchId/vouchers/:username/reset-device", requireApiAuth, handleApi(async (req) => (
    voucherGenerationLock.runExclusive("mikrotik-vouchers", async () => {
      const batchId = sanitizeInput(req.params.batchId);
      const username = sanitizeInput(req.params.username);
      const storedBatch = typeof dataManager.getVoucherBatch === "function"
        ? dataManager.getVoucherBatch(batchId)
        : null;
      const storedVoucher = storedBatch?.vouchers?.find((voucher) => (
        String(voucher.username || "").toLowerCase() === username.toLowerCase()
      ));
      if (!storedBatch || !storedVoucher) {
        const error = new Error("Voucher tidak ditemukan pada batch yang dipilih.");
        error.statusCode = 404;
        throw error;
      }

      const result = await mikrotikService.resetHotspotVoucherMac({ batchId, username });
      activityLog.push("info", "voucher", `Perangkat voucher ${username} direset`, {
        batchId,
        username,
        previousMacAddress: result.previousMacAddress,
        activeSessionsKilled: result.activeSessionsKilled,
      });
      return result;
    })
  )));
}

module.exports = registerVoucherRoutes;
