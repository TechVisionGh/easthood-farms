// Sends plain-text email through Brevo's HTTP API. The key is read from the CEO's saved settings.
import { cfg } from "./config.ts";
import { ProviderError } from "./errors.ts";
import { getEmailSettings } from "./settings.ts";
import type { Sql } from "./db.ts";

type Fetcher = typeof fetch;
let fetcher: Fetcher = (...args) => fetch(...args);
/** Tests swap this to capture emails instead of sending them. */
export function setEmailFetcher(f: Fetcher | undefined): void {
  fetcher = f ?? ((...args) => fetch(...args));
}

const BREVO_URL = "https://api.brevo.com/v3/smtp/email";

export async function sendEmail(q: Sql, to: string, subject: string, text: string): Promise<void> {
  const s = await getEmailSettings(q);
  if (!s.apiKey || !s.sender) {
    throw new ProviderError("Email is not set up yet. Open Email setup and add the Brevo key and sender address.");
  }
  let res: Response;
  try {
    res = await fetcher(BREVO_URL, {
      method: "POST",
      headers: { "api-key": s.apiKey, "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({
        sender: { email: s.sender, name: "Eastward Farms" },
        to: [{ email: to }],
        subject,
        textContent: text,
      }),
      signal: AbortSignal.timeout(cfg().payclaimTimeoutSeconds * 1000),
    });
  } catch {
    throw new ProviderError("Could not reach the email service. Try again shortly.");
  }
  if (res.status === 401 || res.status === 403) {
    await res.body?.cancel();
    throw new ProviderError("Brevo rejected the key or the sender address. Check both in Email setup.");
  }
  if (!res.ok) {
    await res.body?.cancel();
    throw new ProviderError(`The email service refused the message (code ${res.status}).`);
  }
  await res.body?.cancel();
}
