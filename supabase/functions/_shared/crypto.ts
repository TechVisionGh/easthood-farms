// Hashing, signatures, password storage and field encryption using the built-in Web Crypto API.
import { cfg } from "./config.ts";

const enc = new TextEncoder();
const dec = new TextDecoder();

const b64 = (bytes: Uint8Array): string => {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
};
const unb64 = (text: string): Uint8Array => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
const hex = (buf: ArrayBuffer): string =>
  [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");

export async function sha256Hex(text: string): Promise<string> {
  return hex(await crypto.subtle.digest("SHA-256", enc.encode(text)));
}

/** Compares two strings in time that does not depend on where they first differ. */
export function timingSafeEqual(a: string, b: string): boolean {
  const x = enc.encode(a);
  const y = enc.encode(b);
  let diff = x.length ^ y.length;
  const len = Math.max(x.length, y.length);
  for (let i = 0; i < len; i++) diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return diff === 0;
}

export function randomToken(bytes = 32): string {
  const raw = crypto.getRandomValues(new Uint8Array(bytes));
  return b64(raw).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

export function randomHex(bytes: number): string {
  return hex(crypto.getRandomValues(new Uint8Array(bytes)).buffer);
}

// ---------------------------------------------------------------- webhook signature

export async function hmacSha256Hex(secret: string, data: Uint8Array): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  return hex(await crypto.subtle.sign("HMAC", key, data as BufferSource));
}

// ---------------------------------------------------------------- passwords (PBKDF2-SHA256)

const PBKDF2_ITERATIONS = 600_000;

async function pbkdf2(password: string, salt: Uint8Array, iterations: number): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt: salt as BufferSource, iterations },
    key,
    256,
  );
  return new Uint8Array(bits);
}

export async function hashPassword(password: string): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const hash = await pbkdf2(password, salt, PBKDF2_ITERATIONS);
  return `pbkdf2_sha256$${PBKDF2_ITERATIONS}$${b64(salt)}$${b64(hash)}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [scheme, iterations, salt, hash] = stored.split("$");
  if (scheme !== "pbkdf2_sha256" || !iterations || !salt || !hash) return false;
  const n = Number.parseInt(iterations, 10);
  if (!Number.isFinite(n) || n < 100_000 || n > 5_000_000) return false;
  const derived = await pbkdf2(password, unb64(salt), n);
  return timingSafeEqual(b64(derived), hash);
}

// A throwaway hash so a login for an unknown username costs the same time as a real one.
let dummy: Promise<string> | undefined;
export function dummyHash(): Promise<string> {
  dummy ??= hashPassword(randomToken(12));
  return dummy;
}

// ---------------------------------------------------------------- field encryption (AES-256-GCM)

async function fieldKey(): Promise<CryptoKey> {
  const raw = cfg().kycEncryptionKey;
  if (!raw) throw new Error("KYC_ENCRYPTION_KEY is not set; refusing to handle ID numbers.");
  const bytes = unb64(raw);
  if (bytes.length !== 32) throw new Error("KYC_ENCRYPTION_KEY must be 32 random bytes, base64 encoded.");
  return crypto.subtle.importKey("raw", bytes as BufferSource, "AES-GCM", false, ["encrypt", "decrypt"]);
}

export async function encryptText(value: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(
    await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await fieldKey(), enc.encode(value) as BufferSource),
  );
  const out = new Uint8Array(iv.length + ct.length);
  out.set(iv);
  out.set(ct, iv.length);
  return `v1.${b64(out)}`;
}

export async function decryptText(token: string): Promise<string> {
  if (!token.startsWith("v1.")) throw new Error("Unknown encryption format.");
  const all = unb64(token.slice(3));
  try {
    const plain = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: all.slice(0, 12) as BufferSource },
      await fieldKey(),
      all.slice(12) as BufferSource,
    );
    return dec.decode(plain);
  } catch {
    throw new Error("Stored value could not be decrypted with the current key.");
  }
}
