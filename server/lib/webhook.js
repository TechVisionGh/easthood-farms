// Receiver logic for signed Pay and Claim webhooks.
//   * signature = "sha256=" + hex HMAC-SHA256(secret, timestamp + "." + raw body)
//   * reject if the signature differs or the timestamp is more than 5 minutes old
//   * the top-level `id` identifies the delivery; `data.id` identifies the payment
//   * credit only on `payment.credited`, never on `payment.received` or `payment.held`
// Ported to MySQL. processWebhook takes the raw body bytes and the request headers and returns a status
// number; index.js turns that into the HTTP response.
import { NO_CTX } from "./audit.js";
import { cfg } from "./config.js";
import { hmacSha256Hex, timingSafeEqual } from "./crypto.js";
import { db } from "../db/sql.js";
import { getPayclaimSettings } from "./settings.js";
import { applyProviderCredit, recordUnmatched } from "./sales.js";

const enc = new TextEncoder();

export async function signatureIsValid(rawBody, timestamp, signature, secret, nowSeconds = Date.now() / 1000) {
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

export async function processEvent(q, event) {
  const name = String(event.event ?? "");
  const data = event.data ?? {};
  const code = String(data.reference?.code ?? "");

  if (name === "ping") return "ping";

  if (name === "payment.credited") {
    const [payment] = code ? await q`select id from farm.payments where provider_reference_code = ${code}` : [];
    if (!payment) {
      await recordUnmatched(q, data, "REFERENCE_MISMATCH", code);
      return "credited_unknown_code";
    }
    return await applyProviderCredit(q, payment.id, data, null, NO_CTX);
  }
  if (name === "payment.received") {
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

/** raw: a Buffer/Uint8Array of the exact request body. headers: Node's lower-cased header object. */
export async function processWebhook(method, raw, headers) {
  if (method !== "POST") return 405;
  const secret = (await getPayclaimSettings()).webhookSecret;
  if (!secret) {
    console.error("Pay and Claim webhook secret is not set; refusing webhook.");
    return 503;
  }
  const bytes = raw instanceof Uint8Array ? raw : new Uint8Array(raw);
  const ok = await signatureIsValid(bytes, headers["x-payclaim-timestamp"] ?? "", headers["x-payclaim-signature"] ?? "", secret);
  if (!ok) return 401;

  let event;
  try {
    event = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    return 400;
  }
  if (!event || typeof event !== "object" || Array.isArray(event)) return 400;

  const deliveryId = String(event.id ?? headers["x-payclaim-delivery"] ?? "");
  if (!deliveryId) return 400;

  await db().begin(async (q) => {
    // insert ignore + the unique delivery_id makes a provider retry idempotent: only the inserter
    // processes the event; a concurrent duplicate waits on the key, then sees nothing to do.
    const res = await q.exec`insert ignore into farm.webhook_deliveries (delivery_id, event, provider_payment_id, payload)
      values (${deliveryId}, ${String(event.event ?? "").slice(0, 60)}, ${String(event.data?.id ?? "")}, ${q.json(event)})`;
    if (!res.affectedRows) return;
    const outcome = await processEvent(q, event);
    await q`update farm.webhook_deliveries set outcome = ${outcome} where delivery_id = ${deliveryId}`;
  });
  return 200;
}
