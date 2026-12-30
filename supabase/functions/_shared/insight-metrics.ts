import { fmt } from "./money.ts";
import type { Row } from "./db.ts";
const round = (n: number) => Math.round(n * 100) / 100;

/** Aggregate only approved records. Nulls signify missing records; zero is a real observation. */
export function summarizeWeek(rows: Row[], eggPrice: number, birdPrice: number) {
  const reported = rows.filter(r=>r.eggs!==null);
  const matched = reported.filter(r=>r.feed_kg!==null);
  const rateRows = reported.filter(r=>r.closing>0);
  const sum = (arr: Row[],key: string) => arr.reduce((n,r)=>n+Number(r[key]??0),0);
  const eggs = sum(reported,"eggs"), sellable = sum(reported,"sellable");
  const feed = sum(matched,"feed_kg"), matchedEggs=sum(matched,"eggs");
  const count = rows.length;
  const lay = sum(rateRows,"closing");
  const cost = sum(rows,"cost_cents");
  const value = Number((BigInt(Math.round(sellable*100))*BigInt(eggPrice)+1500n)/3000n) + sum(rows,"sold")*birdPrice;
  return {days:count,recorded_days:reported.length,feed_days:rows.filter(r=>r.feed_kg!==null).length,matched_days:matched.length,
    eggs:reported.length?eggs:null, sellable:reported.length?sellable:null,
    crates:reported.length?Math.floor(eggs/30):null, loose_eggs:reported.length?round(eggs%30):null,
    laying_rate:lay>0?round(sum(rateRows,"eggs")*100/lay):null,
    feed_kg_per_crate:matchedEggs>0?round(feed*30/matchedEggs):null,
    deaths:sum(rows,"deaths"), estimated_value:fmt(value), recorded_costs:fmt(cost), estimated_margin:fmt(value-cost),
    forecast_eggs:count===7&&reported.length===7&&rows.every(r=>r.closing>0)?Math.round(eggs):null};
}
