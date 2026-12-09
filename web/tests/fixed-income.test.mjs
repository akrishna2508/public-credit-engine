import test from "node:test";
import assert from "node:assert/strict";
import {
  price,
  schedule,
  totalReturn,
  addMonths,
  keyRates,
  yieldForClean,
} from "../src/fixedIncome/bonds.js";
import { black76 } from "../src/fixedIncome/black76.js";
import {
  analyze,
  prepareOption,
  markOption,
  scenario,
  marketRisk,
  recommendBenchmarks,
  recommendOptions,
  targets,
  validateState,
} from "../src/fixedIncome/analytics.js";
import {
  importedBonds,
  basketVol,
  benchmarkLibrary,
} from "../src/fixedIncome/defaults.js";
const near = (a, b, t = 1e-7) =>
  assert.ok(Math.abs(a - b) <= t, `${a} != ${b} within ${t}`);
const start = "2026-11-17",
  end = "2027-11-17";
const bond = (extra = {}) => ({
  id: "b",
  name: "Bond",
  coupon: 0.05,
  yield: 0.05,
  frequency: 2,
  dayCount: "ACT/ACT",
  convention: "street",
  maturity: "2036-11-17",
  face: 100000,
  priceVol: 0.1,
  ...extra,
});
const state = (extra = {}) => ({
  start,
  end,
  bonds: [bond()],
  rate: 0.04,
  feeBps: 0,
  beta: 1,
  targetDuration: 0,
  scope: "portfolio",
  selectedIds: ["b"],
  portfolioOptions: [],
  assetOptions: {},
  benchmarkHedges: [],
  basketVol: 0.1,
  ...extra,
});
const opt = (extra = {}) => ({
  id: "o",
  level: "asset",
  assetId: "b",
  type: "put",
  direction: "long",
  expiry: end,
  notional: 100000,
  volMode: "price",
  vol: 10,
  strikeMode: "price",
  strike: 95,
  ...extra,
});
test("Par, zero coupon, negative yield and closed-form discounted coupons", () => {
  near(price(bond(), start).dirty, 100);
  const z = price(bond({ coupon: 0, yield: 0.04 }), start);
  near(z.dirty, 100 / 1.02 ** 20);
  const p = price(bond({ coupon: 0.03, yield: 0.06 }), start);
  near(p.clean, (1.5 * (1 - 1.03 ** -20)) / 0.03 + 100 * 1.03 ** -20);
  assert.ok(price(bond({ yield: -0.01 }), start).dirty > 100);
});
test("Analytic modified duration and convexity match independent central differences", () => {
  for (const convention of ["street", "treasury"]) {
    const b = bond({ convention }),
      date = "2027-01-13",
      p = price(b, date),
      e = 1e-5,
      a = price(b, date, -e).dirty,
      z = price(b, date, e).dirty;
    near(p.duration, (a - z) / (2 * e * p.dirty), 2e-7);
    near(p.convexity, (a - 2 * p.dirty + z) / (e * e * p.dirty), 5e-4);
    near(p.dirty, p.clean + p.accrued);
    if (convention === "street")
      near(p.macaulay, p.duration * (1 + b.yield / b.frequency));
  }
});
test("Coupon detachment and acquired accrual reconcile without double counting", () => {
  const b = bond(),
    a = "2027-02-17",
    end = "2027-05-17",
    r = totalReturn(b, a, end);
  near(r.coupons, 2.5);
  assert.ok(r.accrued < 0);
  near(r.total, r.end.dirty - r.start.dirty + r.coupons + r.reinvestment);
  near(r.returnPct, (100 * r.total) / r.start.dirty);
  assert.notEqual(r.returnPct, r.cleanBasisReturnPct);
  near(schedule(b, end).accrued, 0);
});
test("Holding through redemption classifies principal as capital and reinvests after maturity", () => {
  const b = bond({ maturity: "2027-05-17" }),
    r = totalReturn(b, start, "2028-05-17");
  near(r.principal, 100);
  near(r.coupons, 2.5);
  near(r.end.dirty, 0);
  near(r.capital, 100 - r.start.clean);
  assert.ok(r.principalInterest > 0);
  near(r.total, r.wealth - r.start.dirty);
});
test("Nominal coupon reinvestment compounds at payment frequency", () => {
  const b = bond(),
    r = totalReturn(b, start, end),
    t = (Date.parse(end) - Date.parse("2027-05-17")) / (365 * 86400000);
  near(r.reinvestment, 2.5 * (1.025 ** (2 * t) - 1));
  near(r.total, 5 + r.reinvestment);
});
test("Schedule preserves EOM and validates leap dates/day-count selection", () => {
  assert.equal(addMonths("2028-02-29", 6), "2028-08-31");
  assert.equal(addMonths("2028-08-31", -6), "2028-02-29");
  assert.throws(() => price(bond(), "2027-02-29"));
  const b = bond({ dayCount: "30/360", maturity: "2030-08-31" });
  near(schedule(b, "2027-05-31").accrued, 1.25);
});
test("Key-rate sensitivities add to parallel DV01 and curvature matters at 200bp", () => {
  const b = bond(),
    p = price(b, start),
    kr = keyRates(b, start);
  near(
    kr.reduce((a, x) => a + x, 0),
    p.dv01,
    1e-7,
  );
  const exact = price(b, start, 0.02).dirty - p.dirty,
    linear = -p.dv01 * 200,
    quadratic = linear + 0.5 * p.dollarConvexity * 0.02 ** 2;
  assert.ok(Math.abs(exact - quadratic) < Math.abs(exact - linear));
});
test("Yield-to-clean-strike inversion", () => {
  const b = bond(),
    p = price({ ...b, yield: 0.0725 }, end);
  near(yieldForClean(b, end, p.clean), 0.0725);
});
test("Black-76 independently tabulated ATM reference, parity, Greek units", () => {
  const c = black76(100, 100, 0.2, 1, 0.05, "call"),
    p = black76(100, 100, 0.2, 1, 0.05, "put"); // Python math.erfc gives 7.57708214642728.
  near(c.premium, 7.57708214642728, 2e-5);
  near(c.premium, p.premium);
  const a = black76(103, 97, 0.27, 0.75, 0.035, "call"),
    b = black76(103, 97, 0.27, 0.75, 0.035, "put");
  near(a.premium - b.premium, Math.exp(-0.035 * 0.75) * 6);
  const eps = 0.0001;
  near(
    a.delta,
    (black76(103 + eps, 97, 0.27, 0.75, 0.035, "call").premium -
      black76(103 - eps, 97, 0.27, 0.75, 0.035, "call").premium) /
      (2 * eps),
    2e-6,
  );
  near(
    a.vega,
    ((black76(103, 97, 0.27001, 0.75, 0.035, "call").premium -
      black76(103, 97, 0.26999, 0.75, 0.035, "call").premium) /
      0.00002) *
      0.01,
    2e-5,
  );
});
test("Black zero-time/vol limits and impossible forward reject", () => {
  near(black76(90, 100, 0, 1, 0.04, "put").premium, 10 * Math.exp(-0.04));
  near(black76(110, 100, 0.2, 0, 0.04, "call").premium, 10);
  assert.throws(() => black76(0, 100, 0.2, 1, 0.04));
  assert.throws(() => black76(100, 100, -0.1, 1, 0.04));
});
test("Coupon-adjusted forward, clean strike yield and signed equivalent DV01", () => {
  const s = state(),
    o = prepareOption(s, opt({ strikeMode: "yield", strike: 6 }));
  near(o.K, price({ ...s.bonds[0], yield: 0.06 }, end).clean);
  const cash = schedule(s.bonds[0], start).flows.filter((f) => f.date <= end),
    pv = cash.reduce(
      (v, f) =>
        v +
        f.coupon *
          Math.exp(
            (-s.rate * (Date.parse(f.date) - Date.parse(start))) /
              (365 * 86400000),
          ),
      0,
    );
  near(o.F, (100 - pv) * Math.exp(s.rate));
  assert.ok(o.greeks.dv01 < 0);
  near(o.greeks.dv01, o.greeks.chainDv01, 0.0005);
  near(o.greeks.dollarConvexity, o.greeks.chainConvexity, 500);
});
test("Yield bp vol converts to forward price vol, not directly to percentage vol", () => {
  const o = prepareOption(state(), opt({ volMode: "yield", vol: 100 }));
  assert.ok(o.sigma > 0.07 && o.sigma < 0.1);
});
test("Long/short offset premium, risk and terminal P&L; fee charged per leg", () => {
  const s = state({ feeBps: 5 }),
    a = opt(),
    b = opt({ id: "short", direction: "short" });
  s.assetOptions.b = [a, b];
  const r = analyze(s);
  near(
    r.prepared.reduce((sum, o) => sum + o.premium, 0),
    0,
  );
  near(r.risk.dv01, r.initialRisk.dv01);
  for (const x of r.scenarios) near(x.optionPnl, -100 * Math.exp(0.04), 1e-6);
});
test("Independent basket + asset options add exactly to combined P&L", () => {
  const a = state({ assetOptions: { b: [opt()] } }),
    p = state({
      portfolioOptions: [
        opt({
          level: "portfolio",
          assetId: undefined,
          notional: 100000,
          strike: 95000,
        }),
      ],
    }),
    s = { ...a, portfolioOptions: p.portfolioOptions };
  near(
    scenario(s, 0.01).optionPnl,
    scenario(a, 0.01).optionPnl + scenario(p, 0.01).optionPnl,
  );
});
test("Early expiry settles once, long expiry is marked rather than intrinsic", () => {
  const s = state(),
    o = prepareOption(s, opt({ expiry: "2027-05-17" }));
  near(
    markOption(s, o, end, 0.02),
    markOption(s, o, o.expiry, 0.02) *
      Math.exp(
        (0.04 * (Date.parse(end) - Date.parse(o.expiry))) / (365 * 86400000),
      ),
  );
  const live = prepareOption(s, opt({ expiry: "2028-11-17", strike: 100 }));
  assert.ok(markOption(s, live, end) > 0);
});
test("Benchmark neutralizes residual option DV01 and rounds with visible residual", () => {
  const s = state({ assetOptions: { b: [opt()] } }),
    r = recommendBenchmarks(s, [bond({ id: "hedge", lot: 1000 })])[0];
  s.benchmarkHedges = [r];
  near(marketRisk(s).dv01, 0, 1e-7);
  assert.ok(r.face < 0);
  assert.ok(Math.abs(r.face) < 100000);
  assert.ok(Number.isInteger(r.roundedLotCount));
});
test("Beta and duration target leave the intended residual rather than claim neutrality", () => {
  const s = state({ beta: 0.5 }),
    r = recommendBenchmarks(s, [bond()])[0];
  near(r.residualDV01, marketRisk(s).dv01 * 0.5);
  const t = state({ targetDuration: 2 }),
    h = recommendBenchmarks(t, [bond()])[0];
  near(h.residualDV01, 20);
});
test("All/custom targeting keeps unselected assets unhedged", () => {
  const bonds = [bond(), bond({ id: "c", maturity: "2031-11-17" })],
    s = state({ bonds, scope: "custom", selectedIds: ["c"] });
  assert.deepEqual(targets(s), [["c"]]);
  const r = recommendOptions(s);
  assert.equal(r.options.length, 1);
  assert.equal(r.options[0].assetId, "c");
  s.scope = "all";
  assert.equal(recommendOptions(s).options.length, 2);
});
test("Existing portfolio benchmark allocation is not counted fully in every individual target", () => {
  const s = state({ bonds: [bond(), bond({ id: "c" })] });
  s.benchmarkHedges = recommendBenchmarks(s, [bond()]);
  s.scope = "all";
  const r = recommendBenchmarks(s, [bond()]);
  for (const h of r) near(h.face, 0, 1e-6);
});
test("Options recommendation sizes down partially hedged exposure and avoids fully hedged target", () => {
  const s = state(),
    full = recommendOptions(s);
  s.benchmarkHedges = recommendBenchmarks({ ...s, beta: 0.5 }, [bond()]);
  const half = recommendOptions(s);
  near(half.options[0].notional, full.options[0].notional / 2, 1e-6);
  s.benchmarkHedges = recommendBenchmarks(state(), [bond()]);
  assert.ok(recommendOptions(s).unavailable);
});
test("Zero-premium collar root is solved, fees excluded from zero-premium claim", () => {
  const s = state({ feeBps: 5 }),
    r = recommendOptions(s, "collar", 0.05);
  near(r.premium, 0, 1e-7);
  assert.equal(r.options.length, 2);
  assert.ok(r.options[1].strike >= r.prepared[0].F);
  assert.ok(r.fees > 0);
});
test("Scenarios reconcile price, coupons, hedge P&L and all finite outputs", () => {
  const s = state({ assetOptions: { b: [opt()] } }),
    r = analyze(s);
  for (const x of [...r.scenarios, ...r.twists.map((t) => t.result)]) {
    near(x.net, x.capital + x.income + x.optionPnl + x.benchmarkPnl);
    near(x.netPct, (100 * x.net) / x.initial);
    assert.ok(Number.isFinite(x.risk.dv01));
  }
  assert.ok(r.scenarios.find((x) => x.shockBps === 200).capital < 0);
  for (const y of r.breakevens) near(scenario(s, y / 10000).net, 0, 0.00001);
});
test("Invalid sizing, volatility, expiry, dates and broken targets reject", () => {
  assert.throws(() => analyze(state({ bonds: [bond({ face: 0 })] })));
  assert.throws(() =>
    analyze(state({ assetOptions: { b: [opt({ expiry: "2040-01-01" })] } })),
  );
  assert.throws(() => analyze(state({ basketVol: NaN })));
  assert.throws(() =>
    analyze(state({ assetOptions: { b: [opt({ notional: -10 })] } })),
  );
  assert.throws(() => analyze(state({ selectedIds: ["missing"] })));
});
test("Imported bond terms use only pre-entry yields; later data do not alter defaults", () => {
  const rows = Array.from({ length: 36 }, (_, i) => ({
      date: addMonths("2023-01-31", i),
      yieldPct: 4 + i * 0.02 + Math.sin(i) * 0.1,
    })),
    selected = [{ id: "grade:BBB", name: "BBB", quantity: 500 }],
    payload = {
      selected: [
        {
          id: "grade:BBB",
          contractInputs: { yields: rows },
          sourceKind: "spread",
          duration: 4.5,
          originalCurrency: "USD",
        },
      ],
    },
    a = importedBonds(payload, selected, "2025-01-31").bonds[0];
  payload.selected[0].contractInputs.yields = rows.map((r) =>
    r.date > "2025-01-31" ? { ...r, yieldPct: 99 } : r,
  );
  const b = importedBonds(payload, selected, "2025-01-31").bonds[0];
  near(a.coupon, b.coupon);
  near(a.yieldVol, b.yieldVol);
  near((a.face * price(a, "2025-01-31").dirty) / 100, 50000);
  assert.ok(Math.abs(price(a, "2025-01-31").duration - 4.5) < 0.3);
});
test("Full existing protective put is not recommended twice", () => {
  const s = state({ assetOptions: { b: [opt()] } });
  assert.ok(recommendOptions(s).unavailable);
});
test("Frozen curve roll-down is separate from ageing and exact shocked price attribution", () => {
  const b = bond({
      rollCurve: [
        [0.25, 0.03],
        [2, 0.035],
        [5, 0.04],
        [10, 0.05],
        [30, 0.06],
      ],
    }),
    s = state({ bonds: [b], useRollDown: true }),
    r = analyze(s);
  assert.ok(r.base.rows[0].curveRoll > 0);
  for (const x of r.scenarios) {
    const row = x.rows[0];
    near(row.capital, row.pullToPar + row.curveRoll + row.shockPrice);
    near(x.net, x.capital + x.income);
  }
  const constant = analyze({ ...s, useRollDown: false });
  near(constant.base.rows[0].curveRoll, 0);
});
test("Normal CDF retains accurate tail probabilities against Python erfc references", async () => {
  const { normalCDF } = await import("../src/fixedIncome/black76.js");
  for (const [x, y] of [
    [-12, 1.7764821120777016e-33],
    [-8, 6.22096057427182e-16],
    [-5, 2.866515718791945e-7],
    [-4.999, 2.881420141464144e-7],
  ])
    near(normalCDF(x) / y, 1, x === -4.999 ? 1e-8 : 1e-13);
});
test("Changing asset face changes asset-option P&L without allocating basket option twice", () => {
  const s = state({
      portfolioOptions: [opt({ level: "portfolio", strike: 95000 })],
      assetOptions: { b: [opt({ notional: 20000 })] },
    }),
    r = scenario(s, 0.02),
    assetOnly = scenario({ ...s, portfolioOptions: [] }, 0.02);
  near(r.rows[0].assetOptionPnl, assetOnly.optionPnl);
  near(
    r.optionPnl,
    r.rows[0].assetOptionPnl +
      scenario({ ...s, assetOptions: {} }, 0.02).optionPnl,
  );
});
test("Yield-vol vega agrees with a one-bp input bump derivative", () => {
  const s = state(),
    o = opt({ volMode: "yield", vol: 100 }),
    r = prepareOption(s, o),
    e = 0.001,
    d =
      (prepareOption(s, { ...o, vol: 100 + e }).premium -
        prepareOption(s, { ...o, vol: 100 - e }).premium) /
      (2 * e);
  near(r.greeks.yieldVega, d, 1e-5);
});
test("Treasury reference selection excludes future issues and uses verified par increments", () => {
  const curve = {
      series: ["DGS2", "DGS5", "DGS10", "DGS30"].map((id) => ({
        id,
        rows: [
          { date: "2026-11-16", v: 4 },
          { date: "2026-11-18", v: 99 },
        ],
      })),
    },
    auction = {
      cusip: "KNOWNBOND",
      dated: "2026-10-15",
      issue: "2026-10-15",
      maturity: "2036-10-15",
      coupon: 4,
      increment: 100,
    },
    future = { ...auction, cusip: "FUTURECUS", issue: "2026-11-18" },
    lib = benchmarkLibrary(curve, [auction, future], start);
  assert.ok(lib.find((b) => b.id === "UST10").name.includes("KNOWNBOND"));
  near(lib.find((b) => b.id === "UST10").yield, 0.04);
  assert.equal(lib.find((b) => b.id === "UST10").lot, 100);
  assert.ok(lib.find((b) => b.id === "UST2").name.includes("proxy"));
});

test("Zero-volatility ATM vega has the correct right-hand limit; gamma is singular", () => {
  const a = black76(100, 100, 0, 1, 0.04, "put");
  near(
    a.vega,
    (black76(100, 100, 1e-6, 1, 0.04, "put").premium / 1e-6) * 0.01,
    1e-7,
  );
  assert.equal(a.gamma, null);
  assert.equal(black76(100, 100, 0.2, 0, 0.04).gamma, 0);
});
test("Black parity and finite Greeks across deep strikes, negative rates and high volatility", () => {
  for (const F of [0.01, 100, 1e9])
    for (const ratio of [0.01, 1, 100])
      for (const vol of [0, 0.001, 0.5, 5])
        for (const r of [-0.05, 0, 0.2]) {
          const K = F * ratio,
            call = black76(F, K, vol, 2, r, "call"),
            put = black76(F, K, vol, 2, r, "put");
          near(
            call.premium - put.premium,
            Math.exp(-2 * r) * (F - K),
            Math.max(1e-9, F * ratio * 1e-12),
          );
          assert.ok(call.premium >= 0 && put.premium >= 0);
          for (const x of [...Object.values(call), ...Object.values(put)])
            assert.ok(x === null || Number.isFinite(x));
        }
});
test("Portfolio scaling and additive attribution hold from fractional par to trillion-dollar exposure", () => {
  const base = state({
    bonds: [
      bond(),
      bond({
        id: "a",
        face: 35000,
        yield: -0.01,
        coupon: 0,
        maturity: "2028-11-17",
      }),
    ],
    selectedIds: ["b", "a"],
  });
  base.portfolioOptions = [
    opt({
      id: "basket",
      level: "portfolio",
      assetId: undefined,
      strike: 120000,
      notional: 135000,
    }),
  ];
  const expected = analyze(base);
  for (const factor of [1e-8, 0.01, 1e7]) {
    const scaled = structuredClone(base);
    scaled.bonds.forEach((b) => (b.face *= factor));
    scaled.portfolioOptions.forEach((o) => {
      o.strike *= factor;
      o.notional *= factor;
    });
    const actual = analyze(scaled);
    near(actual.base.net / factor, expected.base.net, 1e-6);
    near(
      actual.base.net,
      actual.base.capital +
        actual.base.income +
        actual.base.optionPnl +
        actual.base.benchmarkPnl,
      Math.max(1e-10, Math.abs(actual.base.net) * 1e-12),
    );
    near(actual.risk.duration, expected.risk.duration, 1e-8);
  }
});
test("Maturity inside the horizon returns principal and coupons without a phantom asset", () => {
  const s = state({ bonds: [bond({ maturity: "2027-05-17" })] });
  const r = analyze(s);
  assert.equal(r.base.risk.dv01, 0);
  assert.ok(r.base.income > 0);
  near(r.base.net, r.base.capital + r.base.income);
});
test("Overflowing holdings fail instead of exporting Infinity as null", () => {
  assert.throws(
    () => analyze(state({ bonds: [bond({ face: 1e308 })] })),
    /range|overflow|positive/i,
  );
});
