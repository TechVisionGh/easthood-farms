// Receiver logic for signed Pay and Claim webhooks.
//
// Rules taken from the provider documentation:
//   * signature = "sha256=" + hex HMAC-SHA256(secret, timestamp + "." + raw body)
//   * reject if the signature differs or the timestamp is more than 5 minutes old
//   * reply 2xx within 8 seconds, otherwise the provider retries (1, 5, 15, 60, 180, 720 min)
//   * the top-level `id` identifies the delivery; `data.id` identifies the payment
//   * credit only on `payment.credited`, never on `payment.received` or `payment.held`
import { NO_CTX } from "./audit.ts";
import { cfg } from "./config.ts";
import { hmacSha256Hex, timingSafeEqual } from "./crypto.ts";
import { db, type Row, type Sql } from "./db.ts";
import { getPayclaimSettings } from "./settings.ts";
import { applyProviderCredit, recordUnmatched } from "./sales.ts";

const enc = new TextEncoder();

export async function signatureIsValid(
  rawBody: Uint8Array,
  timestamp: string,
  signature: string,
  secret: string,
  nowSeconds = Date.now() / 1000,
): Promise<boolean> {
  if (!secret || !timestamp || !signature) return false;
  if (!/^\d+$/.test(timestamp)) return false;
  if (Math.abs(nowSeconds - Number(timestamp)) > cfg().payclaimWebhookMaxAgeSeconds) return false;
  const prefix = enc.encode(`${timestamp}.`);
  const signed = new Uint8Array(prefix.length + rawBody.length);
  signed.set(prefix);
  signed.set(rawBody, prefix.length);
  const expected = `sha256=${await hmacSha256Hex(secret, signed)}`;
  return timingSafeEqual(expected, signature);
}

export async function processEvent(q: Sql, event: Row): Promise<string> {
  const name = String(event.event ?? "");
  const data: Row = event.data ?? {};
  const code = String(data.reference?.code ?? "");

  if (name === "ping") return "ping";

  if (name === "payment.credited") {
    const [payment] = code
      ? await q`select id from farm.payments where provider_reference_code = ${code}`
      : [];
    if (!payment) {
      await recordUnmatched(q, data, "REFERENCE_MISMATCH", code);
      return "credited_unknown_code";
    }
    return await applyProviderCredit(q, payment.id, data, null, NO_CTX);
  }

  if (name === "payment.received") {
    // A payment with no code reached every website on the account. It is only ever
    // credited by a successful POST /claim from the cashier's manual flow.
    await recordUnmatched(q, data, "RECEIVED_NO_CODE");
    return "recorded_unclaimed";
  }
  if (name === "payment.reference_mismatch") {
    await recordUnmatched(q, data, "REFERENCE_MISMATCH", code);
    return "recorded_mismatch";
  }
  if (name === "payment.held") {
    await recordUnmatched(q, data, "HELD", code);
    return "recorded_held";
  }
  return "ignored_unknown_event";
}

const status = (code: number) => new Response(null, { status: code });

export async function webhookHandler(req: Request): Promise<Response> {
  if (req.method !== "POST") return new Response(null, { status: 405, headers: { Allow: "POST" } });
  const secret = (await getPayclaimSettings()).webhookSecret;
  if (!secret) {
    console.error("Pay and Claim webhook secret is not set; refusing webhook.");
    return status(503);
  }

  const raw = new Uint8Array(await req.arrayBuffer()); // verify over the raw bytes before parsing
  const ok = await signatureIsValid(
    raw,
    req.headers.get("X-PayClaim-Timestamp") ?? "",
    req.headers.get("X-PayClaim-Signature") ?? "",
    secret,
  );
  if (!ok) return status(401);

  let event: Row;
  try {
    event = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(raw));
  } catch {
    return status(400);
  }
  if (!event || typeof event !== "object" || Array.isArray(event)) return status(400);

  const deliveryId = String(event.id ?? req.headers.get("X-PayClaim-Delivery") ?? "");
  if (!deliveryId) return status(400);

  try {
    await db().begin(async (tx) => {
      const q = tx as unknown as Sql;
      // If another copy of this delivery is mid-flight, this waits for it. When it has committed,
      // nothing is inserted and we acknowledge without processing again.
      const [row] = await q`
        insert into farm.webhook_deliveries (delivery_id, event, provider_payment_id, payload)
        values (${deliveryId}, ${String(event.event ?? "").slice(0, 60)},
                ${String(event.data?.id ?? "")}, ${q.json(event as never)})
        on conflict (delivery_id) do nothing returning id`;
      if (!row) return;
      const outcome = await processEvent(q, event);
      await q`update farm.webhook_deliveries set outcome = ${outcome.slice(0, 60)} where id = ${row.id}`;
    });
  } catch (e) {
    // Everything rolls back, including the delivery row, so the provider's retry reprocesses it.
    console.error(`Webhook processing failed for delivery ${deliveryId}:`, e);
    return status(500);
  }
  return status(200);
}
