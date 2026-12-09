import test from "node:test";
import assert from "node:assert/strict";
import { addMonths, price } from "../src/fixedIncome/bonds.js";
import { datedAnalysis, alignYields } from "../src/fixedIncome/paths.js";
import {
  scenario,
  prepareOption,
  markOption,
  recommendBenchmarks,
} from "../src/fixedIncome/analytics.js";
const near = (a, b, t = 1e-7) =>
  assert.ok(Math.abs(a - b) <= t, `${a} vs ${b}`);
const history = Array.from({ length: 60 }, (_, i) => ({
  date: addMonths("2022-01-31", i),
  yieldPct: 4 + Math.sin(i * 1.7) * 0.1 + Math.cos(i * 0.6) * 0.1,
}));
function make(extra = {}) {
  return {
    start: "2025-01-31",
    end: "2025-07-31",
    horizon: 6,
    rate: 0.03,
    feeBps: 5,
    beta: 1,
    targetDuration: 0,
    basketVol: 0.08,
    useRollDown: false,
    scope: "portfolio",
    selectedIds: ["b"],
    portfolioOptions: [],
    assetOptions: {},
    benchmarkHedges: [],
    bonds: [
      {
        id: "b",
        name: "Bond",
        face: 100000,
        coupon: 0.04,
        yield: history.find((r) => r.date === "2025-01-31").yieldPct / 100,
        frequency: 2,
        dayCount: "ACT/ACT",
        convention: "street",
        maturity: "2035-01-31",
        priceVol: 0.08,
        yieldHistory: history,
      },
    ],
    ...extra,
  };
}
const option = (extra = {}) => ({
  id: "put",
  level: "asset",
  assetId: "b",
  type: "put",
  direction: "long",
  expiry: "2025-07-31",
  notional: 100000,
  strikeMode: "price",
  strike: 100,
  volMode: "price",
  vol: 8,
  ...extra,
});
const sim = (rows, H) => ({
  rows: Array.from({ length: 3 }, (_, k) =>
    Array.from({ length: H }, () =>
      Array(rows[0].length).fill((k + 1) * 0.0001),
    ),
  ),
  observations: rows.length,
  spectralRadius: 0.2,
  seed: 1,
});
test("Historical contract replay never calls VAR and ignores post-horizon source changes", () => {
  const s = make(),
    r = datedAnalysis(s, {
      simulate: () => {
        throw Error("must not fit");
      },
    });
  assert.equal(r.projected, false);
  assert.equal(r.observedMonths, 6);
  const modified = structuredClone(s);
  modified.bonds[0].yieldHistory = history.map((x) =>
    x.date > s.end ? { ...x, yieldPct: 99 } : x,
  );
  const other = datedAnalysis(modified);
  near(r.terminal.net, other.terminal.net);
  assert.equal(r.observedLedger.length, 7);
});
test("Flat-yield replay matches exact total-return scenario including coupon reinvestment", () => {
  const s = make();
  s.bonds[0].yield = 0.04;
  s.bonds[0].yieldHistory = history.map((r) => ({ ...r, yieldPct: 4 }));
  s.assetOptions.b = [option()];
  const path = datedAnalysis(s),
    staticResult = scenario(s);
  near(path.terminal.net, staticResult.net);
  near(
    path.terminal.capital + path.terminal.income + path.terminal.optionPnl,
    path.terminal.net,
  );
});
test("Mixed paths share one observed prefix and all component means reconcile", () => {
  const s = make({ start: "2026-10-31", end: "2027-04-30" });
  s.assetOptions.b = [option({ expiry: s.end })];
  const r = datedAnalysis(s, { simulate: sim });
  assert.equal(r.observedMonths, 2);
  assert.equal(r.forecastMonths, 4);
  assert.equal(r.projected, true);
  for (let i = 0; i <= 2; i++)
    near(r.movement.hedged[i][0], r.movement.hedged[i][2]);
  assert.ok(r.movement.hedged.at(-1)[0] < r.movement.hedged.at(-1)[2]);
  near(
    r.terminal.net,
    r.terminal.capital +
      r.terminal.income +
      r.terminal.optionPnl +
      r.terminal.benchmarkPnl,
  );
  near((r.terminal.net / r.terminal.initial) * 100, r.terminal.returnPct);
});
test("Future entry skips lead months and conditions on planned entry yields", () => {
  const s = make({ start: "2027-03-31", end: "2027-09-30" }),
    r = datedAnalysis(s, { simulate: sim });
  assert.equal(r.model.leadMonths, 3);
  assert.equal(r.model.conditionalEntry, true);
  near(r.movement.unhedged[0][1], 0);
  assert.equal(r.simulatedChanges[0].length, 9);
  const expected =
    price({ ...s.bonds[0], yield: s.bonds[0].yield + 6 * 0.0002 }, s.end)
      .clean - price(s.bonds[0], s.start).clean;
  near(
    r.movement.items[0].values.at(-1)[1],
    (100 * (expected + r.terminal.rows[0].income / (s.bonds[0].face / 100))) /
      price(s.bonds[0], s.start).dirty,
    0.001,
  );
});
test("Repeated Treasury drivers are deduplicated before VAR fitting", () => {
  const s = make();
  s.benchmarkHedges = [
    {
      id: "h",
      targetIds: ["b"],
      face: -20000,
      lot: 100,
      bond: { ...s.bonds[0], id: "external" },
    },
  ];
  const aligned = alignYields(s);
  assert.equal(aligned.drivers, 1);
  assert.equal(aligned.mapping.b, aligned.mapping.external);
  const r = datedAnalysis(s);
  assert.ok(Number.isFinite(r.terminal.benchmarkPnl));
});
test("Early option expiry uses yield at expiry, not terminal yield, and settles once", () => {
  const s = make();
  const o = option({ expiry: "2025-03-15", strike: 105 });
  s.assetOptions.b = [o];
  const r = datedAnalysis(s),
    prepared = prepareOption(s, o),
    opening = history.find((x) => x.date === s.start).yieldPct,
    expiry = history.find((x) => x.date === "2025-02-28").yieldPct;
  const expected =
    markOption(s, prepared, s.end, (expiry - opening) / 100) -
    (prepared.premium + prepared.fee) *
      Math.exp(
        (s.rate * (Date.parse(s.end) - Date.parse(s.start))) / (365 * 86400000),
      );
  near(r.terminal.optionPnl, expected);
});
test("Live options at horizon retain time value and fees occur once at opening", () => {
  const s = make();
  s.portfolioOptions = [
    option({
      level: "portfolio",
      assetId: undefined,
      expiry: "2026-01-31",
      strike: 100000,
    }),
  ];
  const r = datedAnalysis(s);
  near(r.historicalReplay[0].net, -50);
  assert.ok(Number.isFinite(r.terminal.optionPnl));
});
test("Missing custom history and interior gaps do not create fabricated returns", () => {
  const s = make();
  s.bonds[0].yieldHistory = [];
  assert.throws(() => datedAnalysis(s), /yield history/);
  const g = make();
  g.bonds[0].yieldHistory = history.filter((r) => r.date !== "2024-02-29");
  assert.throws(() => datedAnalysis(g), /missing month/);
});
test("VAR refusal preserves observed contract cashflows and labels missing future", () => {
  const s = make({ start: "2026-10-31", end: "2027-04-30" }),
    r = datedAnalysis(s, {
      simulate: () => {
        throw Error("unstable VAR");
      },
    });
  assert.equal(r.projected, false);
  assert.equal(r.actualEnd, "2026-12-31");
  assert.equal(r.warning, "unstable VAR");
  assert.equal(r.dates.length, 3);
  assert.ok(Number.isFinite(r.terminal.net));
});
test("Fully historical benchmark hedge includes owed coupons and funding without double counting", () => {
  const s = make(),
    b = { ...s.bonds[0], id: "external" };
  s.benchmarkHedges = recommendBenchmarks(s, [b]);
  const r = datedAnalysis(s);
  near(r.terminal.net, r.terminal.unhedged + r.terminal.benchmarkPnl);
  assert.ok(r.terminal.rows[0].coupons > 0);
});
test("Invalid projected pricing preserves history without dropping adverse paths", () => {
  const s = make({ start: "2026-10-31", end: "2027-04-30" }),
    r = datedAnalysis(s, {
      simulate: (Y, H) => ({
        rows: [Array.from({ length: H }, () => Array(Y[0].length).fill(-10))],
        observations: Y.length,
        seed: 1,
        spectralRadius: 0.1,
      }),
    });
  assert.equal(r.projected, false);
  assert.equal(r.actualEnd, "2026-12-31");
  assert.match(r.warning, /outside supported domain/);
  assert.equal(r.observedLedger.length, 3);
});
