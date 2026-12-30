// Thin client for the Pay and Claim API, limited to the endpoints in its documentation:
//   POST /references          create a one-time reference code
//   GET  /references/{code}   check a code (fallback when a webhook was missed)
//   POST /references/{code}/cancel
//   POST /claim               claim a payment by MoMo transaction ID
//   GET  /payments/{txn_id}   look up a payment without claiming it
// The API key is read from the environment and is only ever sent from the server.
import { cfg } from "./config.ts";
import { ProviderError } from "./errors.ts";
import { fmt } from "./money.ts";
import { getPayclaimSettings } from "./settings.ts";
import type { Row } from "./db.ts";

export interface ClaimResult {
  claimed: boolean;
  payment?: Row;
  reason?: string;
  message?: string;
}

type Fetcher = typeof fetch;
let fetcher: Fetcher = (...args) => fetch(...args);
/** Tests swap this to simulate the provider. */
export function setFetcher(f: Fetcher | undefined): void {
  fetcher = f ?? ((...args) => fetch(...args));
}

async function request(method: string, path: string, body?: unknown): Promise<Response> {
  const { payclaimTimeoutSeconds } = cfg();
  const { apiKey, baseUrl } = await getPayclaimSettings();
  if (!apiKey) throw new ProviderError("The Pay and Claim API key is not set. The CEO can add it under Payments setup.");
  try {
    return await fetcher(`${baseUrl}${path}`, {
      method,
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(payclaimTimeoutSeconds * 1000),
    });
  } catch {
    throw new ProviderError("Could not reach the payment provider. Try again shortly.");
  }
}

async function errorMessage(res: Response): Promise<string> {
  const text = await res.text().catch(() => "");
  try {
    const parsed = JSON.parse(text);
    return parsed?.error?.message || text.slice(0, 200);
  } catch {
    return text.slice(0, 200);
  }
}

const amountNumber = (cents: number): number => Number(fmt(cents));

export async function createReference(args: {
  customerId: string;
  amountCents: number;
  expiresInMinutes: number;
  metadata: Record<string, unknown>;
}): Promise<Row> {
  const res = await request("POST", "/references", {
    customer_id: args.customerId.slice(0, 100),
    amount: amountNumber(args.amountCents),
    expires_in_minutes: args.expiresInMinutes,
    metadata: args.metadata,
  });
  if (res.status !== 201) {
    throw new ProviderError(`Provider refused the reference (${res.status}): ${await errorMessage(res)}`);
  }
  const data = await res.json().catch(() => ({}));
  if (!data?.code) throw new ProviderError("Provider response did not include a reference code.");
  return data;
}

export async function getReference(code: string): Promise<Row> {
  const res = await request("GET", `/references/${encodeURIComponent(code)}`);
  if (res.status !== 200) {
    throw new ProviderError(`Could not read reference (${res.status}): ${await errorMessage(res)}`);
  }
  return await res.json();
}

/** True if cancelled; false if the provider says it can no longer be cancelled (409). */
export async function cancelReference(code: string): Promise<boolean> {
  const res = await request("POST", `/references/${encodeURIComponent(code)}/cancel`);
  if (res.status === 409) return false;
  if (res.status !== 200 && res.status !== 204) {
    throw new ProviderError(`Could not cancel reference (${res.status}): ${await errorMessage(res)}`);
  }
  return true;
}

/** Claim a MoMo payment by transaction ID. Succeeds at most once per payment, provider side. */
export async function claimPayment(args: {
  transactionId: string;
  amountCents: number;
  claimReference: string;
  network?: string;
}): Promise<ClaimResult> {
  const body: Record<string, unknown> = {
    transaction_id: args.transactionId,
    amount: amountNumber(args.amountCents),
    claim_reference: args.claimReference.slice(0, 100),
  };
  if (args.network) body.network = args.network;
  const res = await request("POST", "/claim", body);
  if (res.status === 429) throw new ProviderError("Too many failed claims. Wait 10 minutes before trying again.");
  if (res.status >= 500) throw new ProviderError("The payment provider had an error. Try again shortly.");
  if (res.status === 401) throw new ProviderError("Provider rejected the API key. Contact the CEO.");
  const text = await res.text();
  let data: Row;
  try {
    data = JSON.parse(text);
  } catch {
    throw new ProviderError("Provider returned an unreadable response.");
  }
  if (res.status === 200 && data.claimed === true) return { claimed: true, payment: data.payment ?? {} };
  if (res.status === 400) {
    return { claimed: false, reason: "invalid", message: data?.error?.message || text.slice(0, 200) };
  }
  return { claimed: false, reason: String(data.reason ?? "unknown"), message: String(data.message ?? "") };
}

export async function lookupPayment(transactionId: string): Promise<Row | null> {
  const res = await request("GET", `/payments/${encodeURIComponent(transactionId)}`);
  if (res.status === 404) return null;
  if (res.status !== 200) {
    throw new ProviderError(`Lookup failed (${res.status}): ${await errorMessage(res)}`);
  }
  return await res.json();
}

/** Used by the CEO "Test connection" button. Looks up a payment that cannot exist: a 404 proves the key works. */
export async function checkConnection(): Promise<{ ok: boolean; message: string }> {
  let res: Response;
  try {
    res = await request("GET", "/payments/000000000000");
  } catch (e) {
    return { ok: false, message: e instanceof Error ? e.message : "Could not reach Pay and Claim." };
  }
  await res.body?.cancel();
  if (res.status === 401 || res.status === 403) {
    return { ok: false, message: "Pay and Claim rejected this API key. Check that you copied the whole key." };
  }
  if (res.status === 200 || res.status === 404) return { ok: true, message: "Connected. Pay and Claim accepted the API key." };
  return { ok: false, message: `Pay and Claim answered with code ${res.status}. Try again, or check the provider address.` };
}
