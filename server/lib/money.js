// Money is whole pesewas (integer cents), so no floating-point drift. Ported unchanged.
import { RuleError } from "./errors.js";

export const MAX_CENTS = 99_999_999_999; // decimal(12,2)

/** Parse "12", "12.5", 12.345 into integer cents, rounding half up. null if not a number. */
export function parseCents(value) {
  if (typeof value !== "string" && typeof value !== "number") return null;
  const text = String(value).trim();
  const m = /^(-?)(\d{1,12})(?:\.(\d+))?$/.exec(text);
  if (!m) return null;
  const sign = m[1] === "-" ? -1 : 1;
  const whole = Number(m[2]);
  const frac = (m[3] ?? "").padEnd(3, "0");
  let cents = whole * 100 + Number(frac.slice(0, 2));
  if (Number(frac[2]) >= 5) cents += 1;
  return sign * cents;
}

export function toMoney(value) {
  const cents = parseCents(value);
  if (cents === null) throw new RuleError("Enter a valid amount.");
  return cents;
}

/** 1250 -> "12.50" */
export function fmt(cents) {
  const sign = cents < 0 ? "-" : "";
  const abs = Math.abs(cents);
  return `${sign}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, "0")}`;
}

/** quantity and price both in cents-of-a-unit; result rounded half up to cents. */
export function lineTotal(quantityCents, priceCents) {
  const product = BigInt(quantityCents) * BigInt(priceCents);
  return Number((product + 50n) / 100n);
}
