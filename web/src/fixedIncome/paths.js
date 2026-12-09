/** Monthly yield-driven contractual replay. Never infer observed security/option prices. */
import { price, totalReturn, rollYield, years, addMonths } from "./bonds.js";
import {
  prepareOption,
  markOption,
  optionList,
  validateState,
  assertFiniteResults,
} from "./analytics.js";
import { simulateReturns, quantile } from "../portfolio/engine.js";
import { monthEnd, monthsBetween } from "../portfolio/timeline.js";
const sum = (a) => a.reduce((s, x) => s + x, 0),
  mean = (a) => sum(a) / a.length;
function sourceMap(b) {
  if (!b.yieldHistory?.length)
    throw Error(
      `${b.name}: a yield history is required for dated replay; scenario analytics remain available.`,
    );
  const map = new Map();
  for (const r of b.yieldHistory) {
    if (!Number.isFinite(r.yieldPct)) throw Error("Nonfinite yield history");
    map.set(monthEnd(r.date), r.yieldPct / 100);
  }
  return map;
}
/** Deduplicate identical yield histories so shared benchmarks do not make VAR singular. */
export function alignYields(s) {
  const instruments = [
      ...new Map(
        [...s.bonds, ...s.benchmarkHedges.map((h) => h.bond)].map((b) => [
          b.id,
          b,
        ]),
      ).values(),
    ],
    maps = instruments.map(sourceMap),
    dates = [...maps[0].keys()]
      .filter((d) => maps.every((m) => m.has(d)))
      .sort();
  if (!dates.length) throw Error("No common monthly yield observations");
  for (let i = 1; i < dates.length; i++)
    if (monthsBetween(dates[i - 1], dates[i]) !== 1)
      throw Error("Yield history has an interior missing month");
  if (s.start < dates[0]) throw Error("Entry predates common yield history");
  const signatures = [],
    columns = [],
    mapping = {};
  for (let i = 0; i < maps.length; i++) {
    const column = dates.map((d) => maps[i].get(d)),
      signature = JSON.stringify(column);
    let index = signatures.indexOf(signature);
    if (index < 0) {
      index = signatures.length;
      signatures.push(signature);
      columns.push(column);
    }
    mapping[instruments[i].id] = index;
  }
  return {
    dates,
    levels: dates.map((_, i) => columns.map((c) => c[i])),
    mapping,
    drivers: columns.length,
    sources: instruments.map((b) => ({
      id: b.id,
      source: b.historySource || b.provenance,
    })),
  };
}
function pathReplay(s, dates, shifts, mapping, prepared) {
  const indexAt = (date) => {
      let i = dates.length - 1;
      while (i > 0 && dates[i] > date) i--;
      return i;
    },
    shiftAt = (b, date) => shifts[indexAt(date)]?.[mapping[b.id]] || 0;
  const reinvest = (b, amount, from, to) => {
    let value = amount,
      at = from;
    const boundaries = [...dates.filter((d) => d > from && d < to), to];
    for (const next of boundaries) {
      const r =
        b.yield +
        shiftAt(b, at) +
        (s.useRollDown ? rollYield(b, s.start, at) : 0);
      if (1 + r / b.frequency <= 0)
        throw Error("Projected yield cannot support coupon reinvestment");
      value *= (1 + r / b.frequency) ** (b.frequency * years(at, next));
      at = next;
    }
    return value;
  };
  const initial = sum(
    s.bonds.map((b) => (price(b, s.start).dirty * b.face) / 100),
  );
  const replay = dates.map((date) => {
    const growth = Math.exp(s.rate * years(s.start, date)),
      assetRows = s.bonds.map((b) => {
        const r = totalReturn(b, s.start, date, {
            shift: shiftAt(b, date),
            rollDown: s.useRollDown ? rollYield(b, s.start, date) : 0,
            reinvestmentGrowth: (amount, from, to) =>
              reinvest(b, amount, from, to),
          }),
          q = b.face / 100;
        return {
          id: b.id,
          initial: r.start.dirty * q,
          capital: r.capital * q,
          income: r.income * q,
          coupons: r.coupons * q,
          accrued: r.accrued * q,
          reinvestment: (r.reinvestment + r.principalInterest) * q,
          total: r.total * q,
          assetOptionPnl: 0,
        };
      });
    let optionPnl = 0;
    for (const o of prepared) {
      const markDate = date < o.expiry ? date : o.expiry,
        pnl =
          markOption(s, o, date, (b) => shiftAt(b, markDate)) -
          o.premium * growth -
          o.fee * growth;
      optionPnl += pnl;
      if (o.level === "asset")
        assetRows.find((b) => b.id === o.assetId).assetOptionPnl += pnl;
    }
    let benchmarkPnl = 0;
    for (const h of s.benchmarkHedges) {
      const b = h.bond,
        r = totalReturn(b, s.start, date, {
          shift: shiftAt(b, date),
          rollDown: s.useRollDown ? rollYield(b, s.start, date) : 0,
          reinvestmentGrowth: (amount, from, to) =>
            amount * Math.exp(s.rate * years(from, to)),
        });
      benchmarkPnl +=
        (h.face / 100) * (r.wealth - r.start.dirty * growth) -
        ((Math.abs(h.face) * s.feeBps) / 10000) * growth;
    }
    const capital = sum(assetRows.map((b) => b.capital)),
      income = sum(assetRows.map((b) => b.income)),
      unhedged = capital + income,
      net = unhedged + optionPnl + benchmarkPnl;
    return {
      date,
      initial,
      capital,
      income,
      optionPnl,
      benchmarkPnl,
      hedgePnl: optionPnl + benchmarkPnl,
      unhedged,
      net,
      returnPct: (100 * net) / initial,
      unhedgedPct: (100 * unhedged) / initial,
      assetRows,
    };
  });
  assertFiniteResults(replay);
  return replay;
}
export function datedAnalysis(s, { simulate = simulateReturns } = {}) {
  validateState(s);
  if (s.horizon > 24)
    throw Error(
      "Dated replay/projection supports 1–24 months; longer horizons retain scenario analytics.",
    );
  const aligned = alignYields(s),
    last = aligned.dates.at(-1),
    observedMonths = Math.max(
      0,
      Math.min(s.horizon, monthsBetween(s.start, last)),
    ),
    forecastMonths = s.horizon - observedMonths,
    lead = Math.max(0, monthsBetween(last, s.start));
  if (lead + forecastMonths > 24)
    throw Error("Projection end must be within 24 months of common yield data");
  const allDates = Array.from({ length: s.horizon + 1 }, (_, i) =>
      addMonths(s.start, i),
    ),
    index = aligned.dates.findLastIndex((d) => d <= s.start),
    entry = aligned.levels[index],
    observedDates = allDates.slice(0, observedMonths + 1),
    observed = observedDates.map((date) => {
      const i = aligned.dates.indexOf(date);
      if (i < 0 && date <= last)
        throw Error(
          "Dated replay requires month-end entry and complete monthly coverage",
        );
      return i < 0
        ? Array(aligned.drivers).fill(0)
        : aligned.levels[i].map((y, k) => y - entry[k]);
    });
  let pathShifts = [observed],
    model = null,
    warning = null,
    simulatedChanges = null;
  if (forecastMonths) {
    try {
      const Y = aligned.levels
          .slice(1)
          .map((row, i) => row.map((y, k) => y - aligned.levels[i][k])),
        simulation = simulate(Y, lead + forecastMonths);
      simulatedChanges = simulation.rows;
      pathShifts = simulation.rows.map((rows) => {
        let levels = [...aligned.levels.at(-1)],
          reference = [...entry];
        for (let i = 0; i < lead; i++)
          levels = levels.map((y, k) => y + rows[i][k]);
        if (lead) reference = [...levels];
        const tail = rows.slice(lead).map((row) => {
          levels = levels.map((y, k) => y + row[k]);
          return levels.map((y, k) => y - reference[k]);
        });
        return [...observed, ...tail];
      });
      model = {
        method:
          "Joint VAR(1) on monthly yield changes; whole-row residual bootstrap",
        observations: simulation.observations,
        drivers: aligned.drivers,
        spectralRadius: simulation.spectralRadius,
        seed: simulation.seed,
        scenarios: simulation.rows.length,
        origin: last,
        leadMonths: lead,
        conditionalEntry: lead > 0,
      };
    } catch (e) {
      warning = e.message
        .replaceAll("returns", "yield changes")
        .replaceAll("holdings", "yield drivers");
    }
  }
  let dates = warning ? observedDates : allDates;
  const prepared = optionList(s).map((o) => prepareOption(s, o));
  let replays;
  try {
    replays = pathShifts.map((shifts) =>
      pathReplay(s, dates, shifts, aligned.mapping, prepared),
    );
  } catch (e) {
    if (!model) throw e;
    warning = "Projected pricing outside supported domain: " + e.message;
    model = null;
    dates = observedDates;
    replays = [pathReplay(s, dates, observed, aligned.mapping, prepared)];
  }
  const projected = !!model,
    band = (fn) =>
      dates.map((_, i) =>
        [0.1, 0.5, 0.9].map((p) =>
          quantile(
            replays.map((rows) => fn(rows[i])),
            p,
          ),
        ),
      ),
    terminals = replays.map((rows) => rows.at(-1));
  const avg = (key) => mean(terminals.map((r) => r[key]));
  const terminal = {
    date: dates.at(-1),
    initial: terminals[0].initial,
    capital: avg("capital"),
    income: avg("income"),
    optionPnl: avg("optionPnl"),
    benchmarkPnl: avg("benchmarkPnl"),
    unhedged: avg("unhedged"),
    net: avg("net"),
    returnPct: avg("returnPct"),
    unhedgedPct: avg("unhedgedPct"),
    rows: s.bonds.map((b, i) => {
      const keys = [
        "initial",
        "capital",
        "income",
        "coupons",
        "accrued",
        "reinvestment",
        "total",
        "assetOptionPnl",
      ];
      return {
        id: b.id,
        name: b.name,
        ...Object.fromEntries(
          keys.map((k) => [k, mean(terminals.map((r) => r.assetRows[i][k]))]),
        ),
      };
    }),
  };
  return {
    start: s.start,
    requestedEnd: s.end,
    actualEnd: dates.at(-1),
    dataThrough: last,
    observedMonths,
    forecastMonths,
    projected,
    model,
    warning,
    dates,
    terminal,
    movement: {
      items: s.bonds.map((b, i) => ({
        id: b.id,
        name: b.name,
        values: band(
          (r) => (100 * r.assetRows[i].total) / r.assetRows[i].initial,
        ),
        withOptions: band(
          (r) =>
            (100 * (r.assetRows[i].total + r.assetRows[i].assetOptionPnl)) /
            r.assetRows[i].initial,
        ),
      })),
      unhedged: band((r) => r.unhedgedPct),
      hedged: band((r) => r.returnPct),
      hedge: band((r) => (100 * r.hedgePnl) / r.initial),
    },
    observedLedger: replays[0].slice(0, observedMonths + 1),
    historicalReplay: projected ? null : replays[0],
    inputYields: aligned,
    simulatedChanges,
    assumptions: [
      "Prices are estimated from benchmark yield paths and explicit contract terms, not observed issuer or option trades. Observation-date replay does not model publication lags or provide a publication-vintage execution backtest; Treasury reference histories use current revisions.",
      "Coupon cash reinvests at the most recently known modeled nominal yield, resetting at each monthly boundary. Option settlement uses the latest monthly yield mark on or before its exact expiry, plus exact scheduled ageing/accrual.",
      "Opening volatility, funding rate, strike and notional stay fixed. No hedge rolls or rebalancing are inferred; an expired option leaves the remaining horizon unprotected.",
      "Foreign representative FX is held constant. Credit/default/borrow/margin assumptions remain those of the contract workspace.",
      "Future entry is conditional on the stated entry YTMs and planned contract premiums; waiting-period simulated changes are not counted as investment returns.",
    ],
  };
}
