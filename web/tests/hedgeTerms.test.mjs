import test from 'node:test';
import assert from 'node:assert/strict';
import {overlay} from '../src/portfolio/engine.js';
import {hedgeTerms} from '../src/portfolio/hedgeTerms.js';
import {renderHedgeTerms} from '../src/portfolio/termsPanel.js';
import {monthEnd,shiftMonth} from '../src/portfolio/timeline.js';
const near=(a,b)=>assert.ok(Math.abs(a-b)<1e-8,`${a} != ${b}`);
const cfg={capital:100000,investment:80000,coverage:40,putDistance:5,callDistance:10,feeBps:5,hedgeMonths:2,withdrawal:0,reserve:5,premiumBudget:2,marginBudget:10,modelMarginPct:5};
const dates=Array.from({length:6},(_,i)=>monthEnd(shiftMonth('2026-06',i)));
const path=[80000,75000,78000,74000,82000,79000];
const replay=()=>overlay(path,cfg,.2,.03);
test('displayed strike is the basket strike, coverage scales premiums and fees instead',()=>{
 const r=replay(),t=hedgeTerms(r,cfg,dates,.2,.03),e=t.schedule[0];
 near(e.putStrike,76000);near(e.callStrike,88000);near(e.underlying,80000);near(e.fees[1],16);near(e.fees[3],32);
 near(e.netPremiums[1],e.putPremium);near(e.netPremiums[3],e.putPremium-e.callPremium);
 for(let k=1;k<4;k++)near(t.initialCash[k]+e.netPremiums[k]+e.fees[k],20000);
 near(t.initialFreeCash[2]+t.initialCollateral,t.initialCash[2]);near(e.futuresEntry,80000*Math.exp(.03*2/12));
 assert.equal(t.coveragePct,40);
});
test('strike resets only on scheduled rolls and the final contract is shortened',()=>{
 const r=replay(),t=hedgeTerms(r,cfg,dates,.2,.03);
 assert.deepEqual(t.schedule.map(e=>[e.month,e.termMonths]),[[0,2],[2,2],[4,1]]);
 assert.deepEqual(t.schedule.map(e=>e.expiryDate),['2026-08-31','2026-10-31','2026-11-30']);
 near(t.schedule[1].putStrike,78000*.95);near(t.schedule[2].callStrike,82000*1.1);
 assert.equal(t.schedule[0].openingDate,'2026-06-30');assert.equal(t.schedule.at(-1).expiryDate,t.endDate);
});
test('future roll terms do not disclose a chosen simulation path',()=>{
 const r1=replay(),r2=overlay([80000,75000,78000,120000,150000,90000],cfg,.2,.03);
 const first=hedgeTerms(r1,cfg,dates,.2,.03,{knownMonths:2}),second=hedgeTerms(r2,cfg,dates,.2,.03,{knownMonths:2});
 assert.deepEqual(first,second);assert.ok(first.schedule[1].putStrike>0);assert.equal(first.schedule[2].putStrike,null);assert.equal(first.schedule[2].fees,null);
 const forward=hedgeTerms(r1,cfg,dates,.2,.03,{knownMonths:0});assert.equal(forward.schedule[0].underlying,80000);assert.equal(forward.schedule[1].underlying,null);
});
test('panel distinguishes put, collar, futures, no hedge and zero coverage',()=>{
 const t=hedgeTerms(replay(),cfg,dates,.2,.03,{knownMonths:2}),root={innerHTML:''};
 renderHedgeTerms(root,t,1);assert.match(root.innerHTML,/id="pf-put-strike">\$76,000.00/);assert.doesNotMatch(root.innerHTML,/id="pf-call-strike"/);assert.match(root.innerHTML,/Crossing a strike does not/);assert.match(root.innerHTML,/Calculated at roll/);
 renderHedgeTerms(root,t,3);assert.match(root.innerHTML,/id="pf-call-strike">\$88,000.00/);assert.match(root.innerHTML,/not automatically zero-cost/);
 renderHedgeTerms(root,t,2);assert.match(root.innerHTML,/No option strike or option premium applies/);assert.doesNotMatch(root.innerHTML,/id="pf-put-strike"/);
 renderHedgeTerms(root,t,0);assert.match(root.innerHTML,/No active option or futures exposure/);assert.doesNotMatch(root.innerHTML,/id="pf-put-strike"/);
 renderHedgeTerms(root,{...t,coveragePct:0},3);assert.match(root.innerHTML,/coverage is 0%/);assert.doesNotMatch(root.innerHTML,/id="pf-call-strike"/);
});
test('collar credit and dated display use the ledger cash direction and effective date',()=>{
 const c={...cfg,putDistance:40,callDistance:1},r=overlay(path,c,.2,.03),t=hedgeTerms(r,c,dates,.2,.03,{requestedStart:'2026-07-15',calibrationEnd:'2026-06'}),root={innerHTML:''};
 assert.ok(t.schedule[0].netPremiums[3]<0);renderHedgeTerms(root,t,3);
 assert.match(root.innerHTML,/id="pf-option-premium">\$[\d,.]+ received/);assert.match(root.innerHTML,/requested 2026-07-15 is mapped/);assert.match(root.innerHTML,/id="pf-hedge-open">2026-06-30/);
});

test('small nonzero option premiums are not presented as free hedges',()=>{
 const t=hedgeTerms(replay(),cfg,dates,.2,.03),root={innerHTML:''};t.schedule[0].netPremiums[3]=.000208;
 renderHedgeTerms(root,t,3);assert.match(root.innerHTML,/id="pf-option-premium">\$0\.000208 paid/);
 t.schedule[0].netPremiums[3]=.0000000001;renderHedgeTerms(root,t,3);assert.match(root.innerHTML,/less than \$0\.000001 paid/);
});
