import { price } from "./bonds.js";
import { basketVol } from "./defaults.js";

// Reconcile by stable instrument identity, never by the displayed row index.
export function reconcileContracts(
  previous,
  suggested,
  before = [],
  after = [],
) {
  const notes = [];
  if (!previous || previous.start !== suggested.start) {
    if (previous)
      notes.push(
        "Entry date changed: contract terms and hedges were reset to entry-date suggestions.",
      );
    return { state: suggested, notes };
  }
  const oldQuantities = new Map(before.map((x) => [x.id, x.quantity]));
  const newQuantities = new Map(after.map((x) => [x.id, x.quantity]));
  const bonds = suggested.bonds.map((fresh) => {
    const old = previous.bonds.find((b) => b.id === fresh.id);
    if (!old) return fresh;
    const b = { ...old, yieldHistory: fresh.yieldHistory };
    if (oldQuantities.get(b.id) !== newQuantities.get(b.id)) {
      b.face =
        (newQuantities.get(b.id) * 10000) / price(b, suggested.start).dirty;
    }
    return b;
  });
  bonds.push(...previous.bonds.filter((b) => !oldQuantities.has(b.id)));
  const changed = changeContractBonds(previous, bonds);
  return {
    state: { ...changed.state, end: suggested.end, horizon: suggested.horizon },
    notes: changed.notes,
  };
}

/** Keep visible positions, options, target scopes and suggested volatility in step. */
export function changeContractBonds(previous, bonds) {
  const notes = [];
  if (bonds.some((b) => !Number.isFinite(b.face) || b.face <= 0))
    throw Error("Par face must be a finite positive number");
  if (bonds.length > 12)
    throw Error(
      "Maximum 12 contract bonds including custom positions; remove a holding above, or restore suggested contract terms to discard custom positions.",
    );
  const ids = new Set(bonds.map((b) => b.id));
  const basketChanged =
    previous.bonds.length !== bonds.length ||
    bonds.some((b) => {
      const old = previous.bonds.find((x) => x.id === b.id);
      return !old || old.face !== b.face;
    });
  const assetOptions = Object.fromEntries(
    Object.entries(previous.assetOptions).filter(([id]) => ids.has(id)),
  );
  const benchmarkHedges = previous.benchmarkHedges.filter(
    (h) =>
      h.targetIds.every((id) => ids.has(id)) &&
      !(
        basketChanged &&
        (h.targetScope === "portfolio" ||
          (!h.targetScope &&
            previous.bonds.every((b) => h.targetIds.includes(b.id))))
      ),
  );
  if (basketChanged && previous.portfolioOptions.length)
    notes.push(
      "Basket composition or size changed: basket options were cleared; surviving asset options retain their fixed contract notionals.",
    );
  if (benchmarkHedges.length !== previous.benchmarkHedges.length)
    notes.push(
      "Hedges targeting the changed basket or removed holdings were cleared; recalculate recommendations for the new exposure.",
    );
  const state = {
    ...previous,
    bonds,
    selectedIds:
      previous.scope === "custom"
        ? previous.selectedIds.filter((id) => ids.has(id))
        : [...ids],
    portfolioOptions: basketChanged ? [] : previous.portfolioOptions,
    assetOptions,
    benchmarkHedges,
  };
  if (!state.manualBasketVol) {
    const vol = basketVol(bonds, state.start);
    state.basketVol = vol.vol;
    state.volMethod = vol.method;
  }
  return { state, notes };
}
