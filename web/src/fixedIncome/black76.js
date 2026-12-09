/** Discounted Black (1976) on a strictly positive forward; annual decimal vol. */
const pdf = (x) => Math.exp((-x * x) / 2) / Math.sqrt(2 * Math.PI);
export function normalCDF(x) {
  const a = Math.abs(x);
  let tail;
  if (a >= 5) {
    // Mills-ratio continued fraction preserves small negative tails.
    let denominator = a;
    for (let i = 100; i >= 1; i--) denominator = a + i / denominator;
    tail = pdf(a) / denominator;
  } else {
    // Positive-term integral series avoids alternating cancellation.
    let term = a,
      total = a;
    for (let n = 3; n < 1000; n += 2) {
      term *= (a * a) / n;
      const next = total + term;
      if (next === total) break;
      total = next;
    }
    tail = 0.5 - pdf(a) * total;
  }
  return x < 0 ? tail : 1 - tail;
}
export function black76(F, K, sigma, T, r, type = "put") {
  if (
    ![F, K, sigma, T, r].every(Number.isFinite) ||
    F <= 0 ||
    K <= 0 ||
    sigma < 0 ||
    T < 0 ||
    !["put", "call"].includes(type)
  )
    throw Error(
      "Black-76 requires positive forward/strike, nonnegative volatility/expiry",
    );
  const sign = type === "call" ? 1 : -1,
    df = Math.exp(-r * T),
    intrinsic = Math.max(sign * (F - K), 0);
  if (T === 0 || sigma === 0) {
    const delta = df * sign * (sign * (F - K) > 0 ? 1 : F === K ? 0.5 : 0);
    return {
      premium: df * intrinsic,
      intrinsic: df * intrinsic,
      timeValue: 0,
      delta,
      // At zero volatility and ATM, gamma is singular, not zero.
      gamma: T > 0 && F === K ? null : 0,
      vega: T > 0 && F === K ? df * F * pdf(0) * Math.sqrt(T) * 0.01 : 0,
      theta: T === 0 ? 0 : (r * df * intrinsic) / 365,
    };
  }
  const v = sigma * Math.sqrt(T),
    d1 = Math.log(F / K) / v + v / 2,
    d2 = d1 - v,
    premium = df * sign * (F * normalCDF(sign * d1) - K * normalCDF(sign * d2));
  return {
    premium: Math.max(0, premium),
    intrinsic: df * intrinsic,
    timeValue: Math.max(0, premium - df * intrinsic),
    delta: df * sign * normalCDF(sign * d1),
    gamma: (df * pdf(d1)) / (F * v),
    vega: df * F * pdf(d1) * Math.sqrt(T) * 0.01,
    theta:
      (r * premium - (df * F * pdf(d1) * sigma) / (2 * Math.sqrt(T))) / 365,
  };
}
