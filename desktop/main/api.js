// Talks to the Eastward Farms backend. It runs in the main process, so the page never holds the sign-in token.
class ApiError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

class Api {
  /** onUnauthorized runs when the server refuses the saved sign-in. onMe sees every fresh account state. */
  constructor({ baseUrl, store, onUnauthorized = () => {}, onMe = () => {}, allowHttp = false, fetcher = fetch }) {
    Object.assign(this, { baseUrl, store, onUnauthorized, onMe, allowHttp, fetcher });
  }

  get isConfigured() {
    if (this.baseUrl.includes("CHANGE-ME")) return false;
    return this.baseUrl.startsWith("https://") || (this.allowHttp && this.baseUrl.startsWith("http://127.0.0.1"));
  }

  /** The server expects a slash at the end of the path, before any question mark. */
  url(path, query) {
    if (!/^[a-z0-9-]+(\/[a-z0-9-]+)*$/.test(path)) throw new ApiError(0, "That request is not allowed.");
    const u = new URL(`${this.baseUrl.replace(/\/+$/, "")}/${path}/`);
    for (const [k, v] of Object.entries(query ?? {})) u.searchParams.set(k, String(v));
    return u.href;
  }

  async request(method, path, { json, form, query, auth = true, timeout = 40_000 } = {}) {
    const url = this.url(path, query);
    if (!this.isConfigured) throw new ApiError(0, "This build has no server address yet.");
    const token = this.store.token;
    const headers = {};
    if (auth && token) headers.Authorization = `Bearer ${token}`;
    let body;
    if (form) body = form;
    else if (method !== "GET") {
      headers["Content-Type"] = "application/json";
      body = JSON.stringify(json ?? {});
    }
    let res, bytes;
    try {
      res = await this.fetcher(url, { method, headers, body, signal: AbortSignal.timeout(form ? 90_000 : timeout) });
      bytes = Buffer.from(await res.arrayBuffer());
    } catch {
      throw new ApiError(0, "No connection. Check your internet and try again.");
    }
    if (res.ok) return { res, bytes };
    let message = "";
    let fields;
    try { const e = JSON.parse(bytes.toString("utf8")); message = e.error ?? ""; fields = e.fields; } catch { /* not JSON */ }
    message ||= `Something went wrong (code ${res.status}).`;
    if (fields && typeof fields === "object") message += " " + Object.entries(fields).map(([key, errors]) => `${key.replaceAll("_", " ")}: ${[].concat(errors).join(" ")}`).join(" ");
    // Ignore a late refusal that belongs to an earlier sign-in.
    if (res.status === 401 && auth && token === this.store.token) this.onUnauthorized(message);
    throw new ApiError(res.status, message.trim());
  }

  async call(method, path, opts) {
    const { bytes } = await this.request(method, path, opts);
    let data;
    try { data = JSON.parse(bytes.toString("utf8")); } catch { throw new ApiError(0, "The server sent a reply this app could not read."); }
    if (data.user && data.policy) this.onMe(data);
    return data;
  }
}

module.exports = { Api, ApiError };
