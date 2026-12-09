import {
  price,
  schedule,
  totalReturn,
  years,
  validDate,
  KEY_TENORS,
  keyRates,
  rollYield,
} from "./bonds.js";
import { black76 } from "./black76.js";
const sum = (a) => a.reduce((s, x) => s + x, 0),
  BUMP = 0.0001;
export const optionList = (s) => [
  ...s.portfolioOptions,
  ...Object.values(s.assetOptions).flat(),
];
export function targets(state) {
  if (state.scope === "portfolio") return [state.bonds.map((b) => b.id)];
  if (state.scope === "all") return state.bonds.map((b) => [b.id]);
  if (state.scope === "custom") {
    if (!state.selectedIds.length)
      throw Error("Select at least one bond to hedge");
    return state.selectedIds.map((id) => [id]);
  }
  throw Error("Unknown hedge scope");
}
export function validateState(s) {
  if (
    !validDate(s.start) ||
    !validDate(s.end) ||
    s.end <= s.start ||
    !s.bonds.length ||
    s.bonds.length > 12 ||
    new Set(s.bonds.map((b) => b.id)).size !== s.bonds.length
  )
    throw Error("Choose 1–12 distinct bonds and a valid holding period");
  if (
    s.horizon !== undefined &&
    (!Number.isInteger(s.horizon) || s.horizon < 1 || s.horizon > 360)
  )
    throw Error("Invalid horizon");
  if (!Number.isFinite(s.basketVol) || s.basketVol < 0 || s.basketVol > 5)
    throw Error("Invalid basket volatility");
  if (
    !Number.isFinite(s.rate) ||
    s.rate <= -1 ||
    s.rate > 1 ||
    !Number.isFinite(s.feeBps) ||
    s.feeBps < 0 ||
    s.feeBps > 1000 ||
    !Number.isFinite(s.beta) ||
    s.beta < 0 ||
    s.beta > 3 ||
    !Number.isFinite(s.targetDuration) ||
    Math.abs(s.targetDuration) > 100
  )
    throw Error("Invalid funding rate, fee, beta or target duration");
  for (const b of s.bonds) {
    if (!(b.face > 0) || !Number.isFinite(b.face) || b.maturity <= s.start)
      throw Error("Positive face and maturity after entry required");
    price(b, s.start);
    if (!Number.isFinite(b.priceVol) || b.priceVol < 0 || b.priceVol > 5)
      throw Error("Invalid asset volatility");
  }
  for (const h of s.benchmarkHedges) {
    if (
      !Number.isFinite(h.face) ||
      !Number.isFinite(h.lot) ||
      h.lot <= 0 ||
      !h.targetIds.length ||
      h.targetIds.some((id) => !s.bonds.some((b) => b.id === id))
    )
      throw Error("Invalid benchmark sizing or target");
    price(h.bond, s.start);
  }
  if (s.selectedIds.some((id) => !s.bonds.some((b) => b.id === id)))
    throw Error("Selected hedge target no longer exists");
  for (const o of optionList(s)) {
    if (
      !["portfolio", "asset"].includes(o.level) ||
      !["call", "put"].includes(o.type) ||
      !["long", "short"].includes(o.direction) ||
      !validDate(o.expiry) ||
      o.expiry <= s.start ||
      !Number.isFinite(o.notional) ||
      o.notional <= 0 ||
      !Number.isFinite(o.vol) ||
      o.vol < 0 ||
      !["price", "yield"].includes(o.volMode) ||
      !["price", "yield"].includes(o.strikeMode) ||
      !Number.isFinite(o.strike)
    )
      throw Error("Invalid option terms");
    if (o.level === "asset" && !s.bonds.some((b) => b.id === o.assetId))
      throw Error("Option underlying no longer exists");
    const bs =
      o.level === "asset" ? s.bonds.filter((b) => b.id === o.assetId) : s.bonds;
    if (bs.some((b) => o.expiry >= b.maturity))
      throw Error("Option must expire before every underlying bond matures");
  }
  return s;
}
function hedgeShare(s, h, selected) {
  const covered = s.bonds.filter((b) => h.targetIds.includes(b.id)),
    weights = covered.map((b) =>
      Math.abs((price(b, s.start).dv01 * b.face) / 100),
    ),
    total = sum(weights);
  return total
    ? sum(covered.map((b, i) => (selected.has(b.id) ? weights[i] : 0))) / total
    : 0;
}
const members = (s, o) =>
  o.level === "asset" ? s.bonds.filter((b) => b.id === o.assetId) : s.bonds;
const rolledBond = (s, b, date) => ({
  ...b,
  yield: b.yield + (s.useRollDown ? rollYield(b, s.start, date) : 0),
});
function shiftedBond(b, shock) {
  return {
    ...b,
    yield: b.yield + (typeof shock === "function" ? shock(b) : shock || 0),
  };
}
function underlying(s, o, date, shock = 0, curveShift = null) {
  const bs = members(s, o);
  return sum(
    bs.map((b) => {
      const p = price(
        shiftedBond(rolledBond(s, b, date), shock),
        date,
        0,
        curveShift,
      );
      return (
        (o.level === "asset" ? p.clean : p.dirty) *
        (o.level === "asset" ? 1 : b.face / 100)
      );
    }),
  );
}
function forward(s, o, date, shock = 0, curveShift = null) {
  const T = years(date, o.expiry),
    df = Math.exp(-s.rate * T),
    asset = o.level === "asset";
  return sum(
    members(s, o).map((b) => {
      const p = price(
          shiftedBond(rolledBond(s, b, date), shock),
          date,
          0,
          curveShift,
        ),
        coupons = sum(
          p.flows
            .filter((f) => f.date <= o.expiry)
            .map(
              (f) =>
                (f.coupon + f.principal) *
                Math.exp(-s.rate * years(date, f.date)),
            ),
        );
      const fd = (p.dirty - coupons) / df;
      return (
        (fd - (asset ? schedule(b, o.expiry).accrued : 0)) *
        (asset ? 1 : b.face / 100)
      );
    }),
  );
}
export function prepareOption(s, o) {
  const bs = members(s, o),
    spot = underlying(s, o, s.start),
    F = forward(s, o, s.start),
    T = years(s.start, o.expiry);
  let K = o.strike;
  if (o.strikeMode === "yield") {
    if (o.level === "asset")
      K = price({ ...bs[0], yield: o.strike / 100 }, o.expiry).clean;
    else {
      const mv = bs.map((b) => (price(b, s.start).dirty * b.face) / 100),
        weighted = sum(bs.map((b, i) => b.yield * mv[i])) / sum(mv),
        shift = o.strike / 100 - weighted;
      K = sum(bs.map((b) => (price(b, o.expiry, shift).dirty * b.face) / 100));
    }
  }
  let sigma = o.vol / 100;
  if (o.volMode === "yield") {
    const plus = forward(s, o, s.start, BUMP),
      minus = forward(s, o, s.start, -BUMP);
    sigma = (Math.abs((minus - plus) / (2 * BUMP * F)) * o.vol) / 10000;
  }
  const units = o.level === "asset" ? o.notional / 100 : o.notional / spot,
    sign = o.direction === "long" ? 1 : -1,
    greeks = black76(F, K, sigma, T, s.rate, o.type),
    premium = sign * units * greeks.premium,
    fee = (o.notional * s.feeBps) / 10000;
  const value = (shock) =>
    sign *
    units *
    black76(forward(s, o, s.start, shock), K, sigma, T, s.rate, o.type).premium;
  const v0 = value(0),
    vm = value(-BUMP),
    vp = value(BUMP),
    dF =
      (forward(s, o, s.start, BUMP) - forward(s, o, s.start, -BUMP)) /
      (2 * BUMP),
    d2F =
      (forward(s, o, s.start, BUMP) - 2 * F + forward(s, o, s.start, -BUMP)) /
      (BUMP * BUMP);
  return {
    ...o,
    K,
    sigma,
    spot,
    F,
    units,
    sign,
    premium,
    fee,
    greeks: {
      ...greeks,
      delta: sign * units * greeks.delta,
      gamma: greeks.gamma === null ? null : sign * units * greeks.gamma,
      vega: sign * units * greeks.vega,
      theta: sign * units * greeks.theta,
      yieldVega:
        ((sign * units * greeks.vega) / 0.01) * Math.abs(dF / F) * 0.0001,
      dv01: (vm - vp) / 2,
      dollarConvexity: (vm - 2 * v0 + vp) / (BUMP * BUMP),
      chainDv01: -sign * units * greeks.delta * dF * BUMP,
      chainConvexity:
        greeks.gamma === null
          ? null
          : sign * units * (greeks.gamma * dF * dF + greeks.delta * d2F),
    },
  };
}
export function markOption(s, o, date, shock = 0, curveShift = null) {
  if (date >= o.expiry) {
    const S = underlying(s, o, o.expiry, shock, curveShift),
      payoff =
        o.sign *
        o.units *
        Math.max((o.type === "call" ? 1 : -1) * (S - o.K), 0);
    return payoff * Math.exp(s.rate * years(o.expiry, date));
  }
  return (
    o.sign *
    o.units *
    black76(
      forward(s, o, date, shock, curveShift),
      o.K,
      o.sigma,
      years(date, o.expiry),
      s.rate,
      o.type,
    ).premium
  );
}
function benchmarkValue(s, h, date, shock = 0, curveShift = null) {
  return (
    (h.face / 100) *
    price(shiftedBond(rolledBond(s, h.bond, date), shock), date, 0, curveShift)
      .dirty
  );
}
export function marketRisk(
  s,
  date = s.start,
  shock = 0,
  prepared = optionList(s).map((o) => prepareOption(s, o)),
  ids = null,
  curveShift = null,
) {
  const selected = new Set(ids || s.bonds.map((b) => b.id));
  const bumpFn = (d) => (b) =>
    (typeof shock === "function" ? shock(b) : shock) +
    (selected.has(b.id) ? d : 0);
  const value = (d) =>
    sum(
      s.bonds.map(
        (b) =>
          (price(
            shiftedBond(rolledBond(s, b, date), bumpFn(d)),
            date,
            0,
            curveShift,
          ).dirty *
            b.face) /
          100,
      ),
    ) +
    sum(
      prepared
        .filter((o) => date < o.expiry)
        .map((o) => markOption(s, o, date, bumpFn(d), curveShift)),
    ) +
    sum(
      s.benchmarkHedges
        .filter((h) => !ids || h.targetIds.some((id) => selected.has(id)))
        .map(
          (h) =>
            (ids ? hedgeShare(s, h, selected) : 1) *
            benchmarkValue(
              s,
              h,
              date,
              (typeof shock === "number" ? shock : 0) + d,
              curveShift,
            ),
        ),
    );
  const v = value(0),
    minus = value(-BUMP),
    plus = value(BUMP),
    capital = sum(
      s.bonds
        .filter((b) => selected.has(b.id))
        .map((b) => (price(b, s.start).dirty * b.face) / 100),
    );
  return {
    dv01: (minus - plus) / 2,
    dollarConvexity: (minus - 2 * v + plus) / (BUMP * BUMP),
    duration: capital ? (minus - plus) / (2 * BUMP * capital) : 0,
    convexity: capital ? (minus - 2 * v + plus) / (BUMP * BUMP * capital) : 0,
  };
}
export function scenario(
  s,
  shock = 0,
  curveShift = null,
  prepared = optionList(s).map((o) => prepareOption(s, o)),
) {
  const T = years(s.start, s.end),
    growth = Math.exp(s.rate * T),
    rows = s.bonds.map((b) => {
      const r = totalReturn(b, s.start, s.end, {
          shift: shock,
          curveShift,
          rollDown: s.useRollDown ? rollYield(b, s.start, s.end) : 0,
          reinvestmentRate: (date) => rolledBond(s, b, date).yield + shock,
        }),
        q = b.face / 100;
      return {
        id: b.id,
        name: b.name,
        capital: r.capital * q,
        pullToPar: r.pullToPar * q,
        curveRoll: r.curveRoll * q,
        shockPrice: r.shockPrice * q,
        accrued: r.accrued * q,
        coupons: r.coupons * q,
        reinvestment: r.reinvestment * q,
        principal: r.principal * q,
        principalInterest: r.principalInterest * q,
        income: r.income * q,
        total: r.total * q,
        assetOptionPnl: sum(
          prepared
            .filter((o) => o.level === "asset" && o.assetId === b.id)
            .map(
              (o) =>
                markOption(s, o, s.end, shock, curveShift) -
                o.premium * growth -
                o.fee * growth,
            ),
        ),
        initial: r.start.dirty * q,
        returnPct: r.returnPct,
        cleanBasisReturnPct: r.cleanBasisReturnPct,
      };
    });
  const initial = sum(rows.map((r) => r.initial)),
    capital = sum(rows.map((r) => r.capital)),
    income = sum(rows.map((r) => r.income)),
    optionPnl = sum(
      prepared.map(
        (o) =>
          markOption(s, o, s.end, shock, curveShift) -
          o.premium * growth -
          o.fee * growth,
      ),
    );
  let benchmarkPnl = 0;
  for (const h of s.benchmarkHedges) {
    const r = totalReturn(h.bond, s.start, s.end, {
      shift: shock,
      curveShift,
      rollDown: s.useRollDown ? rollYield(h.bond, s.start, s.end) : 0,
      reinvestmentRate: Math.exp(s.rate) - 1,
      reinvestmentFrequency: 1,
    });
    benchmarkPnl +=
      (h.face / 100) * (r.wealth - r.start.dirty * growth) -
      ((Math.abs(h.face) * s.feeBps) / 10000) * growth;
  }
  const net = capital + income + optionPnl + benchmarkPnl,
    risk = marketRisk(s, s.end, shock, prepared, null, curveShift),
    bare = marketRisk(
      { ...s, benchmarkHedges: [] },
      s.end,
      shock,
      [],
      null,
      curveShift,
    );
  return {
    shockBps: shock * 10000,
    initial,
    rows,
    capital,
    income,
    coupons: sum(rows.map((r) => r.coupons)),
    accrued: sum(rows.map((r) => r.accrued)),
    reinvestment: sum(rows.map((r) => r.reinvestment + r.principalInterest)),
    optionPnl,
    benchmarkPnl,
    hedgePnl: optionPnl + benchmarkPnl,
    unhedged: capital + income,
    unhedgedPct: (100 * (capital + income)) / initial,
    net,
    netPct: (100 * net) / initial,
    risk,
    unhedgedRisk: bare,
  };
}
function scopeRisk(s, ids, prepared) {
  return marketRisk(s, s.start, 0, prepared, ids);
}
function scopeKeyRates(s, ids, prepared) {
  const selected = new Set(ids);
  return KEY_TENORS.map((t, i) => {
    const knots = KEY_TENORS.map((x, j) => [x, j === i ? BUMP : 0]);
    const val = (sign) => {
      const curve = knots.map(([x, y]) => [x, y * sign]);
      return (
        sum(
          s.bonds
            .filter((b) => selected.has(b.id))
            .map((b) => (price(b, s.start, 0, curve).dirty * b.face) / 100),
        ) +
        sum(
          prepared.map((o) => {
            if (o.level === "asset" && !selected.has(o.assetId)) return 0; // Basket exposure allocated by a selective tenor perturbation below.
            const T = years(s.start, o.expiry),
              df = Math.exp(-s.rate * T),
              F = sum(
                members(s, o).map((b) => {
                  const p = price(
                      b,
                      s.start,
                      0,
                      selected.has(b.id) ? curve : null,
                    ),
                    couponPV = sum(
                      p.flows
                        .filter((f) => f.date <= o.expiry)
                        .map(
                          (f) =>
                            (f.coupon + f.principal) *
                            Math.exp(-s.rate * years(s.start, f.date)),
                        ),
                    );
                  return (
                    ((p.dirty - couponPV) / df -
                      (o.level === "asset"
                        ? schedule(b, o.expiry).accrued
                        : 0)) *
                    (o.level === "asset" ? 1 : b.face / 100)
                  );
                }),
              );
            return (
              o.sign *
              o.units *
              black76(F, o.K, o.sigma, T, s.rate, o.type).premium
            );
          }),
        ) +
        sum(
          s.benchmarkHedges
            .filter((h) => h.targetIds.some((id) => selected.has(id)))
            .map(
              (h) =>
                hedgeShare(s, h, selected) *
                benchmarkValue(s, h, s.start, 0, curve),
            ),
        )
      );
    };
    return (val(-1) - val(1)) / 2;
  });
}
export function recommendBenchmarks(s, benchmarks) {
  const prepared = optionList(s).map((o) => prepareOption(s, o));
  return targets(s).map((ids) => {
    const risk = scopeRisk(s, ids, prepared),
      bonds = s.bonds.filter((b) => ids.includes(b.id)),
      mv = sum(bonds.map((b) => (price(b, s.start).dirty * b.face) / 100)),
      targetDV01 = s.targetDuration * mv * BUMP,
      needed = risk.dv01 - targetDV01,
      keys = scopeKeyRates(s, ids, prepared);
    const choices = benchmarks
      .filter((b) => b.maturity > s.end)
      .map((b) => {
        const unitDV01 =
            (price(b, s.start, -BUMP).dirty - price(b, s.start, BUMP).dirty) /
            2,
          exactFace = (-needed / unitDV01) * 100 * s.beta,
          kr = keyRates(b, s.start),
          residual = keys.map((v, i) => v + (kr[i] * exactFace) / 100),
          score = sum(residual.map((v) => v * v));
        const lot = b.lot || 1000,
          roundedFace = Math.round(exactFace / lot) * lot;
        return {
          bond: b,
          targetIds: ids,
          targetScope: s.scope,
          face: exactFace,
          lot,
          lotCount: exactFace / lot,
          roundedFace,
          roundedLotCount: Math.round(exactFace / lot),
          roundedResidual: risk.dv01 + (roundedFace / 100) * unitDV01,
          targetDV01,
          residualDV01: risk.dv01 + (exactFace / 100) * unitDV01,
          score,
          keyResidual: residual,
        };
      })
      .sort((a, b) => a.score - b.score);
    if (!choices.length)
      throw Error("No benchmark survives the holding horizon");
    return {
      ...choices[0],
      alternatives: choices.map((x) => ({ id: x.bond.id, score: x.score })),
      risk,
    };
  });
}
export function recommendOptions(s, style = "put", distance = 0) {
  const groups = targets(s),
    rows = [],
    notes = [],
    existing = optionList(s).map((o) => prepareOption(s, o));
  for (const ids of groups) {
    const level = s.scope === "portfolio" ? "portfolio" : "asset",
      b = level === "asset" ? s.bonds.find((x) => x.id === ids[0]) : null,
      notional = b
        ? b.face
        : sum(s.bonds.map((x) => (price(x, s.start).dirty * x.face) / 100));
    if ((b ? [b] : s.bonds).some((x) => x.maturity <= s.end))
      return {
        unavailable:
          "A bond matures before option expiry; shorten the horizon or choose another target.",
      };
    const current = scopeRisk(s, ids, existing),
      bare = marketRisk({ ...s, benchmarkHedges: [] }, s.start, 0, [], ids),
      riskFraction = Math.max(
        0,
        Math.min(1, current.dv01 / Math.max(bare.dv01, 1e-12)),
      ),
      nav = sum(s.bonds.map((x) => (price(x, s.start).dirty * x.face) / 100)),
      coverage = (type) =>
        sum(
          existing
            .filter((o) => o.type === type && o.expiry === s.end)
            .map((o) => {
              const direction = type === "put" ? o.sign : -o.sign;
              if (level === "asset")
                return o.level === "portfolio"
                  ? (direction * o.notional) / nav
                  : o.assetId === b.id
                    ? (direction * o.notional) / b.face
                    : 0;
              return (
                direction *
                (o.level === "portfolio"
                  ? o.notional / nav
                  : (o.notional *
                      price(
                        s.bonds.find((b) => b.id === o.assetId),
                        s.start,
                      ).dirty) /
                    100 /
                    nav)
              );
            }),
        ),
      fraction = Math.max(
        0,
        Math.min(
          riskFraction,
          1 - coverage("put"),
          style === "collar" ? 1 - coverage("call") : 1,
        ),
      );
    if (fraction < 1e-6) {
      notes.push(
        "Target " +
          ids.join(", ") +
          " has no uncovered positive rate exposure at this expiry; no additional protective put proposed.",
      );
      continue;
    }
    const o = {
      level,
      assetId: b?.id,
      type: "put",
      direction: "long",
      expiry: s.end,
      notional: notional * fraction,
      volMode: "price",
      vol: (b?.priceVol ?? s.basketVol) * 100,
      strikeMode: "price",
      strike: 1,
    };
    o.strike = forward(s, o, s.start) * (1 - distance);
    const put = prepareOption(s, o);
    rows.push(o);
    if (style === "collar") {
      let lo = put.F,
        hi = put.F * 2;
      const call = { ...o, type: "call", direction: "short" };
      const value = (k) =>
        prepareOption(s, { ...call, strike: k }).premium + put.premium;
      if (value(lo) > 1e-8)
        return {
          unavailable:
            "No OTM call can finance this put with these inputs. Choose a cheaper put or a paid protective put.",
        };
      for (let i = 0; i < 20 && value(hi) < 0; i++) hi *= 2;
      if (value(hi) < 0)
        return {
          unavailable: "No finite collar strike found in the supported range.",
        };
      for (let i = 0; i < 90; i++) {
        const mid = (lo + hi) / 2;
        if (value(mid) < 0) lo = mid;
        else hi = mid;
      }
      rows.push({ ...call, strike: (lo + hi) / 2 });
    }
  }
  if (!rows.length)
    return {
      unavailable: notes.join(" ") || "No remaining exposure to hedge.",
    };
  const prepared = rows.map((o) => prepareOption(s, o)),
    nav = sum(s.bonds.map((b) => (price(b, s.start).dirty * b.face) / 100));
  return {
    options: rows,
    notes,
    sizingMethod:
      "Target notional scaled by remaining positive net DV01 / bare DV01, capped by uncovered put notional and (for collars) unsold call exposure at the same expiry; partial coverage is not a full return floor.",
    premium: sum(prepared.map((o) => o.premium)),
    fees: sum(prepared.map((o) => o.fee)),
    premiumBps: (sum(prepared.map((o) => o.premium)) / nav) * 10000,
    prepared,
  };
}
export function analyze(s) {
  validateState(s);
  const prepared = optionList(s).map((o) => prepareOption(s, o)),
    base = scenario(s, 0, null, prepared),
    risk = marketRisk(s, s.start, 0, prepared),
    initialRisk = marketRisk({ ...s, benchmarkHedges: [] }, s.start, 0, []),
    scenarios = Array.from({ length: 9 }, (_, i) =>
      scenario(s, (i - 4) * 0.005, null, prepared),
    );
  const breakevens = [];
  for (let i = 1; i < scenarios.length; i++) {
    let a = scenarios[i - 1].shockBps / 10000,
      b = scenarios[i].shockBps / 10000,
      fa = scenarios[i - 1].net,
      fb = scenarios[i].net;
    if (fa === 0) breakevens.push(a * 10000);
    if (fa * fb < 0) {
      for (let j = 0; j < 45; j++) {
        const m = (a + b) / 2,
          f = scenario(s, m, null, prepared).net;
        if (f * fa > 0) {
          a = m;
          fa = f;
        } else b = m;
      }
      breakevens.push(((a + b) / 2) * 10000);
    }
  }
  const twists = [
    {
      name: "Bear steepener: 2Y +25bp → 30Y +150bp",
      knots: [
        [2, 0.0025],
        [5, 0.005],
        [10, 0.01],
        [30, 0.015],
      ],
    },
    {
      name: "Bull flattener: 2Y −25bp → 30Y −150bp",
      knots: [
        [2, -0.0025],
        [5, -0.005],
        [10, -0.01],
        [30, -0.015],
      ],
    },
  ].map((x) => ({ ...x, result: scenario(s, 0, x.knots, prepared) }));
  const keyRisk = scopeKeyRates(
      s,
      s.bonds.map((b) => b.id),
      prepared,
    ),
    bareKeyRisk = scopeKeyRates(
      { ...s, benchmarkHedges: [] },
      s.bonds.map((b) => b.id),
      [],
    );
  const result = {
    modelVersion: "fixed-income-contracts-v4",
    base,
    keyRisk,
    bareKeyRisk,
    risk,
    initialRisk,
    prepared,
    scenarios,
    twists,
    breakevens,
    inputs: structuredClone(s),
  };
  // Never let JSON turn an overflow into a plausible-looking null result.
  assertFiniteResults(result);
  return result;
}

export function assertFiniteResults(value) {
  if (typeof value === "number" && !Number.isFinite(value))
    throw Error(
      "Valuation exceeds the supported numerical range; reduce extreme inputs",
    );
  if (value && typeof value === "object")
    for (const child of Object.values(value)) assertFiniteResults(child);
}
