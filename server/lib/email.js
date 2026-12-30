// Sends plain-text email. Gmail SMTP is the default sender (about 500 messages a day on a normal
// Google account), set with GMAIL_USER and GMAIL_APP_PASSWORD. If those are not set, it falls back to
// Brevo's HTTP API using the key the CEO saved in Email setup, so older setups keep working.
import nodemailer from "nodemailer";
import { cfg } from "./config.js";
import { ProviderError } from "./errors.js";
import { getEmailSettings } from "./settings.js";

// Tests set this to capture messages instead of sending them.
let sink;
export function setEmailSink(fn) {
  sink = fn ?? undefined;
}

function gmailTransport(user, pass) {
  return nodemailer.createTransport({
    host: "smtp.gmail.com",
    port: 465,
    secure: true,
    auth: { user, pass: String(pass).replace(/\s+/g, "") },
  });
}

const BREVO_URL = "https://api.brevo.com/v3/smtp/email";

export async function sendEmail(q, to, subject, text) {
  if (sink) {
    await sink({ to, subject, text });
    return;
  }
  const c = cfg();
  const s = await getEmailSettings(q);

  // Gmail saved in the app (Developer -> Email setup) wins; otherwise the server environment is used.
  const gmailUser = s.gmailUser || c.gmailUser;
  const gmailPass = s.gmailAppPassword || c.gmailAppPassword;
  if (gmailUser && gmailPass) {
    try {
      await gmailTransport(gmailUser, gmailPass).sendMail({
        from: `"${c.emailSenderName}" <${gmailUser}>`,
        to,
        subject,
        text,
      });
    } catch (e) {
      // Surface Google's own words so the real reason is visible (bad password, 2-step/app-password
      // needed, or the sign-in blocked from this server's IP), instead of a vague message.
      const raw = String((e && (e.response || e.message)) || "").replace(/\s+/g, " ").trim().slice(0, 220);
      const code = e && e.responseCode;
      if (/Invalid login|Username and Password not accepted|Application-specific|BadCredentials|53[0-9]/i.test(raw) || code === 535 || code === 534) {
        throw new ProviderError(`Gmail refused the sign-in. Google said: ${raw}`);
      }
      throw new ProviderError(`Could not reach Gmail to send the email. ${raw}`.trim());
    }
    return;
  }

  // Brevo fallback.
  if (!s.apiKey || !s.sender) {
    throw new ProviderError("Email is not set up yet. Add a Gmail app password (GMAIL_USER, GMAIL_APP_PASSWORD) or a Brevo key under Email setup.");
  }
  let res;
  try {
    res = await fetch(BREVO_URL, {
      method: "POST",
      headers: { "api-key": s.apiKey, "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({
        sender: { email: s.sender, name: c.emailSenderName },
        to: [{ email: to }],
        subject,
        textContent: text,
      }),
      signal: AbortSignal.timeout(c.payclaimTimeoutSeconds * 1000),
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
