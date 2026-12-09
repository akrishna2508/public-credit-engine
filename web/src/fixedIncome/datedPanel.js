import * as echarts from "echarts";
const esc = (s) =>
  String(s).replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ],
  );
const usd = (n) =>
    new Intl.NumberFormat("en-US", {
      style: "currency",
      currency: "USD",
      maximumFractionDigits: 2,
    }).format(n),
  pct = (n, base) => `${((100 * n) / base).toFixed(3)}%`;
const table = (headers, rows) =>
  `<div class="pf-table"><table><thead><tr>${headers.map((x) => `<th>${x}</th>`).join("")}</tr></thead><tbody>${rows.map((row) => `<tr>${row.map((v) => `<td>${v}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`;
export function datedPanel(root, r, s) {
  const t = r.terminal,
    base = t.initial;
  root.innerHTML = `<h3>Dated bond returns · ${r.projected ? "observed yields + VAR projections" : "historical yield replay"}</h3><p id="fi-dated-period">${r.start} → ${r.actualEnd} · ${r.observedMonths} observed months${r.projected ? " + " + r.forecastMonths + " projected months" : ""} · common yield data through ${r.dataThrough}.</p>${r.warning ? `<p role="status">Projection unavailable: ${esc(r.warning)}. Only the available historical prefix is shown; requested end ${r.requestedEnd}.</p>` : ""}<p class="pc-note">These graphs use the active contract terms and all asset/basket options and benchmark hedges above. Bond and option prices are modeled from observed or simulated yields; they are not observed security trades. FX remains fixed for foreign representative bonds. Historical coupons follow the defined contract. ${r.model?.conditionalEntry ? "Future entry is conditional on your stated entry yields and costs; no waiting-period investment return is counted." : ""}</p><h4>${r.projected ? "Scenario-mean terminal attribution" : "Historical terminal attribution"}</h4>${table(
    [
      "Holding",
      "Price / capital return",
      "Coupon + accrued + reinvestment",
      "Asset option P&L",
      "Total with asset options",
    ],
    t.rows.map((b) => [
      esc(b.name),
      `${usd(b.capital)} (${pct(b.capital, b.initial)})`,
      `${usd(b.income)} (${pct(b.income, b.initial)})`,
      usd(b.assetOptionPnl),
      `${usd(b.total + b.assetOptionPnl)} (${pct(b.total + b.assetOptionPnl, b.initial)})`,
    ]),
  )}<p id="fi-dated-net">Portfolio price ${usd(t.capital)} + income ${usd(t.income)} + options ${usd(t.optionPnl)} + benchmark ${usd(t.benchmarkPnl)} = net ${usd(t.net)} (${t.returnPct.toFixed(3)}%). Unhedged total ${usd(t.unhedged)} (${t.unhedgedPct.toFixed(3)}%).</p><p class="pc-note">${r.projected ? "The attribution table averages the whole joint scenarios, so its components add up. Charts show pointwise medians and the portfolio’s 10th/90th percentiles; median component curves need not add to the median portfolio. These are model ranges, not confidence guarantees." : "Amounts reconcile to the exported contractual cashflow replay."} Historical index averages in the original comparison remain a separate benchmark.</p><h4>Individual bond total returns</h4><div id="fi-dated-items" class="pf-chart"></div><h4>Combined option and benchmark contribution</h4><div id="fi-dated-hedge" class="pf-chart"></div><h4>Net portfolio total return</h4><div id="fi-dated-total" class="pf-chart"></div><details><summary>Yield-path assumptions and cashflow treatment</summary><p>${r.assumptions.map(esc).join(" ")}</p><p>${r.model ? `${esc(r.model.method)}; ${r.model.observations} monthly changes, ${r.model.drivers} distinct drivers, ${r.model.scenarios} paths, seed ${r.model.seed}.` : "No VAR is fitted for a fully historical holding period."}</p><p>Custom contracts inheriting a Treasury history use that explicitly labeled benchmark for yield changes plus their entry basis; these are derived histories. No historical custom-security quotes are invented. Reinvestment uses rates known at each monthly interval. Coupons, principal and option settlement cash are each counted once.</p></details>`;
  const colors = [
    "#2563eb",
    "#059669",
    "#d97706",
    "#7c3aed",
    "#dc2626",
    "#0891b2",
  ];
  function lines(name, values, color, bands = false) {
    const common = {
      name,
      type: "line",
      showSymbol: false,
      itemStyle: { color },
      connectNulls: false,
    };
    let out = r.projected
      ? [
          {
            ...common,
            data: values.map((v, i) => (i <= r.observedMonths ? v[1] : null)),
            lineStyle: { color },
          },
          {
            ...common,
            data: values.map((v, i) => (i >= r.observedMonths ? v[1] : null)),
            lineStyle: { color, type: "dashed" },
          },
        ]
      : [{ ...common, data: values.map((v) => v[1]), lineStyle: { color } }];
    if (r.projected && bands)
      out.push(
        ...[0, 2].map((j) => ({
          ...common,
          name: name + (j === 0 ? " · P10" : " · P90"),
          data: values.map((v, i) => (i >= r.observedMonths ? v[j] : null)),
          lineStyle: { color, type: "dotted", width: 1 },
        })),
      );
    return out;
  }
  const config = (series) => ({
    tooltip: { trigger: "axis" },
    legend: { type: "scroll", top: 0 },
    grid: { left: 65, right: 25, bottom: 65, top: 60 },
    xAxis: { type: "category", data: r.dates },
    yAxis: { type: "value", name: "% of initial investment" },
    dataZoom: [{ type: "inside" }, { type: "slider", bottom: 0, height: 20 }],
    series,
  });
  const specs = [
    [
      "fi-dated-items",
      r.movement.items.flatMap((b, i) => [
        ...lines(b.name, b.values, colors[i % colors.length]),
        ...(s.assetOptions[b.id]?.length
          ? lines(
              b.name + " · with asset options",
              b.withOptions,
              colors[(i + 2) % colors.length],
            )
          : []),
      ]),
    ],
    [
      "fi-dated-hedge",
      lines("Hedge contribution (pp)", r.movement.hedge, "#7c3aed", true),
    ],
    [
      "fi-dated-total",
      [
        ...lines("Unhedged total return", r.movement.unhedged, "#64748b"),
        ...lines("Net hedged total return", r.movement.hedged, "#2563eb", true),
      ],
    ],
  ];
  return specs.map(([id, series]) => {
    const chart = echarts.init(root.querySelector("#" + id));
    chart.setOption(config(series));
    return chart;
  });
}
