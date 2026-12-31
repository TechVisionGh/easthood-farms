import { html, render, useEffect, useState } from "./vendor/htm-preact.js";
import * as V from "./vm.js";
import { Btn, Logo } from "./ui.js";
import { Locked, SCREENS, Starting } from "./screens.js";
const { vm } = V;

// ---------------------------------------------------------------- side menu

function menu() {
  if (vm.isCashier) {
    return [["CashierHome", "My work"], ...(vm.me.clocked_in ? [["Pos", "Point of sale"], ["NewSale", "New sale"], ["CreditList", "Credit customers"]] : [])];
  }
  const ceo = vm.isCeo;
  return [
    ["StaffList", ceo ? "CEO home" : "Cashiers"],
    // The production manager has one daily record: eggs, deaths and birds. Once the CEO approves it, the eggs go into stock.
    ...(ceo ? [["Stock", "Stock: approve and load"], ["Flocks", "Birds: flocks and daily records"]]
      : [["RecordFlocks", "Daily record: eggs, deaths and birds"], ["Flocks", "Birds: flocks and records sent"], ["Stock", "Stock: view"]]),
    ["Expenses", "Expenditure"],
    ["CreditList", "Credit owed by customers"],
    ["Reports", "Download reports"],
    ...(ceo ? [["Products", "Products and prices"], ["PaymentsSetup", "Payments setup"]] : []),
    ["Team", "Team and accounts"],
    ["Unmatched", "Unmatched payments"],
    ...(ceo ? [["ResetRequests", "Password reset requests"], ["EmailSetup", "Email setup"]] : []),
  ];
}

function Side() {
  const names = vm.stack.map((s) => s.name);
  const items = menu();
  const current = [...names].reverse().find((n) => items.some(([i]) => i === n));
  return html`<div class="side">
    <div class="brand"><${Logo} size="44" /><strong>Eastward Farms</strong></div>
    <nav aria-label="Main"><ul>${items.map(([name, label]) => html`<li key=${name}>
      <button aria-current=${current === name ? "page" : undefined} onClick=${() => V.jump(name)}>${label}</button></li>`)}</ul></nav>
    <div class="who">
      ${vm.tracking && html`<p class="tracking">Your location is shared while you are clocked in.</p>`}
      <p>Signed in as ${vm.me.user.name}</p>
      <p class="role-line">${vm.isCashier ? "Cashier" : vm.isCeo ? "General manager" : "Production manager"}</p>
      <${Btn} secondary enabled=${vm.busy === 0} onClick=${V.logout}>Sign out<//>
    </div></div>`;
}

// ---------------------------------------------------------------- speech for screen readers

/** Notices are read out once, after the new screen's heading. Clearing first makes a repeated notice read again. */
function speak(id, text, wait) {
  const el = document.getElementById(id);
  el.textContent = "";
  const t = setTimeout(() => { el.textContent = text; }, wait);
  return () => clearTimeout(t);
}

function App() {
  const [, bump] = useState(0);
  useEffect(() => { V.onChange(() => bump((n) => n + 1)); bump((n) => n + 1); }, []);
  useEffect(() => (vm.message ? speak("say", vm.message, 350) : undefined), [vm.messageSeq]);
  useEffect(() => (vm.update?.info ? speak("status", `A new version of Eastward Farms is ready. Find the Update now button near the top of the screen.`, 1500) : undefined), [vm.update?.info?.version]);
  useEffect(() => (vm.update?.status ? speak("status", vm.update.status, 100) : undefined), [vm.update?.status]);
  // If something takes more than a moment, say so, so the screen never feels frozen.
  useEffect(() => (vm.busy > 0 ? speak("status", "Please wait, working.", 900) : undefined), [vm.busy > 0]);
  // When the control a person just used disappears (an approved card, for example), put focus back on the heading.
  useEffect(() => { if (document.activeElement === document.body && vm.busy === 0) document.querySelector("h1")?.focus({ preventScroll: true }); });

  if (!vm.boot) return html`<main class="center"><p role="status">Opening Eastward Farms.</p></main>`;
  if (vm.locked) return html`<div class="shell solo" key="locked"><${Locked} /></div>`;
  if (vm.starting) return html`<div class="shell solo" key="starting"><${Starting} /></div>`;
  const { name, key, ...args } = vm.screen;
  const Screen = SCREENS[name];
  return html`<div class=${vm.me ? "shell" : "shell solo"} key="open">${vm.me && html`<${Side} />`}<${Screen} key=${key} ...${args} /></div>`;
}

render(html`<${App} />`, document.getElementById("app"));
V.start();
