import {test} from "node:test";
import assert from "node:assert/strict";
import {environmentInput, flockEnvironment} from "../lib/environment.js";

test("daily observations distinguish zero, blanks and invalid numbers", () => {
  const v = environmentInput({record_date: "2025-01-02", water_l: 0});
  assert.equal(v.water, "0.00");
  assert.equal(v.temperature, null);
  assert.equal(v.humidity, null);
  for (const body of [{water_l: ""}, {water_l: -1}, {water_l: "1e2"}, {water_l: "0.001"}, {water_l: 10, humidity_pct: 101}, {water_l: 10, record_date: "2025-02-30"}]) {
    assert.throws(() => environmentInput(body), {status: 400});
  }
  assert.equal(environmentInput({water_l: "22.50", humidity_pct: 0}).humidity, "0.00");
});
test("per-bird consumption uses each record's historical bird count, not current flock size", async () => {
  const rows = [{id: 1, record_date:"2025-01-01", water_l:"25.50", temperature_c:null, humidity_pct:"0", birds:100, note:""},
    {id:2, record_date:"2025-01-02", water_l:"10", temperature_c:null, humidity_pct:null, birds:0, note:""}];
  const q = async (strings) => strings[0].includes("from farm.flocks") ? [{id:1,name:"House 1"}] : rows;
  const result = await flockEnvironment(q,1);
  assert.equal(result.entries[0].ml_per_bird,"255");
  assert.equal(result.entries[0].humidity_pct,"0.00");
  assert.equal(result.entries[1].ml_per_bird,"");
});
