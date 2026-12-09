import test from "node:test";
import assert from "node:assert/strict";
import {
  reconcileContracts,
  changeContractBonds,
} from "../src/fixedIncome/sync.js";
import { importedBonds, basketVol } from "../src/fixedIncome/defaults.js";
import { price } from "../src/fixedIncome/bonds.js";
const bond = (id, face = 10000) => ({
  id,
  face,
  coupon: 0.05,
  yield: 0.04,
  maturity: "2035-12-31",
  frequency: 2,
  dayCount: "ACT/ACT",
  convention: "street",
  priceVol: 0.1,
});
const book = (ids = ["BBB"]) => ({
  start: "2025-12-31",
  end: "2026-12-31",
  horizon: 12,
  bonds: ids.map((id) => bond(id)),
  scope: "portfolio",
  selectedIds: ids,
  portfolioOptions: [],
  assetOptions: {},
  benchmarkHedges: [],
  basketVol: 0.1,
});
const selection = (ids) => ids.map((id) => ({ id, quantity: 100 }));
test("adding AAA and reordering holdings reconcile by identity and preserve edits", () => {
  const old = book();
  old.bonds[0].coupon = 0.075;
  old.feeBps = 12;
  const r = reconcileContracts(
    old,
    book(["AAA", "BBB"]),
    selection(["BBB"]),
    selection(["AAA", "BBB"]),
  ).state;
  assert.deepEqual(
    r.bonds.map((b) => b.id),
    ["AAA", "BBB"],
  );
  assert.equal(r.bonds[1].coupon, 0.075);
  assert.equal(r.feeBps, 12);
});
test("quantity change reprices edited terms to the requested opening allocation", () => {
  const old = book();
  old.bonds[0].yield = 0.12;
  const r = reconcileContracts(old, book(), selection(["BBB"]), [
    { id: "BBB", quantity: 12.5 },
  ]).state;
  assert.ok(
    Math.abs(
      (price(r.bonds[0], r.start).dirty * r.bonds[0].face) / 100 - 1250,
    ) < 1e-9,
  );
  assert.equal(r.bonds[0].yield, 0.12);
});
test("changed basket removes invalid basket positions but keeps independent fixed asset contracts", () => {
  const old = book();
  old.portfolioOptions = [{ id: "basket" }];
  old.assetOptions = { BBB: [{ id: "asset", notional: 3000 }] };
  old.benchmarkHedges = [{ targetIds: ["BBB"] }];
  const result = reconcileContracts(
    old,
    book(["BBB", "AAA"]),
    selection(["BBB"]),
    selection(["BBB", "AAA"]),
  );
  assert.equal(result.state.portfolioOptions.length, 0);
  assert.equal(result.state.benchmarkHedges.length, 0);
  assert.equal(result.state.assetOptions.BBB[0].notional, 3000);
  assert.equal(result.notes.length, 2);
});
test("removal prunes orphan options and selected scope without changing surviving terms", () => {
  const old = book(["BBB", "AAA"]);
  old.scope = "custom";
  old.selectedIds = ["AAA"];
  old.assetOptions = { AAA: [{ id: "a" }], BBB: [{ id: "b" }] };
  const r = reconcileContracts(
    old,
    book(),
    selection(["BBB", "AAA"]),
    selection(["BBB"]),
  ).state;
  assert.deepEqual(r.selectedIds, []);
  assert.deepEqual(Object.keys(r.assetOptions), ["BBB"]);
});
test("no-op refresh preserves custom par, manual volatility and all active books", () => {
  const old = book();
  old.bonds[0].face = 12345;
  old.manualBasketVol = true;
  old.basketVol = 0.23;
  old.portfolioOptions = [{ id: "p" }];
  const r = reconcileContracts(
    old,
    book(),
    selection(["BBB"]),
    selection(["BBB"]),
  ).state;
  assert.equal(r.bonds[0].face, 12345);
  assert.equal(r.basketVol, 0.23);
  assert.equal(r.portfolioOptions.length, 1);
  assert.equal(old.bonds[0].face, 12345);
});
test("horizon update preserves fixed expiries, entry date update recalibrates", () => {
  const old = book();
  old.portfolioOptions = [{ expiry: "2026-06-30" }];
  const fresh = { ...book(), end: "2027-12-31", horizon: 24 };
  assert.equal(
    reconcileContracts(old, fresh, selection(["BBB"]), selection(["BBB"])).state
      .portfolioOptions[0].expiry,
    "2026-06-30",
  );
  fresh.start = "2026-12-31";
  assert.equal(reconcileContracts(old, fresh).state.portfolioOptions.length, 0);
});
test("custom positions survive ordinary updates and respect the total position limit", () => {
  const old = book(["BBB", "custom-1"]);
  const r = reconcileContracts(
    old,
    book(["BBB", "AAA"]),
    selection(["BBB"]),
    selection(["BBB", "AAA"]),
  ).state;
  assert.deepEqual(
    r.bonds.map((b) => b.id),
    ["BBB", "AAA", "custom-1"],
  );
  const ids = Array.from({ length: 12 }, (_, i) => "b" + i);
  assert.throws(
    () =>
      reconcileContracts(old, book(ids), selection(["BBB"]), selection(ids)),
    /Maximum 12/,
  );
});
test("missing contractual inputs never fabricate substitute holdings", () => {
  const r = importedBonds(
    { selected: [{ id: "ANGL" }] },
    [{ id: "ANGL", name: "ANGL", quantity: 10 }],
    "2025-12-31",
  );
  assert.equal(r.bonds.length, 0);
  assert.match(r.skipped[0], /unavailable/);
});
test("negative, blank and infinite quantities are rejected; zero is explicitly excluded", () => {
  for (const quantity of [-1, NaN, Infinity])
    assert.throws(
      () =>
        importedBonds(
          { selected: [] },
          [{ id: "BBB", quantity }],
          "2025-12-31",
        ),
      /quantity/,
    );
  const r = importedBonds(
    { selected: [] },
    [{ id: "BBB", name: "BBB", quantity: 0 }],
    "2025-12-31",
  );
  assert.equal(r.bonds.length, 0);
  assert.match(r.skipped[0], /zero quantity/);
});

test("custom add/remove refreshes basket volatility and clears obsolete basket options", () => {
  const old = book();
  old.portfolioOptions = [{ id: "basket" }];
  const extra = { ...bond("custom"), priceVol: 0.3 };
  const added = changeContractBonds(old, [...old.bonds, extra]);
  assert.equal(added.state.portfolioOptions.length, 0);
  assert.equal(
    added.state.basketVol,
    basketVol(added.state.bonds, old.start).vol,
  );
  assert.notEqual(added.state.basketVol, old.basketVol);
  const removed = changeContractBonds(added.state, [added.state.bonds[0]]);
  assert.equal(removed.state.basketVol, old.basketVol);
  assert.equal(old.portfolioOptions.length, 1);
});
test("custom positions survive zeroing all linked holdings at the same entry", () => {
  const old = book(["BBB", "custom"]);
  old.assetOptions = { custom: [{ id: "put", notional: 123 }] };
  const r = reconcileContracts(old, book([]), selection(["BBB"]), [
    { id: "BBB", quantity: 0 },
  ]).state;
  assert.deepEqual(
    r.bonds.map((b) => b.id),
    ["custom"],
  );
  assert.equal(r.assetOptions.custom[0].notional, 123);
});
test("single-asset benchmark scope remains independent when a new bond is added", () => {
  const old = book();
  old.benchmarkHedges = [
    { id: "asset", targetScope: "custom", targetIds: ["BBB"] },
    { id: "basket", targetScope: "portfolio", targetIds: ["BBB"] },
  ];
  const r = changeContractBonds(old, [...old.bonds, bond("custom")]).state;
  assert.deepEqual(
    r.benchmarkHedges.map((h) => h.id),
    ["asset"],
  );
});
test("face changes clear basket options, keep fixed asset notionals and manual vol", () => {
  const old = book();
  old.manualBasketVol = true;
  old.basketVol = 0.123;
  old.portfolioOptions = [{ id: "basket" }];
  old.assetOptions = { BBB: [{ id: "asset", notional: 900 }] };
  const r = changeContractBonds(old, [bond("BBB", 20000)]).state;
  assert.equal(r.portfolioOptions.length, 0);
  assert.equal(r.assetOptions.BBB[0].notional, 900);
  assert.equal(r.basketVol, 0.123);
});

test("invalid face mutation cannot destroy existing basket positions", () => {
  const old = book();
  old.portfolioOptions = [{ id: "existing" }];
  for (const face of [0, -1, NaN, Infinity])
    assert.throws(
      () => changeContractBonds(old, [bond("BBB", face)]),
      /finite positive/,
    );
  assert.equal(old.portfolioOptions[0].id, "existing");
  assert.equal(old.bonds[0].face, 10000);
});
