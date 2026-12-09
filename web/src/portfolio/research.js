import {hedgeTerms} from './hedgeTerms.js';
import {runPortfolio,validatePortfolio,simulateReturns,sd,billAt,overlay,metrics,quantile,names} from './engine.js';
import {holdingPath} from './accounting.js';
import {calibrationRows,itemReturns,portfolioReturns,hedgeContributions,shiftMonth} from './timeline.js';

/** Latest backtest is independent of the requested window and of VAR availability. */
export function runResearch(aligned,quantities,cfg,bills,plan,calibration=null){
 const base=validatePortfolio(quantities,cfg,aligned.Y[0].length);
 const reference=aligned.Y.length-cfg.horizon>=24?runPortfolio(aligned,quantities,cfg,bills,calibration,{forecast:false}):{...base,settings:cfg,backtest:null,referenceWarning:`A ${cfg.horizon}-month latest backtest needs ${24+cfg.horizon} common returns; ${aligned.Y.length} available. Shorten the horizon to at most ${aligned.Y.length-24} months for a historical comparison.`};
 if(plan.mode==='backtest')return {...reference,analysis:{plan,hedgeTerms:reference.hedgeTerms,movement:{...reference.movement.historical,projected:false,observedMonths:cfg.horizon},summary:reference.checks,model:null}};
 const start=plan.effectiveStart.slice(0,7),training=calibration?.Y||calibrationRows(aligned,plan),weights=reference.weights;
 const vol=sd(training.map(row=>row.reduce((sum,x,k)=>sum+x*weights[k],0)))*Math.sqrt(12);
 const rate=billAt(calibration?.bills||bills,shiftMonth(start<aligned.dates.at(-1)?start:aligned.dates.at(-1),1));
 if(!Number.isFinite(rate))throw Error('Entry bill rate unavailable');
 const observed=aligned.Y.filter((_,i)=>aligned.dates[i]>start&&aligned.dates[i]<=plan.end.slice(0,7));
 let paths=[observed],model=null;
 if(plan.forecastMonths){
  try{
   const simulated=simulateReturns(aligned.Y,plan.leadMonths+plan.forecastMonths);
   paths=simulated.rows.map(rows=>[...observed,...rows.slice(plan.leadMonths)]);
   model={method:'Joint VAR(1) on monthly return proxies; whole-row residual bootstrap',spectralRadius:simulated.spectralRadius,observations:simulated.observations,seed:simulated.seed,forecastOrigin:plan.dataThrough,scenarios:simulated.rows.length};
  }catch(error){return {...reference,analysis:{plan,movement:null,summary:[],model:null,warning:error.message}};}
 }
 const holdings=paths.map(rows=>holdingPath(rows,quantities.map(q=>q*100),cfg,aligned.instruments||[]));
 const replays=holdings.map(h=>overlay(h.path,{...cfg,investment:reference.investment},vol,rate));
 const items=paths.map(itemReturns),returns=replays.map(r=>portfolioReturns(r,cfg.capital)),hedges=replays.map(r=>hedgeContributions(r,cfg.capital));
 const projected=plan.forecastMonths>0;
 const pack=(series,count)=>Array.from({length:count},(_,k)=>projected?Array.from({length:cfg.horizon+1},(_,t)=>[.1,.5,.9].map(q=>quantile(series.map(s=>s[k][t]),q))):series[0][k]);
 const movement={dates:plan.dates,projected,observedMonths:plan.observedMonths,items:pack(items,quantities.length),portfolio:pack(returns,4),hedge:pack(hedges,4)};
 const summary=names.map((name,k)=>{
  const terminal=replays.map(r=>r.curves[k].at(-1)),cut=quantile(terminal,.05),tail=terminal.filter(x=>x<=cut);
  const checks={name,premiumMet:replays.every(r=>r.premiums[k]<=cfg.capital*cfg.premiumBudget/100),marginMet:k!==2||replays.every(r=>r.margin<=cfg.capital*cfg.marginBudget/100),funded:replays.every(r=>r.ledger.every(row=>row.freeCash[k]>=0)),reserveMet:replays.every(r=>r.ledger.every(row=>row.freeCash[k]>=cfg.capital*cfg.reserve/100)),categoryMet:holdings.every(h=>!h.categoryBreaches.length),maxWeightMet:holdings.every(h=>h.maxWeight<=cfg.maxWeight+1e-8)};
  return projected?{...checks,returnBand:[.1,.5,.9].map(q=>quantile(returns.map(r=>r[k].at(-1)),q)),median:quantile(terminal,.5),lossProbability:terminal.filter(v=>v<cfg.capital*(1-cfg.lossLimit/100)).length/terminal.length,expectedShortfall:cfg.capital-tail.reduce((s,x)=>s+x,0)/tail.length}:{...checks,...metrics(replays[0].curves[k],cfg.capital,cfg.lossLimit,replays[0].withdrawals)};
 });
 return {...reference,analysis:{plan,hedgeTerms:hedgeTerms(replays[0],cfg,plan.dates,vol,rate,{knownMonths:plan.observedMonths,calibrationEnd:calibration?.dates.at(-1)||aligned.dates[training.length-1],requestedStart:plan.requestedStart}),movement,summary,model,vol,rate,trainingEnd:calibration?.dates.at(-1)||aligned.dates[training.length-1],
  // Only observed ledger marks are exported as observations; no median ledger is invented.
  observedLedger:plan.observedMonths?replays[0].ledger.slice(0,plan.observedMonths+1):[],historicalReplay:projected?null:replays[0]}};
}
