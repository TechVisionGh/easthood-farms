// Money the farm spends. Managers record it; the CEO sees all of it and can void a wrong entry (with a
// reason). Nothing is ever deleted. Ported to MySQL.
import { audit } from "./audit.js";
import { BadRequest, NotFound, RuleError } from "./errors.js";
import { fmt, parseCents } from "./money.js";
import { entryDate } from "./stock.js";

export const EXPENSE_CATEGORIES = [
  "Feed", "Drugs", "Vaccines", "Salary", "Crates", "Fuel", "Building Repairs", "Vehicle Repairs", "Brooding expenses",
];
export const FEED_ITEMS = ["Maize", "Soya Meal", "Wheat brown", "Concentrate", "Ada shells", "Feed medicine", "Crates", "Medication"];

export function expenseOptions() {
  return { categories: EXPENSE_CATEGORIES, feed_items: FEED_ITEMS };
}

const MAX = 99_999_999_999;
const seesAll = (role) => role === "CEO" || role === "DEVELOPER";

export async function recordExpense(q, user, b, ctx) {
  const category = EXPENSE_CATEGORIES.find((c) => c.toLowerCase() === String(b.category ?? "").trim().toLowerCase());
  if (!category) throw new BadRequest("Choose a category from the list.");
  let item = String(b.item ?? "").trim();
  if (item) {
    const match = FEED_ITEMS.find((i) => i.toLowerCase() === item.toLowerCase());
    if (category !== "Feed" || !match) item = item.slice(0, 80);
    else item = match;
  }
  const amount = parseCents(b.amount);
  if (amount === null || amount <= 0 || amount > MAX) throw new BadRequest("Enter the amount spent, greater than zero.");
  let qty = null;
  if (b.quantity !== undefined && b.quantity !== null && String(b.quantity).trim() !== "") {
    qty = parseCents(b.quantity);
    if (qty === null || qty <= 0 || qty > MAX) throw new BadRequest("The quantity must be greater than zero.");
  }
  const payee = String(b.payee ?? "").trim().slice(0, 120);
  if (category === "Salary" && !payee) throw new BadRequest("Enter the name of the person paid.");
  const [row] = await q`insert into farm.expenses (expense_date, category, item, description, quantity, amount, payee, recorded_by)
    values (${entryDate(b.date)}, ${category}, ${item}, ${String(b.description ?? "").trim().slice(0, 300)},
            ${qty === null ? null : fmt(qty)}, ${fmt(amount)}, ${payee}, ${user.id}) returning id`;
  await audit(q, user.id, "expense.recorded", { targetType: "Expense", targetId: row.id, detail: { category, item, amount: fmt(amount) }, ctx });
  return row.id;
}

export async function listExpenses(q, user, from, to) {
  const mine = !seesAll(user.role);
  const rows = await q`
    select x.*, r.username as recorder from farm.expenses x join farm.employees r on r.id = x.recorded_by
    where x.expense_date between ${from} and ${to} and (${!mine} or x.recorded_by = ${user.id})
    order by x.expense_date desc, x.id desc limit 300`;
  return rows.map((x) => ({
    id: x.id, date: new Date(x.expense_date).toISOString().slice(0, 10), category: x.category, item: x.item,
    description: x.description, quantity: x.quantity === null ? null : fmt(parseCents(x.quantity) ?? 0),
    amount: fmt(parseCents(x.amount) ?? 0), payee: x.payee, recorded_by: x.recorder, voided: !!x.voided_at, void_reason: x.void_reason,
  }));
}

export async function voidExpense(q, ceo, id, reason, ctx) {
  const why = reason.trim().slice(0, 300);
  if (!why) throw new BadRequest("Give a reason for voiding this entry.");
  const [row] = await q`select id, voided_at from farm.expenses where id = ${id}`;
  if (!row) throw new NotFound();
  if (row.voided_at) throw new RuleError("That entry is already voided.");
  await q`update farm.expenses set voided_at = now(), voided_by = ${ceo.id}, void_reason = ${why} where id = ${id}`;
  await audit(q, ceo.id, "expense.voided", { targetType: "Expense", targetId: id, detail: { reason: why }, ctx });
}
