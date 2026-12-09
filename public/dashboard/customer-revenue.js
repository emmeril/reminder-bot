const customerRevenue = (() => {
  const paymentMethodLabels = Object.freeze({
    cash: "Tunai (Cash)",
    bank_transfer: "Transfer Bank",
    midtrans: "Online (Midtrans)",
  });

  function paymentMethod(payment) {
    if (payment?.paymentProvider === "midtrans") return "midtrans";
    if (["bank_transfer", "cash"].includes(payment?.paymentMethod)) return payment.paymentMethod;
    return "unknown";
  }

  function amountInRupiah(value) {
    return Math.max(0, Math.floor(Number(value) || 0));
  }

  function entriesForRange(contacts, dateFrom, dateTo, getDateKey) {
    const entries = [];
    const inRange = (key) => Boolean(key && key >= dateFrom && key <= dateTo);

    for (const contact of contacts) {
      const { id: contactId, name = "-", phoneNumber = "-" } = contact;
      const base = { contactId, name: name || "-", phoneNumber: phoneNumber || "-" };
      const monthlyAmount = amountInRupiah(contact.monthlyPaymentAmount);
      const purchases = contact.activePeriodPurchases || [];
      const purchaseTimes = new Set();
      const purchaseEntries = [];

      for (const purchase of purchases) {
        const paymentDate = purchase.purchasedAt;
        const dateKey = getDateKey(paymentDate);
        const amount = amountInRupiah(purchase.amount);
        if (!inRange(dateKey) || amount <= 0) continue;
        purchaseTimes.add(new Date(paymentDate).getTime());
        purchaseEntries.push({
          ...base,
          id: `active-period-${contactId}-${purchase.id}`,
          period: dateKey.slice(0, 7),
          status: "PAID",
          paymentType: "ACTIVE-PERIOD",
          paymentMethod: paymentMethod(purchase),
          amount,
          paymentDate,
          activeUntil: purchase.activeUntil || null,
        });
      }

      for (const [period, payment] of Object.entries(contact.paymentMonths || {})) {
        if (!payment || payment.billingPaused) continue;
        const paymentDate = payment.lastPaymentDate || payment.paidDate;
        if (!inRange(getDateKey(paymentDate))) continue;
        const paid = String(payment.status || "").toUpperCase() === "PAID";
        if (paid && payment.paymentType === "ACTIVE-PERIOD" && purchaseTimes.has(new Date(paymentDate).getTime())) {
          continue;
        }
        const recordedAmount = amountInRupiah(payment.paidAmount);
        const amount = paid ? recordedAmount || monthlyAmount : recordedAmount;
        if (amount <= 0) continue;
        entries.push({
          ...base,
          id: `billing-${contactId}-${period}`,
          period,
          status: paid ? "PAID" : "PARTIAL",
          paymentType: payment.paymentType || null,
          paymentMethod: paymentMethod(payment),
          amount,
          paymentDate,
          activeUntil: null,
        });
      }
      for (const entry of purchaseEntries) entries.push(entry);
    }

    return entries;
  }

  function summarize(entries) {
    const summary = {
      total: 0, paidCount: 0, partialTotal: 0,
      byMethod: { cash: 0, bank_transfer: 0, midtrans: 0, unknown: 0 },
    };
    for (const entry of entries) {
      summary.total += entry.amount;
      summary.byMethod[entry.paymentMethod] += entry.amount;
      if (entry.status === "PAID") summary.paidCount += 1;
      else summary.partialTotal += entry.amount;
    }
    return summary;
  }

  return { entriesForRange, paymentMethod, paymentMethodLabels, summarize };
})();

if (typeof module !== "undefined") module.exports = customerRevenue;
