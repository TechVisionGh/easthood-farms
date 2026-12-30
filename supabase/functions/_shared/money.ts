// Money is handled as whole pesewas (integer cents) so there is no floating point drift.
import { RuleError } from "./errors.ts";

export const MAX_CENTS = 99_999_999_999; // numeric(12,2)

/** Parse "12", "12.5", 12.345 into integer cents, rounding half up. Returns null if not a number. */
export function parseCents(value: unknown): number | null {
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

export function toMoney(value: unknown): number {
  const cents = parseCents(value);
  if (cents === null) throw new RuleError("Enter a valid amount.");
  return cents;
}

/** 1250 -> "12.50" */
export function fmt(cents: number): string {
  const sign = cents < 0 ? "-" : "";
  const abs = Math.abs(cents);
  return `${sign}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, "0")}`;
}

/** quantity and price are both in cents-of-a-unit; result rounded half up to cents. */
export function lineTotal(quantityCents: number, priceCents: number): number {
  const product = BigInt(quantityCents) * BigInt(priceCents);
  return Number((product + 50n) / 100n);
}
