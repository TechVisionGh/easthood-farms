// Settings the CEO edits in the app. A value saved in the app wins; otherwise the environment variable
// is used, so an existing setup keeps working. Secret values are stored encrypted. `key` is a reserved
// word in MySQL, so it is quoted everywhere.
import { audit } from "./audit.js";
import { cfg } from "./config.js";
import { decryptText, encryptText } from "./crypto.js";
import { db } from "../db/sql.js";
import { BadRequest } from "./errors.js";
import { fmt, parseCents } from "./money.js";

export const SETTING_KEYS = {
  apiKey: "payclaim_api_key",
  webhookSecret: "payclaim_webhook_secret",
  receivingNumber: "payclaim_receiving_number",
  baseUrl: "payclaim_base_url",
  brevoApiKey: "brevo_api_key",
  emailSender: "email_sender",
  ceoEmail: "ceo_email",
  gmailUser: "gmail_user",
  gmailAppPassword: "gmail_app_password",
  creditLimit: "credit_limit",
  creditOverdueDays: "credit_overdue_days",
  eggCratePrice: "egg_crate_price",
  birdPrice: "bird_price",
};

const SECRET_KEYS = [SETTING_KEYS.apiKey, SETTING_KEYS.webhookSecret, SETTING_KEYS.brevoApiKey, SETTING_KEYS.gmailAppPassword];

async function stored(q) {
  const rows = await q`select \`key\`, value, is_secret, updated_at from farm.app_settings`;
  return new Map(rows.map((r) => [r.key, r]));
}

/** A saved secret that cannot be decrypted (the encryption key changed) counts as not set. */
async function read(row) {
  if (!row) return "";
  if (!row.is_secret) return row.value;
  try {
    return await decryptText(row.value);
  } catch {
    return "";
  }
}

export async function getReceivingNumber(q = db()) {
  const [row] = await q`select value from farm.app_settings where \`key\` = ${SETTING_KEYS.receivingNumber}`;
  return row?.value || cfg().payclaimReceivingNumber;
}

export async function getPayclaimSettings(q = db()) {
  const c = cfg();
  const rows = await stored(q);
  return {
    apiKey: (await read(rows.get(SETTING_KEYS.apiKey))) || c.payclaimApiKey,
    webhookSecret: (await read(rows.get(SETTING_KEYS.webhookSecret))) || c.payclaimWebhookSecret,
    receivingNumber: (await read(rows.get(SETTING_KEYS.receivingNumber))) || c.payclaimReceivingNumber,
    baseUrl: ((await read(rows.get(SETTING_KEYS.baseUrl))) || c.payclaimBaseUrl).replace(/\/+$/, ""),
  };
}

/** What the CEO screen shows. Secrets are never returned, only whether they are set and where from. */
export async function payclaimStatus(q) {
  const c = cfg();
  const rows = await stored(q);
  const current = await getPayclaimSettings(q);
  const source = (key, envValue, value) =>
    rows.has(key) ? (value && value !== envValue ? "app" : envValue && value === envValue ? "server" : "unreadable") : envValue ? "server" : "none";
  const hint = current.apiKey ? `ends in ${current.apiKey.slice(-4)}` : "";
  const base = cfg().appBaseUrl;
  return {
    api_key: { set: !!current.apiKey, source: source(SETTING_KEYS.apiKey, c.payclaimApiKey, current.apiKey), hint },
    webhook_secret: { set: !!current.webhookSecret, source: source(SETTING_KEYS.webhookSecret, c.payclaimWebhookSecret, current.webhookSecret) },
    receiving_number: current.receivingNumber,
    base_url: current.baseUrl,
    webhook_url: base ? `${base}/api/v1/webhooks/payclaim` : "",
    updated_at: rows.get(SETTING_KEYS.apiKey)?.updated_at ?? rows.get(SETTING_KEYS.webhookSecret)?.updated_at ?? null,
  };
}

const cleaned = (v) => (typeof v === "string" ? v.trim() : "");

async function upsert(t, key, value, isSecret, actorId) {
  await t`insert into farm.app_settings (\`key\`, value, is_secret, updated_by, updated_at)
          values (${key}, ${value}, ${isSecret}, ${actorId}, now())
          on duplicate key update value = values(value), is_secret = values(is_secret),
            updated_by = values(updated_by), updated_at = now()`;
}

export async function savePayclaimSettings(q, actorId, input, ctx) {
  const changes = [];
  const apiKey = cleaned(input.api_key);
  if (apiKey) {
    if (/\s/.test(apiKey) || apiKey.length < 12) throw new BadRequest("That API key looks wrong. Paste it again without spaces.");
    changes.push([SETTING_KEYS.apiKey, apiKey, true]);
  }
  const secret = cleaned(input.webhook_secret);
  if (secret) {
    if (/\s/.test(secret) || secret.length < 12) throw new BadRequest("That webhook secret looks wrong. Paste it again without spaces.");
    changes.push([SETTING_KEYS.webhookSecret, secret, true]);
  }
  const number = cleaned(input.receiving_number).replace(/[\s-]/g, "");
  if (number) {
    if (!/^\+?\d{9,15}$/.test(number)) throw new BadRequest("Enter the MoMo number using digits only, for example 0240000000.");
    changes.push([SETTING_KEYS.receivingNumber, number, false]);
  }
  const base = cleaned(input.base_url);
  if (base) {
    if (!/^https:\/\/[^\s]+$/.test(base)) throw new BadRequest("The provider address must start with https://");
    changes.push([SETTING_KEYS.baseUrl, base, false]);
  }
  if (changes.length === 0) throw new BadRequest("Nothing to save. Fill in at least one box.");

  const prepared = [];
  for (const [key, value, secretValue] of changes) prepared.push([key, secretValue ? await encryptText(value) : value, secretValue]);
  await q.begin(async (tx) => {
    for (const [key, value, isSecret] of prepared) await upsert(tx, key, value, isSecret, actorId);
    await audit(tx, actorId, "settings.payclaim_updated", { targetType: "AppSettings", detail: { fields: changes.map((c) => c[0]) }, ctx });
  });
  return changes.map((c) => c[0]);
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export async function getEmailSettings(q = db()) {
  const rows = await stored(q);
  return {
    apiKey: await read(rows.get(SETTING_KEYS.brevoApiKey)),
    sender: await read(rows.get(SETTING_KEYS.emailSender)),
    ceoEmail: await read(rows.get(SETTING_KEYS.ceoEmail)),
    gmailUser: await read(rows.get(SETTING_KEYS.gmailUser)),
    gmailAppPassword: await read(rows.get(SETTING_KEYS.gmailAppPassword)),
  };
}

export async function emailStatus(q) {
  const c = cfg();
  const rows = await stored(q);
  const keyRow = rows.get(SETTING_KEYS.brevoApiKey);
  const current = await getEmailSettings(q);
  // Gmail saved in the app wins; otherwise the server's environment values are used.
  const gmailUser = current.gmailUser || c.gmailUser;
  const gmailSet = !!gmailUser && (!!current.gmailAppPassword || !!c.gmailAppPassword);
  return {
    gmail_user: gmailUser,
    gmail_ready: gmailSet,
    gmail_source: current.gmailUser || current.gmailAppPassword ? "app" : (c.gmailUser && c.gmailAppPassword ? "server" : "none"),
    api_key: { set: !!current.apiKey, unreadable: !!keyRow && !current.apiKey, hint: current.apiKey ? `ends in ${current.apiKey.slice(-4)}` : "" },
    sender: current.sender,
    ceo_email: current.ceoEmail,
    ready: gmailSet || (!!current.apiKey && !!current.sender),
  };
}

export async function saveEmailSettings(q, actorId, input, ctx) {
  const changes = [];
  const key = cleaned(input.api_key);
  if (key) {
    if (/\s/.test(key) || key.length < 12) throw new BadRequest("That Brevo key looks wrong. Paste it again without spaces.");
    changes.push([SETTING_KEYS.brevoApiKey, key, true]);
  }
  const sender = cleaned(input.sender).toLowerCase();
  if (sender) {
    if (!EMAIL_RE.test(sender)) throw new BadRequest("Enter the sender email address, for example hello@yourdomain.com.");
    changes.push([SETTING_KEYS.emailSender, sender, false]);
  }
  const ceo = cleaned(input.ceo_email).toLowerCase();
  if (ceo) {
    if (!EMAIL_RE.test(ceo)) throw new BadRequest("Enter your email address, for example name@gmail.com.");
    changes.push([SETTING_KEYS.ceoEmail, ceo, false]);
  }
  const gmailUser = cleaned(input.gmail_user).toLowerCase();
  if (gmailUser) {
    if (!EMAIL_RE.test(gmailUser)) throw new BadRequest("Enter the Gmail address that sends, for example name@gmail.com.");
    changes.push([SETTING_KEYS.gmailUser, gmailUser, false]);
  }
  const gmailPass = cleaned(input.gmail_app_password).replace(/\s+/g, "");
  if (gmailPass) {
    if (gmailPass.length < 16) throw new BadRequest("The Google app password is 16 letters. Paste it again.");
    changes.push([SETTING_KEYS.gmailAppPassword, gmailPass, true]);
  }
  if (changes.length === 0) throw new BadRequest("Nothing to save. Fill in at least one box.");
  const prepared = [];
  for (const [k, v, isSecret] of changes) prepared.push([k, isSecret ? await encryptText(v) : v, isSecret]);
  await q.begin(async (tx) => {
    for (const [k, v, isSecret] of prepared) await upsert(tx, k, v, isSecret, actorId);
    await audit(tx, actorId, "settings.email_updated", { targetType: "AppSettings", detail: { fields: changes.map((c) => c[0]) }, ctx });
  });
  return changes.map((c) => c[0]);
}

// ---- credit controls: a per-customer limit (GHS, 0 = no limit) and when a debt counts as overdue.
export async function getCreditSettings(q = db()) {
  const rows = await stored(q);
  const limit = Number(rows.get(SETTING_KEYS.creditLimit)?.value);
  const days = Number(rows.get(SETTING_KEYS.creditOverdueDays)?.value);
  return {
    limit: Number.isFinite(limit) && limit > 0 ? Math.round(limit) : 0,
    overdueDays: Number.isFinite(days) && days >= 1 ? Math.round(days) : 30,
  };
}

export async function creditStatus(q) {
  const s = await getCreditSettings(q);
  return { credit_limit: s.limit, credit_overdue_days: s.overdueDays };
}

export async function saveCreditSettings(q, actorId, input, ctx) {
  const changes = [];
  const rawLimit = cleaned(String(input.credit_limit ?? ""));
  if (rawLimit !== "") {
    const lim = Math.round(Number(rawLimit));
    if (!Number.isFinite(lim) || lim < 0) throw new BadRequest("Enter the credit limit as a number in GHS, or 0 for no limit.");
    changes.push([SETTING_KEYS.creditLimit, String(lim), false]);
  }
  const rawDays = cleaned(String(input.credit_overdue_days ?? ""));
  if (rawDays !== "") {
    const d = Math.round(Number(rawDays));
    if (!Number.isFinite(d) || d < 1 || d > 365) throw new BadRequest("Overdue after must be between 1 and 365 days.");
    changes.push([SETTING_KEYS.creditOverdueDays, String(d), false]);
  }
  if (changes.length === 0) throw new BadRequest("Nothing to save. Fill in at least one box.");
  await q.begin(async (tx) => {
    for (const [k, v, isSecret] of changes) await upsert(tx, k, v, isSecret, actorId);
    await audit(tx, actorId, "settings.credit_updated", { targetType: "AppSettings", detail: { fields: changes.map((c) => c[0]) }, ctx });
  });
  return changes.map((c) => c[0]);
}

// ---- flock prices: what an egg crate and a bird are valued at, for per-flock profit (in cents).
export async function getFlockPrices(q = db()) {
  const rows = await stored(q);
  const egg = parseCents(rows.get(SETTING_KEYS.eggCratePrice)?.value) ?? 0;
  const bird = parseCents(rows.get(SETTING_KEYS.birdPrice)?.value) ?? 0;
  return { eggPrice: egg, birdPrice: bird };
}

export async function flockPricesStatus(q) {
  const p = await getFlockPrices(q);
  return { egg_crate_price: fmt(p.eggPrice), bird_price: fmt(p.birdPrice) };
}

export async function saveFlockPrices(q, actorId, input, ctx) {
  const changes = [];
  const egg = cleaned(String(input.egg_crate_price ?? ""));
  if (egg !== "") {
    const n = Number(egg);
    if (!Number.isFinite(n) || n < 0) throw new BadRequest("Enter the egg crate price as a number in GHS, for example 45.50.");
    changes.push([SETTING_KEYS.eggCratePrice, fmt(Math.round(n * 100)), false]);
  }
  const bird = cleaned(String(input.bird_price ?? ""));
  if (bird !== "") {
    const n = Number(bird);
    if (!Number.isFinite(n) || n < 0) throw new BadRequest("Enter the bird price as a number in GHS, for example 90.");
    changes.push([SETTING_KEYS.birdPrice, fmt(Math.round(n * 100)), false]);
  }
  if (changes.length === 0) throw new BadRequest("Nothing to save. Fill in at least one box.");
  await q.begin(async (tx) => {
    for (const [k, v, isSecret] of changes) await upsert(tx, k, v, isSecret, actorId);
    await audit(tx, actorId, "settings.flock_prices_updated", { targetType: "AppSettings", detail: { fields: changes.map((c) => c[0]) }, ctx });
  });
  return changes.map((c) => c[0]);
}

export { SECRET_KEYS };
