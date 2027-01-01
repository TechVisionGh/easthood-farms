// Every screen of the Android app, for the desktop. Names and wording match the Kotlin screens.
import { html, useEffect, useRef, useState } from "./vendor/htm-preact.js";
import * as V from "./vm.js";
import {
  amount, beforeDot, cents, crateEggs, dailyProductionPercent, eggCrates, eventLabel, isDate, kycLabel, methodLabel, minutesLabel, prettyTime, reasonLabel, receiptText, stockQuantity,
  requestLabel, roleLabel, secretLabel, statusLabel, times, today, two, whole,
} from "./format.js";
import {
  Actions, Btn, Card, Check, Dialog, Field, Grid, KeyValue, Logo, MetricTiles, Page, Picker, Radios, Section, ShowToggle, useForm, useLoad,
} from "./ui.js";
const { vm } = V;
const free = () => vm.busy === 0;
const ROLES = [["CASHIER", "Cashier"], ["MANAGER", "Production Manager"], ["CEO", "General Manager"]];
const form = (submit) => (e) => { e.preventDefault(); submit(); };

// ------------------------------------------------------------------ sign in

function Login() {
  const b = vm.boot ?? {};
  const [v, bind, , set] = useForm({ username: b.lastUsername ?? "", password: "", role: b.lastRole ?? "CASHIER" });
  const ready = free() && v.username.trim() && v.password && b.configured;
  return html`<${Page} title="Eastward Farms" showBack=${false}>
    <div class="login-layout">
      <div class="login-brand"><${Logo} size="104" described /><p class="login-brand-title">Poultry farm management</p>
        <p>Flocks, production, stock, payments and staff records in one workspace.</p></div>
      <div class="login-form">
      ${!b.configured && html`<p class="error">This build has no server address yet. Rebuild the app with your backend address (see README).</p>`}
      <form onSubmit=${form(() => ready && V.login(v.username, v.password, v.role))}>
        <${Radios} legend="Sign in as" options=${ROLES} value=${v.role} onChange=${(role) => set({ role })} />
        <${Field} label="Username" ...${bind("username")} autocomplete="username" />
        <${Field} label="Password" type="password" ...${bind("password")} autocomplete="current-password" />
        <${Actions}><${Btn} submit enabled=${ready}>Sign in<//><//>
      </form>
      <${Actions}>
        <${Btn} secondary onClick=${() => V.go("ForgotPassword")}>Forgot my password<//>
        <${Btn} secondary onClick=${() => V.go("ResetWithCode")}>I have a reset code<//>
      <//>
      <p class="hint">You stay signed in on this computer until you choose Sign out. Each account works on one device at a time, so signing in here signs you out on your phone.</p>
      <p class="hint">App version ${b.version}</p>
    </div></div><//>`;
}

function ForgotPassword() {
  const [v, bind, , set] = useForm({ username: "", role: "CASHIER" });
  const ceo = v.role === "CEO";
  return html`<${Page} title="Forgot my password"><div class="narrow">
    <${Radios} legend="Who are you?" options=${ROLES} value=${v.role} onChange=${(role) => set({ role })} />
    <p>${ceo ? "A reset code will be emailed to the recovery email saved in Email setup. It works for 30 minutes."
      : "Your request goes to the CEO. Nothing is sent until the CEO approves it. The CEO then gives you a code to use under I have a reset code."}</p>
    <${Field} label="Username" ...${bind("username")} />
    <${Actions}>
      <${Btn} enabled=${free() && v.username.trim()} onClick=${() => V.forgotPassword(v.username, v.role)}>${ceo ? "Email me a code" : "Ask the CEO to approve"}<//>
      <${Btn} secondary onClick=${() => { V.back(); V.go("ResetWithCode"); }}>I already have a code<//>
    <//></div><//>`;
}

function ResetWithCode() {
  const [v, bind] = useForm({ username: "", code: "", password: "" });
  const [show, setShow] = useState(false);
  return html`<${Page} title="Reset with a code"><div class="narrow">
    <p>Enter your username, the code you were given and a new password of at least 10 characters.</p>
    <${Field} label="Username" ...${bind("username")} />
    <${Field} label="Reset code (like ABCD-2345)" ...${bind("code")} />
    <${Field} label="New password" type=${show ? "text" : "password"} ...${bind("password")} autocomplete="new-password" />
    <${ShowToggle} checked=${show} onChange=${setShow} />
    <${Actions}><${Btn} enabled=${free() && v.username.trim() && v.code.trim() && v.password.length >= 10}
      onClick=${() => V.resetWithCode(v.username, v.code, v.password)}>Change password<//><//></div><//>`;
}

// ------------------------------------------------------------------ my work: KYC, consent, clock in

const LocationHelp = () => html`<${Btn} secondary onClick=${() => ef.openLocationSettings()}>Open Windows location settings<//>`;
const everyMinutes = () => Math.max(1, Math.floor(vm.me.policy.ping_interval_seconds / 60));

function AppLockToggle() {
  const [pin, setPin] = useState("");
  const [show, setShow] = useState(false);
  return html`<${Section} title="App lock">
    <p>Lock the app when it is opened, or when you come back after a short time away. Unlock with Windows Hello, or with a PIN you set here.</p>
    ${vm.helloAvailable && html`<${Check} label="Lock with Windows Hello (fingerprint, face or PIN)" checked=${vm.lockOn} onChange=${V.turnLock} />`}
    <p>App PIN: ${vm.hasPin ? "set" : "not set"}. A PIN works even on a computer with no fingerprint.</p>
    <${Field} label=${vm.hasPin ? "New PIN (4 to 8 digits)" : "Set a PIN (4 to 8 digits)"} type=${show ? "text" : "password"}
      value=${pin} onInput=${(e) => setPin(e.target.value.replace(/\D/g, "").slice(0, 8))} />
    <${ShowToggle} checked=${show} onChange=${setShow} />
    <${Btn} enabled=${free() && pin.length >= 4} onClick=${async () => { await V.setPin(pin); setPin(""); }}>${vm.hasPin ? "Change PIN" : "Set PIN"}<//>
    ${vm.hasPin && html`<${Btn} secondary enabled=${free()} onClick=${V.clearPin}>Remove PIN<//>`}<//>`;
}

function CashierHome() {
  const { me } = vm;
  return html`<${Page} title=${`My work, ${me.user.name}`} showBack=${false}>
    <p>Clock in to start work and record sales.</p>
    <${Grid}>
      <${Section} title="Clock in">
        ${me.clocked_in
          ? html`<p>You clocked in at ${prettyTime(me.clock_in_at)}.</p>
              <${Btn} onClick=${V.showPos}>Go to POS<//><${Btn} secondary enabled=${free()} onClick=${V.clockOut}>Clock out<//>`
          : html`<${Btn} enabled=${free()} onClick=${V.clockIn}>Clock in<//>`}
      <//>
      <${AppLockToggle} />
    <//><//>`;
}

/** Clock in and out for managers. */
function MyShift() {
  const { me } = vm;
  return html`<${Section} title="My shift">
    <p>Your clock-in and clock-out times are visible to the General Manager.</p>
    ${me.clocked_in
      ? html`<p>You clocked in at ${prettyTime(me.clock_in_at)}.</p><${Btn} enabled=${free()} onClick=${V.clockOut}>Clock out<//>`
      : html`<${Btn} enabled=${free()} onClick=${V.clockIn}>Clock in<//>`}
  <//>`;
}

// ------------------------------------------------------------------ KYC form

/** Decodes a picture to a drawable of known size, trying two ways so odd files still open. */
async function decodePicture(source) {
  try {
    const bmp = await createImageBitmap(source, { imageOrientation: "from-image" });
    return { draw: bmp, width: bmp.width, height: bmp.height };
  } catch {
    // Fall back to an <img> element, which reads some files createImageBitmap refuses.
    const url = URL.createObjectURL(source);
    try {
      const img = new Image();
      await new Promise((ok, fail) => { img.onload = ok; img.onerror = () => fail(new Error("decode")); img.src = url; });
      if (!img.naturalWidth) throw new Error("decode");
      return { draw: img, width: img.naturalWidth, height: img.naturalHeight };
    } finally {
      URL.revokeObjectURL(url);
    }
  }
}

/** Straightens the picture, shrinks it to at most 1600 pixels and makes a JPEG, like the phone app. */
async function toJpeg(source) {
  const pic = await decodePicture(source);
  const scale = Math.min(1, 1600 / Math.max(pic.width, pic.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(pic.width * scale));
  canvas.height = Math.max(1, Math.round(pic.height * scale));
  const g = canvas.getContext("2d");
  g.fillStyle = "#fff";
  g.fillRect(0, 0, canvas.width, canvas.height);
  g.drawImage(pic.draw, 0, 0, canvas.width, canvas.height);
  return new Promise((done, fail) => canvas.toBlob((b) => (b ? done(b) : fail(new Error("encode"))), "image/jpeg", 0.85));
}

function Camera({ title, onPhoto, onClose }) {
  const video = useRef();
  const [state, setState] = useState("Starting the camera.");
  useEffect(() => {
    let stream, gone = false;
    navigator.mediaDevices.getUserMedia({ video: { width: { ideal: 1600 } } }).then(async (s) => {
      stream = s;
      if (gone) return s.getTracks().forEach((t) => t.stop());
      video.current.srcObject = s;
      await video.current.play();
      setState("The camera is on.");
    }).catch(() => setState("The camera could not be opened. Close this and choose a picture file instead."));
    return () => { gone = true; stream?.getTracks().forEach((t) => t.stop()); };
  }, []);
  return html`<${Dialog} title=${title} onClose=${onClose}>${(close) => html`
    <p role="status">${state}</p>
    <video ref=${video} muted playsinline aria-label="Camera picture"></video>
    <${Actions}>
      <${Btn} enabled=${state === "The camera is on."} onClick=${async () => { onPhoto(await toJpeg(video.current)); close(); }}>Take photo<//>
      <${Btn} secondary onClick=${close}>Cancel<//>
    <//>`}<//>`;
}

function PhotoPicker({ title, photo, onPhoto }) {
  const [camera, setCamera] = useState(false);
  const [preview, setPreview] = useState(null);
  const file = useRef();
  useEffect(() => {
    if (!photo) return;
    const url = URL.createObjectURL(photo);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [photo]);
  const added = (blob) => { onPhoto(blob); V.say(`${title}: photo added.`); };
  return html`<${Section} title=${title}>
    <p>${photo ? "Photo added." : "No photo yet."}</p>
    ${photo && preview && html`<img class="photo" src=${preview} alt=${`${title}, as it will be sent`} />`}
    <${Btn} secondary onClick=${() => setCamera(true)}>Take photo with the camera<//>
    <${Btn} secondary onClick=${() => file.current.click()}>Choose a picture file<//>
    <input type="file" accept="image/*" hidden ref=${file} aria-label=${title} onChange=${async (e) => {
      const f = e.currentTarget.files[0];
      e.currentTarget.value = "";
      if (!f) return;
      try { added(await toJpeg(f)); } catch { V.say("That file could not be read as a picture. Use the camera button, or choose a clear JPEG or PNG (an iPhone HEIC photo won't open here)."); }
    }} />
    ${camera && html`<${Camera} title=${title} onPhoto=${added} onClose=${() => setCamera(false)} />`}<//>`;
}

function Kyc() {
  const [v, bind, , set] = useForm({
    legal_name: "", date_of_birth: "", residential_address: "", emergency_contact_name: "", emergency_contact_phone: "",
    id_type: "Ghana Card", id_number: "",
  });
  const [idPhoto, setId] = useState(null);
  const [selfie, setSelfie] = useState(null);
  const complete = Object.values(v).every((x) => x.trim()) && idPhoto && selfie;
  const submit = async () => {
    const fields = Object.fromEntries(Object.entries(v).map(([k, x]) => [k, x.trim()]));
    V.submitKyc(fields, new Uint8Array(await idPhoto.arrayBuffer()), new Uint8Array(await selfie.arrayBuffer()));
  };
  return html`<${Page} title="KYC details">
    <p>Your manager reviews this. The ID number is stored encrypted, and the photos can be seen only by your supervisors.</p>
    <${Grid}><${Section} title="Your details">
      <${Field} label="Full legal name" ...${bind("legal_name")} />
      <${Field} label="Date of birth (YYYY-MM-DD)" ...${bind("date_of_birth")} />
      <${Field} label="Residential address" ...${bind("residential_address")} />
      <${Field} label="Emergency contact name" ...${bind("emergency_contact_name")} />
      <${Field} label="Emergency contact phone" type="tel" ...${bind("emergency_contact_phone")} />
      <${Radios} legend="ID type" options=${["Ghana Card", "Voter ID", "Passport"].map((t) => [t, t])} value=${v.id_type} onChange=${(id_type) => set({ id_type })} />
      <${Field} label="ID number" ...${bind("id_number")} />
    <//>
    <${PhotoPicker} title="Photo of the ID (front)" photo=${idPhoto} onPhoto=${setId} />
    <${PhotoPicker} title="Selfie" photo=${selfie} onPhoto=${setSelfie} /><//>
    ${!complete && html`<p>Fill in every field and add both photos to continue.</p>`}
    <${Actions}><${Btn} enabled=${complete && free()} onClick=${submit}>Submit for review<//><//><//>`;
}

// ------------------------------------------------------------------ till

const Row = ({ onClick, title, children }) =>
  html`<li><button class="row" onClick=${onClick}><strong>${title}</strong>${children}</button></li>`;

function Pos() {
  useLoad(V.loadSales);
  return html`<${Page} title="Point of sale">
    <p>On shift since ${prettyTime(vm.me.clock_in_at)}.</p>
    <${Actions}>
      <${Btn} onClick=${() => V.go("NewSale")}>New sale<//>
      <${Btn} secondary onClick=${() => V.go("CreditList")}>Credit customers: record a payment<//>
      <${Btn} secondary enabled=${free()} onClick=${V.clockOut}>Clock out<//>
    <//>
    <h2>This shift</h2>
    ${vm.sales.length === 0 && free() && html`<p>No sales yet this shift.</p>`}
    <ul class="rows">${vm.sales.map((s) => html`<${Row} key=${s.id} title=${s.reference} onClick=${() => V.go(s.is_credit ? "CreditDetail" : "SaleDetail", { id: s.id })}>
      <span>GHS ${s.total}, ${statusLabel(s.status)}</span><//>`)}</ul>
    <${Actions}><${Btn} secondary onClick=${V.loadSales}>Refresh list<//><//><//>`;
}

function NewSale() {
  useLoad(V.loadProducts);
  const [q, setQ] = useState({});
  const [v, bind] = useForm({ customer: "", phone: "" });
  const [credit, setCredit] = useState(false);
  const picked = vm.products.filter((p) => amount(q[p.id]) > 0);
  const total = picked.reduce((sum, p) => sum + times(amount(q[p.id]), amount(p.price)), 0);
  const bad = Object.values(q).some((t) => t.trim() && cents(t) === null);
  return html`<${Page} title="New sale">
    <p>Choose what the customer is buying. Prices are set by the CEO and only stock the CEO approved is listed.</p>
    ${vm.products.length === 0 && free() && html`<p><strong>There is nothing in stock to sell right now. Ask your manager to record stock and the CEO to approve it.</strong></p>`}
    <${Grid}>${vm.products.map((p) => html`<${Card} key=${p.id} title=${p.name}>
      <p>GHS ${p.price} per ${p.unit}. ${stockQuantity(p, p.available, p.available_eggs)} in stock.</p>
      <${Field} label=${`Quantity of ${p.name} (${p.unit})`} mode="decimal" value=${q[p.id] ?? ""} onInput=${(t) => setQ((o) => ({ ...o, [p.id]: t }))} /><//>`)}<//>
    <p class="total" role="status">Total: GHS ${two(total)}</p>
    ${bad && html`<p class="error">A quantity is not a number.</p>`}
    <div class="narrow left">
      <${Check} label="Credit sale: the customer pays later" checked=${credit} onChange=${setCredit} />
      <${Field} label=${credit ? "Customer name (required)" : "Customer name (optional)"} ...${bind("customer")} />
      <${Field} label=${credit ? "Customer phone (required)" : "Customer phone (optional)"} type="tel" ...${bind("phone")} />
      ${credit && html`<p>The goods are recorded as owed. You can record the customer's payments later under Credit customers.</p>`}
      <${Actions}><${Btn} enabled=${total > 0 && !bad && free() && (!credit || (v.customer.trim() && v.phone.trim()))}
        onClick=${() => V.createSale(picked.map((p) => ({ product_id: p.id, quantity: q[p.id].trim() })), v.customer, v.phone, credit)}>
        ${credit ? "Record credit sale" : "Continue to payment"}<//><//>
    </div><//>`;
}

// ------------------------------------------------------------------ sale and payment

const Items = ({ sale }) => html`<ul class="plain">${sale.items.map((i, n) =>
  html`<li key=${n}>${i.description}: ${i.quantity} x ${i.unit_price} = ${i.line_total}</li>`)}</ul>`;

function SaleDetail({ id }) {
  useLoad(() => V.loadSale(id), [id]);
  const sale = vm.sale?.id === id ? vm.sale : null;
  const pending = V.pendingPayment(sale);
  const code = pending?.method === "MOMO_REFERENCE" ? pending.code : null;
  // While a code is waiting, keep asking our own server. It learns about the payment from the webhook.
  useEffect(() => (code ? V.pollWhilePending(id) : undefined), [code, id]);
  if (!sale) return html`<${Page} title="Sale"><p>Loading sale...</p><//>`;
  return html`<${Page} title=${sale.reference}>
    <p class="total">Status: ${statusLabel(sale.status)}</p>
    <${Grid}>
      <${Section} title="Items"><${Items} sale=${sale} />
        <${KeyValue} rows=${[["Total (GHS)", sale.total], ["Paid (GHS)", sale.paid], ["Still due (GHS)", sale.outstanding]]} /><//>
      ${sale.status === "OPEN" && (code ? html`<${MomoCode} sale=${sale} payment=${pending} />`
        : pending ? html`<${Section} title="Checking payment">
            <p>A Mobile Money transaction ID is being checked with the provider. Refresh in a moment.</p>
            <${Btn} secondary onClick=${() => V.loadSale(id)}>Refresh<//><//>`
        : html`<${PaymentChoices} sale=${sale} />`)}
      ${sale.payments.length > 0 && html`<${Section} title="Payment attempts"><ul class="plain">${sale.payments.map((p) => html`<li key=${p.id}>
        <strong>${methodLabel(p.method)}: GHS ${p.amount} (${statusLabel(p.status)})</strong>
        ${p.method === "CASH" && html`<br />Received ${p.amount_tendered}, change ${p.change_given}`}
        ${p.failure_reason && html`<br />${p.failure_reason}`}</li>`)}</ul><//>`}
    <//>
    ${sale.status === "PAID" && html`<${Actions}><${Btn} onClick=${() => V.go("Receipt", { id })}>Open receipt<//><//>`}<//>`;
}

function MomoCode({ sale, payment }) {
  const number = vm.me.policy.receiving_number || "the shop's MoMo number";
  return html`<${Section} title="Waiting for Mobile Money payment">
    <p>Tell the customer: send GHS ${payment.amount} by MTN MoMo or Telecel Cash to ${number}, and type this code as the reference.</p>
    <p class="code"><span aria-hidden="true">${payment.code}</span><span class="sr">Reference code: ${payment.code.split("").join(", ")}</span></p>
    <p>Valid until ${prettyTime(payment.expires_at)}. It works only for this exact amount. This screen updates by itself. Do not hand over goods until it says Paid.</p>
    <${Btn} secondary enabled=${free()} onClick=${() => V.recheckMomo(sale.id)}>Check now<//>
    <${Btn} secondary enabled=${free()} onClick=${() => V.cancelMomo(sale.id)}>Cancel code<//><//>`;
}

function PaymentChoices({ sale }) {
  const [v, bind, , set] = useForm({ tendered: "", txn: "" });
  const got = cents(v.tendered);
  const due = amount(sale.outstanding);
  const change = got === null ? "Change to give: enter the amount received."
    : got < due ? `Not enough. Still short by GHS ${two(due - got)}.` : `Change to give: GHS ${two(got - due)}`;
  const cashReady = got !== null && got >= due && free();
  return html`
    <${Section} title="Pay with cash"><form onSubmit=${form(() => cashReady && V.payCash(sale.id, v.tendered.trim()))}>
      <${Field} label="Amount received (GHS)" mode="decimal" ...${bind("tendered")} />
      <p role="status">${change}</p>
      <${Btn} submit enabled=${cashReady}>Record cash payment<//></form><//>
    <${Section} title="Pay with Mobile Money (customer uses a code)">
      <p>Creates a one-time code for GHS ${sale.outstanding}. The customer sends the money with the code as the reference, and this screen confirms it automatically.</p>
      <${Btn} enabled=${free()} onClick=${() => V.startMomoCode(sale.id)}>Get Mobile Money code<//><//>
    <${Section} title="Customer already paid by Mobile Money (manual)">
      <p>Use this when the customer paid without a code. Type the transaction ID from their MoMo message. The system checks it with the provider; typing an ID does not by itself mark anything paid.</p>
      <${Field} label="Transaction ID (digits only)" mode="numeric" value=${v.txn} onInput=${(t) => set({ txn: t.replace(/\D/g, "") })} />
      <${Btn} enabled=${v.txn.length >= 6 && free()} onClick=${() => V.claimMomo(sale.id, v.txn)}>Verify and record payment<//><//>
    <${Section} title="Cancel"><p>The goods go back into stock.</p>
      <${Btn} secondary enabled=${free()} onClick=${() => V.cancelSale(sale.id)}>Cancel this sale<//><//>`;
}

function Receipt({ id }) {
  const [paper, setPaper] = useState("A5");
  useLoad(() => V.loadSale(id), [id]);
  const sale = vm.sale?.id === id ? vm.sale : null;
  if (sale?.status !== "PAID") return html`<${Page} title="Receipt"><p>Receipts are available for paid sales only.</p><//>`;
  const text = receiptText(sale);
  return html`<${Page} title="Receipt">
    <section class=${"card receipt receipt-" + paper} aria-label="Eastward Farms receipt"><${Logo} size="48" /><pre>${text}</pre><div class="receipt-print-only"><h2>Eastward Farms receipt</h2><p>Sale ${sale.reference} · ${prettyTime(sale.completed_at)}</p><table class="receipt-lines"><thead><tr><th>Item / quantity × price</th><th>Amount (GHS)</th></tr></thead><tbody>${sale.items.map((i) => html`<tr><td>${i.description}<div>${i.quantity} × ${i.unit_price}</div></td><td>${i.line_total}</td></tr>`)}</tbody><tfoot><tr><th>Total GHS</th><th>${sale.total}</th></tr></tfoot></table>${sale.payments.filter((p) => p.status === "SUCCESSFUL").map((p) => html`<p>${methodLabel(p.method)}: GHS ${p.amount}${p.method === "CASH" ? ` (received ${p.amount_tendered}, change ${p.change_given})` : ""}</p>`)}</div></section>
    <div class="field receipt-print-settings">
      <label for="receipt-paper-size">Receipt paper size</label>
      <select id="receipt-paper-size" value=${paper} onChange=${(e) => setPaper(e.currentTarget.value)}>
        <option value="A4">A4 (210 × 297 mm)</option>
        <option value="A5">A5 (148 × 210 mm)</option>
        <option value="80mm">80 mm thermal receipt</option>
        <option value="58mm">58 mm thermal receipt</option>
      </select>
      <p class="hint">Choose the paper loaded in your printer, then confirm the printer and paper size in its print dialog.</p>
    </div>
    <${Actions}>
      <${Btn} enabled=${free()} onClick=${() => V.print(paper)}>Print receipt<//>
      <${Btn} secondary onClick=${() => V.copy(text, "Receipt copied. Paste it into WhatsApp, a text message or an email.")}>Copy receipt to share<//>
      <${Btn} secondary onClick=${() => V.saveReceipt(sale, text)}>Save receipt as a file<//>
      <${Btn} secondary onClick=${V.showPos}>Back to POS<//>
    <//><//>`;
}

// ------------------------------------------------------------------ CEO and manager home

function DailySalesSummary() {
  const [date, setDate] = useState(today());
  const [refresh, setRefresh] = useState(0);
  const [result, setResult] = useState(null);
  const [failure, setFailure] = useState(null);
  const who = vm.me.user.id;
  useEffect(() => {
    let active = true;
    setResult(null); setFailure(null);
    if (isDate(date)) V.dailySales(date).then((r) => { if (active) setResult(r); }, () => { if (active) setFailure(date); });
    return () => { active = false; };
  }, [date, refresh, who]);
  const day = result?.date === date ? result : null;
  const eggs = (n) => `${Math.floor(n / 30)} crates ${n % 30} pieces (${n} eggs)`;
  return html`<${Section} title="Daily sales and history">
    <label for="daily-sales-date">Sales date</label>
    <input id="daily-sales-date" type="date" value=${date} max=${today()} onChange=${(e) => setDate(e.currentTarget.value)} />
    <${Actions}><${Btn} secondary onClick=${() => {setDate(today());setRefresh(n=>n+1);}}>Today<//><${Btn} secondary enabled=${isDate(date)} onClick=${()=>setRefresh(n=>n+1)}>Refresh sales<//><//>
    ${!isDate(date) ? html`<p>Choose a date to view sales.</p>` : failure === date ? html`<p role="alert">Sales data unavailable. Refresh to try again.</p>` : !day ? html`<p role="status">Loading daily sales…</p>` : html`
      <${MetricTiles} items=${[
        {label:"Total sales",value:"GHS "+day.sales_total,detail:day.sale_count+" completed or credit sales"},
        {label:"Cash received",value:"GHS "+day.cash_received},
        {label:"Mobile Money received",value:"GHS "+day.momo_received},
        {label:"Total money received",value:"GHS "+day.total_received},
        {label:"Credit sales booked",value:"GHS "+day.credit_sales},
        {label:"Total eggs sold",value:eggs(day.total_eggs)},
      ]} />
      <h3>Eggs sold by size</h3><ul class="plain">${["large","medium","small"].map(size=>html`<li><strong>${size[0].toUpperCase()+size.slice(1)} eggs</strong>: ${eggs(day.grades[size])}</li>`)}</ul>
      <h3>Products sold</h3>
      ${day.products.length ? html`<ul class="plain">${day.products.map(p=>html`<li><strong>${p.name}</strong>: ${p.eggs == null ? p.quantity+" "+(p.unit || "units") : eggs(p.eggs)}</li>`)}</ul>` : html`<p>No completed or credit sales on this date.</p>`}
      <p>Sales include credit booked on this date. Money received includes any credit repayments collected on this date. Cancelled sales are excluded.</p>
    `}
  <//>`;
}

function StaffList() {
  useLoad(V.loadHome);
  const overview = vm.overview;
  const waiting = vm.staff.filter((s) => s.kyc_status === "PENDING").length;
  return html`<${Page} title=${vm.isCeo ? "CEO home" : "Cashiers"} showBack=${false}>
    <section class="dashboard-banner" aria-label="Farm overview">
      <div><h2>Farm overview</h2><p>${vm.me.user.name} · ${vm.isCeo ? "General management" : "Production management"}</p></div>
      <p>${overview?.day ?? today()}</p>
    </section>
    ${overview ? html`<${MetricTiles} items=${[
      {label:"Live birds",value:overview.birds,detail:overview.houses == null ? "" : overview.houses + " active flocks"},
      {label:"Eggs recorded today",value:overview.eggs ?? (overview.dailyFlocks != null ? "Not recorded" : null),
        detail:overview.recorded == null ? "" : overview.recorded + " of " + overview.dailyFlocks + " flocks reported" + (overview.eggs == null ? "" : " · " + Math.floor(overview.eggs / 30) + " crates + " + overview.eggs % 30 + " loose eggs")},
      {label:vm.isCeo ? "Flock approvals" : "Your pending flock records",value:overview.pending,detail:"Awaiting approval",tone:overview.pending > 0 ? "attention" : ""},
      {label:"Stock alerts",value:overview.stockAlerts,detail:"At or below stock threshold",tone:overview.stockAlerts > 0 ? "attention" : ""},
      {label:"Staff on shift",value:overview.onShift,detail:overview.staffCount == null ? "" : "Of " + overview.staffCount + " assigned staff"},
      {label:"KYC reviews",value:overview.kycPending,detail:"Awaiting review",tone:overview.kycPending > 0 ? "attention" : ""},
    ]} />` : html`<p>Loading the farm overview…</p>`}
    ${vm.isCeo && html`<${DailySalesSummary} />`}
    ${overview && html`<${Section} title="Farm health and biosecurity alerts">
      ${overview.vaccines == null || overview.operations == null ? html`<p>Alerts unavailable. Refresh to try again.</p>` : html`
        <p>${overview.vaccines.length} vaccination reminders due within 7 days; ${overview.operations.reduce((n,r)=>n+r.open_count,0)} open follow-ups.</p>
        ${overview.vaccines.slice(0,20).map(a=>html`<${Btn} secondary onClick=${()=>V.go("FlockInsights",{id:a.flock_id})}>${a.flock}: ${a.name}, ${a.status.replaceAll("_"," ").toLowerCase()} (${a.date})<//>`)}
        ${overview.operations.slice(0,20).map(a=>html`<${Btn} secondary onClick=${()=>V.go("FlockInsights",{id:a.flock_id})}>${a.flock}: ${a.open_count} open biosecurity follow-ups<//>`)}
        ${overview.vaccines.length>20||overview.operations.length>20 ? html`<p>Open Birds to review the remaining flocks.</p>`:null}`}
    <//>`}
    <div class="dashboard-quick"><${Btn} onClick=${() => V.go("FlockApprovals")}>Approve daily production<//>
      <${Btn} secondary onClick=${() => V.jump("Stock")}>Review stock alerts<//>
      <${Btn} secondary onClick=${() => V.jump("Reports")}>Open farm reports<//></div>
    ${!vm.isCeo && html`<${Grid}><${MyShift} /><//>`}
    ${waiting > 0 && html`<p><strong>${waiting} KYC submission${waiting > 1 ? "s" : ""} waiting for your review.</strong></p>`}
    <h2>${vm.isCeo ? "Managers and cashiers" : "Your cashiers"}</h2>
    ${overview?.staffUnavailable && html`<p class="error">Staff records could not be loaded. Refresh to try again.</p>`}
    ${vm.staff.length === 0 && free() && overview && !overview.staffUnavailable && html`<p>${vm.isCeo ? "There are no managers or cashiers yet. Open Team and accounts to add them." : "No cashiers are assigned to you yet."}</p>`}
    <ul class="rows">${vm.staff.map((r) => {
      const manager = r.role === "MANAGER";
      return html`<${Row} key=${r.id} title=${manager ? `Manager ${r.name}` : r.name} onClick=${() => V.go("StaffDetail", { id: r.id })}>
        <span>${r.on_shift ? `On shift since ${prettyTime(r.clock_in_at)}` : "Off shift"}. </span>
        ${!manager && html`<span>KYC: ${kycLabel(r.kyc_status)}. </span>`}
        <//>`;
    })}</ul>
    <${Actions}><${Btn} secondary onClick=${V.loadHome}>Refresh<//><//>
    <${Grid}><${AppLockToggle} /><//><//>`;
}

function StaffDetail({ id }) {
  useLoad(() => V.loadStaffDetail(id), [id]);
  const [note, setNote] = useState("");
  const [photo, setPhoto] = useState(null);
  const d = vm.staffDetail?.id === id ? vm.staffDetail : null;
  if (!d) return html`<${Page} title="Staff member"><p>Loading...</p><//>`;
  const { kyc } = d;
  const view = async (which, title) => { const url = await V.loadKycImage(id, which); if (url) setPhoto({ title, url }); };
  return html`<${Page} title=${d.name}>
    <${Grid}>
      <${Section} title="Right now"><p><strong>${d.state}</strong></p>
        ${d.role !== "MANAGER" && html`<p>KYC: ${kycLabel(d.kyc_status)}</p>`}
      <//>
      ${kyc && html`<${Section} title="KYC">
        <p>Status: ${kycLabel(kyc.status)}</p><p>Legal name: ${kyc.legal_name}</p><p>Date of birth: ${kyc.date_of_birth ?? "-"}</p>
        <p>Address: ${kyc.address}</p><p>Emergency contact: ${kyc.emergency_contact}</p>
        <p>${kyc.id_type} number: ${vm.revealedId ?? `ends in ${kyc.id_last4}`}</p>
        <${Btn} secondary enabled=${free()} onClick=${() => V.revealId(id)}>Show full ID number (this is logged)<//>
        <${Btn} secondary enabled=${free()} onClick=${() => view("id", "ID photo")}>View ID photo<//>
        <${Btn} secondary enabled=${free()} onClick=${() => view("selfie", "Selfie")}>View selfie<//>
        ${kyc.status === "PENDING" && html`
          <${Field} label="Note (required if you reject)" value=${note} onInput=${setNote} />
          <${Btn} enabled=${free()} onClick=${() => V.decideKyc(id, true, note)}>Approve<//>
          <${Btn} danger enabled=${free() && note.trim()} onClick=${() => V.decideKyc(id, false, note)}>Reject<//>`}<//>`}
      <${Section} title="Shifts">${d.shifts.length === 0 && html`<p>No shifts yet.</p>`}
        <ul class="plain">${d.shifts.map((s, n) => html`<li key=${n}>${prettyTime(s.clock_in_at)} to ${s.clock_out_at ? prettyTime(s.clock_out_at) : "still on shift"} (${minutesLabel(s.minutes)})</li>`)}</ul><//>
    <//>
    ${photo && html`<${Dialog} title=${photo.title} onClose=${() => { URL.revokeObjectURL(photo.url); setPhoto(null); }}>${(close) => html`
      <img class="photo" src=${photo.url} alt=${`${photo.title} of ${d.name}`} /><${Actions}><${Btn} onClick=${close}>Close<//><//>`}<//>`}<//>`;
}

// ------------------------------------------------------------------ team

function Team() {
  useLoad(V.loadTeam);
  return html`<${Page} title="Team and accounts">
    ${vm.isCeo ? html`<${Actions}>
        <${Btn} onClick=${() => V.go("AddPerson", { role: "CEO" })}>Add a general manager<//>
        <${Btn} secondary onClick=${() => V.go("AddPerson", { role: "MANAGER" })}>Add a production manager<//>
        <${Btn} secondary onClick=${() => V.go("AddPerson", { role: "CASHIER" })}>Add a cashier<//><//>`
      : html`<p>Only the CEO can add managers and cashiers. Ask the CEO if someone new needs an account.</p>`}
    ${vm.team.length === 0 && free() && html`<p>Nobody has been added yet.</p>`}
    <ul class="rows">${vm.team.map((m) => html`<${Row} key=${m.id} title=${m.name} onClick=${() => V.go("TeamMember", { id: m.id })}>
      <span>${roleLabel(m.role)}, username ${m.username}. </span><span>${m.active ? "Active" : "Suspended"}</span><//>`)}</ul><//>`;
}

function TeamMember({ id }) {
  useLoad(() => { if (vm.team.length === 0) V.loadTeam(); });
  const m = vm.team.find((t) => t.id === id);
  const [password, setPassword] = useState("");
  const [show, setShow] = useState(false);
  const [newRole, setNewRole] = useState("");
  const [mgr, setMgr] = useState(null);
  const managers = vm.team.filter((t) => t.role === "MANAGER" && t.active && t.id !== id);
  if (!m) return html`<${Page} title="Account"><p>This account is not in the list. Go back and refresh.</p><//>`;
  return html`<${Page} title=${m.name}><${Grid}>
    <${Section} title="Account"><p>${roleLabel(m.role)}, username ${m.username}</p>
      ${m.branch && html`<p>Branch: ${m.branch}</p>`}
      <p>${m.active ? "Active" : "Suspended. They cannot sign in."}</p>
      <${Btn} danger=${m.active} enabled=${free()} onClick=${() => V.setActive(id, !m.active)}>${m.active ? "Suspend this account" : "Make active again"}<//><//>
    ${vm.isCeo && html`<${Section} title="Change role">
      <p>Move this person between the three roles. A General Manager can add and manage staff, like you.</p>
      <${Radios} legend="New role" options=${[["CASHIER", "Cashier"], ["MANAGER", "Production Manager"], ["CEO", "General Manager"]]} value=${newRole} onChange=${setNewRole} />
      ${newRole === "CASHIER" && html`<${Radios} legend="Reports to which production manager" options=${managers.map((mm) => [mm.id, mm.name])} value=${mgr} onChange=${setMgr} />`}
      <${Btn} enabled=${free() && newRole && newRole !== m.role && (newRole !== "CASHIER" || mgr)}
        onClick=${() => V.changeRole(id, newRole, newRole === "CASHIER" ? mgr : null)}>Change to ${roleLabel(newRole || m.role)}<//><//>`}
    <${Section} title="Set a new password">
      <p>They are signed out everywhere and must use the new password. Tell them in person.</p>
      <${Field} label="New password (10 or more characters)" type=${show ? "text" : "password"} value=${password} onInput=${setPassword} autocomplete="new-password" />
      <${ShowToggle} checked=${show} onChange=${setShow} />
      <${Btn} enabled=${free() && password.length >= 10} onClick=${() => { V.resetPassword(id, password); setPassword(""); }}>Change password<//><//>
  <//><//>`;
}

function AddPerson({ role }) {
  useLoad(V.loadTeam);
  const [v, bind] = useForm({ full_name: "", username: "", password: "", phone: "", branch: "Main" });
  const [manager, setManager] = useState(null);
  const [show, setShow] = useState(false);
  const cashier = role === "CASHIER";
  const managers = vm.team.filter((m) => m.role === "MANAGER" && m.active);
  const label = roleLabel(role).toLowerCase();
  const ready = v.full_name.trim() && v.username.trim().length >= 3 && v.password.length >= 10 && (!cashier || manager);
  return html`<${Page} title=${`Add a ${label}`}><${Grid}>
    <${Section} title="Details">
      <${Field} label="Full name" ...${bind("full_name")} />
      <${Field} label="Username for signing in" ...${bind("username")} />
      <${Field} label="Password (10 or more characters)" type=${show ? "text" : "password"} ...${bind("password")} autocomplete="new-password" />
      <${ShowToggle} checked=${show} onChange=${setShow} />
      <${Field} label="Phone number (optional)" type="tel" ...${bind("phone")} />
      <${Field} label="Branch" ...${bind("branch")} /><//>
    ${cashier && html`<${Section} title="Who does this cashier report to?">
      ${managers.length === 0 && free() && html`<p>Add a production manager first. Every cashier reports to one.</p>`}
      <${Radios} legend="Production manager" hideLegend options=${managers.map((m) => [m.id, m.name])} value=${manager} onChange=${setManager} /><//>`}<//>
    ${!ready && html`<p>Fill in the name, a username of 3 or more characters and a password of 10 or more${cashier ? ", and choose the production manager" : ""}.</p>`}
    <${Actions}><${Btn} enabled=${free() && ready} onClick=${() => V.createStaff({
      role, password: v.password, full_name: v.full_name.trim(), username: v.username.trim(), phone: v.phone.trim(), branch: v.branch.trim(),
      ...(cashier ? { reports_to: manager } : {}),
    })}>Create ${label} account<//><//><//>`;
}

// ------------------------------------------------------------------ CEO setup

function PaymentsSetup() {
  useLoad(V.loadPayclaim);
  const [v, bind, clear] = useForm({ key: "", secret: "", number: null });
  const [show, setShow] = useState(false);
  const c = vm.payclaim;
  if (!c) return html`<${Page} title="Payments setup"><p>Loading...</p><//>`;
  const type = show ? "text" : "password";
  return html`<${Page} title="Payments setup"><${Grid}>
    <${Section} title="Where things stand"><p>API key: ${secretLabel(c.api_key)}</p><p>Webhook secret: ${secretLabel(c.webhook_secret)}</p>
      <p>MoMo number cashiers show customers: ${c.receiving_number || "not set"}</p>
      <p>Saved keys are kept encrypted and are never shown again.</p><//>
    <${Section} title="Enter your Pay and Claim details"><p>Leave a box empty to keep what is already saved.</p>
      <${Field} label="API key (starts with pck_live_)" type=${type} ...${bind("key")} />
      <${Field} label="Webhook secret (starts with whsec_)" type=${type} ...${bind("secret")} />
      <${Field} label="MoMo number customers pay to" type="tel" value=${v.number ?? c.receiving_number ?? ""} onInput=${bind("number").onInput} />
      <${ShowToggle} checked=${show} onChange=${setShow} />
      <${Btn} enabled=${free() && (v.key.trim() || v.secret.trim() || v.number?.trim())}
        onClick=${async () => { if (await V.savePayclaim(v.key, v.secret, v.number ?? "")) clear(); }}>Save<//>
      <${Btn} secondary enabled=${free()} onClick=${V.testPayclaim}>Test connection<//><//>
    <${Section} title="Tell Pay and Claim where to send payments">
      <p>In your Pay and Claim account, set the webhook address to this, then press Send a test there.</p>
      <p class="wrap"><strong>${c.webhook_url || "Address not available yet."}</strong></p>
      ${c.webhook_url && html`<${Btn} secondary onClick=${() => V.copy(c.webhook_url, "Webhook address copied.")}>Copy webhook address<//>`}<//>
  <//><//>`;
}

function EmailSetup() {
  useLoad(V.loadEmail);
  const [v, bind, clear] = useForm({ gmailUser: "", gmailPass: "", key: "", sender: "", mine: "" });
  const [show, setShow] = useState(false);
  const c = vm.emailStatus;
  if (!c) return html`<${Page} title="Email setup"><p>Loading...</p><//>`;
  const filled = v.gmailUser.trim() || v.gmailPass.trim() || v.key.trim() || v.sender.trim() || v.mine.trim();
  return html`<${Page} title="Email setup"><${Grid}>
    <${Section} title="Where things stand">
      <p>Gmail sender: ${c.gmail_user || "not set"}${c.gmail_ready ? " (ready)" : ""}</p>
      <p>Your email for reset codes: ${c.ceo_email || "not set"}</p><//>
    <${Section} title="Gmail (recommended, about 500 emails a day)">
      <p>On the Gmail account: turn on 2-Step Verification, then Google Account, Security, App passwords, create one for Mail, and paste the 16 letters below. Leave a box empty to keep what is saved.</p>
      <${Field} label="Gmail address that sends" type="email" ...${bind("gmailUser")} />
      <${Field} label="Google app password (16 letters)" type=${show ? "text" : "password"} ...${bind("gmailPass")} />
      <${Field} label="Your email, where reset codes arrive" type="email" ...${bind("mine")} />
      <${ShowToggle} checked=${show} onChange=${setShow} /><//>
    <${Section} title="Or use Brevo instead">
      <p>Brevo key: ${secretLabel(c.api_key)}. Sender address: ${c.sender || "not set"}.</p>
      <${Field} label="Brevo API key" type=${show ? "text" : "password"} ...${bind("key")} />
      <${Field} label="Sender address (verified in Brevo)" type="email" ...${bind("sender")} /><//>
    <${Section} title="Save">
      <${Btn} enabled=${free() && filled}
        onClick=${async () => { if (await V.saveEmail(v)) clear(); }}>Save<//>
      <${Btn} secondary enabled=${free()} onClick=${V.testEmail}>Send a test email<//><//>
  <//><//>`;
}

function ResetRequests() {
  useLoad(V.loadResetRequests);
  return html`<${Page} title="Password reset requests">
    <p>When you approve a request, a code is emailed to you, not to the person. Give them the code yourself. It works for 30 minutes.</p>
    ${vm.resetRequests.length === 0 && free() && html`<p><strong>No requests waiting.</strong></p>`}
    <${Grid}>${vm.resetRequests.map((r) => html`<${ResetRequest} key=${r.id} r=${r} />`)}<//><//>`;
}
function ResetRequest({ r }) {
  const [password, setPassword] = useState("");
  const [show, setShow] = useState(false);
  return html`<${Card} title=${`${r.name} (${roleLabel(r.role)})`}>
    <p>Username ${r.username}. Asked ${prettyTime(r.requested_at)}.</p>
    <p>Option 1: type a new password for ${r.name} now.</p>
    <${Field} label=${`New password for ${r.name} (10 or more characters)`} type=${show ? "text" : "password"} value=${password} onInput=${setPassword} autocomplete="new-password" />
    <${ShowToggle} checked=${show} onChange=${setShow} />
    <${Btn} enabled=${free() && password.length >= 10} onClick=${() => { V.setPasswordForRequest(r.id, password); setPassword(""); }}>Set this password for ${r.name}<//>
    <p>Option 2: email yourself a one-time code to pass on.</p>
    <${Btn} secondary enabled=${free()} onClick=${() => V.approveReset(r.id)}>Approve and email me the code for ${r.name}<//>
    <${Btn} secondary enabled=${free()} onClick=${() => V.denyReset(r.id)}>Decline request from ${r.name}<//><//>`;
}

// ------------------------------------------------------------------ unmatched payments

function Unmatched() {
  useLoad(V.loadUnmatched);
  const [settling, setSettling] = useState(null);
  const [note, setNote] = useState("");
  const open = vm.unmatched.filter((p) => !p.resolved);
  const settled = vm.unmatched.length - open.length;
  return html`<${Page} title="Unmatched payments">
    <p>Money Pay and Claim reported that Eastward Farms did not count as a sale. None of it is counted as revenue until you settle it.</p>
    ${open.length === 0 && free() && html`<p>Nothing waiting. Every payment is accounted for.</p>`}
    <${Grid}>${open.map((p) => html`<${Card} key=${p.id} title=${reasonLabel(p.reason)}>
      <p>Amount: GHS ${p.amount ?? "unknown"}</p>
      ${p.payer_name && html`<p>Paid by: ${p.payer_name}</p>`}${p.network && html`<p>Network: ${p.network}</p>`}
      ${p.transaction_id && html`<p>Transaction ID: ${p.transaction_id}</p>`}${p.reference_code && html`<p>Code: ${p.reference_code}</p>`}
      <p>Received: ${prettyTime(p.created_at)}</p>
      <${Btn} secondary onClick=${() => { setNote(""); setSettling(p.id); }}>Mark as settled<//><//>`)}<//>
    ${settled > 0 && html`<p>${settled} earlier item${settled > 1 ? "s" : ""} already settled.</p>`}
    ${settling && html`<${Dialog} title="How was this settled?" onClose=${() => setSettling(null)}>${(close) => html`
      <${Field} label="Short note (for example: refunded the customer)" value=${note} onInput=${setNote} />
      <${Actions}><${Btn} enabled=${note.trim()} onClick=${() => { V.resolveUnmatched(settling, note); close(); }}>Save<//>
        <${Btn} secondary onClick=${close}>Cancel<//><//>`}<//>`}<//>`;
}

// ------------------------------------------------------------------ stock

function StockAlerts() {
  const { stockAlerts: a, stockAlertsError: error } = vm;
  return html`<${Section} title="Inventory alerts">
    ${error ? html`<p class="error">Alerts unavailable: ${error}</p>`
      : a.length === 0 ? html`<p>No products are below their alert threshold.</p>`
      : html`<p>${a.length} ${a.length === 1 ? "product needs" : "products need"} attention.</p><ul class="plain">${a.map((x, n) => html`<li key=${n}>
          <strong>${x.status === "OUT_OF_STOCK" ? "Out of stock" : "Low stock"}</strong>: ${x.name}, ${stockQuantity(x, x.available, x.available_eggs)} available, threshold ${stockQuantity(x, x.low_level)}.</li>`)}</ul>`}
    <${Btn} secondary enabled=${free()} onClick=${V.loadStockAlerts}>Refresh inventory alerts<//><//>`;
}

const kindLabel = (k) => (k === "RECEIVE" ? "Stock received" : "Write off");

function Stock() {
  useLoad(V.loadStock);
  const waiting = vm.stockRequests.filter((r) => r.status === "PENDING");
  const history = vm.stockRequests.filter((r) => r.status !== "PENDING");
  return html`<${Page} title="Stock">
    <p>${vm.isCeo ? "Approve the Production Manager’s daily bird records here. Approved saleable eggs update stock automatically. Use Load Stock only for other stock additions."
      : "Eggs come into stock from your daily record. Once the CEO approves it, the large, medium and small eggs are added here by themselves."}</p>
    <${Actions}>${vm.isCeo ? html`<${Btn} onClick=${() => V.go("FlockApprovals")}>Daily Record<//><${Btn} secondary onClick=${() => V.go("RecordStock")}>Load Stock<//>`
      : html`<${Btn} onClick=${() => V.go("RecordFlocks")}>Daily record: eggs, deaths and birds<//>`}<//>
    <${Grid}><${StockAlerts} />
      <${Section} title="In stock now">
        ${vm.products.length === 0 && free() && html`<p>${vm.isCeo ? "No products yet. Open Products and prices to add them." : "No products yet. The CEO adds them."}</p>`}
        <ul class="plain">${vm.products.map((p) => {
          const text = `${p.name}: ${stockQuantity(p, p.available, p.available_eggs)} at GHS ${p.price}.${!p.active ? " Not on sale." : p.low ? " Low stock." : ""}`;
          return html`<li key=${p.id}>${p.low && p.active ? html`<strong>${text}</strong>` : text}</li>`;
        })}</ul><//><//>
    <h2>${vm.isCeo ? "Waiting for your approval" : "Sent and waiting"} (${waiting.length})</h2>
    ${waiting.length === 0 && html`<p>Nothing waiting.</p>`}
    <${Grid}>${waiting.map((r) => html`<${StockRequest} key=${r.id} r=${r} />`)}<//>
    <h2>Recently decided</h2>
    ${history.length === 0 && html`<p>Nothing yet.</p>`}
    <ul class="plain">${history.map((r) => html`<li key=${r.id}>${kindLabel(r.kind)}: ${stockQuantity(r, r.quantity)} of ${r.product}${r.approved_quantity ? `, approved ${stockQuantity(r, r.approved_quantity)}` : ""}. ${requestLabel(r.status)}. ${prettyTime(r.submitted_at)}.${r.decision_note ? ` Reason: ${r.decision_note}.` : ""}</li>`)}</ul>
    <${Actions}><${Btn} secondary onClick=${V.loadStock}>Refresh<//><//><//>`;
}
function StockRequest({ r }) {
  const [v, bind] = useForm({ counted: "", reason: "" });
  return html`<${Card} title=${`${kindLabel(r.kind)}: ${stockQuantity(r, r.quantity)} of ${r.product}`}>
    <p>By ${r.submitted_by}, ${prettyTime(r.submitted_at)}.${r.note ? ` Note: ${r.note}` : ""}</p>
    ${!vm.isCeo ? html`<p>Status: ${requestLabel(r.status)}.</p><${Field} label="Reason for deleting pending record" ...${bind("reason")}/><${Btn} secondary enabled=${free() && v.reason.trim()} onClick=${() => V.withdrawStock(r.id, v.reason)}>Withdraw pending record<//>` : html`
      <${Field} label=${`Quantity you counted (leave empty to accept ${r.quantity})`} mode="decimal" ...${bind("counted")} />
      <${Btn} enabled=${free()} onClick=${() => V.approveStock(r.id, v.counted)}>Approve ${kindLabel(r.kind).toLowerCase()} for ${r.product}<//>
      <${Field} label="Reason, if you reject" ...${bind("reason")} />
      <${Btn} secondary enabled=${free() && v.reason.trim()} onClick=${() => V.rejectStock(r.id, v.reason)}>Reject request for ${r.product}<//>`}<//>`;
}

function RecordStock() {
  // Managers no longer record stock by hand: the daily record is the one place eggs are entered.
  if (!vm.isCeo) return html`<${Page} title="Stock">
    <p>Eggs come into stock from your daily record. Once the CEO approves it, the large, medium and small eggs are added to stock by themselves.</p>
    <${Actions}><${Btn} onClick=${() => V.go("RecordFlocks")}>Daily record: eggs, deaths and birds<//><//><//>`;
  return html`<${CeoStockRecord} />`;
}
function CeoStockRecord() {
  const [date, setDate] = useState(today());
  const [note, setNote] = useState("");
  const [got, setGot] = useState({});
  const [lost, setLost] = useState({});
  // The opening balance comes from the records for the chosen day. Nobody types it.
  useLoad(() => { if (isDate(date)) V.loadDaily(date); }, [date]);
  const typed = [...Object.values(got), ...Object.values(lost)];
  const bad = typed.some((t) => t.trim() && cents(t) === null);
  const anything = vm.daily.some((p) => amount(got[p.id]) > 0 || amount(lost[p.id]) > 0);
  const put = (setter, id) => (t) => setter((o) => ({ ...o, [id]: t }));
  return html`<${Page} title="Daily record">
    <p>${vm.isCeo ? "Your entries take effect straight away." : "Enter what happened on the day. Opening balances fill in by themselves. Nothing can be sold until the CEO approves what you send."}</p>
    <div class="narrow left"><${Field} label="Date (year-month-day)" value=${date} onInput=${setDate} /></div>
    ${vm.daily.length === 0 && free() && html`<p>There are no products yet. The CEO adds them under Products and prices.</p>`}
    <${Grid}>${vm.daily.map((p) => html`<${Card} key=${p.id} title=${p.name}>
      <p>Opening balance: ${stockQuantity(p, p.opening, p.opening_eggs)}</p>
      ${(amount(p.received) || amount(p.written_off) || amount(p.sold)) > 0 && html`<p>Already on this day: received ${stockQuantity(p, p.received, p.received_eggs)}, broken or lost ${stockQuantity(p, p.written_off, p.written_off_eggs)}, sold ${stockQuantity(p, p.sold, p.sold_eggs)}.</p>`}
      ${(amount(p.waiting_received) || amount(p.waiting_written_off)) > 0 && html`<p>Waiting for CEO approval: ${p.waiting_received} received, ${p.waiting_written_off} broken or lost.</p>`}
      <${Field} label=${`${p.name} collected or received`} mode="decimal" value=${got[p.id] ?? ""} onInput=${put(setGot, p.id)} />
      <${Field} label=${`${p.name} broken or lost`} mode="decimal" value=${lost[p.id] ?? ""} onInput=${put(setLost, p.id)} />
      <p>Closing balance once approved: ${stockQuantity(p, two(amount(p.closing) + amount(got[p.id]) - amount(lost[p.id])), p.closing_eggs == null ? null : Number(p.closing_eggs) + Math.round(amount(got[p.id]) * 30 / 100) - Math.round(amount(lost[p.id]) * 30 / 100))}</p><//>`)}<//>
    <div class="narrow left"><${Field} label="Note, for example house or flock (optional)" value=${note} onInput=${setNote} /></div>
    ${bad && html`<p class="error">One of the amounts is not a number.</p>`}
    <${Actions}><${Btn} enabled=${free() && anything && !bad && isDate(date)} onClick=${() => V.submitProduction(date, note,
      vm.daily.map((p) => ({ product_id: p.id, received: (got[p.id] ?? "").trim(), written_off: (lost[p.id] ?? "").trim() })))}>
      ${vm.isCeo ? "Save daily record" : "Send to the CEO for approval"}<//><//><//>`;
}

// ------------------------------------------------------------------ products and prices

function Products() {
  useLoad(V.loadProducts);
  const [v, bind, , set] = useForm({ kind: "", detail: "", unitChoice: "Crate", name: "", unit: "", price: "", low: "" });
  const name = v.kind === "Eggs" ? v.detail && `Eggs, ${v.detail}` : v.kind === "Birds" ? v.detail && `Birds, ${v.detail}` : v.name.trim();
  const unit = v.kind === "Eggs" ? v.unitChoice.toLowerCase() : v.kind === "Birds" ? "bird" : v.unit.trim();
  const add = async () => {
    if (await V.createProduct(name, unit, v.price, v.low)) set({ detail: "", name: "", unit: "", price: "", low: "" });
  };
  return html`<${Page} title="Products and prices">
    <p>Only you set prices. Cashiers pick a product and a quantity, and cannot type or change a price.</p>
    ${vm.isCeo && html`<${Btn} secondary onClick=${() => V.go("FlockPrices")}>Flock profit valuation prices<//>`}
    <${Grid}><${Section} title="Add a product">
      <${Picker} label="Item" options=${["Eggs", "Birds", "Other"]} value=${v.kind} onChange=${(kind) => set({ kind, detail: "" })} />
      ${v.kind === "Eggs" && html`
        <${Picker} label="Egg size" options=${["Small", "Medium", "Large", "Extra large"]} value=${v.detail} onChange=${(detail) => set({ detail })} />
        <${Radios} legend="Sold by" options=${[["Crate", "Crate"], ["Tray", "Tray"]]} value=${v.unitChoice} onChange=${(unitChoice) => set({ unitChoice })} />`}
      ${v.kind === "Birds" && html`<${Picker} label="Kind of bird" options=${["Layer", "Broiler", "Cockerel", "Spent hen"]} value=${v.detail} onChange=${(detail) => set({ detail })} />`}
      ${v.kind === "Other" && html`<${Field} label="Name, for example Manure (bag)" ...${bind("name")} /><${Field} label="Unit, for example bag, kg, litre" ...${bind("unit")} />`}
      ${name && unit && html`<p>This will be saved as: ${name}, sold per ${unit}.</p>`}
      ${v.kind && html`<${Field} label=${`Price in GHS per ${unit || "unit"}`} mode="decimal" ...${bind("price")} />
        <${Field} label="Warn me when stock falls to (optional)" mode="decimal" ...${bind("low")} />`}
      <${Btn} enabled=${free() && name && unit && v.price.trim()} onClick=${add}>Add product<//><//><//>
    <h2>Your products</h2>
    <${Grid}>${vm.products.map((p) => html`<${Product} key=${p.id} p=${p} />`)}<//><//>`;
}
function Product({ p }) {
  const [v, bind, clear] = useForm({ price: "", low: "" });
  return html`<${Card} title=${p.name}>
    <p>GHS ${p.price} per ${p.unit}. ${stockQuantity(p, p.available, p.available_eggs)} in stock. Warn at ${stockQuantity(p, p.low_level)}. ${p.active ? "On sale." : "Not on sale."}</p>
    <${Field} label=${`New price for ${p.name} (GHS)`} mode="decimal" ...${bind("price")} />
    <${Field} label=${`New low stock level for ${p.name}`} mode="decimal" ...${bind("low")} />
    <${Btn} enabled=${free() && (v.price.trim() || v.low.trim())} onClick=${async () => { if (await V.updateProduct(p.id, v)) clear(); }}>Save changes to ${p.name}<//>
    <${Btn} secondary enabled=${free()} onClick=${() => V.updateProduct(p.id, { active: !p.active })}>${p.active ? `Stop selling ${p.name}` : `Sell ${p.name} again`}<//><//>`;
}

// ------------------------------------------------------------------ reports

const REPORTS = [
  ["sales", "Sales, line by line"], ["cashiers", "Cashier summary: cash and Mobile Money"], ["movements", "Stock movements: received, sold, written off"],
  ["stock", "Stock on hand now"], ["daily", "Daily stock sheet: opening and closing by day"], ["flocks", "Flock sheet: birds, deaths, eggs, laying rate"],
  ["credit", "Credit owed by customers"], ["expenses", "Expenditure"], ["summary", "Balance: money received minus money spent"],
];
function Reports() {
  const now = today();
  const [v, bind, , set] = useForm({ from: now, to: now });
  return html`<${Page} title="Reports">
    <p>Daily stock and flock reports cover up to 62 days per file. Stock on hand and credit owed show current balances, regardless of the selected dates.</p>
    <p>Reports open in Excel or Google Sheets. After you press a button, choose where to save the file. ${vm.isCeo ? "You see every cashier." : "You see your own cashiers' sales."}</p>
    <${Grid}><${Section} title="Dates (year-month-day)">
      <${Field} label=${`From, like ${now}`} ...${bind("from")} /><${Field} label=${`To, like ${now}`} ...${bind("to")} />
      <${Btn} secondary onClick=${() => set({ from: now, to: now })}>Today only<//><//>
    <${Section} title="Choose a report">${REPORTS.map(([which, label]) => html`<${Btn} key=${which} secondary=${which !== "sales" && which !== "summary"}
      enabled=${free()} onClick=${() => V.downloadReport(which, v.from, v.to)}>${label}<//>`)}<//><//><//>`;
}

// ------------------------------------------------------------------ credit customers

function CreditList() {
  const [search, setSearch] = useState("");
  useLoad(() => { V.loadCredit(); if (!vm.isCashier) V.loadCreditSummary(); });
  const sum = vm.creditSummary;
  const overdue = vm.creditSales.filter((s) => s.overdue).length;
  return html`<${Page} title="Credit customers">
    <p>Customers who took goods and still owe money. Open one to ${vm.isCashier ? "record a payment" : "see the details"}.</p>
    ${vm.isCeo && html`<${Actions}><${Btn} secondary onClick=${() => V.go("CreditSettings")}>Credit limit & overdue settings<//><//>`}
    ${!vm.isCashier && sum && sum.customers.length > 0 && html`
      <${Section} title="Who still owes">
        <p class="total">Total owed: GHS ${sum.total_outstanding}${sum.overdue_count > 0 ? ` · ${sum.overdue_count} overdue (older than ${sum.overdue_days} days)` : ""}.</p>
        <ul class="rows">${sum.customers.map((c) => html`<${Row} key=${c.phone} title=${c.name}>
          <span>Owes GHS ${c.outstanding} across ${c.sales} ${c.sales === 1 ? "sale" : "sales"}.${c.overdue ? ` Overdue — oldest ${c.oldest_days} days.` : ""} </span><span>${c.phone}</span><//>`)}</ul><//>`}
    <form class="narrow left" role="search" onSubmit=${form(() => free() && V.loadCredit(search))}>
      <${Field} label="Search by name, phone or sale number" value=${search} onInput=${setSearch} />
      <${Btn} submit secondary enabled=${free()}>Search<//></form>
    <p class="total" role="status">Total owed: GHS ${V.totalOf(vm.creditSales, "outstanding")} across ${vm.creditSales.length} ${vm.creditSales.length === 1 ? "sale" : "sales"}${overdue > 0 ? `, ${overdue} overdue` : ""}.</p>
    ${vm.creditSales.length === 0 && free() && html`<p>Nobody owes money right now.</p>`}
    <ul class="rows">${vm.creditSales.map((s) => html`<${Row} key=${s.id} title=${s.customer_name} onClick=${() => V.go("CreditDetail", { id: s.id })}>
      <span>Owes GHS ${s.outstanding} of GHS ${s.total}.${s.overdue ? ` Overdue (${s.age_days} days).` : ""} </span><span>${s.customer_phone}, ${s.reference}, ${prettyTime(s.created_at)}</span><//>`)}</ul><//>`;
}

function CreditSettings() {
  useLoad(V.loadCreditSettings);
  const [v, bind, clear] = useForm({ limit: "", overdueDays: "" });
  const c = vm.creditSettings;
  if (!c) return html`<${Page} title="Credit limits"><p>Loading...</p><//>`;
  const filled = v.limit.trim() || v.overdueDays.trim();
  return html`<${Page} title="Credit limits"><${Grid}>
    <${Section} title="Where things stand">
      <p>Credit limit per customer: ${c.credit_limit > 0 ? `GHS ${c.credit_limit}` : "no limit"}</p>
      <p>A balance counts as overdue after ${c.credit_overdue_days} days.</p><//>
    <${Section} title="Change the limits">
      <p>These apply to new credit sales, for every cashier. A new credit sale is refused when it would push a customer over the limit. Leave a box empty to keep what is saved.</p>
      <${Field} label="Credit limit per customer (GHS, 0 for no limit)" mode="numeric" ...${bind("limit")} />
      <${Field} label="Overdue after (days)" mode="numeric" ...${bind("overdueDays")} />
      <${Btn} enabled=${free() && filled} onClick=${async () => { if (await V.saveCreditSettings(v)) clear(); }}>Save<//><//>
  <//><//>`;
}

function CreditDetail({ id }) {
  useLoad(() => V.loadCreditSale(id), [id]);
  const [v, bind, , set] = useForm({ amount: "", txn: "", momo: "" });
  const sale = vm.sale?.id === id ? vm.sale : null;
  if (!sale) return html`<${Page} title="Credit sale"><p>Loading...</p><//>`;
  const got = cents(v.amount);
  const owed = amount(sale.outstanding);
  const received = sale.payments.filter((p) => p.status === "SUCCESSFUL");
  return html`<${Page} title=${sale.customer_name || "Credit sale"}>
    <p class="total">${sale.status === "PAID" ? "Fully paid" : `Still owed: GHS ${sale.outstanding}`}</p>
    <${Grid}>
      <${Section} title="Customer"><p>${sale.customer_name}, ${sale.customer_phone}</p><p>Sale ${sale.reference}, ${prettyTime(sale.created_at)}</p><//>
      <${Section} title="Goods taken"><${Items} sale=${sale} />
        <${KeyValue} rows=${[["Total (GHS)", sale.total], ["Paid so far (GHS)", sale.paid], ["Still owed (GHS)", sale.outstanding]]} /><//>
      ${sale.status === "CREDIT" && vm.isCashier && html`
        <${Section} title="Customer pays cash">
          <${Field} label="Amount received (GHS)" mode="decimal" ...${bind("amount")} />
          ${got > owed && html`<p role="status">That is more than the GHS ${sale.outstanding} owed.</p>`}
          <${Btn} enabled=${free() && got > 0 && got <= owed} onClick=${async () => { if (await V.creditCash(id, v.amount)) set({ amount: "" }); }}>Record cash payment<//><//>
        <${Section} title="Customer pays by Mobile Money">
          <p>Type the transaction ID from their MoMo message and the amount they sent. The system checks it with the provider first.</p>
          <${Field} label="Transaction ID (digits only)" mode="numeric" value=${v.txn} onInput=${(t) => set({ txn: t.replace(/\D/g, "") })} />
          <${Field} label="Amount they sent (GHS)" mode="decimal" ...${bind("momo")} />
          <${Btn} enabled=${free() && v.txn.length >= 6 && amount(v.momo) > 0}
            onClick=${async () => { if (await V.creditMomo(id, v.txn, v.momo)) set({ txn: "", momo: "" }); }}>Verify and record<//><//>`}
      ${received.length > 0 && html`<${Section} title="Payments received"><ul class="plain">${received.map((p) => html`<li key=${p.id}>${methodLabel(p.method)}: GHS ${p.amount}</li>`)}</ul><//>`}
    <//><//>`;
}

// ------------------------------------------------------------------ expenditure

function Expenses() {
  const [v, bind] = useForm({ from: `${today().slice(0, 8)}01`, to: today() });
  const [voiding, setVoiding] = useState(null);
  const [reason, setReason] = useState("");
  useLoad(() => V.loadExpenses(v.from, v.to));
  return html`<${Page} title="Expenditure">
    <p>${vm.isCeo ? "Everything the managers have recorded. You can void an entry that looks wrong; it stays in the records." : "Money spent on the farm. The CEO can see everything you record."}</p>
    <${Actions}><${Btn} onClick=${() => V.go("AddExpense")}>Record an expense<//><//>
    <${Grid}><${Section} title="Dates (year-month-day)"><${Field} label="From" ...${bind("from")} /><${Field} label="To" ...${bind("to")} />
      <${Btn} secondary enabled=${free()} onClick=${() => V.loadExpenses(v.from, v.to)}>Show<//><//><//>
    <p class="total" role="status">Total spent in this period: GHS ${V.totalOf(vm.expenses.filter((e) => !e.voided), "amount")}</p>
    ${vm.expenses.length === 0 && free() && html`<p>No expenses in this period.</p>`}
    <${Grid}>${vm.expenses.map((e) => html`<${Card} key=${e.id} title=${`${e.category}${e.item ? `: ${e.item}` : ""}, GHS ${e.amount}${e.voided ? " (VOIDED)" : ""}`}>
      <p>${e.date}. Recorded by ${e.recorded_by}.${e.payee ? ` Paid to ${e.payee}.` : ""}${e.quantity ? ` Quantity ${e.quantity}.` : ""}${e.description ? ` ${e.description}` : ""}</p>
      ${e.voided && html`<p>Reason: ${e.void_reason}</p>`}
      ${vm.isCeo && !e.voided && html`<${Btn} secondary onClick=${() => { setReason(""); setVoiding(e); }}>Void this entry<//>`}<//>`)}<//>
    ${voiding && html`<${Dialog} title=${`Void ${voiding.category}, GHS ${voiding.amount}`} onClose=${() => setVoiding(null)}>${(close) => html`
      <${Field} label="Reason for voiding" value=${reason} onInput=${setReason} />
      <${Actions}><${Btn} danger enabled=${free() && reason.trim()} onClick=${() => { V.voidExpense(voiding.id, reason, v.from, v.to); close(); }}>Confirm void<//>
        <${Btn} secondary onClick=${close}>Cancel<//><//>`}<//>`}<//>`;
}

function AddExpense() {
  useLoad(V.loadExpenseOptions);
  const [v, bind, , set] = useForm({ date: today(), category: "", item: "", amount: "", quantity: "", payee: "", description: "" });
  const o = vm.expenseOptions;
  const ready = free() && v.category && amount(v.amount) > 0 && (v.category !== "Salary" || v.payee.trim());
  const save = () => {
    const b = Object.fromEntries(Object.entries(v).map(([k, x]) => [k, x.trim()]));
    if (!b.quantity) delete b.quantity;
    V.recordExpense(b);
  };
  return html`<${Page} title="Record an expense"><${Grid}>
    <${Section} title="What was it for?">
      <${Field} label="Date (year-month-day)" ...${bind("date")} />
      <${Radios} legend="Category" options=${(o?.categories ?? []).map((c) => [c, c])} value=${v.category} onChange=${(category) => set({ category, item: "" })} /><//>
    <${Section} title="Details">
      ${v.category === "Feed" && o ? html`<${Radios} legend="What was bought?" options=${o.feed_items.map((f) => [f, f])} value=${v.item} onChange=${(item) => set({ item })} />`
        : v.category && html`<${Field} label="Item (optional)" ...${bind("item")} />`}
      <${Field} label="Amount spent (GHS)" mode="decimal" ...${bind("amount")} />
      <${Field} label="Quantity bought (optional)" mode="decimal" ...${bind("quantity")} />
      <${Field} label=${v.category === "Salary" ? "Name of person paid (required)" : "Paid to (optional)"} ...${bind("payee")} />
      <${Field} label="Note (optional)" ...${bind("description")} />
      <${Btn} enabled=${ready} onClick=${save}>Save expense<//><//><//><//>`;
}

// ------------------------------------------------------------------ flocks (birds)

const flockSummary = (r) => `deaths ${r.deaths}, culled ${r.culled}, sold ${r.sold}, added ${r.added}, eggs ${beforeDot(r.eggs)}`;

function Flocks() {
  useLoad(V.loadFlocks);
  const [removing, setRemoving] = useState(null);
  const [removeReason, setRemoveReason] = useState("");
  const [v, bind, , set] = useForm({ name: "", breed: "", birds: "", placed: today() });
  const waiting = vm.flockRequests.filter((r) => r.status === "PENDING");
  const history = vm.flockRequests.filter((r) => r.status !== "PENDING");
  const live = vm.flocks.filter((f) => f.active);
  return html`<${Page} title="Birds">
    <p>${vm.isCeo ? "Manage flock placement, bird population and flock history. Approve daily production under Stock: approve and load → Daily Record."
      : "Record the eggs collected and the deaths, culled and sold birds each day. Once the CEO approves it, the bird count changes and the eggs go into stock."}</p>
    ${!vm.isCeo && html`<${Actions}><${Btn} onClick=${() => V.go("RecordFlocks")}>Daily Bird Record<//><//>`}
    <${MetricTiles} items=${[
      {label:"Bird population",value:vm.flocks.length || free() ? live.reduce((n,f) => n + Number(f.birds), 0) : "Loading", detail:"Total live birds: " + live.reduce((n,f) => n + Number(f.birds), 0)},
      {label:"Active flocks",value:live.length},
      {label:vm.isCeo ? "Pending approvals" : "Records waiting",value:waiting.length,tone:waiting.length > 0 ? "attention" : ""},
    ]} />
    <h2>Birds on the farm now</h2>
    ${vm.flocks.length === 0 && free() && html`<p>${vm.isCeo ? "No flocks yet. Add one below." : "No flocks yet. The CEO adds them."}</p>`}
    <${Grid}>${vm.flocks.map((f) => html`<${Card} key=${f.id} title=${`${f.name}: ${f.birds} birds${f.active ? "" : ". Closed."}`}>
      <p>Placed ${f.placed_date}.${f.breed ? ` Breed: ${f.breed}.` : ""}</p>
      <${Btn} secondary onClick=${() => V.go("FlockFeed", { id: f.id })}>Feed & efficiency<//>
      <${Btn} secondary onClick=${() => V.go("FlockEnvironment", { id: f.id })}>Water & house conditions<//>
      <${Btn} secondary onClick=${() => V.go("FlockHealth", { id: f.id })}>Vaccines & health<//>
      <${Btn} secondary onClick=${() => V.go("FlockWeight", { id: f.id })}>Weight & growth<//>
      <${Btn} secondary onClick=${() => V.go("FlockProfit", { id: f.id })}>Profit<//>
      <${Btn} secondary onClick=${() => V.go("FlockInsights", { id: f.id })}>Performance & biosecurity<//>
      ${vm.isCeo && html`<${Btn} secondary enabled=${free()} onClick=${() => V.setFlockActive(f.id, !f.active)}>${f.active ? "Close" : "Reopen"} flock ${f.name}<//><${Btn} secondary enabled=${free()} onClick=${() => { setRemoving(f); setRemoveReason(""); }}>Delete flock ${f.name}<//>`}<//>`)}<//>
    ${removing && html`<${Dialog} title=${`Delete flock ${removing.name}`} onClose=${() => setRemoving(null)}>${(close) => html`<p>This removes the flock and its production records from daily operations and reports. The audit history is kept. Only use this for test or incorrect flocks.</p><${Field} label="Reason for deleting" value=${removeReason} onInput=${setRemoveReason}/><${Actions}><${Btn} danger enabled=${free() && !!removeReason.trim()} onClick=${async () => { if (await V.removeFlock(removing.id, removeReason)) close(); }}>Confirm delete flock<//><${Btn} secondary onClick=${close}>Cancel<//><//>`}<//>`}
    ${vm.isCeo && html`<${Grid}><${Section} title="Add a flock">
      <${Field} label="Name, for example House 1" ...${bind("name")} /><${Field} label="Breed (optional)" ...${bind("breed")} />
      <${Field} label="Number of birds placed" mode="numeric" ...${bind("birds")} /><${Field} label="Date placed (year-month-day)" ...${bind("placed")} />
      <${Btn} enabled=${free() && v.name.trim() && v.birds.trim()}
        onClick=${async () => { if (await V.createFlock(v.name, v.breed, v.birds, v.placed)) set({ name: "", breed: "", birds: "" }); }}>Add flock<//><//><//>`}
    ${!vm.isCeo && html`<h2>Sent and waiting (${waiting.length})</h2>
    ${waiting.length === 0 && html`<p>Nothing waiting.</p>`}
    <${Grid}>${waiting.map((r) => html`<${FlockRequest} key=${r.id} r=${r} />`)}<//>`}
    <h2>Recently decided</h2>
    ${history.length === 0 && html`<p>Nothing yet.</p>`}
    <ul class="plain">${history.map((r) => html`<li key=${r.id}>${r.flock}, ${r.record_date}: ${flockSummary(r)}. ${requestLabel(r.status)}.${r.decision_note ? ` Reason: ${r.decision_note}.` : ""}</li>`)}</ul>
    <${Actions}><${Btn} secondary onClick=${V.loadFlocks}>Refresh<//><//><//>`;
}
function eggQuantityLabel(value) {
  const n = Math.round(amount(value) / 100);
  return `${Math.floor(n / 30)} crates ${n % 30} pieces (${n} eggs)`;
}
function FlockRecordSummary({ r }) {
  const value = (n) => n == null ? "Unavailable" : String(n);
  const percent = (n) => n == null ? "Not applicable" : `${n}%`;
  const grades = ["eggs_large", "eggs_medium", "eggs_small", "eggs_cracked"];
  const ungraded = amount(r.eggs) > grades.reduce((sum, k) => sum + amount(r[k]), 0);
  return html`<${KeyValue} rows=${[
    ["Opening number of birds", value(r.opening_birds)],
    ...(r.available_before_record != null && r.available_before_record !== r.opening_birds ? [["Birds available before this record", value(r.available_before_record)]] : []),
    ["Mortality", `${r.deaths} birds (${percent(r.mortality_rate)})`],
    ["Birds sold", value(r.sold)],
    ["Total eggs picked", eggQuantityLabel(r.eggs)],
    ["Production percentage", percent(r.production_rate)],
    ["Large eggs picked", eggQuantityLabel(r.eggs_large)],
    ["Medium eggs picked", eggQuantityLabel(r.eggs_medium)],
    ["Small eggs picked", eggQuantityLabel(r.eggs_small)],
    ["Cracked eggs", eggQuantityLabel(r.eggs_cracked)],
    ["Saleable eggs (graded)", eggQuantityLabel(String((amount(r.eggs_large) + amount(r.eggs_medium) + amount(r.eggs_small)) / 100))],
    [r.status === "APPROVED" ? "Closing number of birds" : "Projected closing number of birds", value(r.closing_birds)],
  ]}/>${ungraded && html`<p>Older record: some eggs have no grade and cannot be added to graded stock automatically.</p>`}`;
}

function FlockApprovals() {
  useLoad(V.loadFlockApprovals);
  const waiting = vm.flockRequests.filter(r => r.status === "PENDING");
  const approved = vm.flockRequests.filter(r => r.status === "APPROVED");
  return html`<${Page} title="Daily Record">
    <p>Review the Production Manager’s daily production separately for each batch. Approving updates the bird balance and saleable stock.</p>
    <h2>Waiting for your approval (${waiting.length})</h2>
    ${waiting.length === 0 && html`<p>No daily records waiting for approval.</p>`}
    <${Grid}>${waiting.map(r => html`<${FlockRequest} key=${r.id} r=${r}/>`)}<//>
    <${Section} title="Current stock balance">
      ${vm.products.map(p => html`<p key=${p.id}>${p.name}: ${stockQuantity(p, p.available, p.available_eggs)}.</p>`)}
    <//>
    <h2>Recently approved</h2>
    ${approved.length === 0 && html`<p>No approved records yet.</p>`}
    <${Grid}>${approved.map(r => html`<${Card} key=${r.id} title=${r.flock + ", " + r.record_date}><${FlockRecordSummary} r=${r}/>${r.decision_note && html`<p>Decision note: ${r.decision_note}</p>`}<${ApprovedRecordCorrection} key=${r.id + ":" + r.decided_at} r=${r}/><//>`)}<//>
    <${Actions}><${Btn} secondary onClick=${V.loadFlockApprovals}>Refresh<//><//>
  <//>`;
}

function ApprovedRecordCorrection({ r }) {
  const [open,setOpen] = useState(false);
  const [reason,setReason] = useState("");
  const [v,bind] = useForm({deaths:"",sold:"",culled:"",added:"",eggs_large:"",eggs_medium:"",eggs_small:"",eggs_cracked:""});
  const changed = Object.entries(v).filter(([,x]) => x.trim());
  const valid = reason.trim() && reason.trim().length <= 300 && changed.length && changed.every(([,x]) => /^\d{1,7}$/.test(x.trim()));
  return html`<div>
    <${Btn} secondary enabled=${free() && !!r.decided_at} onClick=${() => setOpen(!open)}>${open ? "Cancel correction" : "Correct approved record"}<//>
    ${open && html`<p>The date and batch stay the same. Enter replacement totals, not extra eggs. Leave a field blank to keep its present count. Enter individual eggs (one crate is 30 eggs).</p>
      ${[["deaths","Correct mortality"],["sold","Correct birds sold"],["culled","Correct birds culled"],["added","Correct birds added"],["eggs_large","Correct large eggs"],["eggs_medium","Correct medium eggs"],["eggs_small","Correct small eggs"],["eggs_cracked","Correct cracked or broken eggs"]].map(([k,label])=>html`<${Field} key=${k} label=${label} mode="numeric" ...${bind(k)}/>`)}
      <${Field} label="Reason for correction" value=${reason} onInput=${setReason}/>
      <${Btn} enabled=${free() && !!valid} onClick=${() => V.approveFlock(r.id,{...Object.fromEntries(changed.map(([k,x])=>[k,x.trim()])),correction_reason:reason.trim(),expected_decided_at:r.decided_at})}>Save correction for ${r.flock}<//>`}
  </div>`;
}

function FlockRequest({ r }) {
  const [v, bind] = useForm({ deaths: "", culled: "", sold: "", added: "", eggs: "", eggs_large: "", eggs_medium: "", eggs_small: "", eggs_cracked: "" });
  const [reason, setReason] = useState("");
  const [correcting, setCorrecting] = useState(false);
  const graded = ["eggs_large", "eggs_medium", "eggs_small", "eggs_cracked"].some(k => amount(r[k]) > 0);
  const approve = () => V.approveFlock(r.id, correcting ? Object.fromEntries(Object.entries(v).filter(([, x]) => x.trim()).map(([k, x]) => [k, x.trim()])) : {});
  return html`<${Card} title=${`${r.flock}, ${r.record_date}`}>
    ${vm.isCeo ? html`<${FlockRecordSummary} r=${r}/><p>Submitted by ${r.submitted_by}, ${prettyTime(r.submitted_at)}.</p>` : html`<p>${flockSummary(r)}. By ${r.submitted_by}, ${prettyTime(r.submitted_at)}.${r.cause ? ` Cause given: ${r.cause}.` : ""}</p>`}
    ${!vm.isCeo ? html`<p>Status: ${requestLabel(r.status)}.</p><${Field} label="Reason for deleting pending record" value=${reason} onInput=${setReason}/><${Btn} secondary enabled=${free() && reason.trim()} onClick=${() => V.withdrawFlock(r.id, reason)}>Withdraw pending record<//>` : html`
      <${Btn} secondary onClick=${() => setCorrecting(!correcting)}>${correcting ? "Cancel corrections" : "Correct submitted counts"}<//>
      ${correcting && html`<p>Leave a box empty to accept the submitted count. The summary above shows the original submission.</p>
      <${Field} label="Deaths you counted" mode="numeric" ...${bind("deaths")} /><${Field} label="Culled you counted" mode="numeric" ...${bind("culled")} />
      <${Field} label="Birds sold you confirm" mode="numeric" ...${bind("sold")} /><${Field} label="Birds added you confirm" mode="numeric" ...${bind("added")} />
      ${graded ? html`
        <p>Reported grades: large ${r.eggs_large}, medium ${r.eggs_medium}, small ${r.eggs_small}, cracked ${r.eggs_cracked}. Correct individual egg counts, not crates.</p>
        <${Field} label="Large eggs you confirm" mode="numeric" ...${bind("eggs_large")} />
        <${Field} label="Medium eggs you confirm" mode="numeric" ...${bind("eggs_medium")} />
        <${Field} label="Small eggs you confirm" mode="numeric" ...${bind("eggs_small")} />
        <${Field} label="Cracked eggs you confirm" mode="numeric" ...${bind("eggs_cracked")} />
      ` : html`<${Field} label="Eggs collected you confirm" mode="numeric" ...${bind("eggs")} />`}`}
      <p>Approving adds the large, medium and small eggs to stock. Cracked eggs are not added.</p>
      <${Btn} enabled=${free()} onClick=${approve}>Approve record for ${r.flock}<//>
      <${Field} label="Reason, if you reject" value=${reason} onInput=${setReason} />
      <${Btn} secondary enabled=${free() && reason.trim()} onClick=${() => V.rejectFlock(r.id, reason)}>Reject record for ${r.flock}<//>`}<//>`;
}

function RecordFlocks() {
  const [date, setDate] = useState(today());
  const [note, setNote] = useState("");
  const [v, setV] = useState({});
  const [selectedFlock, selectFlock] = useState(0);
  const dateRef = useRef(date);
  const dayLoaded = Object.hasOwn(vm.flockDays, date);
  const datedFlocks = vm.flockDays[date] ?? [];
  const shownFlocks = datedFlocks.filter(f => (vm.isCeo && !selectedFlock) || f.id === selectedFlock);
  // The opening count comes from the records. Nobody types it.
  useLoad(() => { if (isDate(dateRef.current)) V.loadFlockDay(dateRef.current); }, []);
  const of = (id, k) => v[`${id}.${k}`] ?? "";
  const bind = (id, k) => ({ value: of(id, k), onInput: (t) => setV((o) => ({ ...o, [`${id}.${k}`]: t })) });
  const eggKeys = ["eggs_large", "eggs_medium", "eggs_small", "eggs_cracked"];
  const eggCount = (id, k) => vm.isCeo ? whole(of(id, k)) : (crateEggs(of(id, k), of(id, k + "_pieces")) ?? 0);
  const eggBreakdown = (id) => eggCrates(eggKeys.map(k => String(eggCount(id, k))));
  const eggsTyped = id => eggBreakdown(id).eggs;
  const projectedClosing = (f) => f.closing + whole(of(f.id, "added")) - whole(of(f.id, "deaths")) - whole(of(f.id, "culled")) - whole(of(f.id, "sold"));
  const birdKeys = vm.isCeo ? ["deaths", "culled", "sold", "added"] : ["deaths", "sold"];
  const nonblank = (id, k) => of(id, k).trim() !== "";
  const eggEntered = (id, k) => nonblank(id,k) || (!vm.isCeo && nonblank(id,k + "_pieces"));
  const editable = shownFlocks.filter(f => !f.waiting && !f.recorded);
  const filled = editable.filter(f => birdKeys.some(k => nonblank(f.id,k)) || eggKeys.some(k => eggEntered(f.id,k)));
  const valid = editable.every(f =>
    birdKeys.every(k => !nonblank(f.id,k) || (/^\d{1,7}$/.test(of(f.id,k).trim()) && whole(of(f.id,k)) <= 5000000)) &&
    eggKeys.every(k => vm.isCeo ? !nonblank(f.id,k) || (/^\d{1,7}$/.test(of(f.id,k).trim()) && whole(of(f.id,k)) <= 999999) : crateEggs(of(f.id,k), of(f.id,k + "_pieces")) !== null) &&
    eggsTyped(f.id) <= 999999 && projectedClosing(f) >= 0);
  const allDone = shownFlocks.length > 0 && editable.length === 0;
  return html`<${Page} title=${vm.isCeo ? "Daily record" : "Daily Bird Record"}>
    <p>${vm.isCeo ? "Your entries take effect straight away, and the eggs go into stock. Record each flock's birds and eggs separately below."
      : "Choose one batch and enter its birds and egg crates. Submit each batch separately to the General Manager for approval. Opening and available birds are calculated automatically."}</p>
    <div class="narrow left"><${Field} label="Date (year-month-day)" value=${date} onInput=${(d) => { dateRef.current = d; setDate(d); setV({}); setNote(""); selectFlock(0); if (isDate(d)) V.loadFlockDay(d); }} /></div>
    ${!dayLoaded && free() && isDate(date) && html`<p>Flock records have not loaded for this date.</p><${Btn} secondary onClick=${() => V.loadFlockDay(date)}>Reload flocks<//>`}
    ${dayLoaded && datedFlocks.length === 0 && free() && html`<p>No flocks are available for this date. Ask your General Manager to add flocks.</p>`}
    ${datedFlocks.length > 0 && html`<${Radios} legend="Select flock or batch" options=${[...(vm.isCeo ? [[0, "All flocks"]] : []), ...datedFlocks.map(f => [f.id, f.name])]} value=${selectedFlock} onChange=${selectFlock} />`}
    ${!vm.isCeo && datedFlocks.length > 0 && !selectedFlock && html`<p>Select a batch to begin recording.</p>`}
    <${Grid}>${shownFlocks.map((f) => html`<${Card} key=${f.id} title=${f.name}>
      <p>Opening birds: ${f.opening}. Available birds: ${f.closing}.</p>
      ${f.recorded && html`<p>Already approved for this day: deaths ${f.deaths}, culled ${f.culled}, sold ${f.sold}, added ${f.added}; eggs ${beforeDot(f.eggs)} (L ${beforeDot(f.eggs_large)}, M ${beforeDot(f.eggs_medium)}, S ${beforeDot(f.eggs_small)}, cracked ${beforeDot(f.eggs_cracked)}).</p>`}
      ${f.production_rate && html`<p>Production rate that day: ${f.production_rate} percent (eggs per bird). Mortality: ${f.mortality} percent.</p>`}
      ${f.waiting ? html`<p>A record for this flock is already waiting for the CEO on this date. Use Birds: flocks and records sent to review or withdraw a pending record.</p>` : f.recorded ? html`<p>This flock's daily record is approved. It cannot be submitted twice. Ask the General Manager if the approved record needs review.</p>` : html`
      <${Field} label=${`${f.name} deaths`} mode="numeric" ...${bind(f.id, "deaths")} />
      ${vm.isCeo && html`<${Field} label=${`${f.name} cause of death, for example heat or disease (optional)`} ...${bind(f.id, "cause")} />
      <${Field} label=${`${f.name} culled`} mode="numeric" ...${bind(f.id, "culled")} />`}
      <${Field} label=${`${f.name} birds sold`} mode="numeric" ...${bind(f.id, "sold")} />
      ${vm.isCeo && html`<${Field} label=${`${f.name} birds added`} mode="numeric" ...${bind(f.id, "added")} />`}
      <p><strong>Eggs collected, by grade</strong> — ${vm.isCeo ? "enter individual eggs, not crates. One crate contains 30 eggs. Enter zero if no eggs were collected." : "enter full crates and loose pieces in separate boxes. One crate contains 30 eggs. Leave an unused box blank or enter zero."}</p>
      ${[["eggs_large", "large eggs"], ["eggs_medium", "medium eggs"], ["eggs_small", "small eggs"], ["eggs_cracked", "cracked or broken eggs"]].map(([k, label]) => html`<${Field} key=${k} label=${f.name + " " + label + (vm.isCeo ? "" : " (crates)")} mode="numeric" ...${bind(f.id, k)} />
        ${!vm.isCeo && html`<${Field} label=${f.name + " " + label + " (pieces)"} mode="numeric" ...${bind(f.id, k + "_pieces")} />`}
        ${!vm.isCeo && eggEntered(f.id, k) && crateEggs(of(f.id,k),of(f.id,k + "_pieces")) !== null && html`<p role="status">${label}: ${eggCount(f.id,k)} individual eggs.</p>`}`)}
      
      ${eggKeys.some(k => eggEntered(f.id, k)) && valid && html`<p>Total eggs: ${eggsTyped(f.id)}; ${eggBreakdown(f.id).crates} full crates and ${eggBreakdown(f.id).loose} loose eggs.${projectedClosing(f) > 0 ? ` Production rate: ${Math.round(eggsTyped(f.id) / projectedClosing(f) * 1000) / 10} percent.` : ""}</p>`}
      ${!vm.isCeo && eggKeys.some(k => eggEntered(f.id, k)) && valid && html`<p>Saleable eggs: ${eggsTyped(f.id) - eggCount(f.id,"eggs_cracked")}. Cracked and broken eggs count toward production only.</p>`}
      <p>Closing birds once approved: ${projectedClosing(f)}</p>`}<//>`)}<//>
    ${allDone && html`<p role="status">All selected flocks already have a record for this date. Choose another date or flock.</p>`}
    ${!valid && html`<p role="alert" class="error">${vm.isCeo ? "Enter valid whole numbers. Deaths, culled and sold birds cannot exceed available birds plus additions." : "Enter whole, nonnegative counts of crates, pieces and birds. Deaths and sold birds cannot exceed available birds."}</p>`}
    ${vm.isCeo && html`<div class="narrow left"><${Field} label="Note (optional)" value=${note} onInput=${setNote} /></div>`}
    ${vm.isCeo && html`<p>${selectedFlock ? "Submit only the selected flock’s record." : "Submit all filled, unrecorded flock records. Blank and already recorded flocks are skipped."}</p>`}
    <${Actions}><${Btn} enabled=${free() && valid && filled.length > 0 && isDate(date)} onClick=${() => V.submitFlockRecord(date, note, filled.map((f) => ({
      flock_id: f.id, ...Object.fromEntries((vm.isCeo ? ["deaths", "cause", "culled", "sold", "added", ...eggKeys] : ["deaths", "sold", ...eggKeys]).map(k => [k, !vm.isCeo && eggKeys.includes(k) && eggEntered(f.id,k) ? String(eggCount(f.id,k)) : of(f.id,k).trim()])),
    })))}>${vm.isCeo ? "Save bird record" : "Send to General Manager for approval"}<//><//><//>`;
}

// ------------------------------------------------------------------ feed and FCR

function FlockFeed({ id }) {
  useLoad(() => V.loadFlockFeed(id), [id]);
  const [v, bind, , set] = useForm({ kg: "", cost: "", date: today(), note: "" });
  const f = vm.flockFeed?.flock?.id === id ? vm.flockFeed : null;
  if (!f) return html`<${Page} title="Feed"><p>Loading...</p><//>`;
  return html`<${Page} title=${`Feed: ${f.flock.name}`}>
    <p>Feed given to this flock, and how well it is turned into eggs. The production manager records feed; no approval needed.</p>
    <${Grid}>
      <${Section} title="Efficiency so far">
        <${KeyValue} rows=${[
          ["Total feed (kg)", f.total_kg],
          ["Total feed cost (GHS)", f.total_cost],
          ["Birds on hand", String(f.birds)],
          ["Feed per bird (kg)", f.kg_per_bird || "—"],
          ["Total eggs collected", f.eggs_count ?? "—"],
          ["Feed per crate of eggs (kg)", f.kg_per_crate || "not enough egg records yet"],
          ["Feed per kg of weight gain", f.kg_per_kg_gain || "needs weight records"],
        ]} />
        <p>One crate contains 30 eggs. Feed per crate of eggs is the feed-conversion ratio for layers; feed per kg of gain is the one for broilers. Lower is better.</p><//>
      <${Section} title="Record feed given">
        <${Field} label="Feed given (kg)" mode="decimal" ...${bind("kg")} />
        <${Field} label="Cost (GHS, optional)" mode="decimal" ...${bind("cost")} />
        <${Field} label="Date (year-month-day)" ...${bind("date")} />
        <${Field} label="Note (optional), for example the feed type" ...${bind("note")} />
        <${Btn} enabled=${free() && amount(v.kg) > 0 && isDate(v.date)}
          onClick=${async () => { if (await V.recordFeed(id, v.kg, v.cost, v.date, v.note)) set({ kg: "", cost: "", note: "" }); }}>Record feed<//><//>
    <//>
    <h2>Recent feed</h2>
    ${f.entries.length === 0 && html`<p>No feed recorded yet.</p>`}
    <ul class="plain">${f.entries.map((e) => html`<li key=${e.id}>${e.record_date}: ${e.kg} kg${amount(e.cost) > 0 ? `, GHS ${e.cost}` : ""}${e.note ? ` — ${e.note}` : ""}</li>`)}</ul>
    <${Actions}><${Btn} secondary onClick=${() => V.go("Flocks")}>Back to birds<//><//><//>`;
}

const OP_TYPES = [["CLEANING","Cleaning"],["DISINFECTION","Disinfection"],["VISITOR","Visitor entry"],["PEST_CONTROL","Pest control"],["INSPECTION","Inspection"],["BATCH_SOURCE","Incoming batch / supplier"],["BATCH_DISPATCH","Outgoing batch / customer"]];
const opName = k => OP_TYPES.find(x=>x[0]===k)?.[1] ?? k;
const shown = (v,u="") => v == null ? "Not recorded" : v+u;
function FlockInsights({ id }) {
  useLoad(()=>V.loadFlockInsights(id),[id]);
  const f=vm.flockInsights?.flock?.id===id?vm.flockInsights:null;
  const [v,bind,,set]=useForm({kind:"CLEANING",record_date:today(),reference:"",note:"",needs_action:false,laying_rate:"",feed_kg_per_crate:""});
  const [selected, select]=useState(null);
  const [resolution, setResolution]=useState("");
  useEffect(()=>{ if(f) set({laying_rate:String(f.targets.laying_rate??""),feed_kg_per_crate:String(f.targets.feed_kg_per_crate??"")}); },[f?.flock.id,f?.targets.laying_rate,f?.targets.feed_kg_per_crate]);
  if(!f) return html`<${Page} title="Performance & biosecurity"><p>${free()?"Information unavailable.": "Loading…"}</p><${Btn} secondary onClick=${()=>V.loadFlockInsights(id)}>Retry<//><//>`;
  const w=f.current, p=f.previous, t=f.targets;
  const delta=w.laying_rate==null||t.laying_rate==null?null:Math.round((w.laying_rate-t.laying_rate)*100)/100;
  const feedDelta=w.feed_kg_per_crate==null||t.feed_kg_per_crate==null?null:Math.round((w.feed_kg_per_crate-t.feed_kg_per_crate)*100)/100;
  return html`<${Page} title=${"Performance & biosecurity: "+f.flock.name}>
    <section class="dashboard-banner"><div><h2>Last seven completed days</h2><p>Through ${f.end} · ${w.recorded_days} of 7 days approved · ${w.feed_days} days with feed records</p></div></section>
    <${MetricTiles} items=${[
      {label:"Eggs",value:shown(w.eggs),detail:w.eggs==null?"":w.crates+" crates + "+w.loose_eggs+" loose eggs; previous: "+shown(p.eggs," eggs")},
      {label:"Laying rate",value:shown(w.laying_rate,"%"),detail:"Previous week: "+shown(p.laying_rate,"%")},
      {label:"Feed per crate",value:shown(w.feed_kg_per_crate," kg"),detail:w.matched_days+" matched days; previous: "+shown(p.feed_kg_per_crate," kg")},
      {label:"Next 7 days forecast",value:shown(w.forecast_eggs),detail:w.forecast_eggs==null?"Requires 7 approved days and stable bird counts":"Eggs, assuming recent production continues"},
      {label:"Deaths recorded",value:w.deaths,detail:"Previous week: "+p.deaths},
      {label:"Estimated margin",value:"GHS "+w.estimated_margin,detail:"Previous: GHS "+p.estimated_margin}
    ]}/>
    <p class="hint">Margin values sellable eggs and birds at today's configured prices and subtracts recorded feed and health costs. Not actual sales or full profit. Incomplete records can distort comparisons. Laying rate uses closing birds on reported days.</p>
    <${Grid}>
      <${Section} title="Owner-defined targets">
        <${KeyValue} rows=${[["Laying target",shown(t.laying_rate,"%")],["Actual minus target",shown(delta," percentage points")],["Feed target",shown(t.feed_kg_per_crate," kg/crate")],["Actual minus target",shown(feedDelta," kg/crate")]]}/>
        ${vm.isCeo && f.flock.active && html`<p>Leave a target blank to remove it. Use your breed and age-specific farm plan.</p>
          <${Field} label="Laying target (%)" mode="decimal" ...${bind("laying_rate")}/>
          <${Field} label="Feed target (kg per 30 eggs)" mode="decimal" ...${bind("feed_kg_per_crate")}/>
          <${Btn} enabled=${free()} onClick=${()=>V.saveTargets(id,{laying_rate:v.laying_rate,feed_kg_per_crate:v.feed_kg_per_crate})}>Save targets<//>`}
      <//>
      <${Section} title="Vaccination reminders">
        ${f.health_alerts.length===0?html`<p>No reminders due within 7 days. A reminder requires a recorded next-due date.</p>`:f.health_alerts.map(a=>html`<p key=${a.id}>${a.name}: ${a.date} — ${a.status.replaceAll("_"," ").toLowerCase()}</p>`)}
        <${Btn} secondary onClick=${()=>V.go("FlockHealth",{id})}>Open vaccines & health<//>
      <//>
    <//>
    <${Section} title="Daily trend (14 completed days)">
      <ul class="plain">${f.days.map(d=>html`<li key=${d.date}>${d.date}: ${shown(d.eggs," eggs")}; production percentage: ${d.eggs == null ? "Not recorded" : d.closing > 0 ? dailyProductionPercent(d.eggs,d.closing) + "%" : "Not applicable"}; ${d.closing} closing birds; ${d.deaths} deaths</li>`)}</ul>
    <//>
    ${f.flock.active && html`<${Section} title="Record biosecurity or traceability">
      <${Picker} label="Activity" options=${OP_TYPES.map(x=>x[1])} value=${opName(v.kind)} onChange=${label=>set({kind:OP_TYPES.find(x=>x[1]===label)?.[0]??"CLEANING"})}/>
      <${Field} label="Date (year-month-day)" ...${bind("record_date")}/>
      <${Field} label="Person, location or lot reference" ...${bind("reference")}/>
      <${Field} label="Activity details (include lot, quantity or cleaning method as relevant)" ...${bind("note")}/>
      <${Check} label="Follow-up action required" checked=${v.needs_action} onChange=${needs_action=>set({needs_action})}/>
      <${Btn} enabled=${free()&&v.reference.trim()&&v.note.trim()&&isDate(v.record_date)} onClick=${async()=>{if(await V.recordOperation(id,{kind:v.kind,record_date:v.record_date,reference:v.reference,note:v.note,needs_action:v.needs_action}))set({reference:"",note:"",needs_action:false});}}>Save activity<//>
    <//>`}
    <${Section} title="Activity history (latest 100; open follow-ups first)">
      ${!f.operations.length&&html`<p>No activities recorded yet.</p>`}
      ${f.operations.map(r=>html`<${Card} key=${r.id} title=${opName(r.kind)+" · "+r.record_date}>
        <p>${r.reference}: ${r.note}</p><p class="hint">Recorded by ${r.recorder} · ${r.open?"Follow-up required":r.resolution?"Resolved":"Recorded"}</p>
        ${r.resolution&&html`<p>Resolution by ${r.resolver}: ${r.resolution}</p>`}
        ${r.open&&(selected===r.id?html`<${Field} label="Resolution" value=${resolution} onInput=${setResolution}/><${Btn} enabled=${free()&&resolution.trim()} onClick=${async()=>{if(await V.resolveOperation(id,r.id,resolution)){select(null);setResolution("");}}}>Resolve follow-up<//><${Btn} secondary onClick=${()=>select(null)}>Cancel<//>`:html`<${Btn} secondary onClick=${()=>{select(r.id);setResolution("");}}>Resolve ${opName(r.kind)} follow-up<//>`)}
      <//>`)}
    <//>
  <//>`;
}
function FlockEnvironment({ id }) {
  useLoad(() => V.loadFlockEnvironment(id), [id]);
  const [v, bind, , set] = useForm({ water_l: "", temperature_c: "", humidity_pct: "", record_date: today(), note: "" });
  const f = vm.flockEnvironment?.flock?.id === id ? vm.flockEnvironment : null;
  if (!f) return html`<${Page} title="Water & house conditions"><p>Loading...</p><//>`;
  return html`<${Page} title=${`Water & conditions: ${f.flock.name}`}>
    <p>Record the full day's water consumption once per flock, plus measured temperature and humidity if available. Zero water is a valid observation; missing measurements stay blank.</p>
    <${Section} title="Daily observation">
      <${Field} label="Date (year-month-day)" ...${bind("record_date")} />
      <${Field} label="Water consumed (litres)" mode="decimal" ...${bind("water_l")} />
      <${Field} label="Temperature (°C, optional)" mode="decimal" ...${bind("temperature_c")} />
      <${Field} label="Relative humidity (percent, optional)" mode="decimal" ...${bind("humidity_pct")} />
      <${Field} label="Note (optional)" ...${bind("note")} />
      <${Btn} enabled=${free() && v.water_l.trim() !== "" && isDate(v.record_date)}
        onClick=${async () => { if (await V.recordEnvironment(id, v)) set({ water_l: "", temperature_c: "", humidity_pct: "", note: "" }); }}>Save observation<//>
    <//>
    <h2>Recent daily observations</h2>
    ${f.entries.length === 0 && html`<p>No observations recorded yet.</p>`}
    <ul class="plain">${f.entries.map(e => html`<li key=${e.id}>${e.record_date}: ${e.water_l} litres${e.ml_per_bird ? `, ${e.ml_per_bird} ml per closing bird` : ""}${e.temperature_c ? `, ${e.temperature_c} °C` : ""}${e.humidity_pct ? `, ${e.humidity_pct}% humidity` : ""}${e.note ? ` — ${e.note}` : ""}</li>`)}</ul>
    <${Actions}><${Btn} secondary onClick=${() => V.go("Flocks")}>Back to birds<//><//><//>`;
}

function FlockHealth({ id }) {
  useLoad(() => V.loadFlockHealth(id), [id]);
  const [v, bind, , set] = useForm({ kind: "VACCINE", name: "", cost: "", date: today(), next_due: "", note: "" });
  const f = vm.flockHealth?.flock?.id === id ? vm.flockHealth : null;
  if (!f) return html`<${Page} title="Health"><p>Loading...</p><//>`;
  const kinds = [["VACCINE", "Vaccine"], ["TREATMENT", "Treatment / medicine"], ["CHECK", "Check-up"], ["OTHER", "Other"]];
  const kindLabel = (k) => (kinds.find((x) => x[0] === k) || ["", k])[1];
  return html`<${Page} title=${`Vaccines & health: ${f.flock.name}`}>
    <p>Vaccinations, treatments and health checks for this flock. Set a next-due date for a vaccine and it is flagged when due.</p>
    <${Grid}>
      <${Section} title="Record a vaccine or treatment">
        <${Radios} legend="What kind" options=${kinds} value=${v.kind} onChange=${(k) => set({ kind: k })} />
        <${Field} label="Name (vaccine or medicine)" ...${bind("name")} />
        <${Field} label="Cost (GHS, optional)" mode="decimal" ...${bind("cost")} />
        <${Field} label="Date (year-month-day)" ...${bind("date")} />
        <${Field} label="Next due (year-month-day, optional)" ...${bind("next_due")} />
        <${Field} label="Note (optional)" ...${bind("note")} />
        <${Btn} enabled=${free() && isDate(v.date) && ((v.kind !== "VACCINE" && v.kind !== "TREATMENT") || v.name.trim())}
          onClick=${async () => { if (await V.recordHealth(id, { kind: v.kind, name: v.name.trim(), cost: v.cost.trim(), record_date: v.date.trim(), next_due: v.next_due.trim(), note: v.note.trim() })) set({ name: "", cost: "", next_due: "", note: "" }); }}>Save record<//><//>
    <//>
    <h2>History</h2>
    ${f.events.length === 0 && html`<p>Nothing recorded yet.</p>`}
    <ul class="plain">${f.events.map((e) => html`<li key=${e.id}>${e.record_date}: ${kindLabel(e.kind)}${e.name ? ` — ${e.name}` : ""}${amount(e.cost) > 0 ? `, GHS ${e.cost}` : ""}${e.next_due ? `. Next due ${e.next_due}${e.due_soon ? " (due now)" : ""}` : ""}${e.note ? `. ${e.note}` : ""}</li>`)}</ul>
    <${Actions}><${Btn} secondary onClick=${() => V.go("Flocks")}>Back to birds<//><//><//>`;
}

function FlockWeight({ id }) {
  useLoad(() => V.loadFlockWeight(id), [id]);
  const [v, bind, , set] = useForm({ grams: "", sample: "", date: today(), note: "" });
  const f = vm.flockWeight?.flock?.id === id ? vm.flockWeight : null;
  if (!f) return html`<${Page} title="Weight"><p>Loading...</p><//>`;
  return html`<${Page} title=${`Weight & growth: ${f.flock.name}`}>
    <p>Average bird weight over time. Record the average of a few weighed birds; the growth is worked out for you.</p>
    <${Grid}>
      <${Section} title="Growth so far">
        <${KeyValue} rows=${[
          ["Latest average (kg)", f.latest_kg || "—"],
          ["First record (kg)", f.first_kg || "—"],
          ["Total gain (kg)", f.gain_kg || "—"],
          ["Daily gain (g/day)", f.daily_gain_g || "needs two records"],
        ]} /><//>
      <${Section} title="Record a weighing">
        <${Field} label="Average weight (grams)" mode="numeric" ...${bind("grams")} />
        <${Field} label="Birds weighed (optional)" mode="numeric" ...${bind("sample")} />
        <${Field} label="Date (year-month-day)" ...${bind("date")} />
        <${Field} label="Note (optional)" ...${bind("note")} />
        <${Btn} enabled=${free() && Number(v.grams) > 0 && isDate(v.date)}
          onClick=${async () => { if (await V.recordWeight(id, v.grams, v.sample, v.date, v.note)) set({ grams: "", sample: "", note: "" }); }}>Record weight<//><//>
    <//>
    <h2>Recent weighings</h2>
    ${f.entries.length === 0 && html`<p>No weights recorded yet.</p>`}
    <ul class="plain">${f.entries.map((e) => html`<li key=${e.id}>${e.record_date}: ${e.kg} kg${e.sample > 1 ? ` (${e.sample} birds)` : ""}${e.note ? ` — ${e.note}` : ""}</li>`)}</ul>
    <${Actions}><${Btn} secondary onClick=${() => V.go("Flocks")}>Back to birds<//><//><//>`;
}

function FlockProfit({ id }) {
  useLoad(() => V.loadFlockProfit(id), [id]);
  const f = vm.flockProfit?.flock?.id === id ? vm.flockProfit : null;
  if (!f) return html`<${Page} title="Profit"><p>Loading...</p><//>`;
  return html`<${Page} title=${`Profit: ${f.flock.name}`}>
    <p>Estimated production value, not cash received: sellable eggs valued at the price per 30 eggs, plus birds sold, less recorded feed and health costs. Cracked eggs are excluded.</p>
    <${Grid}>
      <${Section} title="Money in">
        <${KeyValue} rows=${[
          ["Eggs collected", f.eggs_count ?? "—"],
          ["Cracked eggs (not valued)", f.cracked_eggs ?? "—"],
          [`Sellable eggs (${f.sellable_eggs ?? "—"}, about ${f.eggs_crates} crates at GHS ${f.egg_price} per crate)`, `GHS ${f.egg_revenue}`],
          [`Birds sold (${f.birds_sold} x GHS ${f.bird_price})`, `GHS ${f.bird_revenue}`],
          ["Total money in", `GHS ${f.revenue}`],
        ]} /><//>
      <${Section} title="Money out">
        <${KeyValue} rows=${[
          ["Feed cost", `GHS ${f.feed_cost}`],
          ["Health cost", `GHS ${f.health_cost}`],
          ["Total money out", `GHS ${f.costs}`],
        ]} /><//>
    <//>
    ${f.ungraded_records > 0 && html`<p>Some older records have no complete grade breakdown. Check the original counts before relying on this estimate.</p>`}
    <p class="total">Profit so far: GHS ${f.profit}</p>
    ${amount(f.egg_price) === 0 && amount(f.bird_price) === 0 && html`<p>Set flock profit valuation prices under Products and prices so the money-in figures are filled in.</p>`}
    <${Actions}><${Btn} secondary onClick=${() => V.go("Flocks")}>Back to birds<//><//><//>`;
}

function FlockPrices() {
  useLoad(V.loadFlockPrices);
  const [v, bind, clear] = useForm({ egg: "", bird: "" });
  const p = vm.flockPrices;
  if (!p) return html`<${Page} title="Egg & bird prices"><p>Loading...</p><//>`;
  return html`<${Page} title="Egg & bird prices"><${Grid}>
    <${Section} title="Where things stand">
      <p>Egg crate price (30 eggs): GHS ${p.egg_crate_price}</p>
      <p>Bird price: GHS ${p.bird_price}</p><//>
    <${Section} title="Change the prices">
      <p>These are valuation prices for estimated flock profit, not selling prices. Leave a box empty to keep what is saved.</p>
      <${Field} label="Egg crate price (GHS)" mode="decimal" ...${bind("egg")} />
      <${Field} label="Bird price (GHS)" mode="decimal" ...${bind("bird")} />
      <${Btn} enabled=${free() && (v.egg.trim() || v.bird.trim())} onClick=${async () => { if (await V.saveFlockPrices(v.egg, v.bird)) clear(); }}>Save<//><//>
  <//><//>`;
}

// ------------------------------------------------------------------ locked and starting

export function Locked() {
  const [note, setNote] = useState(null);
  const [asking, setAsking] = useState(false);
  const [pin, setPin] = useState("");
  const [show, setShow] = useState(false);
  const hello = async () => { setAsking(true); setNote(null); setNote(await V.unlock()); setAsking(false); };
  const enterPin = async () => { setAsking(true); setNote(null); const m = await V.unlockPin(pin); setPin(""); setNote(m); setAsking(false); };
  useLoad(() => { if (vm.helloAvailable) return hello(); });
  return html`<${Page} title="Eastward Farms is locked" showBack=${false}><div class="narrow">
    <div class="center"><${Logo} size="96" described /></div>
    ${vm.helloAvailable && html`<p>Use Windows Hello (your fingerprint, face or PIN) to open the app.</p>`}
    ${vm.hasPin && html`<div>
      <${Field} label="App PIN" type=${show ? "text" : "password"} value=${pin}
        onInput=${(e) => setPin(e.target.value.replace(/\D/g, "").slice(0, 8))} />
      <${ShowToggle} checked=${show} onChange=${setShow} />
      <${Btn} enabled=${!asking && pin.length >= 4} onClick=${enterPin}>Unlock with PIN<//></div>`}
    <p role="status">${note}</p>
    <${Actions}>${vm.helloAvailable && html`<${Btn} enabled=${!asking} onClick=${hello}>Use Windows Hello<//>`}<${Btn} secondary onClick=${V.logout}>Sign out<//><//></div><//>`;
}
export const Starting = () => html`<${Page} title="Eastward Farms" showBack=${false}>
  <div class="center"><${Logo} size="96" described /><p role="status">Opening your account. Please wait a moment.</p></div><//>`;

export const SCREENS = {
  Login, ForgotPassword, ResetWithCode, CashierHome, Kyc, Pos, NewSale, SaleDetail, Receipt, StaffList, StaffDetail, Team, TeamMember,
  AddPerson, PaymentsSetup, EmailSetup, ResetRequests, Unmatched, Stock, RecordStock, Products, Reports, CreditList, CreditDetail, CreditSettings,
  Expenses, AddExpense, Flocks, FlockApprovals, RecordFlocks, FlockFeed, FlockInsights, FlockEnvironment, FlockHealth, FlockWeight, FlockProfit, FlockPrices,
};

