import { reconcileContracts, changeContractBonds } from "./sync.js";
import { datedAnalysis } from "./paths.js";
import { datedPanel } from "./datedPanel.js";
import * as echarts from "echarts";
import { price } from "./bonds.js";
import {
  analyze,
  optionList,
  prepareOption,
  recommendBenchmarks,
  recommendOptions,
  targets,
} from "./analytics.js";
import {
  importedBonds,
  basketVol,
  benchmarkLibrary,
  entryCurve,
} from "./defaults.js";
const esc = (s) =>
  String(s ?? "").replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ],
  );
const num = (x, d = 3) =>
  Number.isFinite(x)
    ? x.toLocaleString("en-US", { maximumFractionDigits: d })
    : "Unavailable";
const usd = (x) =>
  Number.isFinite(x) && x !== 0 && Math.abs(x) < 1e-6
    ? (x < 0 ? "−" : "") + "less than $0.000001"
    : Number.isFinite(x)
      ? new Intl.NumberFormat("en-US", {
          style: "currency",
          currency: "USD",
          maximumFractionDigits: Math.abs(x) > 0 && Math.abs(x) < 0.01 ? 6 : 2,
        }).format(Object.is(x, -0) ? 0 : x)
      : "Unavailable";
const input = (id, label, value, type = "number", extra = "") =>
  `<label>${label}<input id="${id}" aria-label="${label}" type="${type}" value="${esc(value)}" ${type === "number" ? 'step="any"' : ""} ${extra}></label>`;
const select = (id, label, choices, value) =>
  `<label>${label}<select id="${id}" aria-label="${label}">${choices.map(([v, t]) => `<option value="${v}" ${String(value) === v ? "selected" : ""}>${esc(t)}</option>`).join("")}</select></label>`;
const table = (heads, rows) =>
  `<div class="pf-table"><table><thead><tr>${heads.map((x) => `<th>${x}</th>`).join("")}</tr></thead><tbody>${rows.map((row) => `<tr>${row.map((x) => `<td>${x}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`;
export function fixedIncomeWorkspace(root, getContext) {
  const invalidFaces = new Set();
  const requireValidEdits = () => {
    if (invalidFaces.size)
      throw Error(
        "Enter a finite positive par face before calculating or adding a hedge",
      );
  };
  let coverageNote = "";
  let selection = [],
    contextReady = false;
  let pathVersion = 0,
    datedCharts = [];
  let state = null,
    benchmarks = [],
    last = null,
    chart = null,
    generation = 0,
    disposed = false,
    serial = 0,
    curve = null,
    auctionCache = new Map(),
    benchmarkRecommendation = null,
    optionRecommendation = null;
  root.innerHTML = `<section class="pc-card pc-card-pad fi-workspace"><h2>3. Bond contracts & multi-level hedging</h2><p>Price bonds from their cash flows. Combine asset options, basket options and external bond hedges, then compare total returns under yield shocks.</p><p class="pc-note">Holdings, quantities and dates update automatically from the portfolio above. Selected yield indices create explicitly modeled representative bonds; it does not discover their constituent securities. Dated contract graphs include these overlays; the original index-proxy analysis remains a separate comparison below.</p><button type="button" id="fi-import">Restore suggested contract terms</button><div id="fi-status" role="status" aria-live="polite"></div><div id="fi-coverage" class="pc-note" role="status"></div><div id="fi-controls"></div><div id="fi-results"></div></section>`;
  const q = (id) => root.querySelector("#" + id),
    status = (t) => (q("fi-status").textContent = t);
  function invalidate() {
    pathVersion++;
    datedCharts.forEach((c) => c.dispose());
    datedCharts = [];
    last = null;
    benchmarkRecommendation = null;
    optionRecommendation = null;
    q("fi-results").innerHTML = "";
    if (chart) {
      chart.dispose();
      chart = null;
    }
    const ex = q("fi-export");
    if (ex) ex.disabled = true;
    const rec = q("fi-recommendations");
    if (rec) rec.innerHTML = "";
  }
  function pending(
    reason = "Portfolio inputs changed; waiting for valid data…",
  ) {
    contextReady = false;
    generation++;
    invalidate();
    q("fi-controls").inert = true;
    q("fi-import").disabled = true;
    status(reason);
  }
  async function load({ reset = false } = {}) {
    const version = ++generation;
    invalidate();
    status("Loading entry-date yield inputs and Treasury reference terms…");
    q("fi-import").disabled = true;
    try {
      q("fi-controls").inert = true;
      const c = structuredClone(getContext());
      if (!c.payload || !c.plan)
        throw Error("Load valid portfolio holdings and a period first.");
      const start = c.plan.effectiveStart,
        end = c.plan.end;
      if (!curve) {
        const r = await fetch("/api/portfolio?action=curve");
        const j = await r.json();
        if (!r.ok) throw Error(j.why || "Curve unavailable");
        curve = j;
      }
      const year = Math.min(
        Number(start.slice(0, 4)),
        new Date().getUTCFullYear(),
      );
      await Promise.all(
        [year - 1, year].map(async (y) => {
          if (auctionCache.has(y)) return;
          try {
            const r = await fetch("/api/portfolio?action=treasury&year=" + y),
              j = await r.json();
            auctionCache.set(y, r.ok ? j.securities : []);
          } catch {
            auctionCache.set(y, []);
          }
        }),
      );
      if (disposed || version !== generation) return;
      const imported = importedBonds(c.payload, c.selected, start);
      benchmarks = benchmarkLibrary(
        curve,
        [...auctionCache.get(year - 1), ...auctionCache.get(year)],
        start,
      );
      coverageNote = `${imported.bonds.length} of ${c.selected.length} selected holdings have positive, supported contract exposure. ${imported.skipped.join(" ")}`;
      q("fi-coverage").textContent = coverageNote;
      const retainedCustom =
        !reset && state?.start === start
          ? state.bonds.filter((b) => !selection.some((s) => s.id === b.id))
          : [];
      if (!imported.bonds.length && !retainedCustom.length) {
        state = null;
        selection = structuredClone(c.selected);
        q("fi-controls").innerHTML = "";
        status(
          "No supported positive bond positions. Set a positive quantity or use Run analysis above for fund / index return history. No substitute bond has been added.",
        );
        contextReady = true;
        return;
      }
      const refCurve = entryCurve(curve, start);
      imported.bonds.forEach((b) => {
        if (b.originalCurrency === "USD") b.rollCurve = refCurve;
      });
      const bill = c.payload.bills.filter((x) => x.date <= start).at(-1);
      if (!bill) throw Error("Entry-date funding rate unavailable");
      const bv = basketVol([...imported.bonds, ...retainedCustom], start);
      const suggested = {
        start,
        end,
        useRollDown: true,
        horizon: c.plan.horizon,
        rate: bill.v / 100,
        feeBps: 5,
        beta: 1,
        targetDuration: 0,
        basketVol: bv.vol,
        volMethod: bv.method,
        bonds: imported.bonds,
        scope: "portfolio",
        selectedIds: imported.bonds.map((b) => b.id),
        portfolioOptions: [],
        assetOptions: {},
        benchmarkHedges: [],
      };
      const merged = reconcileContracts(
        reset ? null : state,
        suggested,
        selection,
        c.selected,
      );
      state = merged.state;
      selection = structuredClone(c.selected);
      contextReady = true;
      q("fi-coverage").textContent +=
        ` ${state.bonds.filter((b) => !c.selected.some((s) => s.id === b.id)).length} custom contract positions included. ` +
        merged.notes.join(" ");
      drawControls();
      const calculated = run();
      if (calculated)
        status(
          `Contract entry ${start} → ${end}. Loaded ${state.bonds.length} contract models. ${imported.skipped.join(" ")} Funding rate ${bill.v}% from ${bill.date}; fee 5bp per leg is an editable cost assumption. Holdings and dates are synchronized with the main portfolio.`,
        );
    } catch (e) {
      if (version === generation) {
        contextReady = true;
        q("fi-controls").innerHTML = "";
        status(e.message);
      }
    } finally {
      if (version === generation) {
        q("fi-controls").inert = !contextReady;
        q("fi-import").disabled = !contextReady;
      }
    }
  }
  function bindChange(id, fn) {
    q(id).oninput = () => invalidate();
    q(id).onchange = () => {
      invalidate();
      try {
        fn(q(id).value === "" && q(id).type === "number" ? "NaN" : q(id).value);
      } catch (e) {
        status(e.message);
      }
    };
  }
  function drawControls() {
    q("fi-controls").innerHTML =
      `<h3>Contract terms</h3><p class="pc-note">Entry follows the main portfolio start date. Change the date or horizon above to update this workspace automatically. Face is USD par (USD-equivalent for foreign representatives). Only regular, fixed-rate, noncallable bullet bonds are supported.</p><div class="pf-inputs">${input("fi-start", "Contract entry date", state.start, "date", "readonly")}${input("fi-horizon", "Contract horizon (months)", state.horizon, "number", 'min="1" max="24" readonly')}${input("fi-rate", "Funding / discount rate (%)", state.rate * 100)}${input("fi-fee", "Trade fee (bp of notional)", state.feeBps)}${input("fi-basket-vol", "Basket annual price volatility (%)", state.basketVol * 100)}${select(
        "fi-roll",
        "Yield-curve roll-down",
        [
          ["yes", "Frozen entry Treasury curve where available"],
          ["no", "Hold each entry YTM constant"],
        ],
        state.useRollDown ? "yes" : "no",
      )}</div><p class="pc-note" id="fi-vol-method">${esc(state.volMethod)}</p><div id="fi-bonds"></div><button type="button" id="fi-add-bond">Add custom bond</button><h3>Hedge target and instrument</h3><div class="pf-inputs">${select(
        "fi-scope",
        "Target scope",
        [
          ["portfolio", "A · whole portfolio"],
          ["all", "B1 · all bonds individually"],
          ["custom", "B2 · selected individual bonds"],
        ],
        state.scope,
      )}${select(
        "fi-vehicle",
        "Hedging instrument",
        [
          ["options", "Calls and puts"],
          ["benchmark", "External benchmark bond"],
        ],
        "options",
      )}${input("fi-target-duration", "Target modified duration (years)", state.targetDuration)}${input("fi-beta", "Hedge effectiveness beta", state.beta)}</div><div id="fi-targets"></div><div id="fi-option-editor"></div><div id="fi-benchmark-editor" hidden></div><h3>Active overlays</h3><p class="pc-note">Portfolio and asset options are independent. Adding an overlay preserves other positions. Applying a recommendation replaces only the prior recommendation of the same type and target; manually entered overlays are retained.</p><div id="fi-active"></div><button id="fi-clear" type="button">Clear all hedges</button><h3>Recommended hedge</h3><p class="pc-note">Benchmark ranking minimizes squared residual 2Y/5Y/10Y/30Y key-rate DV01 across eligible candidates. This is an explicit model objective, not a claim of universally optimal execution. Beta = 1 targets parallel DV01 neutrality; other beta values leave residual exposure.</p><div class="pf-inputs">${select(
        "fi-style",
        "Option recommendation",
        [
          ["put", "Protective put"],
          ["collar", "Zero-premium collar"],
        ],
        "put",
      )}${select(
        "fi-distance",
        "Recommended put strike",
        [
          ["0", "At the forward"],
          ["0.05", "5% below the forward"],
        ],
        "0.05",
      )}</div><button type="button" id="fi-recommend">Calculate recommendations</button><div id="fi-recommendations"></div><p><button type="button" id="fi-run">Calculate total returns & scenarios</button> <button type="button" id="fi-export" disabled>Export contract analysis</button></p>`;
    drawBonds();
    drawTargets();
    drawOptionEditor();
    drawBenchmarkEditor();
    drawActive();
    bindChange("fi-roll", (v) => (state.useRollDown = v === "yes"));
    bindChange("fi-rate", (v) => (state.rate = Number(v) / 100));
    bindChange("fi-fee", (v) => (state.feeBps = Number(v)));
    bindChange("fi-basket-vol", (v) => {
      state.basketVol = Number(v) / 100;
      state.manualBasketVol = true;
    });
    bindChange("fi-target-duration", (v) => (state.targetDuration = Number(v)));
    bindChange("fi-beta", (v) => (state.beta = Number(v)));
    bindChange("fi-scope", (v) => {
      state.scope = v;
      drawTargets();
      drawOptionEditor();
    });
    q("fi-vehicle").onchange = () => {
      q("fi-option-editor").hidden = q("fi-vehicle").value !== "options";
      q("fi-benchmark-editor").hidden = q("fi-vehicle").value !== "benchmark";
    };
    q("fi-add-bond").onclick = () => {
      if (state.bonds.length >= 12) {
        status("Maximum 12 bonds.");
        return;
      }
      const b = benchmarks.find((b) => b.id === "UST10"),
        face = state.bonds.reduce((s, b) => s + b.face, 0) / state.bonds.length;
      const nextBonds = [
        ...state.bonds,
        {
          ...b,
          id: "custom-" + ++serial,
          name: "Custom bond",
          face,
          priceVol: b.priceVol ?? state.basketVol,
          provenance:
            "Editable template from the entry 10Y Treasury reference. Replace terms with your contract; not an observed custom security.",
        },
      ];
      updateBondSet(nextBonds);
    };
    q("fi-clear").onclick = () => {
      state.portfolioOptions = [];
      state.assetOptions = {};
      state.benchmarkHedges = [];
      invalidate();
      drawActive();
      run();
    };
    for (const id of ["fi-style", "fi-distance"])
      q(id).onchange = () => {
        benchmarkRecommendation = null;
        optionRecommendation = null;
        q("fi-recommendations").innerHTML =
          "Recommendation settings changed; calculate recommendations again.";
      };
    q("fi-run").onclick = run;
    q("fi-recommend").onclick = recommend;
    q("fi-export").onclick = () => {
      if (!last) return;
      const url = URL.createObjectURL(
          new Blob(
            [
              JSON.stringify(
                { ...last, benchmarkUniverse: benchmarks },
                null,
                2,
              ),
            ],
            { type: "application/json" },
          ),
        ),
        a = document.createElement("a");
      a.href = url;
      a.download = "fixed-income-contracts.json";
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    };
  }
  function updateVolatilityDisplay() {
    q("fi-basket-vol").value = state.basketVol * 100;
    q("fi-vol-method").textContent = state.volMethod;
  }
  function updateBondSet(bonds) {
    invalidate();
    try {
      const changed = changeContractBonds(state, bonds);
      state = changed.state;
      updateVolatilityDisplay();
      drawBonds();
      drawTargets();
      drawOptionEditor();
      drawActive();
      q("fi-coverage").textContent =
        coverageNote +
        ` ${state.bonds.filter((b) => !selection.some((s) => s.id === b.id)).length} custom contract positions included. ` +
        changed.notes.join(" ");
      status(
        "Contract holdings updated. Calculate total returns & scenarios to refresh the graphs.",
      );
    } catch (e) {
      status(e.message);
    }
  }

  function drawBonds() {
    invalidFaces.clear();
    q("fi-bonds").innerHTML = state.bonds
      .map(
        (b, i) =>
          `<details class="fi-bond" ${i === 0 ? "open" : ""}><summary>${esc(b.name)} · ${usd(b.face)} par</summary><p class="pc-note">${esc(b.provenance)}</p><div class="pf-inputs">${input("fi-name-" + i, "Bond name " + (i + 1), b.name, "text")}${input("fi-face-" + i, "Par face " + (i + 1), b.face)}${input("fi-coupon-" + i, "Coupon (%) " + (i + 1), b.coupon * 100)}${input("fi-yield-" + i, "YTM (%) " + (i + 1), b.yield * 100)}${input("fi-maturity-" + i, "Maturity " + (i + 1), b.maturity, "date")}${select(
            "fi-frequency-" + i,
            "Coupons per year " + (i + 1),
            ["1", "2", "4", "12"].map((x) => [x, x]),
            b.frequency,
          )}${select(
            "fi-dayCount-" + i,
            "Day count " + (i + 1),
            [
              ["ACT/ACT", "Actual/Actual coupon period"],
              ["30/360", "30/360 US"],
            ],
            b.dayCount,
          )}${select(
            "fi-convention-" + i,
            "Yield discounting " + (i + 1),
            [
              ["street", "Compound fractional period"],
              ["treasury", "Treasury simple first fraction"],
            ],
            b.convention,
          )}${input("fi-priceVol-" + i, "Suggested price volatility (%) " + (i + 1), b.priceVol * 100)}</div><button type="button" data-fi-remove="${i}" ${selection.some((s) => s.id === b.id) ? "disabled" : ""}>${selection.some((s) => s.id === b.id) ? "Remove this holding in section 1" : "Remove custom bond"}</button></details>`,
      )
      .join("");
    state.bonds.forEach((b, i) => {
      for (const field of [
        "name",
        "face",
        "coupon",
        "yield",
        "maturity",
        "frequency",
        "dayCount",
        "convention",
        "priceVol",
      ])
        bindChange("fi-" + field + "-" + i, (v) => {
          if (field === "face") {
            if (!Number.isFinite(Number(v)) || Number(v) <= 0) {
              invalidFaces.add(b.id);
              throw Error(
                "Par face must be a finite positive number; existing positions are unchanged",
              );
            }
            invalidFaces.delete(b.id);
            updateBondSet(
              state.bonds.map((x) =>
                x.id === b.id ? { ...x, face: Number(v) } : x,
              ),
            );
            return;
          }
          b[field] = ["name", "maturity", "dayCount", "convention"].includes(
            field,
          )
            ? v
            : Number(v) /
              (["coupon", "yield", "priceVol"].includes(field) ? 100 : 1);
          if (field === "priceVol") b.manualPriceVol = true;
          else if (!b.manualPriceVol && Number.isFinite(b.yieldVol)) {
            b.priceVol = price(b, state.start).duration * b.yieldVol;
            q("fi-priceVol-" + i).value = Number(
              (b.priceVol * 100).toPrecision(9),
            );
          }
          if (!state.manualBasketVol) {
            const suggested = basketVol(state.bonds, state.start);
            state.basketVol = suggested.vol;
            state.volMethod = suggested.method;
            updateVolatilityDisplay();
          }
          b.originalProvenance ??= b.provenance;
          b.provenance =
            "User-edited contract terms; verify coupon schedule and yield convention. Original template: " +
            b.originalProvenance;
          const details = q("fi-name-" + i).closest("details");
          details.querySelector("summary").textContent =
            b.name + " · " + usd(b.face) + " par";
          details.querySelector(".pc-note").textContent = b.provenance;
          drawTargets();
          drawOptionEditor();
          drawActive();
        });
    });
    root.querySelectorAll("[data-fi-remove]").forEach(
      (e) =>
        (e.onclick = () => {
          const i = Number(e.dataset.fiRemove),
            id = state.bonds[i].id;
          if (state.bonds.length === 1) {
            status("Keep at least one bond.");
            return;
          }
          updateBondSet(state.bonds.filter((b) => b.id !== id));
        }),
    );
  }
  function drawTargets() {
    q("fi-targets").innerHTML =
      state.scope === "custom"
        ? `<fieldset><legend>Select bonds to hedge</legend>${state.bonds.map((b) => `<label><input type="checkbox" data-fi-target="${esc(b.id)}" ${state.selectedIds.includes(b.id) ? "checked" : ""}> ${esc(b.name)}</label>`).join("")}</fieldset>`
        : `<p class="pc-note">${state.scope === "portfolio" ? "One aggregate basket target." : "A separate hedge for every bond; each receives independent option terms."}</p>`;
    root.querySelectorAll("[data-fi-target]").forEach(
      (e) =>
        (e.onchange = () => {
          state.selectedIds = [
            ...root.querySelectorAll("[data-fi-target]:checked"),
          ].map((e) => e.dataset.fiTarget);
          invalidate();
          drawOptionEditor();
        }),
    );
  }
  const numberInput = (id) =>
    q(id).value.trim() === "" ? NaN : Number(q(id).value);
  function drawOptionEditor() {
    let ids = [];
    try {
      ids = targets(state);
    } catch {}
    const representative =
        state.scope === "portfolio"
          ? null
          : state.bonds.find((b) => ids[0]?.includes(b.id)),
      basket = state.bonds.reduce(
        (s, b) => s + (price(b, state.start).dirty * b.face) / 100,
        0,
      ),
      level = representative ? "asset" : "portfolio",
      spot = representative ? price(representative, state.start).clean : basket;
    q("fi-option-editor").innerHTML =
      `<p class="pc-note">Each add applies to the selected target(s). For several assets, use “relative to each forward” for comparable strikes; edit individual contracts afterward. Price strikes are per 100 par for assets and total dirty bond NAV for the basket. Yield strikes convert to a price once at expiry maturity. Basket yield means a parallel shift from its market-value-weighted YTM.</p><div class="pf-inputs">${select(
        "fi-type",
        "Option type",
        [
          ["put", "Put"],
          ["call", "Call"],
        ],
        "put",
      )}${select(
        "fi-direction",
        "Option direction",
        [
          ["long", "Long · buy"],
          ["short", "Short · sell"],
        ],
        "long",
      )}${select(
        "fi-strike-mode",
        "Strike input",
        [
          ["relative", "% below / above each forward"],
          ["price", "Clean price / basket NAV"],
          ["yield", "Strike yield (%)"],
        ],
        "relative",
      )}${input("fi-strike", "Strike value", -5)}${input("fi-expiry", "Option expiry", state.end, "date")}${select(
        "fi-vol-mode",
        "Volatility input",
        [
          ["suggested", "Each target’s suggested price vol"],
          ["price", "Annual price vol (%)"],
          ["yield", "Annual yield volatility (bp)"],
        ],
        "suggested",
      )}${input("fi-vol", "Volatility value", (representative?.priceVol ?? state.basketVol) * 100)}${select(
        "fi-size-mode",
        "Sizing basis",
        [
          ["coverage", "% of each target"],
          ["notional", "Par / basket notional dollars"],
        ],
        "coverage",
      )}${input("fi-notional", "Coverage (%) or notional", 100)}</div><button type="button" id="fi-add-option">Add option to selected targets</button>`;
    q("fi-strike-mode").onchange = () => {
      q("fi-strike").value =
        q("fi-strike-mode").value === "relative"
          ? -5
          : q("fi-strike-mode").value === "price"
            ? spot
            : (representative?.yield ??
                state.bonds.reduce((s, b) => s + b.yield, 0) /
                  state.bonds.length) * 100;
    };
    q("fi-option-editor").hidden = q("fi-vehicle").value !== "options";
    q("fi-vol").disabled = true;
    q("fi-vol-mode").onchange = () => {
      q("fi-vol").disabled = q("fi-vol-mode").value === "suggested";
      q("fi-vol").value =
        q("fi-vol-mode").value === "yield"
          ? (representative?.yieldVol ??
              state.basketVol /
                (price(state.bonds[0], state.start).duration || 1)) * 10000
          : (representative?.priceVol ?? state.basketVol) * 100;
    };
    q("fi-size-mode").onchange = () =>
      (q("fi-notional").value =
        q("fi-size-mode").value === "coverage"
          ? 100
          : (representative?.face ?? basket));
    q("fi-add-option").onclick = () => {
      try {
        requireValidEdits();
        const additions = targets(state).map((ids) => {
          const b =
              state.scope === "portfolio"
                ? null
                : state.bonds.find((b) => b.id === ids[0]),
            o = {
              id: "option-" + ++serial,
              level: b ? "asset" : "portfolio",
              assetId: b?.id,
              type: q("fi-type").value,
              direction: q("fi-direction").value,
              expiry: q("fi-expiry").value,
              volMode: q("fi-vol-mode").value === "yield" ? "yield" : "price",
              vol:
                q("fi-vol-mode").value === "suggested"
                  ? (b?.priceVol ?? state.basketVol) * 100
                  : numberInput("fi-vol"),
              strikeMode:
                q("fi-strike-mode").value === "yield" ? "yield" : "price",
              strike: numberInput("fi-strike"),
              notional:
                numberInput("fi-notional") *
                (q("fi-size-mode").value === "coverage"
                  ? (b ? b.face : basket) / 100
                  : 1),
            };
          if (q("fi-strike-mode").value === "relative") {
            o.strike = 1;
            o.strike =
              prepareOption(state, o).F * (1 + numberInput("fi-strike") / 100);
          }
          prepareOption(state, o);
          return o;
        });
        const trial = structuredClone(state);
        additions.forEach((o) => insertOption(trial, o));
        analyze(trial);
        state.portfolioOptions = trial.portfolioOptions;
        state.assetOptions = trial.assetOptions;
        invalidate();
        drawActive();
        run();
      } catch (e) {
        status(e.message);
      }
    };
  }
  function insertOption(s, o) {
    if (o.level === "portfolio") s.portfolioOptions.push(o);
    else (s.assetOptions[o.assetId] ??= []).push(o);
  }
  function drawBenchmarkEditor() {
    q("fi-benchmark-editor").innerHTML =
      `<div class="pf-inputs">${select("fi-benchmark", "External benchmark", [...benchmarks.map((b) => [b.id, b.name]), ["custom", "Custom external bond"]], benchmarks[0].id)}</div><div id="fi-custom-benchmark"></div><p class="pc-note">Sizing uses signed par = −(target net DV01 − desired DV01) / benchmark DV01 per 100 × 100 × beta. A positive bond DV01 normally requires a short. These are cash bonds; lot counts are not futures contract counts.</p><button type="button" id="fi-add-benchmark">Calculate & apply this benchmark hedge</button>`;
    q("fi-benchmark").onchange = () => {
      q("fi-custom-benchmark").innerHTML =
        q("fi-benchmark").value === "custom"
          ? `<div class="pf-inputs">${input("fi-custom-coupon", "External coupon (%)", benchmarks[2].coupon * 100)}${input("fi-custom-yield", "External YTM (%)", benchmarks[2].yield * 100)}${input("fi-custom-maturity", "External maturity", benchmarks[2].maturity, "date")}${input("fi-custom-lot", "External par per trading lot", 1000)}</div>`
          : "";
    };
    q("fi-add-benchmark").onclick = () => {
      try {
        requireValidEdits();
        const b =
          q("fi-benchmark").value === "custom"
            ? {
                ...benchmarks[2],
                id: "external-custom",
                name: "Custom external bond",
                coupon: numberInput("fi-custom-coupon") / 100,
                yield: numberInput("fi-custom-yield") / 100,
                maturity: q("fi-custom-maturity").value,
                lot: numberInput("fi-custom-lot"),
                provenance: "User-specified external benchmark",
              }
            : benchmarks.find((b) => b.id === q("fi-benchmark").value);
        if (!(b.lot > 0) || !Number.isFinite(b.lot))
          throw Error("Finite positive trading lot required");
        const rec = recommendBenchmarks(state, [b]);
        const trial = structuredClone(state);
        trial.benchmarkHedges.push(
          ...rec.map((h) => ({ ...h, id: "hedge-" + ++serial })),
        );
        analyze(trial);
        state.benchmarkHedges = trial.benchmarkHedges;
        invalidate();
        drawActive();
        run();
      } catch (e) {
        status(e.message);
      }
    };
  }
  function drawActive() {
    const opts = optionList(state);
    q("fi-active").innerHTML = table(
      [
        "Scope / underlying",
        "Position",
        "Expiry / maturity",
        "Notional / signed par",
        "Actions",
      ],
      [
        ...opts.map((o) => [
          esc(
            o.level === "portfolio"
              ? "Portfolio basket"
              : state.bonds.find((b) => b.id === o.assetId)?.name,
          ),
          esc(o.direction + " " + o.type),
          o.expiry,
          usd(o.notional),
          `<button type="button" data-fi-edit="${esc(o.id)}">Edit terms</button> <button type="button" data-fi-delete="${esc(o.id)}">Remove</button>`,
        ]),
        ...state.benchmarkHedges.map((h) => [
          esc(
            h.targetIds
              .map((id) => state.bonds.find((b) => b.id === id)?.name)
              .join(", "),
          ),
          esc(h.bond.name),
          h.bond.maturity,
          `${usd(h.face)} · ${num(h.face / h.lot)} lots`,
          `<button type="button" data-fi-delete="${esc(h.id)}">Remove</button>`,
        ]),
      ],
    );
    root.querySelectorAll("[data-fi-delete]").forEach(
      (e) =>
        (e.onclick = () => {
          const id = e.dataset.fiDelete;
          state.portfolioOptions = state.portfolioOptions.filter(
            (o) => o.id !== id,
          );
          Object.keys(state.assetOptions).forEach(
            (k) =>
              (state.assetOptions[k] = state.assetOptions[k].filter(
                (o) => o.id !== id,
              )),
          );
          state.benchmarkHedges = state.benchmarkHedges.filter(
            (h) => h.id !== id,
          );
          invalidate();
          drawActive();
          run();
        }),
    );
    root
      .querySelectorAll("[data-fi-edit]")
      .forEach(
        (e) =>
          (e.onclick = () =>
            editOption(opts.find((o) => o.id === e.dataset.fiEdit))),
      );
  }
  function editOption(o) {
    const box = document.createElement("div");
    box.className = "fi-option-edit";
    box.innerHTML = `<h4>Edit ${esc(o.level === "portfolio" ? "basket" : o.assetId)} ${esc(o.type)}</h4><div class="pf-inputs">${select(
      "fi-edit-type",
      "Contract option type",
      [
        ["put", "Put"],
        ["call", "Call"],
      ],
      o.type,
    )}${select(
      "fi-edit-direction",
      "Contract direction",
      [
        ["long", "Long"],
        ["short", "Short"],
      ],
      o.direction,
    )}${select(
      "fi-edit-strike-mode",
      "Contract strike basis",
      [
        ["price", "Clean price / basket NAV"],
        ["yield", "Strike yield (%)"],
      ],
      o.strikeMode,
    )}${input("fi-edit-strike", "Contract strike", o.strike)}${input("fi-edit-expiry", "Contract expiry", o.expiry, "date")}${select(
      "fi-edit-vol-mode",
      "Contract volatility basis",
      [
        ["price", "Price vol (%)"],
        ["yield", "Yield vol (bp)"],
      ],
      o.volMode,
    )}${input("fi-edit-vol", "Contract volatility", o.vol)}${input("fi-edit-notional", "Contract notional", o.notional)}</div><button type="button" id="fi-save-option">Save contract</button> <button type="button" id="fi-cancel-option">Cancel</button>`;
    root.querySelector(".fi-option-edit")?.remove();
    q("fi-active").append(box);
    q("fi-cancel-option").onclick = () => box.remove();
    q("fi-save-option").onclick = () => {
      const updated = {
        ...o,
        type: q("fi-edit-type").value,
        direction: q("fi-edit-direction").value,
        strikeMode: q("fi-edit-strike-mode").value,
        strike: numberInput("fi-edit-strike"),
        expiry: q("fi-edit-expiry").value,
        volMode: q("fi-edit-vol-mode").value,
        vol: numberInput("fi-edit-vol"),
        notional: numberInput("fi-edit-notional"),
      };
      try {
        const trial = structuredClone(state),
          list =
            updated.level === "portfolio"
              ? trial.portfolioOptions
              : trial.assetOptions[updated.assetId];
        list[list.findIndex((x) => x.id === updated.id)] = updated;
        analyze(trial);
        state.portfolioOptions = trial.portfolioOptions;
        state.assetOptions = trial.assetOptions;
        invalidate();
        drawActive();
        run();
      } catch (e) {
        status(e.message);
      }
    };
  }
  function recommendationBase(kind) {
    const s = structuredClone(state),
      key =
        state.scope +
        ":" +
        (state.scope === "custom"
          ? [...state.selectedIds].sort().join(",")
          : "all");
    if (kind === "benchmark")
      s.benchmarkHedges = s.benchmarkHedges.filter(
        (h) => h.recommendationKey !== key,
      );
    else {
      s.portfolioOptions = s.portfolioOptions.filter(
        (o) => o.recommendationKey !== key,
      );
      Object.keys(s.assetOptions).forEach(
        (id) =>
          (s.assetOptions[id] = s.assetOptions[id].filter(
            (o) => o.recommendationKey !== key,
          )),
      );
    }
    return { s, key };
  }
  function recommend() {
    try {
      requireValidEdits();
      analyze(state);
      const bm = recommendationBase("benchmark"),
        op = recommendationBase("options");
      benchmarkRecommendation = {
        ...bm,
        rows: recommendBenchmarks(bm.s, benchmarks),
      };
      optionRecommendation = {
        ...op,
        ...recommendOptions(
          op.s,
          q("fi-style").value,
          Number(q("fi-distance").value),
        ),
      };
      const r = benchmarkRecommendation,
        o = optionRecommendation;
      q("fi-recommendations").innerHTML = `<h4>Benchmark proposal</h4>${table(
        [
          "Target",
          "Recommended bond",
          "Signed par",
          "Exact / rounded trading lots",
          "Residual DV01: exact / rounded",
        ],
        r.rows.map((h) => [
          esc(
            h.targetIds
              .map((id) => state.bonds.find((b) => b.id === id)?.name)
              .join(", "),
          ),
          esc(h.bond.name),
          usd(h.face),
          `${num(h.lotCount, 6)} / ${h.roundedLotCount} × ${usd(h.lot)}`,
          `${usd(h.residualDV01)} / ${usd(h.roundedResidual)}`,
        ]),
      )}<p class="pc-note">Applies fractional model par exactly. Rounded lots and their residual are shown separately. ${r.rows.map((h) => esc(h.bond.provenance)).join(" ")}</p><button type="button" id="fi-apply-benchmark">Apply recommended benchmark</button><h4>Option proposal</h4>${
        o.unavailable
          ? `<p>${esc(o.unavailable)}</p>`
          : table(
              [
                "Target",
                "Position",
                "Price strike",
                "Notional",
                "Premium / fee",
              ],
              o.prepared.map((p) => [
                esc(
                  p.level === "portfolio"
                    ? "Portfolio"
                    : state.bonds.find((b) => b.id === p.assetId)?.name,
                ),
                p.direction + " " + p.type,
                usd(p.K),
                usd(p.notional),
                `${usd(p.premium)} / ${usd(p.fee)}`,
              ]),
            ) +
            `<p>Net premium ${usd(o.premium)} (${num(o.premiumBps)}bp of starting NAV); fees ${usd(o.fees)}. Positive premium is paid; negative is received. A zero-premium collar still has fees and caps upside. ${esc(o.sizingMethod)}</p><button type="button" id="fi-apply-options">Apply recommended options</button>`
      }<p class="pc-note">A full protective put establishes a contractual underlying-price floor at its expiry, before costs. It is not a guaranteed portfolio return floor across early sale, default, FX changes or different expiries. Options are European, cash-settled model contracts.</p>`;
      q("fi-apply-benchmark").onclick = () => {
        const r = benchmarkRecommendation;
        state.benchmarkHedges = r.s.benchmarkHedges;
        state.benchmarkHedges.push(
          ...r.rows.map((h) => ({
            ...h,
            id: "recommend-" + ++serial,
            recommendationKey: r.key,
          })),
        );
        invalidate();
        drawActive();
        run();
      };
      if (!o.unavailable)
        q("fi-apply-options").onclick = () => {
          const o = optionRecommendation;
          state.portfolioOptions = o.s.portfolioOptions;
          state.assetOptions = o.s.assetOptions;
          o.options.forEach((x) =>
            insertOption(state, {
              ...x,
              id: "recommend-" + ++serial,
              recommendationKey: o.key,
            }),
          );
          invalidate();
          drawActive();
          run();
        };
    } catch (e) {
      status(e.message);
    }
  }
  function run() {
    invalidate();
    try {
      requireValidEdits();
      if (!state) throw Error("Load valid contracts first");
      const r = analyze(state);
      last = r;
      q("fi-export").disabled = false;
      const base = r.base,
        nav = base.initial,
        pct = (x) => num((100 * x) / nav, 3) + "%",
        riskRows = state.bonds.map((b) => {
          const p = price(b, state.start);
          return [
            esc(b.name),
            num(p.clean, 6),
            num(p.accrued, 6),
            usd((p.dirty * b.face) / 100),
            num(p.macaulay),
            num(p.duration),
            usd((p.dv01 * b.face) / 100),
            num(p.convexity),
            num(b.yield * 100) + "%",
          ];
        });
      const attributionRows = base.rows.map((x) => [
        esc(x.name),
        `${usd(x.capital)} (${num((100 * x.capital) / x.initial)}%)`,
        usd(x.accrued),
        usd(x.coupons),
        usd(x.reinvestment + x.principalInterest),
        `${usd(x.income)} (${num((100 * x.income) / x.initial)}%)`,
        `${usd(x.total)} (${num(x.returnPct)}%)`,
        usd(x.assetOptionPnl),
        `${usd(x.total + x.assetOptionPnl)} (${num((100 * (x.total + x.assetOptionPnl)) / x.initial)}%)`,
      ]);
      attributionRows.push([
        "Portfolio",
        `${usd(base.capital)} (${pct(base.capital)})`,
        usd(base.accrued),
        usd(base.coupons),
        usd(base.reinvestment),
        `${usd(base.income)} (${pct(base.income)})`,
        `${usd(base.unhedged)} (${num(base.unhedgedPct)}%)`,
        usd(base.rows.reduce((s, x) => s + x.assetOptionPnl, 0)),
        "See combined net below",
      ]);
      q("fi-results").innerHTML =
        `<div id="fi-dated-results" aria-live="polite"></div><h3>Yield scenarios · total return & attribution</h3><p id="fi-period">${state.start} → ${state.end} · ${state.horizon} months · fixed nominal cashflow model · base scenario: ${state.useRollDown ? "frozen entry reference curve with roll-down where available" : "unchanged YTM"}.</p><p class="pc-note">All return percentages below use initial dirty bond cost ${usd(nav)}. Capital includes redemption principal if a bond matures. Income includes accrued change, coupons and reinvestment. Clean-basis returns are separately exported. Cash coupons detach from the bond price once. Funding and fees are included in hedge P&amp;L.</p>${table(["Holding", "Price / capital return", "Accrued change", "Coupons received", "Reinvestment income", "Combined income return", "Total return", "Asset option P&L", "With asset options"], attributionRows)}<p id="fi-net">Unhedged total ${usd(base.unhedged)} (${num(base.unhedgedPct)}%) + options ${usd(base.optionPnl)} + benchmark ${usd(base.benchmarkPnl)} = net hedged ${usd(base.net)} (${num(base.netPct)}%).</p><p class="pc-note">Asset rows include only their attached options. Basket options and external hedges enter the combined portfolio result. Remaining coupon cash is excluded from option underlying NAV.</p><details><summary>Capital return decomposition: ageing, roll-down and shock</summary>${table(
          [
            "Holding",
            "Ageing / pull-to-par",
            "Curve roll-down",
            "Yield-shock repricing",
          ],
          base.rows.map((x) => [
            esc(x.name),
            usd(x.pullToPar),
            usd(x.curveRoll),
            usd(x.shockPrice),
          ]),
        )}</details><h3>Entry risk diagnostics</h3>${table(["Holding", "Clean / 100", "Accrued / 100", "Dirty value", "Macaulay duration", "Modified duration", "DV01 $/bp", "Convexity years²", "YTM"], riskRows)}<p id="fi-risk">Unhedged DV01 ${usd(r.initialRisk.dv01)} → active net DV01 ${usd(r.risk.dv01)} per bp. Net duration ${num(r.risk.duration)} years; net convexity ${num(r.risk.convexity)} years². Sensitivities use original bond capital as denominator.</p>${table(
          ["Key tenor", "Unhedged DV01", "Active net DV01"],
          [2, 5, 10, 30].map((t, i) => [
            t + "Y",
            usd(r.bareKeyRisk[i]),
            usd(r.keyRisk[i]),
          ]),
        )}<h3>Option valuations & terms</h3><p class="pc-note">Black-76 discounts the option on a coupon-adjusted forward. Asset strikes refer to clean price per 100 par; basket strikes refer to total dirty bond NAV, excluding detached coupon cash. Yield strikes are converted at expiry and then fixed. Yield-volatility input is mapped locally to lognormal forward-price volatility through forward duration; it is not a normal-yield option model.</p>${table(
          [
            "Underlying / position",
            "Expiry",
            "Forward / strike",
            "Price vol",
            "Model units¹",
            "Signed premium",
            "Intrinsic / time value¹",
            "Delta / Gamma²",
            "DV01 $/bp",
            "Curvature $ per yield²",
            "Vega $/1 price-vol point",
            "Vega $/1bp yield vol",
            "Theta $/day",
          ],
          r.prepared.map((o) => [
            esc(
              (o.level === "portfolio"
                ? "Portfolio"
                : state.bonds.find((b) => b.id === o.assetId)?.name) +
                " · " +
                o.direction +
                " " +
                o.type,
            ),
            o.expiry,
            `${usd(o.F)} / ${usd(o.K)}`,
            num(o.sigma * 100) + "%",
            num(o.units, 6),
            usd(o.premium),
            `${usd(o.sign * o.units * o.greeks.intrinsic)} / ${usd(o.sign * o.units * o.greeks.timeValue)}`,
            `${num(o.greeks.delta, 5)} / ${num(o.greeks.gamma, 6)}`,
            usd(o.greeks.dv01),
            usd(o.greeks.dollarConvexity),
            usd(o.greeks.vega),
            o.volMode === "yield" ? usd(o.greeks.yieldVega) : "—",
            usd(o.greeks.theta),
          ]),
        )}<p class="pc-note">¹ Asset model units each reference 100 par; basket units each reference one complete entry basket. These are not exchange contract counts. Discounted forward intrinsic, not immediate-exercise value. ² Signed position Greeks versus forward price. DV01 and yield curvature reprice the full option and underlying, holding volatility and funding fixed; curvature includes both gamma and bond convexity. At zero volatility exactly at the forward, Gamma is undefined and shown as unavailable; yield curvature remains a finite-bump diagnostic. Vega is per +1 percentage point of price volatility; theta is per day with forward held fixed. Options settle once at expiry, with cash carried to the horizon; options still alive are marked to model. Negative premium is a credit.</p><h3>Unhedged vs active hedges · parallel yield shocks</h3><p class="pc-note">Instantaneous shift after entry, held through the horizon. Repricing includes ageing and all contractual cashflows. +50, +100 and +200bp rows are loss diagnostics. End risk is measured after any expiry settlement; it can differ from the entry hedge ratio. Benchmark short proceeds accrue at the funding rate, while the short owes coupons. Borrow fees, repo specials and actual margin are not supplied.</p><div id="fi-scenarios-chart" class="pf-chart"></div>${table(
          [
            "Yield shift",
            "Price return $ / %",
            "Coupon + accrued + reinvestment $ / %",
            "Unhedged total $ / %",
            "Hedge P&L $",
            "Net total $ / %",
            "Duration: bare → net",
            "DV01: bare → net",
          ],
          r.scenarios.map((x) => [
            num(x.shockBps) + "bp",
            `${usd(x.capital)} / ${pct(x.capital)}`,
            `${usd(x.income)} / ${pct(x.income)}`,
            `${usd(x.unhedged)} / ${num(x.unhedgedPct)}%`,
            usd(x.hedgePnl),
            `${usd(x.net)} / ${num(x.netPct)}%`,
            `${num(x.unhedgedRisk.duration)} → ${num(x.risk.duration)}`,
            `${usd(x.unhedgedRisk.dv01)} → ${usd(x.risk.dv01)}`,
          ]),
        )}<p id="fi-breakeven">Net total-return break-even yield shifts within −200 to +200bp: ${r.breakevens.length ? r.breakevens.map((x) => num(x) + "bp").join(", ") : "none found in this range"}. These solve net total P&amp;L = 0, including coupons and modeled costs.</p><h3>Non-parallel curve scenarios</h3>${table(
          [
            "Cashflow-tenor shock",
            "Price return",
            "Income return",
            "Hedge P&L",
            "Unhedged total",
            "Net total",
          ],
          r.twists.map((x) => [
            esc(x.name),
            usd(x.result.capital),
            usd(x.result.income),
            usd(x.result.hedgePnl),
            `${usd(x.result.unhedged)} (${num(x.result.unhedgedPct)}%)`,
            `${usd(x.result.net)} (${num(x.result.netPct)}%)`,
          ]),
        )}<details><summary>Pricing conventions, formulas & limitations</summary><p>Dirty price = sum of discounted contractual coupons and principal. Clean price = dirty − accrued. Compound convention uses (1 + y/f)^(−periods); Treasury convention uses a simple first fractional period followed by compound periods. Macaulay duration is PV-weighted payment time; modified duration = −(dP/dy)/P; convexity = (d²P/dy²)/P; DV01 = −dP/dy × 0.0001. Regular schedules follow maturity day/end-of-month and the selected day count; no odd coupons or holiday/payment delays.</p><p>Total return = (clean price change + redeemed principal + accrued change + coupons + reinvestment income) / initial dirty price. The base includes ageing/pull-to-par. When enabled, roll-down follows the entry Treasury par-yield curve at remaining maturity, with fixed entry basis for USD representatives and benchmarks. Foreign representatives without a local curve hold YTM constant. Endpoint curve values are held flat outside supplied tenors. This is a frozen-curve scenario, not a future yield forecast. Non-parallel scenarios perturb each cashflow’s discount yield at its remaining tenor around the bond’s flat-YTM curve; these are explicit risk scenarios, not a bootstrapped observed zero curve. Reinvestment uses the scenario prevailing nominal yield; financing/discounting uses the stated continuous rate.</p><p>Black-76 = exp(−rT) × [F N(d1) − K N(d2)] for calls, with put parity; d1 = [ln(F/K) + σ²T/2]/(σ√T), d2 = d1 − σ√T. Coupon PV is removed before forming the forward; accrued at expiry is removed for clean-price options. Fractional model notionals do not imply listed contracts. No broker orders are sent.</p><p>Defaults use data on or before entry. Suggested volatilities are historical estimates, not observed implied-volatility quotes. Credit/sovereign index representatives do not have verified issuer cashflows. Default/recovery, embedded calls, stochastic spreads/FX, taxes, option margin and securities-borrow availability are outside this scenario model. Naked shorts can require substantial collateral; premium receipts are not a funding guarantee. The dated contract graphs above replay these active overlays from benchmark yield paths. Historical index averages and the original graphs below retain their separately labeled proxy engine.</p><p><a href="https://www.treasurydirect.gov/marketable-securities/understanding-pricing/" target="_blank" rel="noopener">Treasury pricing conventions</a> · <a href="https://strata.opengamma.io/apidocs/com/opengamma/strata/pricer/impl/option/BlackFormulaRepository.html" target="_blank" rel="noopener">Black formula reference</a></p></details>`;
      chart = echarts.init(q("fi-scenarios-chart"));
      chart.setOption({
        tooltip: { trigger: "axis" },
        legend: { data: ["Unhedged total return", "Hedged total return"] },
        grid: { left: 65, right: 25, bottom: 55, top: 45 },
        xAxis: {
          type: "category",
          name: "Yield shift (bp)",
          nameLocation: "middle",
          nameGap: 30,
          data: r.scenarios.map((x) => x.shockBps),
        },
        yAxis: { type: "value", name: "Total return (%)" },
        series: [
          {
            name: "Unhedged total return",
            type: "line",
            data: r.scenarios.map((x) => x.unhedgedPct),
          },
          {
            name: "Hedged total return",
            type: "line",
            data: r.scenarios.map((x) => x.netPct),
          },
        ],
      });
      status(
        "Contract analysis updated. Scenario results include price and income; export contains the exact terms and calculations.",
      );
      const version = pathVersion,
        snapshot = structuredClone(state);
      q("fi-export").disabled = true;
      q("fi-dated-results").textContent = "Calculating dated contract returns…";
      setTimeout(() => {
        if (disposed || version !== pathVersion) return;
        try {
          const dated = datedAnalysis(snapshot);
          if (version !== pathVersion) return;
          last.dated = dated;
          datedCharts = datedPanel(q("fi-dated-results"), dated, snapshot);
          status(
            "Contract scenarios and dated returns updated. Historical yield replay and VAR projections are labeled separately.",
          );
        } catch (e) {
          if (version === pathVersion) {
            last.dated = { unavailable: e.message };
            q("fi-dated-results").textContent =
              "Dated contract returns unavailable: " + e.message;
          }
        } finally {
          if (version === pathVersion && last) q("fi-export").disabled = false;
        }
      }, 0);
      return true;
    } catch (e) {
      status(e.message);
      return false;
    }
  }
  q("fi-import").onclick = () => {
    if (contextReady) load({ reset: true });
  };
  const resize = () => {
    chart?.resize();
    datedCharts.forEach((c) => c.resize());
  };
  window.addEventListener("resize", resize);
  return {
    load,
    pending,
    dispose() {
      disposed = true;
      generation++;
      chart?.dispose();
      datedCharts.forEach((c) => c.dispose());
      window.removeEventListener("resize", resize);
    },
  };
}
