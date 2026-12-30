// Saved data. The sign-in token and waiting location points are encrypted by Windows (through Electron's
// safeStorage) for this Windows user only. If encryption is not available they stay in memory and are never written.
const fs = require("node:fs");
const path = require("node:path");

const MAX_POINTS = 2000; // a full day at 2-minute intervals is about 720

class Store {
  constructor(dir, crypt) {
    this.dir = dir;
    this.crypt = crypt;
    this.memory = {};
    fs.mkdirSync(dir, { recursive: true });
  }
  #file(name) { return path.join(this.dir, name); }
  #write(name, data) {
    const tmp = this.#file(`${name}.tmp`);
    fs.writeFileSync(tmp, data);
    fs.renameSync(tmp, this.#file(name)); // a crash half way never leaves a broken file
  }

  // ---- plain settings: last username, lock on or off
  get prefs() {
    try { return JSON.parse(fs.readFileSync(this.#file("prefs.json"), "utf8")); } catch { return {}; }
  }
  setPrefs(changes) {
    const next = { ...this.prefs, ...changes };
    for (const k of Object.keys(next)) if (next[k] === null) delete next[k];
    this.#write("prefs.json", JSON.stringify(next));
  }
  takePref(key) {
    const value = this.prefs[key];
    if (value !== undefined) this.setPrefs({ [key]: null });
    return value;
  }

  // ---- encrypted values
  #secure(name) {
    if (name in this.memory) return this.memory[name];
    let value = null;
    try { value = this.crypt.decryptString(fs.readFileSync(this.#file(`${name}.bin`))); } catch { /* none, or unreadable */ }
    return (this.memory[name] = value);
  }
  #setSecure(name, value) {
    this.memory[name] = value;
    if (value === null) { fs.rmSync(this.#file(`${name}.bin`), { force: true }); return; }
    if (this.crypt.isEncryptionAvailable()) this.#write(`${name}.bin`, this.crypt.encryptString(value));
  }

  get token() { return this.#secure("token"); }
  set token(v) { this.#setSecure("token", v); }

  get points() { try { return JSON.parse(this.#secure("points") ?? "[]"); } catch { return []; } }
  addPoint(p) { this.#setSecure("points", JSON.stringify([...this.points, p].slice(-MAX_POINTS))); }
  dropPoints(n) { this.#setSecure("points", JSON.stringify(this.points.slice(n))); }
  clearPoints() { this.#setSecure("points", null); }
}

module.exports = { Store, MAX_POINTS };
