// Shift location. Runs only while the person is clocked in and has agreed. Points wait in encrypted storage when
// there is no signal and are uploaded later with their real times. Clocking out stops it.
const MAX_BATCH = 100;

class Tracker {
  constructor({ api, store, locate, onChange = () => {} }) {
    Object.assign(this, { api, store, locate, onChange });
    this.timer = null;
    this.lastProblem = "";
    this.running = Promise.resolve();
  }
  get active() { return this.timer !== null; }

  sync(me) {
    const should = ["CASHIER", "MANAGER"].includes(me.user.role) && me.clocked_in && me.location_consent;
    const interval = Math.max(30, me.policy.ping_interval_seconds || 120) * 1000;
    if (!should) return this.stop();
    if (this.timer && this.interval === interval) return;
    this.stop(true);
    this.interval = interval;
    this.timer = setInterval(() => this.tick(), interval);
    this.onChange(true);
    this.tick();
  }

  stop(quiet = false) {
    if (!this.timer) return;
    clearInterval(this.timer);
    this.timer = null;
    this.lastProblem = "";
    if (!quiet) this.onChange(false);
  }

  async tick() {
    if (this.busy) return;
    this.busy = true;
    try {
      const p = await this.locate();
      if (!this.active) return; // clocked out while the position was being read
      const at = { recorded_at_ms: Date.now() };
      if (!p.error) {
        this.lastProblem = "";
        this.store.addPoint({ kind: "POSITION", latitude: p.latitude, longitude: p.longitude, accuracy: p.accuracy ?? undefined, ...at });
      } else if (this.lastProblem !== p.error) {
        this.lastProblem = p.error; // reported once, not every time
        this.store.addPoint({ kind: p.error === "DENIED" ? "PERMISSION_DENIED" : "POSITION_UNAVAILABLE", ...at });
      }
      await this.flush();
    } finally {
      this.busy = false;
    }
  }

  /** One upload at a time, so no point is sent twice or dropped unsent. */
  flush() {
    this.running = this.running.then(() => this.#flush()).catch(() => {});
    return this.running;
  }

  async #flush() {
    for (;;) {
      const batch = this.store.points.slice(0, MAX_BATCH);
      if (batch.length === 0) return;
      const r = await this.api.call("POST", "location/points", { json: { points: batch } });
      this.store.dropPoints(batch.length);
      // If the server accepts nothing, the shift is probably over: check, which also stops the tracker.
      if (r.accepted === 0 && r.rejected > 0) { await this.api.call("GET", "me"); return; }
    }
  }
}

module.exports = { Tracker, MAX_BATCH };
