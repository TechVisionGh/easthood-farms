const {
  app, BrowserWindow, Menu, Notification, Tray, clipboard, dialog, ipcMain, nativeImage, net, powerMonitor, protocol,
  safeStorage, session, shell,
} = require("electron");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { Api, ApiError } = require("./api");
const { Store } = require("./store");
const { Tracker } = require("./tracking");
const { checkWork } = require("./alerts");
const windows = require("./windows");

const ROOT = path.join(__dirname, "..");
const DEV = !app.isPackaged; // test switches below work only when running from source
const AWAY_MS = 45_000;
const ORIGIN = "app://ui";

if (DEV && process.env.EF_USER_DATA) app.setPath("userData", process.env.EF_USER_DATA);
app.setAppUserModelId("gh.easthoodfarms.desktop");
protocol.registerSchemesAsPrivileged([{ scheme: "app", privileges: { standard: true, secure: true, supportFetchAPI: true } }]);

// ---------------------------------------------------------------- self test, used by the build server on Windows

if (process.argv.includes("--self-test")) {
  app.whenReady().then(async () => {
    const report = {
      encryption: safeStorage.isEncryptionAvailable(),
      hello: await windows.helloAvailability(),
      location: Object.keys(await windows.currentPosition()),
      page: fs.existsSync(path.join(ROOT, "renderer/index.html")),
      updater: !!require("electron-updater").autoUpdater,
      version: app.getVersion(),
    };
    const out = process.argv.find((a) => a.startsWith("--out="))?.slice(6);
    if (out) fs.writeFileSync(out, JSON.stringify(report));
    app.exit(0);
  });
} else if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  start();
}

function start() {
  let win = null;
  let tray = null;
  let quitting = false;
  let locked = false;
  let helloReady = false;
  let helloChecked = null;
  let leftAt = 0;
  let me = null;
  let seen = {};
  let store, api, tracker, updater;
  let update = { info: null, status: null, working: false };

  const send = (type, data) => { if (win && !win.isDestroyed()) win.webContents.send("event", type, data); };
  const locate = async () => (DEV && process.env.EF_FAKE_LOCATION ? ({ ...JSON.parse(process.env.EF_FAKE_LOCATION), recorded_at_ms: Date.now() }) : windows.currentPosition());

  // ---------------------------------------------------------------- safety net

  /** If the app ever fails, the next start says so and leaves the lock off, so an extra can never keep a person out. */
  function noteCrash(what) {
    try { store?.setPrefs({ lock: false, lastCrash: String(what).slice(0, 300), lastCrashAt: Date.now() }); } catch { /* nothing more to do */ }
  }
  process.on("uncaughtException", (e) => { noteCrash(e?.stack ?? e); app.exit(1); });
  process.on("unhandledRejection", (e) => console.error("Unhandled:", e));

  // ---------------------------------------------------------------- session

  function clearSession() {
    store.token = null;
    store.clearPoints();
    tracker.stop();
    me = null;
    seen = {};
    locked = false;
    refreshTray();
  }

  function show() {
    if (!win) return createWindow();
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  }

  // ---------------------------------------------------------------- lock

  const lockOn = () => (helloReady || store.hasPin) && store.prefs.lock !== false;
  const noteLeft = () => { if (!leftAt) leftAt = Date.now(); };
  function lockIfAway() {
    const away = leftAt ? Date.now() - leftAt : 0;
    leftAt = 0;
    if (away > AWAY_MS && lockOn() && store.token) { locked = true; send("locked", true); }
    if (store.token && !locked) send("resumed");
  }

  // ---------------------------------------------------------------- alerts

  function notify(text) {
    if (win?.isVisible() && win.isFocused() && !locked) { shell.beep(); send("notice", text); return; }
    if (!Notification.isSupported()) return;
    const n = new Notification({ title: "Eastward Farms", body: text, icon: path.join(ROOT, "assets/icon.png") });
    n.on("click", show);
    n.show();
  }

  let polling = false;
  async function poll() {
    if (polling || !store.token || !api.isConfigured) return;
    polling = true;
    const token = store.token;
    try {
      const r = await checkWork(api, seen);
      if (token !== store.token) return;
      seen = r.seen;
      if (r.text) notify(r.text);
    } catch { /* offline: try again next minute */ } finally { polling = false; }
  }

  // ---------------------------------------------------------------- window, tray and menu

  function refreshTray() {
    if (!store.token) { tray?.destroy(); tray = null; return; }
    if (!tray) {
      tray = new Tray(nativeImage.createFromPath(path.join(ROOT, "assets/icon.png")).resize({ width: 32, height: 32 }));
      tray.on("click", show);
    }
    tray.setToolTip(tracker.active ? "Eastward Farms: location is shared while you are clocked in" : "Eastward Farms");
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: "Open Eastward Farms", click: show },
      { label: "Quit", click: quit },
    ]));
  }

  function quit() {
    if (me?.clocked_in && store.token) {
      const choice = dialog.showMessageBoxSync({
        type: "warning", buttons: ["Keep running", "Quit anyway"], defaultId: 0, cancelId: 0, title: "You are clocked in",
        message: "You are still clocked in.", detail: "If you quit, your location stops being recorded and your manager sees a gap. Clock out first when your shift is over.",
      });
      if (choice === 0) return;
    }
    quitting = true;
    app.quit();
  }

  function buildMenu() {
    Menu.setApplicationMenu(Menu.buildFromTemplate([
      { label: "&File", submenu: [
        { label: "Back", accelerator: "Alt+Left", click: () => send("back") },
        { label: "Refresh", accelerator: "F5", click: () => send("refresh") },
        { label: "Print", accelerator: "CmdOrCtrl+P", click: () => win?.webContents.print() },
        { type: "separator" },
        { label: "Quit", accelerator: "CmdOrCtrl+Q", click: quit },
      ] },
      { role: "editMenu" },
      { label: "&View", submenu: [{ role: "resetZoom" }, { role: "zoomIn" }, { role: "zoomOut" }, { type: "separator" }, { role: "togglefullscreen" }] },
    ]));
  }

  function createWindow() {
    win = new BrowserWindow({
      width: 1180, height: 800, minWidth: 420, minHeight: 500, show: false, title: "Eastward Farms",
      backgroundColor: "#FFF9EE", icon: path.join(ROOT, "assets/icon.png"),
      webPreferences: { preload: path.join(__dirname, "preload.js"), contextIsolation: true, sandbox: true, nodeIntegration: false },
    });
    win.once("ready-to-show", () => win.show());
    win.loadURL(`${ORIGIN}/index.html`);
    win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    win.webContents.on("will-navigate", (e) => e.preventDefault());
    win.webContents.on("render-process-gone", (_e, d) => {
      if (d.reason === "clean-exit") return;
      noteCrash(`The page stopped: ${d.reason}`);
      win.reload();
    });
    win.on("minimize", noteLeft);
    win.on("hide", noteLeft);
    win.on("restore", lockIfAway);
    win.on("show", lockIfAway);
    win.on("closed", () => { win = null; });
    win.on("close", (e) => {
      if (quitting || !store.token) { quitting = true; return; }
      // Signed in: keep going in the notification area, so alerts and shift location carry on.
      e.preventDefault();
      win.hide();
      if (!store.prefs.toldTray) {
        store.setPrefs({ toldTray: true });
        notify("Still running in the notification area, so alerts keep working. To close it fully, choose Quit from the File menu.");
      }
    });
  }

  // ---------------------------------------------------------------- updates

  function setUpdate(changes) { update = { ...update, ...changes }; send("update", update); }

  function setupUpdater() {
    if (!app.isPackaged) return;
    updater = require("electron-updater").autoUpdater;
    updater.autoDownload = false;
    updater.autoInstallOnAppQuit = false;
    updater.on("update-available", (i) => setUpdate({ info: { version: i.version } }));
    updater.on("download-progress", (p) => {
      const pct = Math.floor(p.percent / 10) * 10;
      const text = `Downloading the update: ${pct} percent.`;
      if (update.working && text !== update.status) setUpdate({ status: text });
    });
    updater.on("error", () => { if (update.working) setUpdate({ working: false, status: "The update could not be installed. Try again." }); });
    updater.on("update-downloaded", () => {
      setUpdate({ status: "Download finished. The app will close, update and open again." });
      setTimeout(() => { quitting = true; updater.quitAndInstall(false, true); }, 2500);
    });
    const check = () => { if (!update.working) updater.checkForUpdates().catch(() => {}); };
    check();
    setInterval(check, 6 * 3600_000);
  }

  // ---------------------------------------------------------------- requests from the page

  /** Answers { ok, data } or { ok: false, status, error }, and refuses anything that is not our own page. */
  function handle(name, fn, { whileLocked = false } = {}) {
    ipcMain.handle(name, async (event, ...args) => {
      if (!event.senderFrame?.url.startsWith(`${ORIGIN}/`)) return { ok: false, status: 0, error: "Not allowed." };
      if (locked && !whileLocked) return { ok: false, status: 0, error: "The app is locked." };
      try {
        return { ok: true, data: await fn(...args) };
      } catch (e) {
        if (e instanceof ApiError) return { ok: false, status: e.status, error: e.message };
        console.error(name, e);
        return { ok: false, status: 0, error: "Something went wrong. Please try again." };
      }
    });
  }

  const PUBLIC = new Set(["auth/forgot", "auth/reset"]);
  const VIA_OWN_REQUEST = new Set(["auth/login", "auth/logout", "kyc", "bootstrap"]);

  function handlers() {
    handle("boot", async () => {
      await helloChecked;
      const crash = store.takePref("lastCrash");
      const crashAt = store.takePref("lastCrashAt");
      return {
        configured: api.isConfigured, version: app.getVersion(), signedIn: !!store.token, locked,
        lockAvailable: helloReady || store.hasPin, helloAvailable: helloReady, hasPin: store.hasPin, lockOn: lockOn(), update,
        lastUsername: store.prefs.lastUsername ?? "", lastRole: store.prefs.lastRole ?? "CASHIER",
        crash: crash && Date.now() - (crashAt ?? 0) < 6 * 3600_000 ? crash.split("\n")[0].slice(0, 160) : null,
      };
    }, { whileLocked: true });

    handle("api", (method, route, { json, query } = {}) => {
      if (!["GET", "POST"].includes(method) || VIA_OWN_REQUEST.has(route)) throw new ApiError(0, "That request is not allowed.");
      return api.call(method, route, { json, query, auth: !PUBLIC.has(route) });
    });

    handle("login", async (username, password, role) => {
      const r = await api.call("POST", "auth/login", {
        auth: false, json: { username, password, role, device_name: `${os.hostname()} (Windows app)` },
      });
      store.token = r.token;
      store.setPrefs({ lastUsername: username, lastRole: role });
      seen = {};
      const state = await api.call("GET", "me");
      refreshTray();
      setTimeout(poll, 3000);
      return state;
    });

    handle("logout", async () => {
      // Ask the server, not a remembered answer, so a shift is never left open by accident.
      try { me = await api.call("GET", "me"); } catch (e) { if (e.status === 401) return { signedOut: true }; }
      if (me?.clocked_in) return { signedOut: false, message: "Clock out before signing out." };
      try { await api.call("POST", "auth/logout"); } catch { /* signed out here either way */ }
      clearSession();
      return { signedOut: true };
    }, { whileLocked: true });

    handle("clock-in", async () => {
      const p = await locate();
      if (p.error) {
        throw new ApiError(0, p.error === "DENIED"
          ? "Windows is not sharing this computer's location. Open Windows Settings, Privacy and security, Location, turn on Location services and Let desktop apps access your location, then try again."
          : "Your location could not be read. Turn on location and Wi-Fi on this computer, then try again.");
      }
      if (!Number.isFinite(p.recorded_at_ms) || Date.now() - p.recorded_at_ms > 60_000 || p.recorded_at_ms - Date.now() > 10_000 || !Number.isFinite(p.accuracy) || p.accuracy <= 0)
        throw new ApiError(0, "Windows could not provide a fresh, accurate location. Enable location and Wi-Fi, move near a window, and try again.");
      return api.call("POST", "shift/clock-in", { json: { latitude: p.latitude, longitude: p.longitude, accuracy: p.accuracy, recorded_at_ms: p.recorded_at_ms } });
    });

    // The CEO, standing at the farm, takes this computer's position as the workplace centre.
    handle("pick-workplace", async () => {
      const p = await locate();
      if (p.error) {
        throw new ApiError(0, p.error === "DENIED"
          ? "Windows is not sharing this computer's location. Open Windows Settings, Privacy and security, Location, turn on Location services and Let desktop apps access your location, then try again."
          : "Your location could not be read. Turn on location and Wi-Fi on this computer, then try again.");
      }
      if (!Number.isFinite(p.recorded_at_ms) || Date.now() - p.recorded_at_ms > 60_000 || !Number.isFinite(p.accuracy) || p.accuracy <= 0)
        throw new ApiError(0, "Windows could not provide a fresh, accurate location. Enable location and Wi-Fi, move near a window, and try again.");
      if (p.accuracy > 20)
        throw new ApiError(0, `This computer's location is only accurate to about ${Math.round(p.accuracy)} metres, which is too rough for the workplace. Use the Android app at the centre of the farm, or try again near a window.`);
      return { latitude: Number(p.latitude).toFixed(6), longitude: Number(p.longitude).toFixed(6), accuracy: Math.round(p.accuracy) };
    });

    handle("clock-out", async () => {
      await tracker.flush(); // the last stretch of the shift is not lost
      const p = await locate();
      const state = await api.call("POST", "shift/clock-out", { json: p.error ? {} : { latitude: p.latitude, longitude: p.longitude } });
      store.clearPoints();
      return state;
    });

    handle("submit-kyc", (fields, idPhoto, selfie) => {
      const form = new FormData();
      for (const [k, v] of Object.entries(fields)) form.set(k, String(v));
      form.set("id_front", new Blob([idPhoto], { type: "image/jpeg" }), "id.jpg");
      form.set("selfie", new Blob([selfie], { type: "image/jpeg" }), "selfie.jpg");
      return api.call("POST", "kyc", { form });
    });

    handle("image", async (staffId, which) => {
      const { res, bytes } = await api.request("GET", `staff/${Number(staffId)}/kyc/${which === "id" ? "id" : "selfie"}`);
      return { bytes, type: res.headers.get("content-type") ?? "image/jpeg" };
    });

    const save = async (name, data, filters) => {
      const file = DEV && process.env.EF_SAVE_DIR
        ? path.join(process.env.EF_SAVE_DIR, name)
        : (await dialog.showSaveDialog(win, { defaultPath: path.join(app.getPath("documents"), name), filters })).filePath;
      if (!file) return null;
      try { fs.writeFileSync(file, data); } catch { throw new ApiError(0, "The file could not be saved there. It may be open in another program."); }
      return file;
    };

    handle("report", async (which, from, to) => {
      const { res, bytes } = await api.request("GET", `reports/${which}`, { query: { from, to } });
      const name = path.basename(res.headers.get("x-filename") ?? `easthood-farms-${which}.csv`);
      return save(name, bytes, [{ name: "Spreadsheet (CSV)", extensions: ["csv"] }]);
    });
    handle("save-text", (name, text) => save(path.basename(name), text.replace(/\r?\n/g, "\r\n"), [{ name: "Text", extensions: ["txt"] }]));

    handle("set-lock", (on) => { store.setPrefs({ lock: !!on }); return lockOn(); });
    handle("unlock", async () => {
      const result = await windows.askHello();
      if (result === "Verified") { locked = false; return { unlocked: true }; }
      const reason = {
        Canceled: "The prompt was closed.", RetriesExhausted: "Too many tries.", DeviceBusy: "Windows Hello is busy.",
        DisabledByPolicy: "Windows Hello is turned off on this computer.",
      }[result] ?? "Windows Hello did not answer.";
      return { unlocked: false, message: `Not unlocked: ${reason} Press Unlock to try again, or sign out.` };
    }, { whileLocked: true });

    // The in-app PIN: an unlock code that works with no fingerprint and on any computer.
    handle("set-pin", (pin) => {
      const digits = String(pin ?? "").trim();
      if (!/^\d{4,8}$/.test(digits)) return { ok: false, message: "The PIN must be 4 to 8 digits." };
      store.setPin(digits);
      store.setPrefs({ lock: true });
      return { ok: true, hasPin: true, lockOn: lockOn() };
    });
    handle("clear-pin", () => { store.clearPin(); return { ok: true, hasPin: false, lockOn: lockOn() }; });
    handle("unlock-pin", (pin) => {
      if (store.verifyPin(String(pin ?? "").trim())) { locked = false; return { unlocked: true }; }
      return { unlocked: false, message: "That PIN is not right. Try again, or sign out." };
    }, { whileLocked: true });

    handle("update", () => {
      if (!updater || !update.info || update.working) return;
      setUpdate({ working: true, status: "Downloading the update. Please wait." });
      updater.downloadUpdate().catch(() => setUpdate({ working: false, status: "The update could not be downloaded. Check your internet and try again." }));
    });

    handle("open-map", (lat, lng) => {
      if (![lat, lng].every((n) => Number.isFinite(Number(n)))) return;
      return shell.openExternal(`https://www.google.com/maps/search/?api=1&query=${Number(lat)},${Number(lng)}`);
    });
    handle("open-location-settings", () => shell.openExternal("ms-settings:privacy-location"));
    handle("copy", (text) => clipboard.writeText(String(text)));
    handle("print", () => new Promise((resolve) => win.webContents.print({}, (done) => resolve(done))));
  }

  // ---------------------------------------------------------------- start

  app.on("second-instance", show);
  app.on("window-all-closed", () => app.quit());
  app.on("before-quit", () => { quitting = true; });

  app.whenReady().then(async () => {
    protocol.handle("app", (req) => {
      const file = path.normalize(path.join(ROOT, "renderer", decodeURIComponent(new URL(req.url).pathname)));
      if (!file.startsWith(path.join(ROOT, "renderer") + path.sep)) return new Response("Not found", { status: 404 });
      return net.fetch(pathToFileURL(file).href);
    });
    // The page may use the camera (KYC photos) and nothing else.
    session.defaultSession.setPermissionRequestHandler((wc, permission, done, d) =>
      done(permission === "media" && wc.getURL().startsWith(`${ORIGIN}/`) && !(d.mediaTypes ?? []).includes("audio")));

    if (DEV && process.env.EF_TEST_STORAGE && process.platform === "linux") safeStorage.setUsePlainTextEncryption(true);
    store = new Store(app.getPath("userData"), safeStorage);
    let baseUrl = "";
    try { baseUrl = JSON.parse(fs.readFileSync(path.join(ROOT, "config.json"), "utf8")).apiBaseUrl ?? ""; } catch { /* reported on the sign-in screen */ }
    if (DEV && process.env.EF_API_BASE_URL) baseUrl = process.env.EF_API_BASE_URL;
    api = new Api({
      baseUrl: baseUrl || "https://CHANGE-ME.example.com/", store, allowHttp: DEV,
      onMe: (m) => { me = m; tracker.sync(m); },
      onUnauthorized: (reason) => {
        if (!store.token) return;
        clearSession();
        send("session-ended", `Your session ended. Please sign in again. The server refused the saved sign-in: ${reason}`);
      },
    });
    tracker = new Tracker({ api, store, locate, onChange: (on) => { refreshTray(); send("tracking", on); } });

    // Asking Windows takes a second or two. The window opens meanwhile; "boot" waits for this answer.
    helloChecked = windows.helloAvailability().then((a) => {
      helloReady = a === "Available";
      locked = lockOn() && !!store.token;
    });

    handlers();
    buildMenu();
    createWindow();
    refreshTray();
    setupUpdater();
    powerMonitor.on("lock-screen", noteLeft);
    powerMonitor.on("suspend", noteLeft);
    const back = () => { if (win?.isVisible() && !win.isMinimized()) lockIfAway(); };
    powerMonitor.on("unlock-screen", back);
    powerMonitor.on("resume", back);
    setInterval(poll, 60_000);
    setTimeout(poll, 5000);
  });
}
