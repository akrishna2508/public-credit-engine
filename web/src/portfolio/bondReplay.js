/** Derived valuations from par-yield observations; no dealer/exchange marks. */
import {treasuryCashflows} from './treasury.js';
const day=86400000,tenors={DGS3MO:.25,DGS1:1,DGS2:2,DGS5:5,DGS7:7,DGS10:10,DGS20:20,DGS30:30};
export function curveYield(points,term){
 if(!Number.isFinite(term)||term<=0||!points.length)throw Error('Invalid remaining term/curve');
 if(points.some(p=>!Number.isFinite(p[0])||p[0]<=0||!Number.isFinite(p[1]))||new Set(points.map(p=>p[0])).size!==points.length)throw Error('Invalid or duplicate curve knot');
 const sorted=[...points].sort((a,b)=>a[0]-b[0]);
 if(term<sorted[0][0]||term>sorted.at(-1)[0])throw Error('Remaining term outside observed curve; no extrapolation');
 const hi=sorted.findIndex(p=>p[0]>=term);if(hi===0)return sorted[0][1];
 const [a,b]=[sorted[hi-1],sorted[hi]];return a[1]+(b[1]-a[1])*(term-a[0])/(b[0]-a[0]);
}
function previousCoupon(first){const d=new Date(first),last=d.getUTCDate()===new Date(Date.UTC(d.getUTCFullYear(),d.getUTCMonth()+1,0)).getUTCDate(),y=d.getUTCFullYear(),m=d.getUTCMonth()-6;return new Date(Date.UTC(y,m,last?new Date(Date.UTC(y,m+1,0)).getUTCDate():d.getUTCDate())).toISOString().slice(0,10);}
export function bondMark(flows,date,yieldPct){
 if(!Number.isFinite(yieldPct)||yieldPct<=-100)throw Error('Yield outside valuation support');
 const remaining=flows.filter(f=>f.date>date);if(!remaining.length)return 0;
 const first=remaining[0].date,prev=previousCoupon(first),fraction=(Date.parse(first)-Date.parse(date))/(Date.parse(first)-Date.parse(prev));
 if(fraction<=0||fraction>1)throw Error('Valuation date outside regular coupon period');
 return remaining.reduce((sum,f,i)=>sum+(f.coupon+f.principal)/((1+yieldPct/200*fraction)*(1+yieldPct/200)**i),0);
}
export function bondReplay(security,face,series,end){
 for(const s of series)if(s.rows.some((r,i)=>!Number.isFinite(r.v)||!Number.isFinite(Date.parse(r.date))||(i&&r.date<=s.rows[i-1].date)))throw Error('Invalid or unsorted yield observations');
 if(new Set(series.map(s=>s.id)).size!==series.length)throw Error('Duplicate yield series');
 const base=treasuryCashflows(security,face),maps=new Map(series.map(s=>[s.id,new Map(s.rows.map(r=>[r.date,r.v]))]));
 if(!maps.has('DGS10')||!/^\d{4}-\d{2}-\d{2}$/.test(end)||!Number.isFinite(Date.parse(end))||new Date(end).toISOString().slice(0,10)!==end||end<=security.issue||end>=security.maturity)throw Error('Choose replay end after issue and before maturity');
 const pointsAt=date=>[...maps].filter(([id,m])=>tenors[id]&&m.has(date)).map(([id,m])=>[tenors[id],m.get(date)]);
 // Calendar anniversaries keep an exact 30-year issue on the 30-year knot.
 const term=date=>{const start=new Date(date),finish=new Date(security.maturity);let years=finish.getUTCFullYear()-start.getUTCFullYear();const anniversary=n=>{const d=new Date(start);d.setUTCFullYear(d.getUTCFullYear()+n);return d;};if(anniversary(years)>finish)years--;return years+(finish-anniversary(years))/(anniversary(years+1)-anniversary(years));};
 // Prior close anchors entry; no same-day-close information used in hedge setup.
 const history=[...maps.get('DGS10')].filter(([date])=>date<security.issue).sort(([a],[b])=>a.localeCompare(b));
 if(history.length<65)throw Error('At least 65 pre-entry yield observations required');
 const entryDate=history.at(-1)[0];if(Date.parse(security.issue)-Date.parse(entryDate)>7*day)throw Error('Entry benchmark stale');
 const entryYield=curveYield(pointsAt(entryDate),term(security.issue)),basis=security.yield-entryYield,initialDV01=base.dv01,benchmarkStart=history.at(-1)[1];
 const moves=[];for(let i=5;i<history.length;i++){if(Date.parse(history[i][0])-Date.parse(history[i-5][0])<=10*day)moves.push(Math.abs(history[i][1]-history[i-5][1])*100);}
 const sample=moves.slice(-252).sort((a,b)=>a-b);if(sample.length<60)throw Error('Insufficient five-session stress sample');
 const shockBps=sample[Math.ceil(.99*sample.length)-1],buffer=initialDV01*shockBps;
 const dates=[...maps.get('DGS10').keys()].filter(d=>d>security.issue&&d<=end).sort();
 if(!dates.length||Date.parse(end)-Date.parse(dates.at(-1))>7*day)throw Error('Replay end lacks recent observations');
 let lastDate=security.issue,paid=0,vm=0,previousBenchmark=benchmarkStart;const rows=[{date:security.issue,estimatedPrice:base.dirtyCost,cashPaid:0,cashCumulative:0,variation:0,variationCumulative:0,unhedged:base.dirtyCost,hedged:base.dirtyCost}];
 for(const date of dates){
  if(Date.parse(date)-Date.parse(lastDate)>7*day)throw Error('Interior gap exceeds seven calendar days');
  const estimatedYield=curveYield(pointsAt(date),term(date))+basis,price=bondMark(base.flows,date,estimatedYield),benchmark=maps.get('DGS10').get(date),variation=initialDV01*(benchmark-previousBenchmark)*100;
  const cashPaid=base.flows.filter(f=>f.date>lastDate&&f.date<=date).reduce((a,f)=>a+f.coupon+f.principal,0);paid+=cashPaid;vm+=variation;
  const unhedged=price+paid,hedged=unhedged+vm;
  if(![price,unhedged,hedged,variation].every(Number.isFinite))throw Error('Replay valuation overflow');
  rows.push({date,estimatedYield,estimatedPrice:price,cashPaid,cashCumulative:paid,variation,variationCumulative:vm,unhedged,hedged});previousBenchmark=benchmark;lastDate=date;
 }
 return {security,face,entryCurveDate:entryDate,requestedEnd:end,actualEnd:dates.at(-1),basis,initialDV01,shockBps,buffer,stressSample:sample.length,rows,unhedgedPnl:rows.at(-1).unhedged-base.dirtyCost,hedgedPnl:rows.at(-1).hedged-base.dirtyCost,maxAdverseVariation:Math.max(0,...rows.map(r=>-r.variationCumulative)),assumptions:['Observed auction dirty cost; estimated subsequent flat-YTM prices from interpolated Treasury par yields plus constant issue basis.','Current revised yield history; no vintage execution or actual futures/CTD/margin claim.','Hedge reference is the last available pre-issue 10Y close. Fixed initial dollar DV01 short hedge: cash change = DV01 × 10Y yield change in basis points.','99th percentile absolute five-observation yield move over up to 252 pre-entry moves sets illustrative liquidity stress buffer; no guarantee or exchange margin.','Coupon cash is credited on contractual dates; holiday payment delays, cash interest, fees, taxes and repo carry excluded.']};
}
