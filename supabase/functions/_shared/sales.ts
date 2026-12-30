// Sale and payment business rules. Route handlers stay thin; every money movement goes through here.
import { type Employee, openSession } from "./accounts.ts";
import { audit, type Ctx } from "./audit.ts";
import { cfg } from "./config.ts";
import type { Row, Sql } from "./db.ts";
import { isUniqueViolation, NotFound, ProviderError, RuleError } from "./errors.ts";
import { fmt, lineTotal, MAX_CENTS, parseCents, toMoney } from "./money.ts";
import * as client from "./payclaim.ts";
import { randomHex } from "./crypto.ts";
import { reserveForSale, returnSaleStock, takeForSale } from "./stock.ts";
import { getCreditSettings } from "./settings.ts";

const TRANSACTION_ID_RE = /^\d{6,30}$/;
const yymmdd = () => new Date().toISOString().slice(2, 10).replaceAll("-", "");
const newSaleReference = () => `EF-${yymmdd()}-${randomHex(3).toUpperCase()}`;
const newPaymentReference = () => `PAY-${yymmdd()}-${randomHex(4).toUpperCase()}`;

const STATUS_LABEL: Record<string, string> = {
  OPEN: "awaiting payment",
  CREDIT: "on credit",
  PAID: "paid",
  CANCELLED: "cancelled",
};

// ---------------------------------------------------------------- reading

export async function amountPaid(q: Sql, saleId: number): Promise<number> {
  const [row] = await q`select coalesce(sum(amount), 0)::text as total from farm.payments
                        where sale_id = ${saleId} and status = 'SUCCESSFUL'`;
  return parseCents(row.total) ?? 0;
}

export async function outstanding(q: Sql, sale: Row): Promise<number> {
  return (parseCents(sale.total_amount) ?? 0) - (await amountPaid(q, sale.id));
}

export async function saleJson(q: Sql, saleId: number): Promise<Row> {
  const [sale] = await q`select * from farm.sales where id = ${saleId}`;
  if (!sale) throw new NotFound();
  const [items, payments] = await Promise.all([
    q`select * from farm.sale_items where sale_id = ${saleId} order by id`,
    q`select * from farm.payments where sale_id = ${saleId} order by created_at desc, id desc`,
  ]);
  const total = parseCents(sale.total_amount) ?? 0;
  const paid = payments
    .filter((p) => p.status === "SUCCESSFUL")
    .reduce((sum, p) => sum + (parseCents(p.amount) ?? 0), 0);
  const iso = (d: Date | null) => (d ? new Date(d).toISOString() : null);
  return {
    id: sale.id, reference: sale.reference, status: sale.status, is_credit: sale.is_credit,
    total: fmt(total), paid: fmt(paid), outstanding: fmt(total - paid),
    customer_name: sale.customer_name, customer_phone: sale.customer_phone,
    created_at: iso(sale.created_at), completed_at: iso(sale.completed_at),
    items: items.map((i) => ({
      description: i.description, quantity: fmt(parseCents(i.quantity) ?? 0),
      unit_price: fmt(parseCents(i.unit_price) ?? 0),
      line_total: fmt(lineTotal(parseCents(i.quantity) ?? 0, parseCents(i.unit_price) ?? 0)),
    })),
    payments: payments.map((p) => ({
      id: p.id, reference: p.reference, method: p.method, status: p.status,
      amount: fmt(parseCents(p.amount) ?? 0),
      amount_tendered: p.amount_tendered === null ? null : fmt(parseCents(p.amount_tendered) ?? 0),
      change_given: fmt(parseCents(p.change_given) ?? 0),
      code: p.provider_reference_code, expires_at: iso(p.expires_at),
      failure_reason: p.failure_reason, created_at: iso(p.created_at),
    })),
  };
}

// ---------------------------------------------------------------- gates

/** KYC approved (if policy), clocked in, and location consent given (if policy). Returns the open shift. */
export async function assertCanSell(q: Sql, cashier: Employee): Promise<Row> {
  const [fresh] = await q`select is_active, role from farm.employees where id = ${cashier.id}`;
  if (!fresh || !fresh.is_active || fresh.role !== "CASHIER") {
    throw new RuleError("Only active cashiers can record sales.");
  }
  const c = cfg();
  if (c.requireKycApprovedForPos) {
    const [kyc] = await q`select status from farm.kyc_profiles where employee_id = ${cashier.id}`;
    if (!kyc || kyc.status !== "APPROVED") {
      throw new RuleError("Your KYC has not been approved yet. Complete it, then wait for your manager.");
    }
  }
  const session = await openSession(q, cashier.id);
  if (!session) throw new RuleError("Clock in before making sales.");
  if (c.requireLocationForShift) {
    const [consent] = await q`select 1 as ok from farm.location_consents where employee_id = ${cashier.id} and granted`;
    if (!consent) throw new RuleError("Location sharing must be allowed while you work.");
  }
  return session;
}

// ---------------------------------------------------------------- sales

export async function createSale(
  sql: Sql,
  cashier: Employee,
  rawItems: Row[],
  customerName: string,
  customerPhone: string,
  ctx: Ctx,
  credit = false,
): Promise<number> {
  const name = customerName.trim();
  const phone = customerPhone.replace(/[\s-]/g, "");
  if (credit) {
    if (name.length < 2) throw new RuleError("Enter the customer's name for a credit sale.");
    if (!/^\+?\d{9,15}$/.test(phone)) throw new RuleError("Enter the customer's phone number for a credit sale, digits only.");
  }
  return await sql.begin(async (tx) => {
    const q = tx as unknown as Sql;
    const session = await assertCanSell(q, cashier);
    // The cashier sends only a product and a quantity. Name and price come from the CEO's list,
    // and the stock is taken off here, inside the same transaction as the sale.
    const picked = await reserveForSale(q, rawItems);
    let total = 0;
    for (const l of picked) {
      total += lineTotal(l.quantity, l.unitPrice);
      if (total > MAX_CENTS) throw new RuleError("The sale total is too large.");
    }
    if (credit) {
      const { limit } = await getCreditSettings(q);
      if (limit > 0) {
        const already = await customerOutstanding(q, phone);
        if (already + total > limit * 100) {
          throw new RuleError(
            `This would put ${name} over the GHS ${limit} credit limit. They already owe GHS ${fmt(already)}. Take a payment first.`,
          );
        }
      }
    }
    const [sale] = await q`
      insert into farm.sales (reference, cashier_id, work_session_id, branch, customer_name, customer_phone, total_amount, status, is_credit)
      values (${newSaleReference()}, ${cashier.id}, ${session.id}, ${cashier.branch},
              ${name.slice(0, 120)}, ${(credit ? phone : customerPhone.trim()).slice(0, 20)}, ${fmt(total)},
              ${credit ? "CREDIT" : "OPEN"}, ${credit})
      returning id`;
    await q`insert into farm.sale_items ${
      q(picked.map((l) => ({
        sale_id: sale.id, product_id: l.productId, description: l.name,
        quantity: fmt(l.quantity), unit_price: fmt(l.unitPrice),
      })), "sale_id", "product_id", "description", "quantity", "unit_price")
    }`;
    for (const l of picked) await takeForSale(q, sale.id, l, cashier.id);
    await audit(q, cashier.id, credit ? "sale.credit_created" : "sale.created", {
      targetType: "Sale", targetId: sale.id, detail: { total: fmt(total), customer: name }, ctx,
    });
    return sale.id;
  }) as unknown as number;
}

/** Locks the sale row. Callers must be inside a transaction. */
async function lockOpenSale(q: Sql, saleId: number, cashier: Employee, credit = false): Promise<Row> {
  const [sale] = await q`select * from farm.sales where id = ${saleId} for update`;
  if (!sale) throw new NotFound("Sale not found.");
  // A credit balance can be settled by any cashier on shift; an ordinary sale only by the cashier who made it.
  if (!credit && sale.cashier_id !== cashier.id) throw new RuleError("This sale belongs to another cashier.");
  if (credit ? sale.status !== "CREDIT" : sale.status !== "OPEN") {
    throw new RuleError(`This sale is ${STATUS_LABEL[sale.status] ?? sale.status.toLowerCase()}.`);
  }
  return sale;
}

/** Caller must hold the sale lock. */
async function finalizeIfPaid(q: Sql, sale: Row): Promise<void> {
  if ((sale.status === "OPEN" || sale.status === "CREDIT") && (await outstanding(q, sale)) <= 0) {
    await q`update farm.sales set status = 'PAID', completed_at = now() where id = ${sale.id}`;
  }
}

export async function expireStalePayments(q: Sql, saleId: number): Promise<void> {
  await q`update farm.payments set status = 'EXPIRED'
          where sale_id = ${saleId} and status = 'PENDING' and method = 'MOMO_REFERENCE' and expires_at < now()`;
}

// ---------------------------------------------------------------- cash

export async function recordCashPayment(
  sql: Sql,
  saleId: number,
  cashier: Employee,
  tendered: unknown,
  ctx: Ctx,
): Promise<void> {
  await sql.begin(async (tx) => {
    const q = tx as unknown as Sql;
    await assertCanSell(q, cashier);
    const sale = await lockOpenSale(q, saleId, cashier);
    await expireStalePayments(q, saleId);
    const [pending] = await q`select 1 as x from farm.payments where sale_id = ${saleId} and status = 'PENDING'`;
    if (pending) {
      throw new RuleError("A Mobile Money payment is still pending. Cancel it first or wait for it to finish.");
    }
    const given = toMoney(tendered);
    const due = await outstanding(q, sale);
    if (given < due) throw new RuleError(`Amount received is less than the amount due (GHS ${fmt(due)}).`);
    const change = given - due;
    // Only the amount due is revenue. Change handed back is never counted.
    const [payment] = await q`
      insert into farm.payments (reference, sale_id, method, status, recorded_by, amount, amount_tendered, change_given, confirmed_at)
      values (${newPaymentReference()}, ${saleId}, 'CASH', 'SUCCESSFUL', ${cashier.id}, ${fmt(due)},
              ${fmt(given)}, ${fmt(change)}, now())
      returning id`;
    await finalizeIfPaid(q, sale);
    await audit(q, cashier.id, "payment.cash_recorded", {
      targetType: "Payment", targetId: payment.id,
      detail: { sale: sale.reference, due: fmt(due), tendered: fmt(given), change: fmt(change) }, ctx,
    });
  });
}

// ---------------------------------------------------------------- MoMo: pay with a code

/** Ask Pay and Claim for a one-time code for the exact amount due. */
export async function startMomoReference(sql: Sql, saleId: number, cashier: Employee, ctx: Ctx): Promise<void> {
  await assertCanSell(sql, cashier);

  const prepared = await sql.begin(async (tx) => {
    const q = tx as unknown as Sql;
    const sale = await lockOpenSale(q, saleId, cashier);
    await expireStalePayments(q, saleId);
    const [existing] = await q`select id from farm.payments
      where sale_id = ${saleId} and status = 'PENDING' and method = 'MOMO_REFERENCE'`;
    if (existing) return { reuse: true as const };
    const [other] = await q`select 1 as x from farm.payments where sale_id = ${saleId} and status = 'PENDING'`;
    if (other) throw new RuleError("Another payment on this sale is still being checked.");
    return { reuse: false as const, amount: await outstanding(q, sale), reference: sale.reference as string };
  });
  if (prepared.reuse) return;

  const expiry = cfg().payclaimReferenceExpiryMinutes;
  // Outside the lock, so a slow provider reply does not block the database.
  const data = await client.createReference({
    customerId: prepared.reference, amountCents: prepared.amount, expiresInMinutes: expiry,
    metadata: { sale: prepared.reference, cashier: cashier.username },
  });

  await sql.begin(async (tx) => {
    const q = tx as unknown as Sql;
    const sale = await lockOpenSale(q, saleId, cashier);
    const [racing] = await q`select id from farm.payments
      where sale_id = ${saleId} and status = 'PENDING' and method = 'MOMO_REFERENCE'`;
    if (racing) {
      // Double tap: keep the first code and release ours (best effort).
      queueMicrotask(() => client.cancelReference(data.code).catch(() => {}));
      return;
    }
    const [payment] = await q`
      insert into farm.payments (reference, sale_id, method, status, recorded_by, amount, provider_reference_code, expires_at)
      values (${newPaymentReference()}, ${saleId}, 'MOMO_REFERENCE', 'PENDING', ${cashier.id},
              ${fmt(prepared.amount)}, ${data.code}, now() + make_interval(mins => ${expiry}::int))
      returning id`;
    await audit(q, cashier.id, "payment.momo_reference_created", {
      targetType: "Payment", targetId: payment.id,
      detail: { sale: sale.reference, amount: fmt(prepared.amount) }, ctx,
    });
  });
}

/** Cancel open codes. If the provider says a code is already paid, we keep it pending. */
export async function cancelPendingMomo(sql: Sql, saleId: number, cashier: Employee, ctx: Ctx): Promise<void> {
  const pending = await sql.begin(async (tx) => {
    const q = tx as unknown as Sql;
    await lockOpenSale(q, saleId, cashier);
    return await q`select id, provider_reference_code from farm.payments
      where sale_id = ${saleId} and status = 'PENDING' and method = 'MOMO_REFERENCE'`;
  });
  for (const payment of pending) {
    if (await client.cancelReference(payment.provider_reference_code)) {
      await sql`update farm.payments set status = 'CANCELLED', failure_reason = 'Cancelled by cashier'
                where id = ${payment.id} and status = 'PENDING'`;
      await audit(sql, cashier.id, "payment.momo_reference_cancelled", {
        targetType: "Payment", targetId: payment.id, ctx,
      });
    } else {
      throw new RuleError("That code was already paid. Wait a moment for the payment to confirm.");
    }
  }
}

// ---------------------------------------------------------------- credit from the provider

function providerAmount(data: Row): number | null {
  return parseCents(data.amount);
}

export async function recordUnmatched(q: Sql, data: Row, reason: string, code = ""): Promise<void> {
  const id = String(data.id ?? "");
  if (!id) return;
  const amount = providerAmount(data);
  await q`
    insert into farm.unmatched_provider_payments
      (provider_payment_id, reason, transaction_id, network, amount, payer_name, reference_code, raw)
    values (${id}, ${reason}, ${String(data.transaction_id ?? "")}, ${String(data.network ?? "")},
            ${amount === null ? null : fmt(amount)}, ${String(data.payer_name ?? "").slice(0, 120)},
            ${code.slice(0, 20)}, ${q.json(data as never)})
    on conflict (provider_payment_id) do nothing`;
}

/**
 * Turn a provider-confirmed payment into a SUCCESSFUL payment. Idempotent.
 * `data` is the payment object from a `payment.credited` webhook or a successful /claim reply.
 * The credited amount always comes from the provider's data, never from what anyone typed.
 * The caller supplies the transaction, so a webhook can record its delivery and the credit together.
 */
export async function applyProviderCredit(
  q: Sql,
  paymentId: number,
  data: Row,
  actorId: number | null,
  ctx: Ctx,
): Promise<string> {
  const providerId = String(data.id ?? "");
  if (!providerId) throw new RuleError("Provider payment had no id.");

  const [payment] = await q`select * from farm.payments where id = ${paymentId} for update`;
  const [sale] = await q`select * from farm.sales where id = ${payment.sale_id} for update`;
  const code = String(data.reference?.code ?? "");

  if (payment.status === "SUCCESSFUL") {
    if (payment.provider_payment_id === providerId) return "already_applied";
    await recordUnmatched(q, data, "LATE_CREDIT");
    return "payment_already_successful";
  }

  const [other] = await q`select 1 as x from farm.payments where provider_payment_id = ${providerId} and id <> ${paymentId}`;
  if (other) return "duplicate_provider_payment";

  const amount = providerAmount(data);
  const currencyOk = String(data.currency ?? "GHS").toUpperCase() === "GHS";
  const expected = parseCents(payment.amount);
  if (amount === null || !currencyOk || amount !== expected) {
    await q`update farm.payments set status = 'FAILED', provider_transaction_id = null,
            failure_reason = 'Provider amount or currency differs from the sale.' where id = ${paymentId}`;
    await recordUnmatched(q, data, "AMOUNT_MISMATCH", code);
    await audit(q, actorId, "payment.provider_amount_mismatch", {
      targetType: "Payment", targetId: paymentId,
      detail: { expected: fmt(expected ?? 0), got: String(data.amount) }, ctx,
    });
    return "amount_mismatch";
  }

  const saleOpen = sale.status === "OPEN" || sale.status === "CREDIT";
  // PENDING or locally EXPIRED are both fine: the provider is the source of truth for expiry.
  const attemptOpen = payment.status === "PENDING" || payment.status === "EXPIRED";
  if (!(saleOpen && attemptOpen) || (await outstanding(q, sale)) < amount) {
    await recordUnmatched(q, data, "LATE_CREDIT", code);
    await audit(q, actorId, "payment.provider_late_credit", { targetType: "Payment", targetId: paymentId, ctx });
    return "late_credit";
  }

  await q`
    update farm.payments set status = 'SUCCESSFUL', provider_payment_id = ${providerId},
      provider_transaction_id = ${String(data.transaction_id ?? "") || null},
      network = ${String(data.network ?? "")}, payer_name = ${String(data.payer_name ?? "").slice(0, 120)},
      balance_verified = ${typeof data.balance_verified === "boolean" ? data.balance_verified : null},
      confirmed_at = now(), failure_reason = ''
    where id = ${paymentId}`;
  await finalizeIfPaid(q, sale);
  await audit(q, actorId, "payment.momo_confirmed", {
    targetType: "Payment", targetId: paymentId,
    detail: { sale: sale.reference, amount: fmt(amount), provider_payment: providerId }, ctx,
  });
  return "applied";
}

/** Fallback for a missed webhook: ask the provider about the open code. */
export async function recheckMomoCode(sql: Sql, saleId: number, cashier: Employee, ctx: Ctx): Promise<void> {
  const [pending] = await sql`select id, provider_reference_code from farm.payments
    where sale_id = ${saleId} and status = 'PENDING' and method = 'MOMO_REFERENCE'`;
  if (!pending) return;
  const ref = await client.getReference(pending.provider_reference_code);
  const providerPayment = ref.payment ?? {};
  if (ref.status === "paid" && providerPayment.id) {
    await sql.begin((tx) => applyProviderCredit(tx as unknown as Sql, pending.id, providerPayment, cashier.id, ctx));
  }
}

// ---------------------------------------------------------------- MoMo: manual claim by transaction ID

function claimRefusalMessage(reason = "", message = ""): string {
  const known: Record<string, string> = {
    not_found: "No payment found yet. The SMS may still be arriving; try again in a minute.",
    already_claimed: "That payment has already been credited elsewhere. Do not accept it again.",
    amount_mismatch: "The amount paid is different from the amount due. Ask the customer to check.",
    on_hold: "That payment is on hold for review. Do not release goods.",
    void: "That payment was marked fake by the account owner. Do not release goods.",
  };
  return known[reason] ?? (message || "The payment could not be verified.");
}

/** Customer already paid without a code. The provider verifies and claims it, once. */
export async function claimMomoByTransactionId(
  sql: Sql,
  saleId: number,
  cashier: Employee,
  rawTransactionId: string,
  ctx: Ctx,
  opts: { credit?: boolean; amount?: unknown } = {},
): Promise<void> {
  await assertCanSell(sql, cashier);
  const transactionId = (rawTransactionId || "").replace(/\s+/g, "");
  if (!TRANSACTION_ID_RE.test(transactionId)) {
    throw new RuleError("The transaction ID should be digits only, copied from the MoMo message.");
  }

  // Step 1: reserve the transaction ID locally so a double tap or a second cashier is stopped.
  let reserved: { paymentId: number; amount: number; saleRef: string };
  try {
    reserved = await sql.begin(async (tx) => {
      const q = tx as unknown as Sql;
      const sale = await lockOpenSale(q, saleId, cashier, !!opts.credit);
      await expireStalePayments(q, saleId);
      const [used] = await q`select 1 as x from farm.payments where provider_transaction_id = ${transactionId}`;
      if (used) throw new RuleError("That transaction ID has already been used in Eastward Farms.");
      const [pending] = await q`select 1 as x from farm.payments where sale_id = ${saleId} and status = 'PENDING'`;
      if (pending) throw new RuleError("Another payment on this sale is still being checked.");
      const balance = await outstanding(q, sale);
      let amount = balance;
      if (opts.credit) {
        amount = toMoney(opts.amount);
        if (amount <= 0) throw new RuleError("Enter the amount the customer paid.");
        if (amount > balance) throw new RuleError(`That is more than the balance owed (GHS ${fmt(balance)}).`);
      }
      const [payment] = await q`
        insert into farm.payments (reference, sale_id, method, status, recorded_by, amount, provider_transaction_id)
        values (${newPaymentReference()}, ${saleId}, 'MOMO_CLAIM', 'PENDING', ${cashier.id}, ${fmt(amount)}, ${transactionId})
        returning id`;
      return { paymentId: payment.id, amount, saleRef: sale.reference };
    });
  } catch (e) {
    if (isUniqueViolation(e)) throw new RuleError("That transaction ID has already been used in Eastward Farms.");
    throw e;
  }

  // Step 2: ask the provider, outside any lock.
  let result: client.ClaimResult;
  try {
    result = await client.claimPayment({
      transactionId, amountCents: reserved.amount, claimReference: reserved.saleRef,
    });
  } catch (e) {
    // Unknown outcome: leave the row PENDING with the ID reserved so it can be reconciled
    // instead of risking a second claim being treated as a new payment.
    if (e instanceof ProviderError) {
      await audit(sql, cashier.id, "payment.momo_claim_unknown", {
        targetType: "Payment", targetId: reserved.paymentId, ctx,
      });
    }
    throw e;
  }

  if (!result.claimed) {
    await sql`update farm.payments set status = 'FAILED', provider_transaction_id = null,
              failure_reason = ${`${result.reason}: ${result.message}`.slice(0, 200)}
              where id = ${reserved.paymentId}`;
    await audit(sql, cashier.id, "payment.momo_claim_refused", {
      targetType: "Payment", targetId: reserved.paymentId, detail: { reason: result.reason ?? "" }, ctx,
    });
    throw new RuleError(claimRefusalMessage(result.reason, result.message));
  }

  const outcome = await sql.begin((tx) =>
    applyProviderCredit(tx as unknown as Sql, reserved.paymentId, result.payment ?? {}, cashier.id, ctx)
  );
  const [after] = await sql`select status from farm.payments where id = ${reserved.paymentId}`;
  if (outcome !== "applied" && after.status !== "SUCCESSFUL") {
    throw new RuleError("The payment was claimed but did not match this sale. A manager will review it.");
  }
}

// ---------------------------------------------------------------- cancel

export async function cancelSale(sql: Sql, saleId: number, cashier: Employee, ctx: Ctx): Promise<void> {
  await sql.begin(async (tx) => {
    const q = tx as unknown as Sql;
    await lockOpenSale(q, saleId, cashier);
    const [pending] = await q`select 1 as x from farm.payments where sale_id = ${saleId} and status = 'PENDING'`;
    if (pending) throw new RuleError("Cancel or finish the pending Mobile Money payment first.");
    await q`update farm.sales set status = 'CANCELLED' where id = ${saleId}`;
    await returnSaleStock(q, saleId, cashier.id);
    await audit(q, cashier.id, "sale.cancelled", { targetType: "Sale", targetId: saleId, ctx });
  });
}

// ---------------------------------------------------------------- credit sales

/** Any cashier on shift can take a part or full payment toward a credit balance. */
export async function recordCreditCash(sql: Sql, saleId: number, cashier: Employee, amount: unknown, ctx: Ctx): Promise<void> {
  await sql.begin(async (tx) => {
    const q = tx as unknown as Sql;
    await assertCanSell(q, cashier);
    const sale = await lockOpenSale(q, saleId, cashier, true);
    const [pending] = await q`select 1 as x from farm.payments where sale_id = ${saleId} and status = 'PENDING'`;
    if (pending) throw new RuleError("A payment on this sale is still being checked. Wait for it to finish.");
    const paid = toMoney(amount);
    if (paid <= 0) throw new RuleError("Enter the amount received.");
    const due = await outstanding(q, sale);
    if (paid > due) throw new RuleError(`That is more than the balance owed (GHS ${fmt(due)}).`);
    const [payment] = await q`
      insert into farm.payments (reference, sale_id, method, status, recorded_by, amount, amount_tendered, change_given, confirmed_at)
      values (${newPaymentReference()}, ${saleId}, 'CASH', 'SUCCESSFUL', ${cashier.id}, ${fmt(paid)}, ${fmt(paid)}, '0.00', now())
      returning id`;
    await finalizeIfPaid(q, sale);
    await audit(q, cashier.id, "payment.credit_cash_recorded", {
      targetType: "Payment", targetId: payment.id, detail: { sale: sale.reference, amount: fmt(paid), balance: fmt(due - paid) }, ctx,
    });
  });
}

/** Credit sales still owing, newest first. Optional search by customer name, phone or sale reference. */
/** Total a customer (by phone) still owes across all their credit sales, in cents. */
async function customerOutstanding(q: Sql, phone: string): Promise<number> {
  const [billed] = await q`select coalesce(sum(total_amount), 0)::text as t from farm.sales where customer_phone = ${phone} and status = 'CREDIT'`;
  const [paid] = await q`select coalesce(sum(p.amount), 0)::text as t from farm.payments p
    join farm.sales s on s.id = p.sale_id
    where s.customer_phone = ${phone} and s.status = 'CREDIT' and p.status = 'SUCCESSFUL'`;
  return (parseCents(billed.t) ?? 0) - (parseCents(paid.t) ?? 0);
}

export async function creditSales(q: Sql, user: { id: number; role: string }, search: string): Promise<Row[]> {
  const needle = `%${search.trim().replace(/[%_\\]/g, "")}%`;
  const scoped = user.role === "MANAGER";
  const { overdueDays } = await getCreditSettings(q);
  const rows = await q`
    select s.id, s.created_at from farm.sales s join farm.employees e on e.id = s.cashier_id
    where s.status = 'CREDIT' and (${!scoped} or e.reports_to = ${user.id})
      and (${search.trim() === ""} or s.customer_name ilike ${needle} or s.customer_phone ilike ${needle} or s.reference ilike ${needle})
    order by s.created_at desc, s.id desc limit 200`;
  return await Promise.all(rows.map(async (r) => {
    const sale = await saleJson(q, r.id);
    const ageDays = Math.floor((Date.now() - new Date(r.created_at as string).getTime()) / 86400000);
    return { ...sale, age_days: ageDays, overdue: ageDays >= overdueDays };
  }));
}

/** For the owner and managers: who still owes, grouped by customer, biggest first, overdue flagged. */
export async function creditSummary(q: Sql, user: { id: number; role: string }) {
  const scoped = user.role === "MANAGER";
  const { overdueDays } = await getCreditSettings(q);
  const rows = await q`
    select s.customer_name, s.customer_phone, sum(s.total_amount)::text as billed, min(s.created_at) as oldest, count(*)::int as sales,
           coalesce((select sum(p.amount) from farm.payments p join farm.sales s2 on s2.id = p.sale_id
                     where s2.customer_phone = s.customer_phone and s2.status = 'CREDIT' and p.status = 'SUCCESSFUL'), 0)::text as paid
    from farm.sales s join farm.employees e on e.id = s.cashier_id
    where s.status = 'CREDIT' and (${!scoped} or e.reports_to = ${user.id})
    group by s.customer_phone, s.customer_name
    order by sum(s.total_amount) desc`;
  let totalOwed = 0;
  const customers: {
    name: string; phone: string; outstanding: string; sales: number; oldest_days: number; overdue: boolean;
  }[] = [];
  for (const r of rows) {
    const owed = (parseCents(r.billed) ?? 0) - (parseCents(r.paid) ?? 0);
    if (owed <= 0) continue;
    totalOwed += owed;
    const ageDays = Math.floor((Date.now() - new Date(r.oldest as string).getTime()) / 86400000);
    customers.push({
      name: r.customer_name as string, phone: r.customer_phone as string, outstanding: fmt(owed),
      sales: Number(r.sales), oldest_days: ageDays, overdue: ageDays >= overdueDays,
    });
  }
  return { total_outstanding: fmt(totalOwed), overdue_days: overdueDays, overdue_count: customers.filter((c) => c.overdue).length, customers };
}

export async function creditSale(q: Sql, user: { id: number; role: string }, id: number): Promise<Row> {
  const [row] = await q`select s.id, e.reports_to from farm.sales s join farm.employees e on e.id = s.cashier_id
    where s.id = ${id} and s.is_credit`;
  if (!row || (user.role === "MANAGER" && row.reports_to !== user.id)) throw new NotFound();
  await expireStalePayments(q, id);
  return await saleJson(q, id);
}
