// New work waiting for this person. Checked every minute, also while the window is closed to the notification area.
const plural = (n, one, many) => (n === 1 ? one : many.replace("#", String(n)));

/** Compares with what was seen last time. Returns { text, seen }; text is null when there is nothing new. */
async function checkWork(api, seen) {
  const me = await api.call("GET", "me");
  const pending = (rows) => rows.filter((r) => r.status === "PENDING").length;
  if (me.user.role === "CEO" || me.user.role === "DEVELOPER") {
    const [stock, flocks] = await Promise.all([api.call("GET", "stock/requests"), api.call("GET", "flocks/requests")]);
    const n = pending(stock.requests) + pending(flocks.requests);
    return {
      text: n > (seen.pending ?? 0) ? plural(n, "1 record is waiting for your approval.", "# records are waiting for your approval.") : null,
      seen: { pending: n },
    };
  }
  if (me.user.role === "MANAGER") {
    const n = (await api.call("GET", "staff")).staff.filter((s) => s.kyc_status === "PENDING").length;
    return {
      text: n > (seen.pending ?? 0) ? plural(n, "1 cashier KYC is waiting for your review.", "# cashier KYC submissions are waiting for your review.") : null,
      seen: { pending: n },
    };
  }
  const changed = seen.kyc !== undefined && seen.kyc !== me.kyc.status;
  const text = !changed ? null
    : me.kyc.status === "APPROVED" ? "Your KYC was approved. You can now clock in."
    : me.kyc.status === "REJECTED" ? "Your KYC was sent back. Open the app to fix it and send it again."
    : null;
  return { text, seen: { kyc: me.kyc.status } };
}

module.exports = { checkWork };
