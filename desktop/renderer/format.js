// Small pure helpers, tested in test/unit.test.js.

export function prettyTime(iso) {
  if (!iso) return "never";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const month = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][d.getMonth()];
  return `${d.getDate()} ${month}, ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

export const minutesLabel = (m) => `${Math.floor(m / 60)} h ${m % 60} min`;

/** Ghana farm date (UTC), independent of the computer's time zone. */
export function today(d = new Date()) {
  return d.toISOString().slice(0, 10);
}
export const isDate = (t) => /^\d{4}-\d{2}-\d{2}$/.test(t);

/** Money and quantities in hundredths, worked out from the text so nothing is lost to rounding. null when not a number. */
export function cents(text) {
  const m = /^\s*(-?)(\d*)(?:\.(\d*))?\s*$/.exec(text ?? "");
  if (!m || (!m[2] && !m[3])) return null;
  const digits = (m[3] ?? "").padEnd(3, "0");
  const n = Number(m[2] || "0") * 100 + Number(digits.slice(0, 2)) + (digits[2] >= "5" ? 1 : 0);
  return m[1] ? -n : n;
}
export const amount = (text) => cents(text) ?? 0;
export const two = (c) => `${c < 0 ? "-" : ""}${Math.floor(Math.abs(c) / 100)}.${String(Math.abs(c) % 100).padStart(2, "0")}`;
/** Quantity times price, both in hundredths, rounded half up. */
export const times = (q, p) => Math.floor((q * p + 50) / 100);
export const whole = (text) => (/^\s*-?\d+\s*$/.test(text ?? "") ? Number(text) : 0);
/** Convert separate crate and piece counts to whole eggs. Blank counts are zero. */
export function crateEggs(crates, pieces) {
  const c = String(crates ?? "").trim(), p = String(pieces ?? "").trim();
  if ((c && !/^\d{1,6}$/.test(c)) || (p && !/^\d{1,6}$/.test(p))) return null;
  const eggs = Number(c || 0) * 30 + Number(p || 0);
  return eggs <= 999999 ? eggs : null;
}
/** Daily production uses approved total eggs, including cracked eggs, and closing available birds. */
export function dailyProductionPercent(eggs, closing) {
  if (eggs == null || !Number.isFinite(Number(eggs)) || !Number.isFinite(Number(closing)) || Number(closing) <= 0) return null;
  return Math.round(Number(eggs) / Number(closing) * 1000) / 10;
}
/** Individual eggs are counts, never money/quantity hundredths. */
export function eggCrates(gradeCounts) {
  const eggs = gradeCounts.reduce((n, value) => n + whole(value), 0);
  return { eggs, crates: Math.floor(eggs / 30), loose: eggs % 30 };
}
/** Present a crate-based egg quantity as whole crates and leftover pieces, not a decimal suffix.
 * Exact egg counts from the stock ledger take precedence; older servers fall back to decimal conversion. */
export function stockQuantity(product, quantity, exactEggs = null) {
  const unit = String(product.unit || "").toLowerCase();
  if (!/\begg/i.test(product.name || product.product || "") || !["crate", "tray"].includes(unit)) return `${quantity} ${product.unit}`;
  const eggs = exactEggs != null && Number.isSafeInteger(Number(exactEggs)) ? Number(exactEggs) : Math.sign(amount(quantity)) * Math.round(Math.abs(amount(quantity)) * 30 / 100);
  const n = Math.abs(eggs);
  return `${eggs < 0 ? "-" : ""}${Math.floor(n / 30)} ${unit}s ${n % 30} pieces`;
}
export const beforeDot = (t) => String(t).split(".")[0];

const from = (map) => (value) => map[value] ?? value;
export const kycLabel = from({
  NOT_SUBMITTED: "Not submitted", PENDING: "Waiting for review", APPROVED: "Approved", REJECTED: "Rejected, please resubmit",
});
export const statusLabel = from({
  OPEN: "Awaiting payment", CREDIT: "On credit", PAID: "Paid", CANCELLED: "Cancelled", PENDING: "Pending",
  SUCCESSFUL: "Successful", FAILED: "Failed", EXPIRED: "Expired", REVERSED: "Reversed",
});
export const methodLabel = from({ CASH: "Cash", MOMO_REFERENCE: "Mobile Money (code)", MOMO_CLAIM: "Mobile Money (manual)" });
export const eventLabel = from({
  POSITION: "Position", PERMISSION_GRANTED: "Permission granted", PERMISSION_DENIED: "Location blocked on the device",
  POSITION_UNAVAILABLE: "Position unavailable",
});
export const reasonLabel = from({
  RECEIVED_NO_CODE: "Paid without a code", REFERENCE_MISMATCH: "Code did not match a sale", HELD: "Held by Pay and Claim",
  AMOUNT_MISMATCH: "Wrong amount", LATE_CREDIT: "Arrived after the sale closed",
});
export const requestLabel = (s) => ({ PENDING: "Waiting for the CEO", APPROVED: "Approved" })[s] ?? "Rejected";
export const roleLabel = (r) => (r === "MANAGER" ? "Production Manager" : r === "CEO" ? "General Manager" : r === "DEVELOPER" ? "Owner" : "Cashier");

export function secretLabel(s) {
  const hint = s.hint ? ` (${s.hint})` : "";
  if (s.unreadable || (!s.set && s.source === "unreadable")) return "saved but unreadable, please enter it again";
  if (!s.set) return "not set";
  if (s.source === "app") return `saved in the app${hint}`;
  if (s.source === "server") return `set on the server${hint}`;
  return `saved${hint}`;
}

export function receiptText(sale) {
  const lines = ["Eastward Farms receipt", `Sale ${sale.reference}`, prettyTime(sale.completed_at), ""];
  for (const i of sale.items) lines.push(`${i.description}: ${i.quantity} x ${i.unit_price} = ${i.line_total}`);
  lines.push(`Total GHS ${sale.total}`);
  for (const p of sale.payments.filter((x) => x.status === "SUCCESSFUL")) {
    lines.push(`${methodLabel(p.method)}: GHS ${p.amount}${p.method === "CASH" ? ` (received ${p.amount_tendered}, change ${p.change_given})` : ""}`);
  }
  return lines.join("\n");
}

/** Approved records only; unavailable feeds remain null rather than masquerading as zeros. */
export function farmOverview({flocks, daily, requests, alerts, staff}) {
  const active = flocks?.filter(f => f.active);
  const recorded = daily?.filter(f => f.recorded ?? (f.production_rate !== "" && f.production_rate != null || Number(f.eggs) > 0));
  return {
    birds: active ? active.reduce((n, f) => n + Number(f.birds), 0) : null,
    houses: active?.length ?? null,
    eggs: recorded?.length ? recorded.reduce((n, f) => n + Number(f.eggs), 0) : daily?.length === 0 ? 0 : null,
    recorded: recorded?.length ?? null, dailyFlocks: daily?.length ?? null,
    pending: requests?.filter(f => f.status === "PENDING").length ?? null,
    stockAlerts: alerts?.length ?? null,
    onShift: staff?.filter(s => s.on_shift).length ?? null,
    staffCount: staff?.length ?? null,
    kycPending: staff?.filter(s => s.kyc_status === "PENDING").length ?? null,
  };
}
