// Bird records: placement, daily numbers, approval, automatic opening count, laying rate, reports.
import assert from "node:assert/strict";
import { api, makePerson, readyCashier, resetDatabase, sql } from "./helpers.ts";

const t = (name: string, fn: () => Promise<void>) =>
  Deno.test({ name, sanitizeOps: false, sanitizeResources: false, fn: async () => { await resetDatabase(); await fn(); } });

const day = (back: number) => new Date(Date.now() - back * 86_400_000).toISOString().slice(0, 10);

async function setup() {
  const { manager } = await readyCashier();
  const ceo = await makePerson("CEO");
  const f = await api("POST", "flocks", { token: ceo.token, json: { name: "House 1", breed: "Isa Brown", birds: "2000", placed_date: day(10) } });
  assert.equal(f.status, 201, JSON.stringify(f.body));
  return { manager, ceo, flockId: f.body.id as number };
}

t("only the CEO places a flock, and managers can see it", async () => {
  const { manager, flockId } = await setup();
  assert.equal((await api("POST", "flocks", { token: manager.token, json: { name: "X1", birds: "10" } })).status, 403);
  const list = await api("GET", "flocks", { token: manager.token });
  assert.equal(list.body.flocks[0].birds, 2000);
  assert.equal(list.body.flocks[0].id, flockId);
  assert.equal((await api("POST", "flocks", { token: (await makePerson("CEO")).token, json: { name: "House 1", birds: "5" } })).status, 409);
});

t("a manager's numbers do nothing until the CEO approves, and the CEO can correct them", async () => {
  const { manager, ceo, flockId } = await setup();
  const r = await api("POST", "flocks/record", { token: manager.token, json: { date: day(1), lines: [{ flock_id: flockId, deaths: "12", culled: "3", eggs: "1500", cause: "Heat" }] } });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal((await api("GET", "flocks", { token: manager.token })).body.flocks[0].birds, 2000);
  const reqs = (await api("GET", "flocks/requests", { token: ceo.token })).body.requests;
  assert.equal(reqs.length, 1);
  assert.equal((await api("POST", `flocks/requests/${reqs[0].id}/approve`, { token: manager.token, json: {} })).status, 403);
  const ok = await api("POST", `flocks/requests/${reqs[0].id}/approve`, { token: ceo.token, json: { deaths: "10" } });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal((await api("GET", "flocks", { token: ceo.token })).body.flocks[0].birds, 1987); // 2000 - 10 - 3
  assert.equal((await api("POST", `flocks/requests/${reqs[0].id}/approve`, { token: ceo.token, json: {} })).status, 409);
});

t("opening birds fill in by themselves from yesterday, with laying rate and mortality", async () => {
  const { manager, ceo, flockId } = await setup();
  const send = async (d: string, line: Record<string, unknown>) => {
    await api("POST", "flocks/record", { token: manager.token, json: { date: d, lines: [{ flock_id: flockId, ...line }] } });
    const id = (await api("GET", "flocks/requests", { token: ceo.token })).body.requests.find((x: any) => x.status === "PENDING").id;
    assert.equal((await api("POST", `flocks/requests/${id}/approve`, { token: ceo.token, json: {} })).status, 200);
  };
  await send(day(2), { deaths: "20", eggs: "1400" });
  await send(day(1), { deaths: "10", sold: "70", added: "100", eggs: "1600" });
  const today = (await api("GET", `flocks/daily?date=${day(0)}`, { token: manager.token })).body.flocks[0];
  assert.equal(today.opening, 2000 - 20 - 10 - 70 + 100); // 2000
  const y = (await api("GET", `flocks/daily?date=${day(1)}`, { token: manager.token })).body.flocks[0];
  assert.equal(y.opening, 1980);
  assert.equal(y.closing, 2000);
  assert.equal(y.deaths, 10);
  assert.equal(y.sold, 70);
  assert.equal(y.eggs, "1600.00");
  assert.equal(y.laying_rate, "80"); // 1600 eggs / 2000 birds
  assert.equal(y.mortality, "0.5"); // 10 / (1980 + 100)
});

t("duplicate days, impossible counts, future dates and bad numbers are refused", async () => {
  const { manager, ceo, flockId } = await setup();
  const post = (line: Record<string, unknown>, date = day(1)) =>
    api("POST", "flocks/record", { token: manager.token, json: { date, lines: [{ flock_id: flockId, ...line }] } });
  assert.equal((await post({ deaths: "-4" })).status, 400);
  assert.equal((await post({ deaths: "two" })).status, 400);
  assert.equal((await post({}, day(1))).status, 400);
  assert.equal((await post({ deaths: "1" }, day(-3))).status, 400);
  assert.equal((await post({ deaths: "1" }, day(30))).status, 400); // before placement
  assert.equal((await post({ deaths: "1" })).status, 201);
  assert.equal((await post({ deaths: "1" })).status, 409); // same flock, same day
  const big = await api("POST", "flocks/record", { token: manager.token, json: { date: day(2), lines: [{ flock_id: flockId, deaths: "3000" }] } });
  assert.equal(big.status, 201);
  const id = (await api("GET", "flocks/requests", { token: ceo.token })).body.requests.find((x: any) => x.deaths === 3000).id;
  assert.equal((await api("POST", `flocks/requests/${id}/approve`, { token: ceo.token, json: {} })).status, 409); // more than the birds there
  assert.equal((await api("POST", `flocks/requests/${id}/reject`, { token: ceo.token, json: {} })).status, 400); // reason needed
  assert.equal((await api("POST", `flocks/requests/${id}/reject`, { token: ceo.token, json: { note: "Recount" } })).status, 200);
  assert.equal((await post({ deaths: "3" }, day(2))).status, 201); // may resubmit after a rejection
});

t("the CEO's own record counts at once, and the flock report downloads", async () => {
  const { ceo, manager, flockId } = await setup();
  const r = await api("POST", "flocks/record", { token: ceo.token, json: { date: day(1), lines: [{ flock_id: flockId, deaths: "5", eggs: "900" }] } });
  assert.equal(r.status, 201);
  assert.equal((await api("GET", "flocks", { token: ceo.token })).body.flocks[0].birds, 1995);
  const rep = await api("GET", `reports/flocks?from=${day(1)}&to=${day(1)}`, { token: manager.token });
  assert.equal(rep.status, 200);
  const text = await rep.res.text();
  assert.match(text, /Opening birds/);
  assert.match(text, /House 1/);
  const [{ n }] = await sql`select count(*)::int as n from farm.flock_movements`;
  assert.equal(n, 2);
  await assert.rejects(() => sql`update farm.flock_movements set delta = 9`);
});

t("daily water is authorized, validated, deduplicated and normalized per closing bird", async () => {
  const {manager, ceo, flockId} = await setup();
  const cashier = await makePerson("CASHIER");
  const route = `flocks/${flockId}/environment`;
  const payload = {record_date: day(1), water_l: "510", temperature_c: "31.2", humidity_pct: "75"};
  assert.equal((await api("GET", route, {token: cashier.token})).status, 403);
  assert.equal((await api("POST", route, {token: cashier.token, json: payload})).status, 403);
  assert.equal((await api("POST", route, {token: manager.token, json: {...payload, humidity_pct: 101}})).status, 400);
  assert.equal((await api("POST", route, {token: manager.token, json: {...payload, record_date: day(11)}})).status, 400);
  assert.equal((await api("POST", route, {token: manager.token, json: payload})).status, 201);
  assert.equal((await api("POST", route, {token: manager.token, json: payload})).status, 409);
  assert.equal((await api("POST", route, {token: manager.token, json: {record_date: day(0), water_l: 0}})).status, 201);
  const result = await api("GET", route, {token: ceo.token});
  assert.equal(result.body.entries.length, 2);
  assert.equal(result.body.entries[0].water_l, "0.00");
  assert.equal(result.body.entries[0].temperature_c, "");
  assert.equal(result.body.entries[1].ml_per_bird, "255");
  assert.equal(result.body.entries[1].humidity_pct, "75.00");
});

t("30-egg crates: whole eggs, zero production, grade correction and exact estimated value", async () => {
  const { ceo, manager, flockId } = await setup();
  const post = (line: Record<string, unknown>, date = day(1)) => api("POST", "flocks/record", {token:manager.token, json:{date, lines:[{flock_id:flockId,...line}]}});
  assert.equal((await post({eggs_large:"1.5"})).status,400);
  assert.equal((await post({eggs_large:"90", eggs:"2"})).status,400);
  assert.equal((await post({eggs_large:"80", eggs_medium:"11", eggs_cracked:"10"})).status,201);
  const id=(await api("GET","flocks/requests",{token:ceo.token})).body.requests[0].id;
  assert.equal((await api("POST",`flocks/requests/${id}/approve`,{token:ceo.token,json:{eggs:"90"}})).status,400);
  assert.equal((await api("POST",`flocks/requests/${id}/approve`,{token:ceo.token,json:{eggs_large:"81"}})).status,200);
  await api("POST","settings/flock-prices",{token:ceo.token,json:{egg_crate_price:"45.50"}});
  await api("POST",`flocks/${flockId}/feed`,{token:manager.token,json:{kg:"30",cost:"10",record_date:day(1)}});
  const feed=(await api("GET",`flocks/${flockId}/feed`,{token:ceo.token})).body;
  assert.equal(feed.eggs_count,"102.00");
  assert.equal(feed.eggs_crates,"3.40");
  assert.equal(feed.kg_per_crate,"8.82");
  const profit=(await api("GET",`flocks/${flockId}/profit`,{token:ceo.token})).body;
  assert.equal(profit.cracked_eggs,"10.00");
  assert.equal(profit.sellable_eggs,"92.00");
  assert.equal(profit.eggs_crates,"3.07");
  assert.equal(profit.egg_revenue,"139.53");
  assert.equal(profit.profit,"129.53");
  assert.equal((await post({eggs_large:"0"},day(0))).status,201);
  const zero=(await api("GET","flocks/requests",{token:ceo.token})).body.requests.find((r: any)=>r.status==="PENDING");
  assert.equal((await api("POST",`flocks/requests/${zero.id}/approve`,{token:ceo.token,json:{}})).status,200);
  const daily=(await api("GET",`flocks/daily?date=${day(0)}`,{token:ceo.token})).body.flocks[0];
  assert.equal(daily.production_rate,"0");
});

t("flock insights: permissions, weekly metrics, traceability resolution and vaccine supersession", async () => {
  const ceo = await makePerson("CEO");
  const manager = await makePerson("MANAGER");
  const cashier = await makePerson("CASHIER");
  const flock = (await api("POST","flocks",{token:ceo.token,json:{name:"Insight house",birds:100,placed_date:day(14)}})).body.id;
  const other = (await api("POST","flocks",{token:ceo.token,json:{name:"Other house",birds:10,placed_date:day(14)}})).body.id;
  const route = "flocks/"+flock;
  const operation = {record_date:day(1),kind:"CLEANING",reference:"House 1",note:"Cleaned; follow-up required",needs_action:true};
  assert.equal((await api("GET",route+"/insights",{token:cashier.token})).status,403);
  assert.equal((await api("GET","flocks/alerts",{token:cashier.token})).status,403);
  assert.equal((await api("POST",route+"/operations",{token:cashier.token,json:operation})).status,403);
  assert.equal((await api("POST",route+"/operations",{token:manager.token,json:{...operation,record_date:"2026-02-30"}})).status,400);
  assert.equal((await api("POST",route+"/operations",{token:manager.token,json:{...operation,needs_action:"false"}})).status,400);
  const recorded=await api("POST",route+"/operations",{token:manager.token,json:operation});
  assert.equal(recorded.status,201,JSON.stringify(recorded.body));
  const entry=recorded.body.id;
  assert.equal((await api("POST","flocks/"+other+"/operations/"+entry+"/resolve",{token:manager.token,json:{resolution:"Checked"}})).status,404);
  assert.equal((await api("POST",route+"/targets",{token:manager.token,json:{laying_rate:90}})).status,403);
  assert.equal((await api("POST",route+"/targets",{token:ceo.token,json:{laying_rate:101}})).status,400);
  assert.equal((await api("POST",route+"/targets",{token:ceo.token,json:{laying_rate:85,feed_kg_per_crate:4}})).status,200);
  for(let i=1;i<=7;i++){
    assert.equal((await api("POST","flocks/record",{token:ceo.token,json:{date:day(i),lines:[{flock_id:flock,eggs_large:90}]}})).status,201);
    assert.equal((await api("POST",route+"/feed",{token:manager.token,json:{record_date:day(i),kg:12,cost:10}})).status,201);
  }
  assert.equal((await api("POST",route+"/health",{token:manager.token,json:{kind:"VACCINE",name:"Newcastle",record_date:day(5),next_due:"2026-02-30"}})).status,400);
  assert.equal((await api("POST",route+"/health",{token:manager.token,json:{kind:"VACCINE",name:"Newcastle",record_date:day(5),next_due:day(0)}})).status,201);
  let r=await api("GET",route+"/insights",{token:manager.token});
  assert.equal(r.status,200,JSON.stringify(r.body));
  assert.equal(r.body.current.eggs,630);
  assert.equal(r.body.current.crates,21);
  assert.equal(r.body.current.forecast_eggs,630);
  assert.equal(r.body.current.laying_rate,90);
  assert.equal(r.body.current.feed_kg_per_crate,4);
  assert.equal(r.body.previous.eggs,null);
  assert.equal(r.body.targets.laying_rate,85);
  assert.equal(r.body.health_alerts[0].status,"DUE_TODAY");
  assert.equal(r.body.operations[0].open,true);
  let alerts=(await api("GET","flocks/alerts",{token:manager.token})).body;
  assert.equal(alerts.operations[0].open_count,1);
  assert.equal(alerts.vaccines.length,1);
  assert.equal((await api("POST",route+"/health",{token:manager.token,json:{kind:"VACCINE",name:"newcastle",record_date:day(0),next_due:day(-10)}})).status,201);
  assert.equal((await api("POST",route+"/operations/"+entry+"/resolve",{token:manager.token,json:{resolution:"Checked and completed"}})).status,200);
  assert.equal((await api("POST",route+"/operations/"+entry+"/resolve",{token:manager.token,json:{resolution:"Repeat"}})).status,409);
  alerts=(await api("GET","flocks/alerts",{token:ceo.token})).body;
  assert.equal(alerts.operations.length,0);
  assert.equal(alerts.vaccines.length,0);
  r=await api("GET",route+"/insights",{token:ceo.token});
  assert.equal(r.body.operations[0].resolution,"Checked and completed");
  assert.equal(r.body.operations[0].open,false);
  assert.equal((await api("POST","flocks/record",{token:ceo.token,json:{date:day(0),lines:[{flock_id:flock,sold:1}]}})).status,201);
  r=await api("GET",route+"/insights",{token:ceo.token});
  assert.equal(r.body.current.forecast_eggs,null);
});

t("the production manager records the day's eggs once; when the CEO approves, the eggs go into stock", async () => {
  const { manager, ceo, flockId } = await setup();
  const mk = async (name: string, unit: string) => (await api("POST", "products", { token: ceo.token, json: { name, unit, price: "60" } })).body.id as number;
  const large = await mk("Eggs, Large", "crate"), medium = await mk("Eggs, Medium", "tray"), small = await mk("Eggs, Small", "piece"), xl = await mk("Eggs, Extra large", "crate");
  const date = day(1);
  const rec = await api("POST", "flocks/record", { token: manager.token, json: { date, lines: [{ flock_id: flockId, deaths: "1", eggs_large: "45", eggs_medium: "60", eggs_small: "10", eggs_cracked: "5" }] } });
  assert.equal(rec.status, 201, JSON.stringify(rec.body));
  const available = async (id: number) => (await api("GET", "products", { token: ceo.token })).body.products.find((p: any) => p.id === id).available;
  assert.equal(await available(large), "0.00");
  const id = (await api("GET", "flocks/requests", { token: ceo.token })).body.requests.find((x: any) => x.status === "PENDING").id;
  const ok = await api("POST", `flocks/requests/${id}/approve`, { token: ceo.token, json: {} });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.match(ok.body.message, /Added to stock/);
  assert.equal(await available(large), "1.50"); // 45 eggs, 30 to a crate
  assert.equal(await available(medium), "2.00");
  assert.equal(await available(small), "10.00");
  assert.equal(await available(xl), "0.00");
  const [m] = await sql`select effective_date::text as d, note from farm.stock_movements where product_id = ${large}`;
  assert.equal(m.d, date);
  assert.match(m.note, /daily record of House 1/);
  assert.equal((await api("POST", `flocks/requests/${id}/approve`, { token: ceo.token, json: {} })).status, 409);
  assert.equal(await available(large), "1.50");
});

t("a rejected egg record adds nothing, and the CEO's own record adds at once", async () => {
  const { manager, ceo, flockId } = await setup();
  const large = (await api("POST", "products", { token: ceo.token, json: { name: "Eggs, Large", unit: "crate", price: "60" } })).body.id;
  await api("POST", "flocks/record", { token: manager.token, json: { date: day(3), lines: [{ flock_id: flockId, eggs_large: "30" }] } });
  const id = (await api("GET", "flocks/requests", { token: ceo.token })).body.requests.find((x: any) => x.status === "PENDING").id;
  assert.equal((await api("POST", `flocks/requests/${id}/reject`, { token: ceo.token, json: { note: "Recount" } })).status, 200);
  const available = async () => (await api("GET", "products", { token: ceo.token })).body.products.find((p: any) => p.id === large).available;
  assert.equal(await available(), "0.00");
  assert.equal((await api("POST", "flocks/record", { token: ceo.token, json: { date: day(2), lines: [{ flock_id: flockId, eggs_large: "60" }] } })).status, 201);
  assert.equal(await available(), "2.00");
  const audits = await sql`select 1 from farm.audit_events where action = 'stock.from_eggs'`;
  assert.ok(audits.length >= 1);
});

t("CEO multi-flock saves are atomic when later validation fails", async () => {
  const { ceo, flockId } = await setup();
  const product = (await api("POST", "products", { token: ceo.token, json: { name: "Eggs large", unit: "crate", price: "50" } })).body.id;
  const other = (await api("POST", "flocks", { token: ceo.token, json: { name: "House 2", birds: "100", placed_date: day(10) } })).body.id;
  const lines = [{ flock_id: flockId, eggs_large: "30", deaths: "1" }, { flock_id: other, deaths: "101" }];
  const record = () => api("POST", "flocks/record", { token: ceo.token, json: { date: day(1), lines } });
  assert.equal((await record()).status, 409);
  assert.equal((await api("GET", "flocks/requests", { token: ceo.token })).body.requests.length, 0);
  const available = async () => (await api("GET", "products", { token: ceo.token })).body.products.find((p: any) => p.id === product).available;
  assert.equal(await available(), "0.00");
  lines[1].deaths = "1";
  assert.equal((await record()).status, 201);
  assert.equal(await available(), "1.00");
});
