// KYC photos live on the server's disk, in a private directory outside public_html. Only this process
// reads or writes them; they are served to a supervisor one at a time through the authenticated API,
// never by a public URL. This replaces the Supabase private bucket.
import fs from "node:fs/promises";
import path from "node:path";
import { cfg } from "./config.js";

/** Keeps a stored object to a safe path inside the uploads directory (no "..", no absolute escapes). */
function safeJoin(root, name) {
  const full = path.resolve(root, name);
  const base = path.resolve(root);
  if (full !== base && !full.startsWith(base + path.sep)) throw new Error("Unsafe storage path.");
  return full;
}

export class DiskStorage {
  constructor(root = cfg().uploadsDir) {
    this.root = root;
  }
  async put(name, bytes, _contentType) {
    const file = safeJoin(this.root, name);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, Buffer.from(bytes), { mode: 0o600 });
  }
  async get(name) {
    try {
      const bytes = await fs.readFile(safeJoin(this.root, name));
      return { bytes, contentType: name.endsWith(".png") ? "image/png" : "image/jpeg" };
    } catch (e) {
      if (e && e.code === "ENOENT") return null;
      throw e;
    }
  }
  async remove(names) {
    for (const n of names) {
      try {
        await fs.rm(safeJoin(this.root, n), { force: true });
      } catch { /* best effort */ }
    }
  }
}

/** In-memory stand-in used by tests. */
export class MemoryStorage {
  constructor() {
    this.files = new Map();
  }
  put(name, bytes, contentType) {
    this.files.set(name, { bytes: Buffer.from(bytes), contentType });
    return Promise.resolve();
  }
  get(name) {
    return Promise.resolve(this.files.get(name) ?? null);
  }
  remove(names) {
    for (const n of names) this.files.delete(n);
    return Promise.resolve();
  }
}

let current;
export function storage() {
  current ??= new DiskStorage();
  return current;
}
export function setStorage(s) {
  current = s;
}
