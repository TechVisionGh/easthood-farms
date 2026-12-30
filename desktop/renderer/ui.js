// Shared building blocks. Everything is a native control, so NVDA, JAWS and Narrator read it without extra work.
import { html, useEffect, useRef, useState } from "./vendor/htm-preact.js";
import * as V from "./vm.js";
const { vm } = V;

export const Logo = ({ size, described }) =>
  html`<img src="logo.svg" width=${size} height=${size} alt=${described ? "Eastward Farms logo" : ""} />`;

/** The page of one screen. The heading takes focus when the screen opens, so a screen reader says where you are. */
export function Page({ title, showBack = true, children }) {
  const h1 = useRef();
  useEffect(() => { h1.current.focus({ preventScroll: true }); scrollTo(0, 0); }, []);
  useEffect(() => { document.title = `${title} - Eastward Farms`; }, [title]);
  return html`<main>
    <header class="bar">
      ${showBack && html`<button class="link" onClick=${V.back}>Back</button>`}
      <h1 tabindex="-1" ref=${h1}>${title}</h1>
    </header>
    <div class=${`progress ${vm.busy ? "on" : ""}`} aria-hidden="true"></div>
    <${Notices} />
    <div class="content">${children}</div>
  </main>`;
}

function Notices() {
  const u = vm.update;
  return html`
    ${vm.message && html`<div class="notice"><p>Notice: ${vm.message}</p>
      <button class="link" onClick=${() => { V.clearMessage(); document.querySelector("h1")?.focus(); }}>Dismiss notice</button></div>`}
    ${u?.info && html`<section class="notice update" aria-label="Update">
      <h2>A new version of Eastward Farms is ready (${u.info.version}).</h2>
      ${u.status && html`<p>${u.status}</p>`}
      <${Btn} enabled=${!u.working} onClick=${V.startUpdate}>${u.working ? "Updating" : "Update now"}<//>
    </section>`}`;
}

export const Section = ({ title, children, wide }) =>
  html`<section class=${wide ? "card wide" : "card"}><h2>${title}</h2>${children}</section>`;
export const Card = ({ title, children }) => html`<article class="card inner"><h3>${title}</h3>${children}</article>`;
export const Grid = ({ children }) => html`<div class="grid">${children}</div>`;
export const Actions = ({ children }) => html`<div class="actions">${children}</div>`;

/** A button that cannot be pressed now stays reachable with Tab and is read as unavailable, so focus never disappears. */
export function Btn({ children, onClick, enabled = true, secondary, danger, submit }) {
  return html`<button type=${submit ? "submit" : "button"} aria-disabled=${enabled ? undefined : "true"}
    class=${danger ? "danger" : secondary ? "secondary" : "primary"}
    onClick=${(e) => { if (!enabled) e.preventDefault(); else onClick?.(e); }}>${children}</button>`;
}

let ids = 0;
const useId = () => useState(() => `f${++ids}`)[0];

export function Field({ label, value, onInput, type = "text", mode, required, hint, autocomplete = "off" }) {
  const id = useId();
  return html`<div class="field"><label for=${id}>${label}</label>
    <input id=${id} type=${type} value=${value} inputmode=${mode} required=${required} autocomplete=${autocomplete}
      aria-describedby=${hint ? `${id}h` : undefined} spellcheck="false" onInput=${(e) => onInput(e.currentTarget.value)} />
    ${hint && html`<p class="hint" id=${`${id}h`}>${hint}</p>`}</div>`;
}

export const Check = ({ label, checked, onChange }) =>
  html`<label class="choice"><input type="checkbox" checked=${checked} onChange=${(e) => onChange(e.currentTarget.checked)} /> ${label}</label>`;
export const ShowToggle = (p) => html`<${Check} label="Show what I type" ...${p} />`;

export function Radios({ legend, options, value, onChange, hideLegend }) {
  const name = useId();
  return html`<fieldset><legend class=${hideLegend ? "sr" : ""}>${legend}</legend>
    ${options.map(([v, label]) => html`<label class="choice" key=${v}>
      <input type="radio" name=${name} checked=${value === v} onChange=${() => onChange(v)} /> ${label}</label>`)}
  </fieldset>`;
}

export function Picker({ label, options, value, onChange }) {
  const id = useId();
  return html`<div class="field"><label for=${id}>${label}</label>
    <select id=${id} value=${value} onChange=${(e) => onChange(e.currentTarget.value)}>
      <option value="">Choose</option>${options.map((o) => html`<option key=${o} value=${o}>${o}</option>`)}
    </select></div>`;
}

/** Dashboard tiles keep labels and numbers together in reading order. */
export function MetricTiles({ items }) {
  return html`<div class="metric-grid">${items.map(({label, value, detail, tone}) => html`
    <article class=${"metric" + (tone === "attention" ? " metric-attention" : "")} key=${label}>
      <h3>${label}</h3><p class="metric-value">${value ?? "Unavailable"}</p>
      ${detail && html`<p class="metric-detail">${detail}</p>`}
    </article>`)}</div>`;
}
export const KeyValue = ({ rows }) =>
  html`<dl>${rows.map(([k, v]) => html`<div key=${k}><dt>${k}</dt><dd>${v}</dd></div>`)}</dl>`;

/** A native dialog: it holds focus, Escape closes it, and focus goes back to where it was. */
export function Dialog({ title, onClose, children }) {
  const ref = useRef();
  const id = useId();
  useEffect(() => { ref.current.showModal(); }, []);
  return html`<dialog ref=${ref} aria-labelledby=${id} onClose=${onClose}>
    <h2 id=${id}>${title}</h2>${children(() => ref.current.close())}</dialog>`;
}

/** Text boxes for one small form: [values, field(name) props, clear]. */
export function useForm(initial) {
  const [v, setV] = useState(initial);
  const bind = (name) => ({ value: v[name], onInput: (value) => setV((old) => ({ ...old, [name]: value })) });
  return [v, bind, () => setV(initial), (changes) => setV((old) => ({ ...old, ...changes }))];
}
export const useLoad = (fn, deps = []) => useEffect(() => { fn(); }, deps);
