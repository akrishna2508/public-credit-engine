import test from 'node:test';
import assert from 'node:assert/strict';
import {runPortfolio,defaults,simulateReturns,quantile,overlay} from '../src/portfolio/engine.js';
import {runResearch} from '../src/portfolio/research.js';
import {planWindow,shiftMonth,monthEnd,calibrationRows} from '../src/portfolio/timeline.js';
const near=(a,b)=>assert.ok(Math.abs(a-b)<1e-7,`${a} != ${b}`);
function sample(N=80,K=2){let seed=777;const rand=()=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed/4294967296};const dates=Array.from({length:N},(_,i)=>shiftMonth('2020-01',i)),Y=dates.map(()=>Array.from({length:K},()=>.003+.03*(rand()-.5)));return {Y,dates};}
const bills=a=>a.dates.map(d=>({date:monthEnd(d),v:0}));
const cfg=(a,h=9)=>({...defaults(a.Y,h),feeBps:0,tradingFeeBps:0,maxWeight:100,capital:100000,categoryLimits:{},cashflows:[]});
const run=(a,mode,date,h=9,settings=cfg(a,h))=>runResearch(a,Array(a.Y[0].length).fill(800/a.Y[0].length),settings,bills(a),planWindow(a,mode,date,h));
test('five holdings with 38 returns forecast on all observations, not the 29-month hedge sample',()=>{const a=sample(38,5),c=cfg(a);const r=runPortfolio(a,[160,160,160,160,160],c,bills(a));assert.equal(r.projectionError,null);assert.equal(r.projection.length,4);assert.equal(r.model.observations,38);assert.equal(r.model.scenarios,300);assert.equal(run(a,'forecast').analysis.movement.items.length,5);});
test('no-start backtest ignores an invalid date and never needs an estimable VAR',()=>{const a=sample(38,2);a.Y=a.Y.map(r=>[r[0],r[0]]);const p=planWindow(a,'backtest','not a date',9),r=run(a,'backtest','not a date');assert.equal(p.requestedStart,null);assert.equal(r.analysis.movement.projected,false);assert.equal(r.analysis.model,null);assert.match(r.model.method,/Historical replay/);const f=run(a,'forecast');assert.match(f.analysis.warning,/singular/);assert.equal(f.backtest.curves[0].length,10);assert.equal(f.analysis.movement,null);});
test('calendar plans distinguish historical, mixed, future and delayed future entry',()=>{const a=sample(),last=a.dates.at(-1);const p=n=>planWindow(a,'dated',monthEnd(shiftMonth(last,n)),6);assert.equal(p(-6).kind,'historical');assert.equal(p(-3).observedMonths,3);assert.equal(p(-3).forecastMonths,3);assert.equal(p(0).kind,'forecast');assert.equal(p(2).leadMonths,2);assert.equal(p(2).dates.length,7);assert.throws(()=>p(19),/24 months/);assert.throws(()=>planWindow(a,'dated','2020-02-01',6),/24 prior/);assert.throws(()=>planWindow(a,'forecast',null,1.5),/Horizon/);});
test('dated historical result compounds the selected observations and ignores all subsequent returns',()=>{const a=sample(),start=monthEnd(a.dates[50]),c=cfg(a,6),r=run(a,'dated',start,6,c);assert.equal(r.analysis.plan.kind,'historical');assert.equal(r.analysis.model,null);let nav=0;for(let k=0;k<2;k++)nav+=40000*a.Y.slice(51,57).reduce((v,row)=>v*(1+row[k]),1);near(r.analysis.summary[0].returnPct,100*((nav+20000)/100000-1));const changed=structuredClone(a);for(let t=57;t<changed.Y.length;t++)changed.Y[t]=[.1,-.1];const next=run(changed,'dated',start,6,c);assert.deepEqual(next.analysis,r.analysis);assert.notDeepEqual(next.backtest,r.backtest);});
test('mixed path carries historical NAV, cash needs and unexpired hedges into the forecast',()=>{const a=sample(),H=6,start=monthEnd(a.dates.at(-4)),c={...cfg(a,H),cashflows:[{month:2,amount:123}],withdrawal:321},r=run(a,'dated',start,H,c),m=r.analysis.movement;assert.equal(m.observedMonths,3);let values=[40000,40000];const nav=[80000];a.Y.slice(-3).forEach(row=>{values=values.map((v,k)=>v*(1+row[k]));nav.push(values[0]+values[1]);});const training=calibrationRows(a,r.analysis.plan);assert.equal(training.length,a.Y.length-3);const extended=overlay([...nav,nav[3],nav[3],nav[3]],{...c,investment:80000},r.analysis.vol,0);assert.deepEqual(r.analysis.observedLedger,extended.ledger.slice(0,4));for(let t=0;t<=3;t++)for(let k=0;k<4;k++){const band=m.portfolio[k][t];near(band[0],band[2]);near(band[1],100*((extended.curves[k][t]+(t>=2?123:0))/c.capital-1));}for(const band of m.portfolio[2])band.forEach(v=>near(v,0));assert.equal(m.dates.at(-1),monthEnd(shiftMonth(a.dates.at(-1),3)));});
test('future entry evolves VAR through the waiting period, resets capital only at entry, and freezes known cash rate',()=>{const a=sample(),H=6,lead=2,start=monthEnd(shiftMonth(a.dates.at(-1),lead)),p=planWindow(a,'dated',start,H),c=cfg(a,H),b=[...bills(a),{date:monthEnd(shiftMonth(a.dates.at(-1),1)),v:99}],r=runResearch(a,[400,400],c,b,p);const sims=simulateReturns(a.Y,lead+H).rows,terminals=sims.map(rows=>40000*rows.slice(lead).reduce((v,row)=>v*(1+row[0]),1)+40000*rows.slice(lead).reduce((v,row)=>v*(1+row[1]),1)+20000);near(r.analysis.summary[0].median,quantile(terminals,.5));near(r.analysis.rate,0);r.analysis.movement.portfolio[0][0].forEach(v=>near(v,0));assert.deepEqual(r.analysis.observedLedger,[]);});
test('24-month VAR can run when an equally long historical reference is unavailable',()=>{const a=sample(38,5),r=run(a,'forecast',null,24);assert.equal(r.backtest,null);assert.match(r.referenceWarning,/48 common returns/);assert.equal(r.analysis.movement.dates.length,25);assert.equal(r.analysis.summary.length,4);});
test('monthly date snapping and zero hedge reconcile every historical strategy return',()=>{const a=sample(),c={...cfg(a,6),coverage:0,feeBps:5},date=shiftMonth(a.dates.at(-1),-3)+'-15',r=run(a,'dated',date,6,c);assert.equal(r.analysis.plan.effectiveStart,monthEnd(shiftMonth(date.slice(0,7),-1)));for(let k=1;k<4;k++)assert.deepEqual(r.analysis.movement.portfolio[k],r.analysis.movement.portfolio[0]);r.analysis.movement.hedge.flat(2).forEach(v=>near(v,0));});

test('historical average uses all complete same-horizon windows, compounds each, and retains hedge fees',()=>{
 const a=sample(38),H=6,c={...cfg(a,H),feeBps:5},r=run(a,'dated',monthEnd(a.dates.at(-4)),H,c),avg=r.historicalAverage;
 assert.equal(avg.count,9);assert.equal(avg.horizon,H);assert.equal(avg.windows[0].start,monthEnd(a.dates[23]));assert.equal(avg.windows.at(-1).end,monthEnd(a.dates.at(-1)));
 const expected=[];
 for(let start=24;start+H<=a.Y.length;start++){
  let endValue=20000;
  for(let k=0;k<2;k++)endValue+=40000*a.Y.slice(start,start+H).reduce((v,row)=>v*(1+row[k]),1);
  expected.push(100*(endValue/100000-1));
 }
 expected.forEach((v,i)=>near(avg.windows[i].returns[0],v));near(avg.strategies[0].averageReturnPct,expected.reduce((s,x)=>s+x,0)/expected.length);
 near(avg.strategies[2].averageReturnPct,-.04);assert.equal(r.rolling.length,2);
 const nine=run(a,'dated',monthEnd(a.dates.at(-4)),9);assert.equal(nine.historicalAverage.count,6);assert.equal(nine.historicalAverage.horizon,9);
});
test('historical averages add back withdrawals and retain unfunded diagnostic windows',()=>{
 const a=sample(38),H=6,c=cfg(a,H),base=run(a,'forecast',null,H,c),withFlows=run(a,'forecast',null,H,{...c,cashflows:[{month:2,amount:30000}],withdrawal:100});
 near(base.historicalAverage.strategies[0].averageReturnPct,withFlows.historicalAverage.strategies[0].averageReturnPct);
 assert.equal(withFlows.historicalAverage.strategies[0].unfundedWindows,9);assert.equal(withFlows.historicalAverage.count,9);
});
test('averages disclose missing rate windows and do not substitute current data for vintage windows',()=>{
 const a=sample(38),H=6,c=cfg(a,H),b=bills(a).slice(26),r=runPortfolio(a,[400,400],c,b,null,{forecast:false});
 assert.equal(r.historicalAverage.skippedWindows,3);assert.equal(r.historicalAverage.count,6);
 const long=sample(80),split=long.Y.length-H,calibration={Y:long.Y.slice(0,split),dates:long.dates.slice(0,split),asOf:monthEnd(long.dates[split-1]),bills:bills(long).slice(0,split)};
 const vintage=runPortfolio(long,[400,400],cfg(long,H),bills(long),calibration,{forecast:false});
 assert.equal(vintage.historicalAverage.count,0);assert.deepEqual(vintage.historicalAverage.strategies,[]);assert.match(vintage.historicalAverage.unavailable,/vintage/);
});
