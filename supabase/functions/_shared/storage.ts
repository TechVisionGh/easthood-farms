// KYC photos live in a private Supabase Storage bucket. Only these functions (using the service
// role key, which never leaves the server) can read or write it.
import { cfg } from "./config.ts";

export interface StoredFile {
  bytes: Uint8Array;
  contentType: string;
}

export interface Storage {
  put(path: string, bytes: Uint8Array, contentType: string): Promise<void>;
  get(path: string): Promise<StoredFile | null>;
  remove(paths: string[]): Promise<void>;
}

const BUCKET = "kyc";

export class SupabaseStorage implements Storage {
  private base(): { url: string; headers: Record<string, string> } {
    const { supabaseUrl, serviceRoleKey } = cfg();
    if (!supabaseUrl || !serviceRoleKey) throw new Error("Supabase storage is not configured.");
    return {
      url: `${supabaseUrl.replace(/\/+$/, "")}/storage/v1`,
      headers: { Authorization: `Bearer ${serviceRoleKey}`, apikey: serviceRoleKey },
    };
  }

  async put(path: string, bytes: Uint8Array, contentType: string): Promise<void> {
    const { url, headers } = this.base();
    const res = await fetch(`${url}/object/${BUCKET}/${path}`, {
      method: "POST",
      headers: { ...headers, "Content-Type": contentType, "x-upsert": "false" },
      body: bytes as BodyInit,
    });
    if (!res.ok) throw new Error(`Storage upload failed (${res.status}).`);
  }

  async get(path: string): Promise<StoredFile | null> {
    const { url, headers } = this.base();
    const res = await fetch(`${url}/object/${BUCKET}/${path}`, { headers });
    if (res.status === 404 || res.status === 400) return null;
    if (!res.ok) throw new Error(`Storage download failed (${res.status}).`);
    return {
      bytes: new Uint8Array(await res.arrayBuffer()),
      contentType: res.headers.get("content-type") ?? "application/octet-stream",
    };
  }

  async remove(paths: string[]): Promise<void> {
    if (paths.length === 0) return;
    const { url, headers } = this.base();
    await fetch(`${url}/object/${BUCKET}`, {
      method: "DELETE",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify({ prefixes: paths }),
    });
  }
}

/** In-memory stand-in used by tests. */
export class MemoryStorage implements Storage {
  files = new Map<string, StoredFile>();
  put(path: string, bytes: Uint8Array, contentType: string): Promise<void> {
    this.files.set(path, { bytes, contentType });
    return Promise.resolve();
  }
  get(path: string): Promise<StoredFile | null> {
    return Promise.resolve(this.files.get(path) ?? null);
  }
  remove(paths: string[]): Promise<void> {
    for (const p of paths) this.files.delete(p);
    return Promise.resolve();
  }
}

let current: Storage | undefined;
export function storage(): Storage {
  current ??= new SupabaseStorage();
  return current;
}
export function setStorage(s: Storage | undefined): void {
  current = s;
}
