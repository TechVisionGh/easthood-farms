// Hashing, signatures, password storage and field encryption using the Web Crypto API (built into Node 18+).
// Ported from the Deno version unchanged; the token/hash/encryption formats are identical, so values stay
// compatible if ever moved between the two backends.
import { cfg } from "./config.js";

const enc = new TextEncoder();
const dec = new TextDecoder();

const b64 = (bytes) => Buffer.from(bytes).toString("base64");
const unb64 = (text) => new Uint8Array(Buffer.from(text, "base64"));
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");

export async function sha256Hex(text) {
  return hex(await crypto.subtle.digest("SHA-256", enc.encode(text)));
}

/** Compares two strings in time that does not depend on where they first differ. */
export function timingSafeEqual(a, b) {
  const x = enc.encode(a);
  const y = enc.encode(b);
  let diff = x.length ^ y.length;
  const len = Math.max(x.length, y.length);
  for (let i = 0; i < len; i++) diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return diff === 0;
}

export function randomToken(bytes = 32) {
  const raw = crypto.getRandomValues(new Uint8Array(bytes));
  return b64(raw).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

export function randomHex(bytes) {
  return hex(crypto.getRandomValues(new Uint8Array(bytes)).buffer);
}

export async function hmacSha256Hex(secret, data) {
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return hex(await crypto.subtle.sign("HMAC", key, data));
}

const PBKDF2_ITERATIONS = 600_000;

async function pbkdf2(password, salt, iterations) {
  const key = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations }, key, 256);
  return new Uint8Array(bits);
}

export async function hashPassword(password) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const hash = await pbkdf2(password, salt, PBKDF2_ITERATIONS);
  return `pbkdf2_sha256$${PBKDF2_ITERATIONS}$${b64(salt)}$${b64(hash)}`;
}

export async function verifyPassword(password, stored) {
  const [scheme, iterations, salt, hash] = String(stored).split("$");
  if (scheme !== "pbkdf2_sha256" || !iterations || !salt || !hash) return false;
  const n = Number.parseInt(iterations, 10);
  if (!Number.isFinite(n) || n < 100_000 || n > 5_000_000) return false;
  const derived = await pbkdf2(password, unb64(salt), n);
  return timingSafeEqual(b64(derived), hash);
}

// A throwaway hash so a login for an unknown username costs the same time as a real one.
let dummy;
export function dummyHash() {
  dummy ??= hashPassword(randomToken(12));
  return dummy;
}

async function fieldKey() {
  const raw = cfg().kycEncryptionKey;
  if (!raw) throw new Error("KYC_ENCRYPTION_KEY is not set; refusing to handle ID numbers.");
  const bytes = unb64(raw);
  if (bytes.length !== 32) throw new Error("KYC_ENCRYPTION_KEY must be 32 random bytes, base64 encoded.");
  return crypto.subtle.importKey("raw", bytes, "AES-GCM", false, ["encrypt", "decrypt"]);
}

export async function encryptText(value) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await fieldKey(), enc.encode(value)));
  const out = new Uint8Array(iv.length + ct.length);
  out.set(iv);
  out.set(ct, iv.length);
  return `v1.${b64(out)}`;
}

export async function decryptText(token) {
  if (!String(token).startsWith("v1.")) throw new Error("Unknown encryption format.");
  const all = unb64(token.slice(3));
  try {
    const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: all.slice(0, 12) }, await fieldKey(), all.slice(12));
    return dec.decode(plain);
  } catch {
    throw new Error("Stored value could not be decrypted with the current key.");
  }
}
