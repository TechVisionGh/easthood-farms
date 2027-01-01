// The state of the app and every action, matching the Android app's AppViewModel.
import { two, amount, today, farmOverview } from "./format.js";

const EMPTY = {
  me: null, overview: null, sales: [], sale: null, staff: [], staffDetail: null, revealedId: null, team: [], payclaim: null, unmatched: [],
  resetRequests: [], products: [], stockAlerts: [], stockAlertsError: null, stockRequests: [], creditSales: [], creditSummary: null, creditSettings: null, expenses: [],
  expenseOptions: null, daily: [], flocks: [], flockDay: [], flockDays: {}, flockRequests: [], flockFeed: null,
  flockEnvironment: null, flockInsights: null, flockHealth: null, flockWeight: null, flockProfit: null, flockPrices: null, emailStatus: null,
};

export const vm = {
  ...EMPTY, boot: null, starting: true, locked: false, lockOn: false, hasPin: false, helloAvailable: false, busy: 0, message: null, messageSeq: 0, update: {}, tracking: false,
  stack: [{ name: "Login", key: 0 }],
  get screen() { return vm.stack.at(-1); },
  get isCeo() { return vm.me?.user.role === "CEO" || vm.me?.user.role === "DEVELOPER"; },
  get isDeveloper() { return vm.me?.user.role === "DEVELOPER"; },
  get isCashier() { return vm.me?.user.role === "CASHIER"; },
};

let render = () => {};
export const onChange = (fn) => { render = fn; };
function set(changes) { Object.assign(vm, changes); render(); }

/** Shown on screen and spoken. The counter makes a repeated message speak again. */
export function say(message) { set({ message, messageSeq: vm.messageSeq + 1 }); }
export const clearMessage = () => set({ message: null });

// ---------------------------------------------------------------- navigation

let key = 0;
let homeLoad = 0;
export function go(name, args = {}) { set({ stack: [...vm.stack, { name, key: ++key, ...args }] }); }
export function back() { if (vm.stack.length > 1) set({ stack: vm.stack.slice(0, -1) }); }
function resetTo(...names) { set({ stack: names.map((name) => ({ name, key: ++key })) }); }
const homeScreen = () => (vm.isCashier ? "CashierHome" : "StaffList");
export const home = () => resetTo(homeScreen());
/** From the side menu: the chosen screen with home underneath, so Back returns home. */
export function jump(name) {
  set({ message: null }); // an old notice does not follow you to another part of the app
  if (name === homeScreen()) home(); else resetTo(homeScreen(), name);
}
export const showPos = () => jump("Pos");

// ---------------------------------------------------------------- calling the main process

class Fail extends Error { constructor(r) { super(r.error); this.status = r.status; } }
async function ask(promise) {
  const r = await promise;
  if (!r.ok) throw new Fail(r);
  return r.data;
}
const get = (path, query) => ask(ef.api("GET", path, { query }));
export const dailySales = (date) => get("daily-sales", { date });
const post = (path, json) => ask(ef.api("POST", path, { json }));

/** Runs an action with the busy sign on and shows any problem as a notice. Resolves true when it worked. */
async function guarded(block) {
  const session = vm.me?.user.id;
  set({ busy: vm.busy + 1 });
  try {
    await block();
    return true;
  } catch (e) {
    // When the session ended meanwhile, the sign-in screen already says why.
    if (!(e.status === 401 && session && !vm.me)) say(e instanceof Fail ? e.message : "Something went wrong. Please try again.");
    if (!(e instanceof Fail)) console.error(e);
    return false;
  } finally {
    set({ busy: vm.busy - 1 });
  }
}

// ---------------------------------------------------------------- start, sign in, lock

export async function start() {
  ef.on((type, data) => {
    if (type === "session-ended") { homeLoad++; set({ ...EMPTY, locked: false }); resetTo("Login"); say(data); }
    if (type === "locked") set({ locked: true });
    if (type === "notice") say(data);
    if (type === "update") set({ update: data });
    if (type === "tracking") set({ tracking: data });
    if (type === "back" && !vm.locked) back();
    if (type === "print-receipt" && vm.me && !vm.locked) {
      if (vm.screen.name === "Receipt") document.getElementById("receipt-paper-size")?.focus();
      else say("Open a paid sale receipt to choose a paper size and print.");
    }
    if (type === "refresh" && vm.me && !vm.locked) set({ stack: [...vm.stack.slice(0, -1), { ...vm.screen, key: ++key }] });
    if (type === "resumed" && vm.me) refreshMe();
  });
  const boot = await ask(ef.boot());
  set({ boot, locked: boot.locked, lockOn: boot.lockOn, hasPin: boot.hasPin, helloAvailable: boot.helloAvailable, update: boot.update, starting: boot.signedIn && !boot.locked });
  if (boot.crash) say(`The app closed unexpectedly last time. Technical note: ${boot.crash}`);
  if (vm.starting) await openSaved();
}

/** A weak signal at start-up is retried, and the saved sign-in is kept. */
async function openSaved() {
  set({ starting: true });
  for (let tries = 0; ; tries++) {
    try { set({ me: await get("me") }); home(); break; } catch (e) {
      if (e.status === 401) break;
      if (tries >= 3) { say(e.message); break; }
    }
    await new Promise((r) => setTimeout(r, 1500));
  }
  set({ starting: false });
}

export const login = (username, password, role) => guarded(async () => {
  set({ me: await ask(ef.login(username.trim(), password, role)), message: null });
  home();
});

export const logout = () => guarded(async () => {
  const r = await ask(ef.logout());
  if (!r.signedOut) return say(r.message);
  homeLoad++;
  set({ ...EMPTY, locked: false, boot: { ...vm.boot, ...(await ask(ef.boot())) }, message: null });
  resetTo("Login");
});

export async function unlock() {
  const r = await ef.unlock();
  const d = r.ok ? r.data : { unlocked: false, message: r.error };
  if (!d.unlocked) return d.message;
  set({ locked: false });
  if (!vm.me) await openSaved();
  return null;
}

export const turnLock = (on) => guarded(async () => {
  set({ lockOn: await ask(ef.setLock(on)) });
  say(vm.lockOn ? "App lock is on." : "App lock is off.");
});

export const setPin = (pin) => guarded(async () => {
  const d = await ask(ef.setPin(pin));
  if (!d.ok) { say(d.message); return; }
  set({ hasPin: true, lockOn: d.lockOn });
  say("App PIN set. The app will ask for it when it locks.");
});
export const clearPin = () => guarded(async () => {
  const d = await ask(ef.clearPin());
  set({ hasPin: false, lockOn: d.lockOn });
  say("App PIN removed.");
});
export async function unlockPin(pin) {
  const r = await ef.unlockPin(pin);
  const d = r.ok ? r.data : { unlocked: false, message: r.error };
  if (!d.unlocked) return d.message;
  set({ locked: false });
  if (!vm.me) await openSaved();
  return null;
}
export const refreshMe = async () => { try { set({ me: await get("me") }); } catch { /* checked again later */ } };
export const startUpdate = () => ef.update();

// ---------------------------------------------------------------- KYC and shift

export const submitKyc = (fields, idPhoto, selfie) => guarded(async () => {
  set({ me: await ask(ef.submitKyc(fields, idPhoto, selfie)) });
  back();
  say("KYC submitted. Your manager will review it.");
});

export const clockIn = () => guarded(async () => {
  set({ me: await ask(ef.clockIn()) });
  if (vm.isCashier) showPos();
  say("You are clocked in.");
});

export const clockOut = () => guarded(async () => {
  set({ me: await ask(ef.clockOut()), sales: [] });
  home();
  say("You are clocked out.");
});

// ---------------------------------------------------------------- sales

export const loadSales = () => guarded(async () => set({ sales: (await get("sales")).sales }));

export const createSale = (items, customer_name, customer_phone, credit) => guarded(async () => {
  const sale = await post("sales", { items, customer_name, customer_phone, credit });
  showPos(); // Back from the new sale returns to the till
  set({ sale });
  go(credit ? "CreditDetail" : "SaleDetail", { id: sale.id });
  if (credit) say(`Credit sale recorded. The customer owes GHS ${sale.outstanding}.`);
});

export const loadSale = (id) => guarded(async () => set({ sale: await get(`sales/${id}`) }));

const act = (path, json, success) => guarded(async () => {
  set({ sale: await post(path, json) });
  if (success && vm.sale.status === "PAID") say(success);
});
export const payCash = (id, tendered) => act(`sales/${id}/pay/cash`, { tendered }, "Cash recorded. Sale paid.");
export const startMomoCode = (id) => act(`sales/${id}/pay/momo-code`);
export const claimMomo = (id, transaction_id) => act(`sales/${id}/pay/momo-claim`, { transaction_id }, "Mobile Money verified. Sale paid.");
export const cancelMomo = (id) => act(`sales/${id}/momo/cancel`);
export const recheckMomo = (id) => act(`sales/${id}/momo/recheck`, {}, "Payment confirmed. Sale paid.");
export const cancelSale = (id) => guarded(async () => {
  await post(`sales/${id}/cancel`);
  set({ sale: null });
  showPos();
  say("Sale cancelled.");
});

/** While a code is waiting, ask our own server every few seconds. Returns a function that stops it. */
export function pollWhilePending(id) {
  let stopped = false;
  const tick = async () => {
    try {
      const sale = await get(`sales/${id}`);
      if (stopped) return;
      set({ sale });
      if (!pendingPayment(sale)) {
        if (sale.status === "PAID") say("Mobile Money payment received. Sale paid.");
        return;
      }
    } catch { /* try again */ }
    if (!stopped) timer = setTimeout(tick, 3000);
  };
  let timer = setTimeout(tick, 3000);
  return () => { stopped = true; clearTimeout(timer); };
}
export const pendingPayment = (sale) => sale?.payments.find((p) => p.status === "PENDING");

export const saveReceipt = (sale, text) => guarded(async () => {
  const file = await ask(ef.saveText(`receipt-${sale.reference}.txt`, text));
  if (file) say(`Receipt saved: ${file}`);
});
export const copy = (text, done) => guarded(async () => { await ask(ef.copy(text)); say(done); });
export const print = (format) => guarded(async () => {
  const result = await ask(ef.print(format));
  if (!result.done) say("Receipt was not printed. Check your printer or try again.");
});

// ---------------------------------------------------------------- staff and KYC review

export const loadHome = () => guarded(async () => {
  const request = ++homeLoad;
  const user = vm.me?.user.id, role = vm.me?.user.role;
  const day = today();
  set({ overview: null, staff: [] });
  // One request for the whole overview. Fall back to the older per-section calls if an older
  // backend has no /home endpoint, so nothing regresses.
  let h;
  try {
    h = await get("home", { date: day });
  } catch {
    const [staff, flocks, daily, requests, alerts, farmAlerts] = await Promise.allSettled([
      get("staff"), get("flocks"), get("flocks/daily", { date: day }), get("flocks/requests"), get("stock/alerts"), get("flocks/alerts"),
    ]);
    const val = (r, key) => (r.status === "fulfilled" ? r.value[key] : null);
    h = {
      staff: val(staff, "staff"), flocks: val(flocks, "flocks"), daily: val(daily, "flocks"),
      requests: val(requests, "requests"), alerts: val(alerts, "alerts"),
      vaccines: val(farmAlerts, "vaccines"), operations: val(farmAlerts, "operations"),
    };
  }
  if (request !== homeLoad || vm.me?.user.id !== user || vm.me?.user.role !== role) return;
  set({
    staff: h.staff ?? [],
    overview: {
      ...farmOverview({ staff: h.staff, flocks: h.flocks, daily: h.daily, requests: h.requests, alerts: h.alerts }),
      day, staffUnavailable: h.staff == null, vaccines: h.vaccines, operations: h.operations,
    },
  });
});
export const loadStaff = () => guarded(async () => set({ staff: (await get("staff")).staff }));
export const loadStaffDetail = (id) => guarded(async () => {
  set({ revealedId: null });
  set({ staffDetail: await get(`staff/${id}`) });
});
export const decideKyc = (id, approve, note) => guarded(async () => {
  await post(`staff/${id}/kyc/decision`, { decision: approve ? "approve" : "reject", note });
  set({ staffDetail: await get(`staff/${id}`) });
  say(approve ? "KYC approved." : "KYC rejected.");
});
export const revealId = (id) => guarded(async () => {
  set({ revealedId: (await post(`staff/${id}/kyc/reveal-id`)).id_number });
  say(`Full ID number: ${vm.revealedId}`);
});
export async function loadKycImage(id, which) {
  let out = null;
  await guarded(async () => { out = await ask(ef.image(id, which)); });
  return out && URL.createObjectURL(new Blob([out.bytes], { type: out.type }));
}
export const openMap = (lat, lng) => ef.openMap(lat, lng);

// ---------------------------------------------------------------- team accounts

export const loadTeam = () => guarded(async () => set({ team: (await get("team")).team }));
export const createStaff = (person) => guarded(async () => {
  await post("staff", person);
  set({ team: (await get("team")).team });
  back();
  say(`${person.role === "CEO" ? "General Manager" : person.role === "MANAGER" ? "Production Manager" : "Cashier"} account created. They can sign in now.`);
});
export const resetPassword = (id, password) => guarded(async () => {
  await post(`staff/${id}/reset-password`, { password });
  say("Password changed. They are signed out and must use the new password.");
});
export const setActive = (id, active) => guarded(async () => {
  await post(`staff/${id}/active`, { active });
  set({ team: (await get("team")).team });
  say(active ? "Account is active again." : "Account suspended and signed out.");
});

// ---------------------------------------------------------------- CEO setup

export const loadPayclaim = () => guarded(async () => set({ payclaim: await get("settings/payclaim") }));
export const savePayclaim = (api_key, webhook_secret, receiving_number) => guarded(async () => {
  set({ payclaim: await post("settings/payclaim", { api_key: api_key.trim(), webhook_secret: webhook_secret.trim(), receiving_number: receiving_number.trim() }) });
  say("Saved. Now press Test connection.");
});
const test = (path) => guarded(async () => {
  const r = await post(path);
  say(r.ok ? r.message : `Not working yet. ${r.message}`);
});
export const testPayclaim = () => test("settings/payclaim/test");
export const loadEmail = () => guarded(async () => set({ emailStatus: await get("settings/email") }));
export const saveEmail = (v) => guarded(async () => {
  set({ emailStatus: await post("settings/email", {
    gmail_user: (v.gmailUser || "").trim(),
    gmail_app_password: (v.gmailPass || "").trim(),
    api_key: (v.key || "").trim(),
    sender: (v.sender || "").trim(),
    ceo_email: (v.mine || "").trim(),
  }) });
  say("Saved. Now press Send a test email.");
});
export const testEmail = () => test("settings/email/test");

// ---------------------------------------------------------------- unmatched payments

export const loadUnmatched = () => guarded(async () => set({ unmatched: (await get("payments/unmatched")).payments }));
export const resolveUnmatched = (id, note) => guarded(async () => {
  await post(`payments/unmatched/${id}/resolve`, { note });
  set({ unmatched: (await get("payments/unmatched")).payments });
  say("Marked as settled.");
});

// ---------------------------------------------------------------- forgotten passwords

export const forgotPassword = (username, role) => guarded(async () => say((await post("auth/forgot", { username: username.trim(), role })).message));
export const resetWithCode = (username, code, password) => guarded(async () => {
  const r = await post("auth/reset", { username: username.trim(), code: code.trim(), password });
  resetTo("Login");
  say(r.message);
});
const requests = async () => set({ resetRequests: (await get("resets")).requests });
export const loadResetRequests = () => guarded(requests);
export const approveReset = (id) => guarded(async () => { say((await post(`resets/${id}/approve`)).message); await requests(); });
export const setPasswordForRequest = (id, password) => guarded(async () => {
  say((await post(`resets/${id}/set-password`, { password })).message);
  await requests();
});
export const denyReset = (id) => guarded(async () => { await post(`resets/${id}/deny`); await requests(); say("Request declined."); });

// ---------------------------------------------------------------- products and stock

const products = async () => set({ products: (await get("products")).products });
const stockRequests = async () => set({ stockRequests: (await get("stock/requests")).requests });
const alerts = async () => {
  try { set({ stockAlerts: (await get("stock/alerts")).alerts, stockAlertsError: null }); } catch (e) {
    if (e.status === 401) throw e;
    set({ stockAlertsError: e.message });
  }
};
export const loadProducts = () => guarded(products);
export const loadStock = () => guarded(async () => { await Promise.all([products(), stockRequests(), alerts()]); });
export const loadStockAlerts = () => guarded(alerts);
export const approveStock = (id, counted) => guarded(async () => {
  await post(`stock/requests/${id}/approve`, counted.trim() ? { quantity: counted.trim() } : {});
  await Promise.all([products(), stockRequests(), alerts()]);
  say("Approved. The stock can now be sold.");
});
export const withdrawStock = (id, note) => guarded(async () => {
  await post(`stock/requests/${id}/withdraw`, { note: note.trim() });
  await stockRequests();
  say("Pending record withdrawn. You can submit a corrected record.");
});
export const rejectStock = (id, note) => guarded(async () => {
  await post(`stock/requests/${id}/reject`, { note: note.trim() });
  await stockRequests();
  say("Rejected. The manager can see your reason.");
});
export const createProduct = (name, unit, price, low_level) => guarded(async () => {
  await post("products", { name, unit, price: price.trim(), low_level: low_level.trim() });
  await products();
  say("Product added.");
});
export const updateProduct = (id, { price, low, active }) => guarded(async () => {
  const b = {};
  if (price?.trim()) b.price = price.trim();
  if (low?.trim()) b.low_level = low.trim();
  if (active !== undefined) b.active = active;
  await post(`products/${id}`, b);
  await products();
  say("Saved.");
});
export const loadDaily = (date) => guarded(async () => set({ daily: (await get("stock/daily", { date })).products }));
export const submitProduction = (date, note, lines) => guarded(async () => {
  const r = await post("stock/production", { date, note: note.trim(), lines });
  back();
  say(r.message);
});
export const downloadReport = (which, from, to) => guarded(async () => {
  const file = await ask(ef.report(which, from.trim(), to.trim()));
  if (file) say(`Report saved: ${file}`);
});

// ---------------------------------------------------------------- credit

export const loadCredit = (q = "") => guarded(async () => set({ creditSales: (await get("credit", q.trim() ? { q: q.trim() } : {})).sales }));
export const loadCreditSale = (id) => guarded(async () => set({ sale: await get(`credit/${id}`) }));
const creditPaid = (first) => say(vm.sale.status === "PAID" ? `${first} The balance is cleared.` : `${first} GHS ${vm.sale.outstanding} still owed.`);
export const creditCash = (id, value) => guarded(async () => {
  set({ sale: await post(`credit/${id}/pay/cash`, { amount: value.trim() }) });
  creditPaid("Payment recorded.");
});
export const creditMomo = (id, txn, value) => guarded(async () => {
  set({ sale: await post(`credit/${id}/pay/momo-claim`, { transaction_id: txn.trim(), amount: value.trim() }) });
  creditPaid("Mobile Money verified.");
});
export const loadCreditSummary = () => guarded(async () => set({ creditSummary: await get("credit/summary") }));
export const loadCreditSettings = () => guarded(async () => set({ creditSettings: await get("settings/credit") }));
export const saveCreditSettings = (v) => guarded(async () => {
  set({ creditSettings: await post("settings/credit", { credit_limit: (v.limit ?? "").trim(), credit_overdue_days: (v.overdueDays ?? "").trim() }) });
  say("Saved. New credit sales now follow these limits.");
});
export const totalOf = (rows, field) => two(rows.reduce((sum, r) => sum + amount(r[field]), 0));

// ---------------------------------------------------------------- expenses

export const loadExpenses = (from, to) => guarded(async () => set({ expenses: (await get("expenses", { from: from.trim(), to: to.trim() })).expenses }));
export const loadExpenseOptions = () => guarded(async () => { if (!vm.expenseOptions) set({ expenseOptions: await get("expenses/options") }); });
export const recordExpense = (b) => guarded(async () => {
  const r = await post("expenses", b);
  back();
  say(r.message);
});
export const voidExpense = (id, reason, from, to) => guarded(async () => {
  await post(`expenses/${id}/void`, { reason: reason.trim() });
  set({ expenses: (await get("expenses", { from, to })).expenses });
  say("Entry voided. It stays in the records, marked as voided.");
});

// ---------------------------------------------------------------- flocks (birds)

const flocks = async () => {
  const [f, r] = await Promise.all([get("flocks"), get("flocks/requests")]);
  set({ flocks: f.flocks, flockRequests: r.requests });
};
export const loadFlocks = () => guarded(flocks);
export const loadFlockApprovals = () => guarded(async () => { await Promise.all([flocks(), products()]); });
const flockDayLoads = new Map();
export const loadFlockDay = (date) => {
  const request = Symbol(date);
  flockDayLoads.set(date, request);
  const session = vm.me?.user.id;
  // Keep other dates keyed separately. A late response for today must never replace yesterday.
  const cached = { ...vm.flockDays };
  delete cached[date];
  set({ flockDays: cached });
  return guarded(async () => {
    const { flocks } = await get("flocks/daily", { date });
    if (flockDayLoads.get(date) === request && session === vm.me?.user.id) {
      set({ flockDay: flocks, flockDays: { ...vm.flockDays, [date]: flocks } });
      flockDayLoads.delete(date);
    }
  });
};
export const createFlock = (name, breed, birds, placed_date) => guarded(async () => {
  await post("flocks", { name: name.trim(), breed: breed.trim(), birds: birds.trim(), placed_date });
  await flocks();
  say("Flock added.");
});
export const setFlockActive = (id, active) => guarded(async () => {
  await post(`flocks/${id}`, { active });
  await flocks();
  say(active ? "Flock is active again." : "Flock closed. Its history stays in the records.");
});
export const removeFlock = (id, reason) => guarded(async () => {
  await post(`flocks/${id}`, { remove: true, reason: reason.trim() });
  set({ flockDay: [], flockDays: {} });
  await flocks();
  say("Flock removed from farm records.");
});
export const submitFlockRecord = (date, note, lines) => guarded(async () => {
  const r = await post("flocks/record", { date, note: note.trim(), lines });
  const cached = { ...vm.flockDays }; delete cached[date];
  set({ flockDays: cached, flockDay: [] });
  back();
  say(r.message);
});
export const approveFlock = (id, changes) => guarded(async () => {
  const r = await post(`flocks/requests/${id}/approve`, changes);
  const message = `The bird count is updated. ${r?.message || "Approved."}`;
  set({ flockDays: {}, flockDay: [] });
  try { await Promise.all([flocks(), products(), stockRequests(), alerts()]); say(message); }
  catch { say(message + " Refresh to see the latest balances."); }
});
export const withdrawFlock = (id, note) => guarded(async () => {
  await post(`flocks/requests/${id}/withdraw`, { note: note.trim() });
  await flocks();
  say("Pending record withdrawn. You can submit a corrected record.");
});
export const rejectFlock = (id, note) => guarded(async () => {
  await post(`flocks/requests/${id}/reject`, { note: note.trim() });
  await flocks();
  say("Rejected. The manager can see your reason.");
});
export const loadFlockFeed = (id) => guarded(async () => set({ flockFeed: await get(`flocks/${id}/feed`) }));
export const recordFeed = (id, kg, cost, date, note) => guarded(async () => {
  await post(`flocks/${id}/feed`, { kg: kg.trim(), cost: cost.trim(), record_date: date.trim(), note: note.trim() });
  set({ flockFeed: await get(`flocks/${id}/feed`) });
  say("Feed recorded.");
});
export const loadFlockEnvironment = (id) => guarded(async () => set({ flockEnvironment: await get(`flocks/${id}/environment`) }));
export const recordEnvironment = (id, b) => guarded(async () => {
  await post(`flocks/${id}/environment`, b);
  set({ flockEnvironment: await get(`flocks/${id}/environment`) });
  say("Water and conditions recorded.");
});
export const loadFlockInsights = (id) => guarded(async () => {
  set({ flockInsights: null });
  const session = vm.me;
  const data = await get(`flocks/${id}/insights`);
  if (vm.me === session) set({ flockInsights: data });
});
const changeInsight = (id, path, body, message) => guarded(async () => {
  const session = vm.me;
  await post(`flocks/${id}/${path}`, body);
  if (vm.me !== session) return;
  say(message);
  try {
    const data = await get(`flocks/${id}/insights`);
    if (vm.me === session) set({ flockInsights: data });
  } catch { if (vm.me === session) say(message + " Refresh the page to see it."); }
});
export const recordOperation = (id, body) => changeInsight(id,"operations",body,"Farm activity recorded.");
export const resolveOperation = (id, entry, resolution) => changeInsight(id,`operations/${entry}/resolve`,{resolution},"Follow-up resolved.");
export const saveTargets = (id, body) => changeInsight(id,"targets",body,"Performance targets saved.");
export const loadFlockHealth = (id) => guarded(async () => set({ flockHealth: await get(`flocks/${id}/health`) }));
export const recordHealth = (id, b) => guarded(async () => {
  await post(`flocks/${id}/health`, b);
  set({ flockHealth: await get(`flocks/${id}/health`) });
  say("Health record saved.");
});
export const loadFlockWeight = (id) => guarded(async () => set({ flockWeight: await get(`flocks/${id}/weight`) }));
export const recordWeight = (id, grams, sample, date, note) => guarded(async () => {
  await post(`flocks/${id}/weight`, { grams: grams.trim(), sample: sample.trim(), record_date: date.trim(), note: note.trim() });
  set({ flockWeight: await get(`flocks/${id}/weight`) });
  say("Weight recorded.");
});
export const loadFlockProfit = (id) => guarded(async () => set({ flockProfit: await get(`flocks/${id}/profit`) }));
export const loadFlockPrices = () => guarded(async () => set({ flockPrices: await get("settings/flock-prices") }));
export const saveFlockPrices = (egg, bird) => guarded(async () => {
  set({ flockPrices: await post("settings/flock-prices", { egg_crate_price: egg.trim(), bird_price: bird.trim() }) });
  say("Saved. Per-flock profit now uses these prices.");
});
export const changeRole = (id, role, reportsTo = null) => guarded(async () => {
  await post(`staff/${id}/role`, { role, ...(role === "CASHIER" ? { reports_to: reportsTo } : {}) });
  set({ team: (await get("team")).team });
  say("Role changed.");
});

