import { addMonths, price, years, interpolate } from "./bonds.js";
const average = (a) => a.reduce((s, x) => s + x, 0) / a.length;
const sd = (a) =>
  a.length < 2
    ? 0
    : Math.sqrt(
        a.reduce((s, x) => s + (x - average(a)) ** 2, 0) / (a.length - 1),
      );
export function yieldVol(rows, start) {
  const history = rows.filter((r) => r.date <= start).slice(-61),
    moves = history
      .slice(1)
      .map((r, i) => (r.yieldPct - history[i].yieldPct) / 100);
  if (moves.length < 12)
    throw Error(
      "At least 12 pre-entry monthly yield changes required for suggested volatility",
    );
  return sd(moves) * Math.sqrt(12);
}
export function importedBonds(payload, selected, start) {
  const skipped = [],
    bonds = [];
  for (const s of selected) {
    if (!Number.isFinite(s.quantity) || s.quantity < 0)
      throw Error(s.name + ": quantity must be a finite nonnegative number");
    if (s.quantity === 0) {
      skipped.push(s.name + ": zero quantity; no invested exposure.");
      continue;
    }
    const data = payload.selected.find((x) => x.id === s.id),
      rows = data?.contractInputs?.yields;
    if (!rows?.length) {
      skipped.push(
        s.name +
          ": adjusted-price history is available in the index/fund analysis below; contractual yield/coupon data is unavailable for this workspace.",
      );
      continue;
    }
    const y = rows.filter((r) => r.date <= start).at(-1);
    if (!y) {
      skipped.push(s.name + ": no yield at or before entry.");
      continue;
    }
    const base = {
      id: s.id,
      name: s.name + " · modeled bond",
      coupon: Math.max(0, y.yieldPct / 100),
      yield: y.yieldPct / 100,
      frequency: 2,
      dayCount: "ACT/ACT",
      convention: "street",
      face: s.quantity * 100,
      sourceDate: y.date,
      yieldHistory: rows,
      originalCurrency: data.originalCurrency || "USD",
    };
    let months = 120;
    if (data.sourceKind === "spread") {
      let best = Infinity;
      for (let n = 6; n <= 600; n += 6) {
        const d = price(
            { ...base, maturity: addMonths(start, n) },
            start,
          ).duration,
          error = Math.abs(d - data.duration);
        if (error < best) {
          best = error;
          months = n;
        }
      }
    }
    const b = { ...base, maturity: addMonths(start, months) };
    b.yieldVol = yieldVol(rows, start);
    b.priceVol = price(b, start).duration * b.yieldVol;
    b.face = ((s.quantity * 100) / price(b, start).dirty) * 100;
    b.provenance = `Modeled regular bond: coupon = nonnegative entry benchmark yield; ${months / 12}Y maturity ${data.sourceKind === "spread" ? "is the closest half-year maturity to source duration" : "follows 10Y reference tenor"}. Face matches selected opening allocation. ${b.originalCurrency !== "USD" ? "USD-equivalent face; FX held constant. " : ""}Yield ${y.yieldPct}% observed ${y.date}; ${data.dataProvider || data.source}. Historical volatility is a suggestion, not observed option IV.`;
    if (b.face > 0) bonds.push(b);
  }
  return { bonds, skipped };
}
export function basketVol(bonds, start) {
  const dates = bonds.map(
    (b) =>
      new Map(
        (b.yieldHistory || [])
          .filter((r) => r.date <= start)
          .map((r) => [r.date.slice(0, 7), r.yieldPct / 100]),
      ),
  );
  const common = [...(dates[0]?.keys() || [])]
      .filter((d) => dates.every((m) => m.has(d)))
      .sort()
      .slice(-61),
    values = bonds.map((b) => (price(b, start).dirty * b.face) / 100),
    total = values.reduce((s, x) => s + x, 0),
    durations = bonds.map((b) => price(b, start).duration);
  if (common.length < 13)
    return {
      vol: Math.sqrt(
        bonds.reduce(
          (s, b, i) => s + ((values[i] / total) * b.priceVol) ** 2,
          0,
        ),
      ),
      method:
        "Independent-asset volatility assumption; insufficient common yield history. Editable; not observed implied volatility.",
    };
  const moves = common
    .slice(1)
    .map((date, k) =>
      bonds.reduce(
        (s, b, i) =>
          s -
          (values[i] / total) *
            durations[i] *
            (dates[i].get(date) - dates[i].get(common[k])),
        0,
      ),
    );
  return {
    vol: sd(moves) * Math.sqrt(12),
    method: `Historical joint yield covariance × current dollar durations; ${moves.length} pre-entry monthly changes. Not observed implied volatility.`,
  };
}
export function benchmarkLibrary(curve, auctions, start) {
  const knots = [
    ["DGS2", 2],
    ["DGS5", 5],
    ["DGS10", 10],
    ["DGS30", 30],
  ].map(([id, t]) => {
    const r = curve.series
      .find((x) => x.id === id)
      ?.rows.filter((r) => r.date <= start)
      .at(-1);
    if (!r) throw Error("Benchmark curve unavailable at entry");
    return [t, r.v / 100, r.date];
  });
  return [2, 5, 10, 30].map((tenor) => {
    const actual = auctions
        .filter(
          (a) =>
            a.issue <= start &&
            a.maturity > start &&
            Math.abs(years(a.dated, a.maturity) - tenor) < 0.15,
        )
        .sort((a, b) => b.issue.localeCompare(a.issue))[0],
      y = interpolate(
        knots.map(([t, v]) => [t, v]),
        actual ? years(start, actual.maturity) : tenor,
      );
    const yieldHistory = monthlyCurveHistory(curve, "DGS" + tenor);
    let vol = null;
    if (yieldHistory.filter((r) => r.date <= start).length >= 13)
      vol = yieldVol(yieldHistory, start);
    const result = {
      id: "UST" + tenor,
      name: `Treasury ${tenor}Y · ${actual ? actual.cusip : "par-bond proxy"}`,
      coupon: actual ? actual.coupon / 100 : Math.max(0, y),
      yield: y,
      frequency: 2,
      dayCount: "ACT/ACT",
      convention: "treasury",
      maturity: actual?.maturity || addMonths(start, tenor * 12),
      issue: actual?.issue,
      yieldHistory,
      historySource:
        "FRED H.15 DGS" +
        tenor +
        " constant-tenor yield; fixed entry basis / frozen-curve roll-down",
      lot: actual?.increment || 1000,
      provenance: actual
        ? `Latest eligible issued ${tenor}Y in fetched auction years; contractual coupon/maturity from Treasury. Entry YTM estimated from H.15 par curve, not dealer price. Source curve ${knots.find((x) => x[0] === tenor)[2]}; par increment from auction terms.`
        : `No eligible auction found; explicit ${tenor}Y par-bond model using H.15 yield. No on-the-run identity claimed; $1,000 par is a model rounding lot.`,
      rollCurve: entryCurve(curve, start),
      priceVol: null,
      yieldVol: vol,
    };
    result.priceVol = vol === null ? null : price(result, start).duration * vol;
    return result;
  });
}

export function entryCurve(curve, start) {
  const tenors = {
    DGS3MO: 0.25,
    DGS1: 1,
    DGS2: 2,
    DGS5: 5,
    DGS7: 7,
    DGS10: 10,
    DGS20: 20,
    DGS30: 30,
  };
  return curve.series
    .filter((s) => tenors[s.id])
    .map((s) => {
      const r = s.rows.filter((r) => r.date <= start).at(-1);
      return r ? [tenors[s.id], r.v / 100] : null;
    })
    .filter(Boolean)
    .sort((a, b) => a[0] - b[0]);
}

function monthlyCurveHistory(curve, id) {
  const monthly = new Map(),
    current = new Date().toISOString().slice(0, 7);
  for (const r of curve.series.find((s) => s.id === id)?.rows || [])
    if (r.date.slice(0, 7) < current)
      monthly.set(r.date.slice(0, 7), { date: r.date, yieldPct: r.v });
  return [...monthly.values()];
}
