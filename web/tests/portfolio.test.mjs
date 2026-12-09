import test from 'node:test';
import assert from 'node:assert/strict';
import {option,overlay,align,runPortfolio,defaults,billAt} from '../src/portfolio/engine.js';
const near=(a,b,t=1e-5)=>assert.ok(Math.abs(a-b)<t,`${a} != ${b}`);
const cfg={capital:120,investment:100,coverage:100,putDistance:5,callDistance:10,feeBps:0,withdrawal:0};
test('expiry and parity',()=>{near(option(80,95,.2,0,.03),15);near(option(120,110,.2,0,.03,false),10);near(option(100,95,.2,1,.03,false)-option(100,95,.2,1,.03),100-95*Math.exp(-.03));});
test('same opening equity and exact terminal put/collar/forward values',()=>{for(const end of [60,100,140]){const r=overlay([100,end],cfg,.2,0);r.curves.forEach(c=>near(c[0],120));near(r.curves[1][1],end+20-r.premiums[1]+Math.max(95-end,0));near(r.curves[2][1],120);near(r.curves[3][1],Math.min(110,Math.max(95,end))+20-r.premiums[3]);}});
test('zero hedge is baseline; fees once per leg',()=>{let r=overlay([100,90],{...cfg,coverage:0},.2,.03);r.curves.forEach(c=>near(c[1],r.curves[0][1]));r=overlay([100,90],{...cfg,feeBps:5},.2,0);near(r.costs[1],.05);near(r.costs[3],.1);});
test('cash funding, withdrawal and quantity scale',()=>{const r=overlay([100,120],{...cfg,withdrawal:10},.2,0),b=overlay([100,120],cfg,.2,0);near(r.curves[0][1],b.curves[0][1]-10);const scaled=overlay([1000,1200],{...cfg,capital:1200,investment:1000},.2,0);near(scaled.curves[1][1],10*b.curves[1][1]);});
test('historical rate excludes same-month lookahead',()=>near(billAt([{date:'2020-01-31',v:2},{date:'2020-02-28',v:99}],'2020-02'),.02));
const dates=Array.from({length:100},(_,i)=>`${2000+Math.floor(i/12)}-${String(i%12+1).padStart(2,'0')}-28`);
const selected=[{kind:'yield',duration:8.5,rows:dates.map((date,i)=>({date,v:3+Math.sin(i*.7)*.1}))}];
test('monthly alignment rejects gaps',()=>{const bad=structuredClone(selected);bad[0].rows.splice(40,1);assert.throws(()=>align(bad),/missing months/)});
test('joint simulations reproducible and historical marks do not use later calibration',()=>{const a=align(selected),d={...defaults(a.Y),maxWeight:100,withdrawal:0},bills=dates.map(date=>({date,v:2}));const one=runPortfolio(a,[500],d,bills),two=runPortfolio(a,[500],d,bills);assert.deepEqual(one.projection,two.projection);assert.equal(one.backtest.curves[0].length,d.horizon+1);assert.throws(()=>runPortfolio(a,[-1],d,bills),/Quantities/);assert.throws(()=>runPortfolio(a,[500],{...d,horizon:1000},bills),/Horizon/)});
test('future observations cannot change entry volatility or historical premium',()=>{const a=align(selected),d={...defaults(a.Y),maxWeight:100,withdrawal:0},bills=dates.map(date=>({date,v:2}));const b=structuredClone(a);b.Y.at(-1)[0]+=.0001;const first=runPortfolio(a,[500],d,bills),second=runPortfolio(b,[500],d,bills);near(first.model.vol,second.model.vol);assert.deepEqual(first.backtest.premiums,second.backtest.premiums);});
test('payoff floor and ceiling hold over a dense price grid',()=>{const r0=overlay([100,100],cfg,.2,0);for(let price=1;price<=300;price++){const r=overlay([100,price],cfg,.2,0);assert.ok(r.curves[1][1]>=115-r0.premiums[1]-1e-7);assert.ok(r.curves[3][1]>=115-r0.premiums[3]-1e-7);assert.ok(r.curves[3][1]<=130-r0.premiums[3]+1e-7);}});


import {proxyIndex} from '../api/_portfolioSeries.js';
test('FX coverage trims the anchor instead of creating a phantom historical gap',()=>{
 const rows=[{date:'2005-01-01',v:3},{date:'2011-11-01',v:2},{date:'2011-12-01',v:2}],fx={invert:false,rows:new Map([['2011-11',1],['2011-12',1.1]])};
 const index=proxyIndex(rows,{kind:'yield',duration:8.5},null,fx);assert.equal(index[0].date,'2011-11-01');near(index[0].v,100);near(index[1].v,100*(1+2/1200)*1.1);
});
test('return index rejects interior gaps and combines Treasury and OAS carry',()=>{
 const rows=[{date:'2020-01-01',v:2},{date:'2020-02-01',v:2}];
 const rates=new Map([['2020-01',3],['2020-02',3]]);
 near(proxyIndex(rows,{kind:'spread',duration:4.5},rates)[1].v,100*(1+5/1200));
 assert.throws(()=>proxyIndex([{date:'2020-01-01',v:2},{date:'2020-03-01',v:2}],{kind:'yield',duration:8.5}),/interior missing/);
});

import {holdingPath,withdrawalsFor,exposureWeights} from '../src/portfolio/accounting.js';
import {metrics} from '../src/portfolio/engine.js';
test('cash needs aggregate duplicates and reject out-of-horizon requests',()=>{
 assert.deepEqual(withdrawalsFor({withdrawal:5,cashflows:[{month:1,amount:2},{month:1,amount:3}]},2),[0,5,5]);
 assert.throws(()=>withdrawalsFor({withdrawal:0,cashflows:[{month:3,amount:1}]},2),/within the horizon/);
});
test('futures variation settles once into cash and collateral is not an equity expense',()=>{
 const a=overlay([100,110,90],{...cfg,modelMarginPct:10},0,0);
 near(a.ledger[1].variation[2],-10);near(a.ledger[1].cash[2],10);near(a.ledger[1].freeCash[2],-1);
 near(a.ledger[1].collateral,11);near(a.curves[2][1],120);near(a.ledger[2].cash[2],30);near(a.curves[2][2],120);near(a.ledger[2].collateral,0);
});
test('scheduled withdrawals reconcile cash and time-weighted performance',()=>{
 const a=overlay([100,100,100],{...cfg,cashflows:[{month:1,amount:5}],withdrawal:3},0,0);
 near(a.ledger[1].cash[0],15);near(a.curves[0][2],112);near(a.totalWithdrawals,8);
 const m=metrics(a.curves[0],120,10,a.withdrawals);near(m.pnl,0);near(m.performanceReturnPct,0);near(m.performanceDrawdownPct,0);
});
test('entry fees remain in time-weighted performance',()=>{
 const a=overlay([100,100],{...cfg,feeBps:10},0,0),m=metrics(a.curves[1],120,10,a.withdrawals);
 near(m.pnl,-.1);near(m.performanceReturnPct,100*(-.1/120));
});
test('shorter hedges roll at observable NAV and charge every opening',()=>{
 const a=overlay([100,100,100,100],{...cfg,hedgeMonths:1,feeBps:10},0,0);
 assert.equal(a.rollEvents.length,3);near(a.costs[1],.3);near(a.costs[3],.6);near(a.curves[2].at(-1),119.7);
});
test('rebalancing is self-financing, costs turnover and cannot look ahead',()=>{
 const returns=[[.1,-.1],[0,0]],a=holdingPath(returns,[50,50],{rebalanceMonths:1,tradingFeeBps:10});
 near(a.states[1].values[0],a.states[1].values[1]);near(a.states[1].cost,.001*a.states[1].turnover);near(a.path[1]+a.states[1].cost,100);
 const b=holdingPath([[.1,-.1],[.4,-.2]],[50,50],{rebalanceMonths:1,tradingFeeBps:10});assert.deepEqual(a.states[1],b.states[1]);
 near(a.states[2].cost,0);near(a.maxWeight,55);
});
test('group exposure includes shared currencies and catches pre-rebalance breaches',()=>{
 const instruments=[{sourceKind:'spread',originalCurrency:'USD',rating:'BBB',region:'namerica'},{sourceKind:'yield',originalCurrency:'USD',region:'namerica'}];
 assert.equal(exposureWeights([50,50],instruments)['currency:USD'],100);
 const a=holdingPath([[.2,0],[0,0]],[50,50],{rebalanceMonths:1,categoryLimits:{'rating:BBB':52}},instruments);
 assert.deepEqual(a.categoryBreaches,['rating:BBB']);
});
test('settlement cash earns interest once between monthly futures marks',()=>{
 const r=.12,g=Math.exp(r/12),f0=100*Math.exp(r*2/12),f1=110*g;
 const cash1=20*g+f0-f1,expected=90+cash1*g+f1-90;
 const result=overlay([100,110,90],cfg,.2,r);near(result.curves[2][2],expected);
});
test('zero-return cash needs cause funding flags without becoming investment losses',()=>{
 const a=overlay([100,100],{...cfg,cashflows:[{month:1,amount:30}]},0,0);
 near(a.ledger[1].freeCash[0],-10);near(metrics(a.curves[0],120,10,a.withdrawals).pnl,0);
});
test('overflow is rejected before an invalid chart or JSON result can escape',()=>{
 assert.throws(()=>overlay([100,100],{...cfg,feeBps:Number.MAX_VALUE},.2,0),/overflow/);
 assert.throws(()=>holdingPath([[10]],[Number.MAX_VALUE],{}),/overflow/);
});
