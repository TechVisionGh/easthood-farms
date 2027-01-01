// Downloadable reports as CSV (opens in Excel and Google Sheets). A manager sees only their own
// cashiers' sales; the CEO sees everything. Stock levels and the ledger are farm wide.
import type { Row, Sql } from "./db.ts";
import { BadRequest } from "./errors.ts";
import { flockDaily } from "./flocks.ts";
import { fmt, lineTotal, parseCents } from "./money.ts";
import { dailyStock } from "./stock.ts";

export const REPORTS = ["sales", "cashiers", "stock", "movements", "credit", "expenses", "summary", "daily", "flocks"] as const;
export type ReportName = typeof REPORTS[number];

/** Text cells that start with = + - @ could run as a formula in a spreadsheet, so they get a leading quote. */
export function cell(value: unknown, isText = true): string {
  let s = value === null || value === undefined ? "" : String(value);
  if (isText && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
}

const line = (cells: string[]) => cells.join(",");

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function dateRange(from: string | null, to: string | null): { from: string; to: string } {
  const today = new Date().toISOString().slice(0, 10);
  const f = from || today;
  const t = to || today;
  for (const d of [f, t]) {
    if (!DATE_RE.test(d) || Number.isNaN(new Date(`${d}T00:00:00Z`).getTime())) {
      throw new BadRequest("Dates must look like 2026-10-22.");
    }
  }
  if (f > t) throw new BadRequest("The start date must not be after the end date.");
  if ((new Date(t).getTime() - new Date(f).getTime()) / 86_400_000 > 366) throw new BadRequest("Pick a range of one year or less.");
  return { from: f, to: t };
}

export async function buildReport(
  q: Sql, name: ReportName, user: { id: number; role: string }, range: { from: string; to: string },
): Promise<{ filename: string; csv: string }> {
  const isCeo = user.role === "CEO";
  const lo = `${range.from}T00:00:00Z`;
  const hi = `${range.to}T23:59:59.999Z`;
  const out: string[] = [];
  const stamp = `${range.from}_to_${range.to}`;
  // Never silently return an incomplete daily sheet.
  if ((name === "flocks" || name === "daily") &&
      (new Date(range.to).getTime() - new Date(range.from).getTime()) / 86_400_000 >= 62) {
    throw new BadRequest("Daily stock and flock reports cover up to 62 days at a time. Choose a shorter range and download the remaining dates separately.");
  }

  if (name === "sales") {
    out.push(line(["Date", "Time", "Sale", "Status", "Cashier", "Product", "Quantity", "Unit price", "Line total", "Sale total", "Paid", "Payment methods"]));
    const rows = await q`
      select s.created_at, s.reference, s.status, s.total_amount::text as total, e.username as cashier,
        i.description, i.quantity::text as qty, i.unit_price::text as price,
        (select coalesce(sum(amount), 0)::text from farm.payments p where p.sale_id = s.id and p.status = 'SUCCESSFUL') as paid,
        (select coalesce(string_agg(distinct p.method, ' + '), '') from farm.payments p where p.sale_id = s.id and p.status = 'SUCCESSFUL') as methods
      from farm.sales s join farm.employees e on e.id = s.cashier_id
      join farm.sale_items i on i.sale_id = s.id
      where s.created_at between ${lo} and ${hi} and (${isCeo} or e.reports_to = ${user.id})
      order by s.created_at, s.id, i.id`;
    for (const r of rows) {
      const d = new Date(r.created_at).toISOString();
      out.push(line([
        d.slice(0, 10), d.slice(11, 19), cell(r.reference), r.status, cell(r.cashier), cell(r.description),
        fmt(parseCents(r.qty) ?? 0), fmt(parseCents(r.price) ?? 0),
        fmt(lineTotal(parseCents(r.qty) ?? 0, parseCents(r.price) ?? 0)),
        fmt(parseCents(r.total) ?? 0), fmt(parseCents(r.paid) ?? 0), cell(r.methods),
      ]));
    }
  } else if (name === "cashiers") {
    out.push(line(["Cashier", "Sales paid", "Sales cancelled", "Sales unpaid", "Cash received", "Mobile money received", "Total received"]));
    const rows: Row[] = await q`
      select e.username, e.full_name,
        count(*) filter (where s.status = 'PAID')::int as paid_n,
        count(*) filter (where s.status = 'CANCELLED')::int as cancelled_n,
        count(*) filter (where s.status in ('OPEN', 'CREDIT'))::int as open_n,
        (select coalesce(sum(p.amount), 0)::text from farm.payments p join farm.sales ps on ps.id = p.sale_id where ps.cashier_id = e.id and p.status = 'SUCCESSFUL' and p.method = 'CASH' and p.confirmed_at between ${lo} and ${hi}) as cash,
        (select coalesce(sum(p.amount), 0)::text from farm.payments p join farm.sales ps on ps.id = p.sale_id where ps.cashier_id = e.id and p.status = 'SUCCESSFUL' and p.method <> 'CASH' and p.confirmed_at between ${lo} and ${hi}) as momo
      from farm.employees e left join farm.sales s on s.cashier_id = e.id and s.created_at between ${lo} and ${hi}
      where e.role = 'CASHIER' and (${isCeo} or e.reports_to = ${user.id})
      group by e.id order by e.username`;
    for (const r of rows) {
      const cash = parseCents(r.cash) ?? 0;
      const momo = parseCents(r.momo) ?? 0;
      out.push(line([cell(r.full_name || r.username), r.paid_n, r.cancelled_n, r.open_n, fmt(cash), fmt(momo), fmt(cash + momo)].map(String)));
    }
  } else if (name === "stock") {
    out.push(line(["Product", "Unit", "Price", "On hand", "Low stock level", "Low", "Active"]));
    const rows = await q`
      select p.*, coalesce((select sum(delta) from farm.stock_movements m where m.product_id = p.id), 0)::text as on_hand
      from farm.products p order by p.name`;
    for (const r of rows) {
      const have = parseCents(r.on_hand) ?? 0;
      const lowLevel = parseCents(r.low_level) ?? 0;
      out.push(line([
        cell(r.name), cell(r.unit), fmt(parseCents(r.price) ?? 0), fmt(have), fmt(lowLevel),
        have <= lowLevel ? "YES" : "no", r.is_active ? "yes" : "no",
      ]));
    }
  } else if (name === "credit") {
    out.push(line(["Sale", "Date", "Days owing", "Customer", "Phone", "Cashier", "Sale total", "Paid so far", "Balance owed"]));
    const rows = await q`
      select s.reference, s.created_at, s.customer_name, s.customer_phone, e.username as cashier, s.total_amount::text as total,
        (select coalesce(sum(p.amount), 0)::text from farm.payments p where p.sale_id = s.id and p.status = 'SUCCESSFUL') as paid
      from farm.sales s join farm.employees e on e.id = s.cashier_id
      where s.status = 'CREDIT' and (${isCeo} or e.reports_to = ${user.id}) order by s.created_at`;
    let owed = 0;
    for (const r of rows) {
      const total = parseCents(r.total) ?? 0;
      const paid = parseCents(r.paid) ?? 0;
      owed += total - paid;
      const days = Math.floor((Date.now() - new Date(r.created_at).getTime()) / 86_400_000);
      out.push(line([cell(r.reference), new Date(r.created_at).toISOString().slice(0, 10), String(days), cell(r.customer_name),
        cell(r.customer_phone), cell(r.cashier), fmt(total), fmt(paid), fmt(total - paid)]));
    }
    out.push(line(["TOTAL OWED", "", "", "", "", "", "", "", fmt(owed)]));
  } else if (name === "expenses") {
    out.push(line(["Date", "Category", "Item", "Description", "Quantity", "Amount", "Paid to", "Recorded by", "Status"]));
    const rows = await q`
      select x.*, r.username as recorder from farm.expenses x join farm.employees r on r.id = x.recorded_by
      where x.expense_date between ${range.from} and ${range.to} and (${isCeo} or x.recorded_by = ${user.id})
      order by x.expense_date, x.id`;
    let total = 0;
    for (const x of rows) {
      const amt = parseCents(x.amount) ?? 0;
      if (!x.voided_at) total += amt;
      out.push(line([new Date(x.expense_date).toISOString().slice(0, 10), cell(x.category), cell(x.item), cell(x.description),
        x.quantity === null ? "" : fmt(parseCents(x.quantity) ?? 0), fmt(amt), cell(x.payee), cell(x.recorder),
        x.voided_at ? cell(`VOIDED: ${x.void_reason}`) : "ok"]));
    }
    out.push(line(["TOTAL (not counting voided)", "", "", "", "", fmt(total), "", "", ""]));
  } else if (name === "summary") {
    // Money in is what was actually received in the period. Credit given is a promise, not money, so it is listed apart.
    const [rec] = await q`
      select coalesce(sum(p.amount) filter (where p.method = 'CASH'), 0)::text as cash,
             coalesce(sum(p.amount) filter (where p.method <> 'CASH'), 0)::text as momo
      from farm.payments p join farm.sales s on s.id = p.sale_id join farm.employees e on e.id = s.cashier_id
      where p.status = 'SUCCESSFUL' and p.confirmed_at between ${lo} and ${hi} and (${isCeo} or e.reports_to = ${user.id})`;
    const [sold] = await q`
      select coalesce(sum(s.total_amount) filter (where not s.is_credit and s.status = 'PAID'), 0)::text as normal,
             coalesce(sum(s.total_amount) filter (where not s.is_credit and s.status = 'OPEN'), 0)::text as unpaid,
             coalesce(sum(s.total_amount) filter (where s.is_credit and s.status <> 'CANCELLED'), 0)::text as credit
      from farm.sales s join farm.employees e on e.id = s.cashier_id
      where s.created_at between ${lo} and ${hi} and (${isCeo} or e.reports_to = ${user.id})`;
    const [owing] = await q`
      select coalesce(sum(s.total_amount - coalesce((select sum(p.amount) from farm.payments p where p.sale_id = s.id and p.status = 'SUCCESSFUL'), 0)), 0)::text as n
      from farm.sales s join farm.employees e on e.id = s.cashier_id where s.status = 'CREDIT' and (${isCeo} or e.reports_to = ${user.id})`;
    const spend = await q`
      select category, sum(amount)::text as n from farm.expenses x
      where x.voided_at is null and x.expense_date between ${range.from} and ${range.to} and (${isCeo} or x.recorded_by = ${user.id})
      group by category order by category`;
    const cash = parseCents(rec.cash) ?? 0;
    const momo = parseCents(rec.momo) ?? 0;
    const spent = spend.reduce((n, r) => n + (parseCents(r.n) ?? 0), 0);
    out.push(line(["Eastward Farms summary", `${range.from} to ${range.to}`]));
    out.push(line(["MONEY RECEIVED", ""]));
    out.push(line(["Cash received", fmt(cash)]));
    out.push(line(["Mobile Money received", fmt(momo)]));
    out.push(line(["Total received", fmt(cash + momo)]));
    out.push(line(["SALES MADE", ""]));
    out.push(line(["Paid-at-till sales value", fmt(parseCents(sold.normal) ?? 0)]));
    out.push(line(["Unpaid till sales value", fmt(parseCents(sold.unpaid) ?? 0)]));
    out.push(line(["Credit sales value (not yet money)", fmt(parseCents(sold.credit) ?? 0)]));
    out.push(line(["CREDIT STILL OWED TO THE FARM (all dates)", fmt(parseCents(owing.n) ?? 0)]));
    out.push(line(["MONEY SPENT", ""]));
    for (const r of spend) out.push(line([cell(r.category), fmt(parseCents(r.n) ?? 0)]));
    out.push(line(["Total spent", fmt(spent)]));
    out.push(line(["BALANCE (received minus spent)", fmt(cash + momo - spent)]));
  } else if (name === "flocks") {
    out.push(line(["Date", "Flock", "Opening birds", "Deaths", "Culled", "Sold", "Added", "Closing birds", "Eggs collected", "Laying rate %", "Mortality %", "Egg crate equivalents (30 eggs)", "Large eggs", "Medium eggs", "Small eggs", "Cracked eggs"]));
    const days: string[] = [];
    for (let d = new Date(`${range.from}T00:00:00Z`); d <= new Date(`${range.to}T00:00:00Z`) && days.length < 62; d = new Date(d.getTime() + 86_400_000)) {
      days.push(d.toISOString().slice(0, 10));
    }
    for (const day of days) {
      for (const r of await flockDaily(q, day)) {
        out.push(line([day, cell(r.name), String(r.opening), String(r.deaths), String(r.culled), String(r.sold), String(r.added), String(r.closing), r.eggs, r.laying_rate, r.mortality, r.eggs_crates, r.eggs_large, r.eggs_medium, r.eggs_small, r.eggs_cracked]));
      }
    }
  } else if (name === "daily") {
    out.push(line(["Date", "Product", "Unit", "Opening", "Received", "Written off", "Sold", "Closing"]));
    const days: string[] = [];
    for (let d = new Date(`${range.from}T00:00:00Z`); d <= new Date(`${range.to}T00:00:00Z`) && days.length < 62; d = new Date(d.getTime() + 86_400_000)) {
      days.push(d.toISOString().slice(0, 10));
    }
    for (const day of days) {
      for (const r of await dailyStock(q, day)) {
        out.push(line([day, cell(r.name), cell(r.unit), r.opening, r.received, r.written_off, r.sold, r.closing]));
      }
    }
  } else {
    out.push(line(["Date", "Time", "Product", "Change", "Reason", "Sale", "Recorded by", "Note"]));
    const rows = await q`
      select m.created_at, p.name, m.delta::text as delta, m.reason, s.reference as sale, e.username as actor, m.note
      from farm.stock_movements m join farm.products p on p.id = m.product_id
      left join farm.sales s on s.id = m.sale_id left join farm.employees e on e.id = m.actor_id
      where m.created_at between ${lo} and ${hi} order by m.created_at, m.id`;
    for (const r of rows) {
      const d = new Date(r.created_at).toISOString();
      out.push(line([
        d.slice(0, 10), d.slice(11, 19), cell(r.name), fmt(parseCents(r.delta) ?? 0), r.reason,
        cell(r.sale), cell(r.actor), cell(r.note),
      ]));
    }
  }
  return { filename: `easthood-farms-${name}-${stamp}.csv`, csv: "﻿" + out.join("\r\n") + "\r\n" };
}

// General Manager's daily sales ledger. The selected day is the farm's Ghana calendar day.
// Credit is booked on its creation date; ordinary sales on the day payment completes.
// Collections are on the payment confirmation date, including repayments of older credit.
export async function dailySalesSummary(q: Sql, date: string | null) {
  const { from: day } = dateRange(date, date);
  const start = new Date(day + "T00:00:00Z");
  if (start.toISOString().slice(0, 10) !== day) throw new BadRequest("Choose a valid date.");
  const end = new Date(start.getTime() + 86400000);
  const lo = start.toISOString(), hi = end.toISOString();
  const [sales] = await q`
    select count(*) as sale_count, coalesce(sum(total_amount), 0) as sales_total,
      coalesce(sum(case when is_credit then total_amount else 0 end), 0) as credit_sales
    from farm.sales
    where status in ('PAID', 'CREDIT')
      and (case when is_credit then created_at else completed_at end) >= ${lo}
      and (case when is_credit then created_at else completed_at end) < ${hi}`;
  const [payments] = await q`
    select coalesce(sum(case when p.method = 'CASH' then p.amount else 0 end), 0) as cash,
      coalesce(sum(case when p.method <> 'CASH' then p.amount else 0 end), 0) as momo
    from farm.payments p join farm.sales s on s.id = p.sale_id
    where p.status = 'SUCCESSFUL' and s.status <> 'CANCELLED'
      and p.confirmed_at >= ${lo} and p.confirmed_at < ${hi}`;
  const rows = await q`
    select i.description as name, p.unit, sum(i.quantity) as quantity,
      sum(round(i.quantity * 30)) as crate_eggs, sum(round(i.quantity)) as piece_eggs
    from farm.sale_items i join farm.sales s on s.id = i.sale_id
    left join farm.products p on p.id = i.product_id
    where s.status in ('PAID', 'CREDIT')
      and (case when s.is_credit then s.created_at else s.completed_at end) >= ${lo}
      and (case when s.is_credit then s.created_at else s.completed_at end) < ${hi}
    group by i.description, p.unit order by i.description, p.unit`;
  const products = rows.map(r => {
    const unit = String(r.unit ?? "");
    const name = String(r.name);
    const egg = /\begg/i.test(name);
    const eggs = egg && ["crate", "tray"].includes(unit.toLowerCase()) ? Number(r.crate_eggs)
      : egg && ["piece", "pieces", "each", "egg", "eggs", "unit"].includes(unit.toLowerCase()) ? Number(r.piece_eggs) : null;
    return { name, unit, quantity: fmt(parseCents(r.quantity) ?? 0), eggs };
  });
  const grades = { large: 0, medium: 0, small: 0 };
  for (const product of products) {
    if (product.eggs == null) continue;
    const name = product.name.toLowerCase();
    if (/\b(cracked|broken|damaged|extra large)\b/.test(name)) continue;
    for (const grade of (["large", "medium", "small"] as const)) {
      if (new RegExp("\\b" + grade + "\\b").test(name)) { grades[grade] += product.eggs; break; }
    }
  }
  const cash = parseCents(payments.cash) ?? 0, momo = parseCents(payments.momo) ?? 0;
  return { date: day, sale_count: Number(sales.sale_count), sales_total: fmt(parseCents(sales.sales_total) ?? 0),
    credit_sales: fmt(parseCents(sales.credit_sales) ?? 0), cash_received: fmt(cash), momo_received: fmt(momo),
    total_received: fmt(cash + momo), grades, total_eggs: products.reduce((n, p) => n + (p.eggs ?? 0), 0), products };
}
