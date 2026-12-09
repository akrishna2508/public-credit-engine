/** Regular, noncallable nominal bonds. Rates are decimals; prices per 100 par. */
export const DAY = 86400000;
export const validDate = (s) =>
  typeof s === "string" &&
  /^\d{4}-\d{2}-\d{2}$/.test(s) &&
  Number.isFinite(Date.parse(s)) &&
  new Date(s).toISOString().slice(0, 10) === s;
export const years = (a, b) => (Date.parse(b) - Date.parse(a)) / (365 * DAY);
export function addMonths(s, n) {
  const d = new Date(s),
    y = d.getUTCFullYear(),
    m = d.getUTCMonth() + n,
    day = d.getUTCDate(),
    last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate(),
    eom = day === new Date(Date.UTC(y, d.getUTCMonth() + 1, 0)).getUTCDate();
  return new Date(Date.UTC(y, m, eom ? last : Math.min(day, last)))
    .toISOString()
    .slice(0, 10);
}
const days = (a, b) => (Date.parse(b) - Date.parse(a)) / DAY;
function days360(a, b) {
  const x = new Date(a),
    z = new Date(b);
  let d = x.getUTCDate(),
    e = z.getUTCDate();
  const febEnd = (v) =>
    v.getUTCMonth() === 1 &&
    v.getUTCDate() ===
      new Date(Date.UTC(v.getUTCFullYear(), 2, 0)).getUTCDate();
  if (febEnd(x)) {
    if (febEnd(z)) e = 30;
    d = 30;
  }
  if (d === 31) d = 30;
  if (e === 31 && d >= 30) e = 30;
  return (
    (z.getUTCFullYear() - x.getUTCFullYear()) * 360 +
    (z.getUTCMonth() - x.getUTCMonth()) * 30 +
    e -
    d
  );
}
export function validateBond(b, date) {
  if (
    !validDate(date) ||
    !validDate(b.maturity) ||
    !Number.isFinite(b.coupon) ||
    b.coupon < 0 ||
    b.coupon > 1 ||
    ![1, 2, 4, 12].includes(b.frequency) ||
    !Number.isFinite(b.yield) ||
    b.yield <= -b.frequency ||
    b.yield > 2 ||
    !["ACT/ACT", "30/360"].includes(b.dayCount) ||
    !["street", "treasury"].includes(b.convention)
  )
    throw Error("Invalid bond dates, rates, frequency or convention");
  if (
    b.issue &&
    (!validDate(b.issue) || b.issue > date || b.issue >= b.maturity)
  )
    throw Error("Bond must be issued on or before entry");
  if (years(date, b.maturity) > 100)
    throw Error("Maturity exceeds 100-year support");
}
export function schedule(b, date) {
  validateBond(b, date);
  if (date >= b.maturity) return { flows: [], accrued: 0, w: 0 };
  const dates = [];
  let previous;
  for (let i = 0; i <= 1200; i++) {
    const d = addMonths(b.maturity, (-12 / b.frequency) * i);
    if (d <= date) {
      previous = d;
      break;
    }
    dates.unshift(d);
  }
  if (!previous) throw Error("Coupon schedule exceeds support");
  const next = dates[0],
    elapsed =
      b.dayCount === "30/360"
        ? days360(previous, date) / (360 / b.frequency)
        : days(previous, date) / days(previous, next),
    w = 1 - elapsed;
  return {
    accrued: ((100 * b.coupon) / b.frequency) * elapsed,
    w,
    flows: dates.map((d, i) => ({
      date: d,
      coupon: (100 * b.coupon) / b.frequency,
      principal: d === b.maturity ? 100 : 0,
      periods: w + i,
      years: years(date, d),
    })),
  };
}
export function interpolate(points, t) {
  if (!points?.length) return 0;
  const p = [...points].sort((a, b) => a[0] - b[0]);
  if (
    p.some(
      ([x, y], i) =>
        !Number.isFinite(x) ||
        x < 0 ||
        !Number.isFinite(y) ||
        (i && x === p[i - 1][0]),
    )
  )
    throw Error("Invalid curve knots");
  if (t <= p[0][0]) return p[0][1];
  if (t >= p.at(-1)[0]) return p.at(-1)[1];
  const i = p.findIndex((x) => x[0] >= t),
    a = p[i - 1],
    z = p[i];
  return a[1] + ((z[1] - a[1]) * (t - a[0])) / (z[0] - a[0]);
}
/** Nonparallel shocks perturb the discount yield at each remaining cashflow tenor. */
export function price(b, date, shift = 0, curveShift = null) {
  const s = schedule(b, date),
    f = b.frequency;
  let dirty = 0,
    d1 = 0,
    d2 = 0,
    macaulay = 0;
  for (const flow of s.flows) {
    const y = b.yield + shift + interpolate(curveShift, flow.years),
      q = 1 + y / f;
    if (q <= 0) throw Error("Yield makes discount factor nonpositive");
    let df, g, c;
    if (b.convention === "treasury") {
      const n = flow.periods - s.w,
        a = 1 + (y / f) * s.w;
      if (a <= 0) throw Error("Invalid fractional-period discount factor");
      df = 1 / (a * q ** n);
      g = -(s.w / (f * a) + n / (f * q));
      c = g * g + (s.w / (f * a)) ** 2 + n / (f * f * q * q);
    } else {
      df = q ** -flow.periods;
      g = -flow.periods / (f * q);
      c = (flow.periods * (flow.periods + 1)) / (f * f * q * q);
    }
    const pv = (flow.coupon + flow.principal) * df;
    dirty += pv;
    d1 += pv * g;
    d2 += pv * c;
    macaulay += (pv * flow.periods) / f;
  }
  if (![dirty, d1, d2].every(Number.isFinite))
    throw Error("Bond valuation overflow");
  return {
    dirty,
    clean: dirty - s.accrued,
    accrued: s.accrued,
    macaulay: dirty ? macaulay / dirty : 0,
    duration: dirty ? -d1 / dirty : 0,
    convexity: dirty ? d2 / dirty : 0,
    dv01: -d1 * 0.0001,
    dollarConvexity: d2,
    flows: s.flows,
  };
}
export function yieldForClean(b, date, clean) {
  if (!(clean > 0) || date >= b.maturity)
    throw Error("Positive strike price and live bond required");
  let lo = -0.9 * b.frequency,
    hi = 2;
  const value = (y) => price({ ...b, yield: y }, date).clean;
  if (value(hi) > clean || value(lo) < clean)
    throw Error("Strike yield outside supported range");
  for (let i = 0; i < 100; i++) {
    const mid = (lo + hi) / 2;
    if (value(mid) > clean) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}
export function reinvest(amount, from, to, rate, frequency = 1) {
  if (to <= from) return amount;
  const r = typeof rate === "function" ? rate(from) : rate;
  if (!Number.isFinite(r) || r <= -frequency)
    throw Error("Invalid reinvestment rate");
  return amount * (1 + r / frequency) ** (frequency * years(from, to));
}
/** Coupons on (start,end]; principal is capital, never income. Dirty-cost return. */
export function totalReturn(
  b,
  start,
  end,
  {
    shift = 0,
    curveShift = null,
    rollDown = 0,
    reinvestmentRate = b.yield + shift,
    reinvestmentFrequency = b.frequency,
    reinvestmentGrowth = null,
  } = {},
) {
  if (!validDate(end) || end < start)
    throw Error("End must be on or after entry");
  const a = price(b, start),
    z = price(b, end, shift + rollDown, curveShift),
    aged = price(b, end),
    rolled = price(b, end, rollDown),
    paid = a.flows.filter((f) => f.date <= end);
  const coupons = paid.reduce((s, f) => s + f.coupon, 0),
    principal = paid.reduce((s, f) => s + f.principal, 0),
    reinvestment = paid.reduce(
      (s, f) =>
        s +
        (reinvestmentGrowth || reinvest)(
          f.coupon,
          f.date,
          end,
          reinvestmentRate,
          reinvestmentFrequency,
        ) -
        f.coupon,
      0,
    ),
    principalInterest = paid.reduce(
      (s, f) =>
        s +
        (reinvestmentGrowth || reinvest)(
          f.principal,
          f.date,
          end,
          reinvestmentRate,
          reinvestmentFrequency,
        ) -
        f.principal,
      0,
    ),
    capital = z.clean - a.clean + principal,
    pullToPar = aged.clean - a.clean + principal,
    curveRoll = rolled.clean - aged.clean,
    shockPrice = z.clean - rolled.clean,
    accrued = z.accrued - a.accrued,
    income = accrued + coupons + reinvestment + principalInterest,
    total = capital + income;
  return {
    start: a,
    end: z,
    capital,
    pullToPar,
    curveRoll,
    shockPrice,
    accrued,
    coupons,
    reinvestment,
    principal,
    principalInterest,
    income,
    total,
    returnPct: (100 * total) / a.dirty,
    cleanBasisReturnPct: (100 * total) / a.clean,
    wealth: a.dirty + total,
  };
}
export const KEY_TENORS = [2, 5, 10, 30];
export function keyRates(b, date) {
  return KEY_TENORS.map((t, i) => {
    const knots = KEY_TENORS.map((x, j) => [x, i === j ? 0.0001 : 0]);
    return (
      (price(
        b,
        date,
        0,
        knots.map(([x, v]) => [x, -v]),
      ).dirty -
        price(b, date, 0, knots).dirty) /
      2
    );
  });
}

export function rollYield(b, start, date) {
  return b.rollCurve?.length
    ? interpolate(b.rollCurve, Math.max(0, years(date, b.maturity))) -
        interpolate(b.rollCurve, years(start, b.maturity))
    : 0;
}
