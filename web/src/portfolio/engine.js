/** Pure monthly research engine. Synthetic cash-settled overlays, never listed-contract claims. */
import {itemReturns,portfolioReturns,hedgeContributions,monthEnd,shiftMonth} from './timeline.js';
import {hedgeTerms} from './hedgeTerms.js';
import {withdrawalsFor,holdingPath} from './accounting.js';
import {fitVar} from '../../api/_var.js';
import {spectralRadius} from '../../api/_forecastpath.js';
export const names=['Unhedged','Single option','Futures overlay','Option collar'];
const mean=a=>a.reduce((s,x)=>s+x,0)/a.length;
export const sd=a=>a.length>1?Math.sqrt(a.reduce((s,x)=>s+(x-mean(a))**2,0)/(a.length-1)):0;
export const quantile=(a,q)=>{const b=[...a].sort((x,y)=>x-y),p=(b.length-1)*q;return b[Math.floor(p)]+(b[Math.ceil(p)]-b[Math.floor(p)])*(p%1)};
const pdf=x=>Math.exp(-x*x/2)/Math.sqrt(2*Math.PI);
const cdf=x=>{const t=1/(1+0.2316419*Math.abs(x)),b=pdf(x)*t*(0.319381530+t*(-0.356563782+t*(1.781477937+t*(-1.821255978+t*1.330274429))));return x>=0?1-b:b};
export function option(s,k,vol,t,r,put=true){
 if(t<=0)return Math.max(put?k-s:s-k,0);
 if(vol<=0)return Math.exp(-r*t)*Math.max(put?k-s*Math.exp(r*t):s*Math.exp(r*t)-k,0);
 const v=vol*Math.sqrt(t),d1=(Math.log(s/k)+(r+vol*vol/2)*t)/v,d2=d1-v;
 return Math.max(0,put?k*Math.exp(-r*t)*cdf(-d2)-s*cdf(-d1):s*cdf(d1)-k*Math.exp(-r*t)*cdf(d2));
}
export function align(selected){
 if(!selected.length||selected.some(s=>s.unavailable||!s.rows?.length))throw Error('Every holding needs observations');
 const maps=selected.map(s=>new Map(s.rows.map(r=>[r.date.slice(0,7),r.v])));
 const dates=[...maps[0].keys()].filter(d=>maps.every(m=>m.has(d))).sort();
 const Y=[],outDates=[];
 for(let t=1;t<dates.length;t++){
  const a=new Date(dates[t-1]+'-01'),b=new Date(dates[t]+'-01');
  if((b.getUTCFullYear()-a.getUTCFullYear())*12+b.getUTCMonth()-a.getUTCMonth()!==1)throw Error('Common history has missing months; choose another portfolio');
  const row=selected.map((s,k)=>{const prev=maps[k].get(dates[t-1]),now=maps[k].get(dates[t]);return s.kind==='price'?now/prev-1:prev/1200-s.duration*(now-prev)/100});
  if(row.some(r=>!Number.isFinite(r)||r<=-1))throw Error('Invalid return proxy');
  Y.push(row);outDates.push(dates[t]);
 }
 if(Y.length<36)throw Error('At least 36 common monthly returns required');
 return {Y,dates:outDates};
}
export function defaults(Y,horizon=null){
 const h=horizon??Math.max(1,Math.min(12,Math.floor(Y.length/4))),vols=Y[0].map((_,k)=>sd(Y.map(r=>r[k]))),inv=vols.map(v=>1/Math.max(v,0.001)),weights=inv.map(v=>v/inv.reduce((a,b)=>a+b,0));
 const returns=Y.map(row=>row.reduce((s,x,k)=>s+x*weights[k],0)),risk=sd(returns)*Math.sqrt(h);
 return {horizon:h,capital:100000,coverage:100,putDistance:100*Math.min(.4,Math.max(.01,risk)),callDistance:100*Math.min(.5,Math.max(.01,risk*1.5)),lossLimit:100*Math.min(.5,Math.max(.02,1.645*risk)),reserve:100*Math.min(.5,Math.max(.05,2*risk)),maxWeight:100*Math.max(...weights),weights,
 premiumBudget:100*Math.max(.005,risk/2),marginBudget:100*Math.max(.05,2*risk),hedgeMonths:h,rebalanceMonths:0,tradingFeeBps:5,modelMarginPct:100*Math.min(.5,Math.max(.01,2.33*sd(returns))),feeBps:5,withdrawal:0};
}
export function billAt(bills,date){return [...bills].filter(r=>r.date.slice(0,7)<date).at(-1)?.v/100;}
export function overlay(path,cfg,vol,r){
 const {capital,investment,coverage,putDistance,callDistance,feeBps}=cfg,H=path.length-1,h=coverage/100;
 if(path.some(x=>!Number.isFinite(x)||x<=0)||![capital,investment,vol,r].every(Number.isFinite))throw Error('Non-finite or nonpositive model valuation');
 const tenor=cfg.hedgeMonths||H,marginPct=(cfg.modelMarginPct||0)/100,withdrawals=withdrawalsFor(cfg,H);
 if(!Number.isInteger(tenor)||tenor<1||tenor>H||marginPct<0||marginPct>1)throw Error('Hedge tenor/margin setting outside supported range');
 const premiums=[0,0,0,0],costs=[0,0,0,0],balances=Array(4).fill(capital-investment),curves=names.map(()=>[]),ledger=[];
 let expiry=0,kp=0,kc=0,previousFuture=0,margin=0,cumulativeVM=0;const rollEvents=[];
 for(let t=0;t<=H;t++){
  const s=path[t],events=[],interest=balances.map(c=>t?Math.max(0,c)*Math.expm1(r/12):0),variation=Array(4).fill(0);
  for(let k=0;k<4;k++)balances[k]+=interest[k];
  if(t){
   const tau=(expiry-t)/12,currentFuture=s*Math.exp(r*Math.max(0,tau));
   variation[2]=h*(previousFuture-currentFuture);balances[2]+=variation[2];cumulativeVM+=variation[2];margin=Math.max(margin,-cumulativeVM);previousFuture=currentFuture;
   if(t===expiry){balances[1]+=h*Math.max(kp-s,0);balances[3]+=h*(Math.max(kp-s,0)-Math.max(s-kc,0));events.push('Cash expiry settlement');}
  }
  if(t<H&&(t===0||t===expiry)){
   expiry=Math.min(H,t+tenor);kp=s*(1-putDistance/100);kc=s*(1+callDistance/100);
   const tau=(expiry-t)/12,p=option(s,kp,vol,tau,r),c=option(s,kc,vol,tau,r,false),prem=[0,h*p,0,h*(p-c)],fee=s*h*feeBps/10000,charge=[0,fee,fee,2*fee];
   for(let k=0;k<4;k++){premiums[k]+=prem[k];costs[k]+=charge[k];balances[k]-=prem[k]+charge[k];}
   previousFuture=s*Math.exp(r*tau);rollEvents.push({month:t,expiry,underlying:s,premiums:prem,fees:charge,putStrike:kp,callStrike:kc,putPremium:h*p,callPremium:h*c,futuresEntry:previousFuture});events.push(t?'Roll at then-current NAV':'Open hedges');
  }
  const tau=Math.max(0,(expiry-t)/12),legs=[0,t<expiry?h*option(s,kp,vol,tau,r):0,0,t<expiry?h*(option(s,kp,vol,tau,r)-option(s,kc,vol,tau,r,false)):0];
  for(let k=0;k<4;k++)balances[k]-=withdrawals[t];
  const collateral=t<H?h*s*marginPct:0,freeCash=balances.map((c,k)=>c-(k===2?collateral:0));
  if([...balances,...legs,...freeCash].some(x=>!Number.isFinite(x)))throw Error('Model valuation overflow; reduce amounts or settings');
  for(let k=0;k<4;k++){const equity=s+balances[k]+legs[k];if(!Number.isFinite(equity))throw Error('Model valuation overflow; reduce amounts or settings');curves[k].push(equity);}
  ledger.push({step:t,underlying:s,cash:[...balances],freeCash,interest,variation,collateral,optionValue:legs[1],collarValue:legs[3],withdrawal:withdrawals[t],events});
 }
 return {curves,premiums,costs,cash:ledger[0].cash,margin,ledger,rollEvents,withdrawals,totalWithdrawals:withdrawals.reduce((a,b)=>a+b,0)};
}
export function metrics(curve,capital,lossLimit,withdrawals=[]){
 let peak=capital,dd=0,index=curve[0],performancePeak=capital,performanceDD=Math.min(0,curve[0]/capital-1),valid=curve[0]>0;
 for(let t=0;t<curve.length;t++){
  const x=curve[t];peak=Math.max(peak,x);dd=Math.min(dd,x/peak-1);
  if(t){if(curve[t-1]<=0){valid=false;}else{index*=(x+(withdrawals[t]||0))/curve[t-1];performancePeak=Math.max(performancePeak,index);performanceDD=Math.min(performanceDD,index/performancePeak-1);}}
 }
 const totalWithdrawals=withdrawals.reduce((a,b)=>a+b,0);
 return {pnl:curve.at(-1)+totalWithdrawals-capital,returnPct:100*((curve.at(-1)+totalWithdrawals)/capital-1),drawdownPct:100*dd,performanceReturnPct:valid?100*(index/capital-1):null,performanceDrawdownPct:valid?100*performanceDD:null,breach:curve.some(x=>x<capital*(1-lossLimit/100))};
}
export function validatePortfolio(quantities,cfg,K){
 for(const [key,value] of Object.entries(cfg))if(typeof value==='number'&&!Number.isFinite(value))throw Error(`Invalid ${key}`);
 if(quantities.length!==K||quantities.some(q=>!Number.isFinite(q)||q<0))throw Error('Quantities must be nonnegative');
 const investment=quantities.reduce((a,b)=>a+b,0)*100;
 if(investment<=0||cfg.capital<=0||investment>cfg.capital)throw Error('Holdings must be positive and fit capital');
 if(!Number.isInteger(cfg.horizon)||cfg.horizon<1||cfg.horizon>24)throw Error('Horizon must be 1–24 months');
 if(cfg.coverage<0||cfg.coverage>100||cfg.putDistance<=0||cfg.putDistance>=100||cfg.callDistance<=0||cfg.reserve<0||cfg.reserve>100||cfg.feeBps<0||cfg.lossLimit<=0||cfg.lossLimit>=100||cfg.withdrawal<0||cfg.maxWeight<=0||cfg.maxWeight>100||cfg.premiumBudget<0||cfg.marginBudget<0)throw Error('Risk settings out of range');
 return {investment,weights:quantities.map(q=>q*100/investment)};
}
export function runPortfolio(aligned,quantities,cfg,bills,calibration=null,{forecast=true}={}){
 const {Y,dates}=aligned,K=Y[0].length,{investment}=validatePortfolio(quantities,cfg,K);
 if(Y.length-cfg.horizon<24)throw Error('Latest backtest needs at least 24 calibration months before the selected horizon');
 const H=cfg.horizon,split=Y.length-H,training=calibration?.Y||Y.slice(0,split),historical=Y.slice(split),w=quantities.map(q=>q*100/investment);
 if(calibration&&(training.length<36||calibration.dates.at(-1)>dates[split-1]||calibration.asOf.slice(0,7)!==dates[split-1]||training.some(row=>row.length!==K||row.some(x=>!Number.isFinite(x)||x<=-1))))throw Error('Invalid or future-contaminated vintage calibration');
 const makeHoldings=rows=>holdingPath(rows,quantities.map(q=>q*100),cfg,aligned.instruments||[]);
 const makePath=rows=>makeHoldings(rows).path;
 const tr=training.map(row=>row.reduce((s,x,k)=>s+x*w[k],0)),vol=sd(tr)*Math.sqrt(12),histR=billAt(calibration?.bills||bills,dates[split]),futureR=billAt(bills,dates.at(-1));
 if(!Number.isFinite(histR)||!Number.isFinite(futureR))throw Error('Historical bill rates unavailable; no fixed rate substituted');
 const settings={...cfg,investment},historicalHoldings=makeHoldings(historical),backtest=overlay(makePath(historical),settings,vol,histR);
 const futureVol=sd(Y.map(row=>row.reduce((s,x,k)=>s+x*w[k],0)))*Math.sqrt(12),scenarios=[],scenarioHoldingStats=[],itemScenarios=[];
 let rho=null,projectionError=null;
 if(forecast){
  try{
   const simulated=simulateReturns(Y,H);rho=simulated.spectralRadius;
   for(const rows of simulated.rows){
    itemScenarios.push(itemReturns(rows));const holdings=makeHoldings(rows);scenarioHoldingStats.push({categoryBreaches:holdings.categoryBreaches,maxWeight:holdings.maxWeight});scenarios.push(overlay(holdings.path,settings,futureVol,futureR));
   }
  }catch(error){projectionError=error.message;scenarios.length=0;scenarioHoldingStats.length=0;itemScenarios.length=0;}
 }
 const projection=scenarios.length?names.map((name,k)=>{const terminals=scenarios.map(s=>s.curves[k].at(-1)),cut=quantile(terminals,.05),tail=terminals.filter(x=>x<=cut);return {name,band:Array.from({length:H+1},(_,t)=>{const a=scenarios.map(s=>s.curves[k][t]);return [quantile(a,.1),quantile(a,.5),quantile(a,.9)]}),lossProbability:scenarios.filter(s=>s.curves[k].at(-1)<cfg.capital*(1-cfg.lossLimit/100)).length/scenarios.length,expectedShortfall:cfg.capital-mean(tail),median:quantile(terminals,.5)}}):[];
 const bands=paths=>Array.from({length:H+1},(_,t)=>[.1,.5,.9].map(q=>quantile(paths.map(p=>p[t]),q)));
 const portfolioPaths=scenarios.map(s=>portfolioReturns(s,cfg.capital)),hedgePaths=scenarios.map(s=>hedgeContributions(s,cfg.capital));
 const movement={historical:{dates:[monthEnd(dates[split-1]),...dates.slice(split).map(monthEnd)],items:itemReturns(historical),portfolio:portfolioReturns(backtest,cfg.capital),hedge:hedgeContributions(backtest,cfg.capital)},future:scenarios.length?{dates:Array.from({length:H+1},(_,t)=>monthEnd(shiftMonth(dates.at(-1),t))),items:Array.from({length:K},(_,k)=>bands(itemScenarios.map(s=>s[k]))),portfolio:names.map((_,k)=>bands(portfolioPaths.map(s=>s[k]))),hedge:names.map((_,k)=>bands(hedgePaths.map(s=>s[k])))}:null};
 const rolling=[],averageWindows=[];let skippedWindows=0;
 for(let end=24+H;!calibration&&end<=Y.length;end++){
  const start=end-H,rv=sd(Y.slice(0,start).map(row=>row.reduce((s,x,k)=>s+x*w[k],0)))*Math.sqrt(12),rate=billAt(bills,dates[start]);
  if(!Number.isFinite(rate)){skippedWindows++;continue;}
  const replay=overlay(makePath(Y.slice(start,end)),settings,rv,rate);
  const returns=replay.curves.map(c=>100*((c.at(-1)+replay.totalWithdrawals)/cfg.capital-1));
  averageWindows.push({start:monthEnd(dates[start-1]),end:monthEnd(dates[end-1]),returns,funded:names.map((_,k)=>replay.ledger.every(row=>row.freeCash[k]>=0))});
  if((end-24-H)%H===0)rolling.push({start:dates[start],end:dates[end-1],returns});
 }
 const historicalAverage={horizon:H,count:averageWindows.length,stepMonths:1,calibrationMonths:24,skippedWindows,through:monthEnd(dates.at(-1)),
  method:'Arithmetic mean of completed horizon returns, with monthly overlapping starts; investment P&L / starting capital, nominal withdrawals added back',
  unavailable:calibration?'Historical average unavailable in vintage mode: each window needs its own calibration and evaluation snapshots.':!averageWindows.length?'No eligible historical windows with bill-rate coverage.':null,
  strategies:averageWindows.length?names.map((name,k)=>({name,averageReturnPct:mean(averageWindows.map(w=>w.returns[k])),unfundedWindows:averageWindows.filter(w=>!w.funded[k]).length})):[],windows:averageWindows};
 const stresses=[['Down 10%',.9],['Down 25%',.75],['Up 25%',1.25]].map(([name,m])=>({name,result:overlay([investment,...Array.from({length:H},(_,i)=>investment*(1+(m-1)*(i+1)/H))],settings,futureVol,futureR).curves.map(c=>c.at(-1))}));
 const allPaths=[backtest,...scenarios];
 const checks=names.map((name,k)=>({name,
  premiumMet:Math.max(...allPaths.map(s=>s.premiums[k]))<=cfg.capital*cfg.premiumBudget/100,
  marginMet:k!==2||Math.max(...allPaths.map(s=>s.margin))<=cfg.capital*cfg.marginBudget/100,
  funded:allPaths.every(s=>s.ledger.every(row=>row.freeCash[k]>=0)),
  reserveMet:allPaths.every(s=>s.ledger.every(row=>row.freeCash[k]>=cfg.capital*cfg.reserve/100)),
  categoryMet:historicalHoldings.categoryBreaches.length===0&&scenarioHoldingStats.every(s=>s.categoryBreaches.length===0),
  maxWeightMet:Math.max(historicalHoldings.maxWeight,...scenarioHoldingStats.map(s=>s.maxWeight))<=cfg.maxWeight+1e-8,
  ...metrics(backtest.curves[k],cfg.capital,cfg.lossLimit,backtest.withdrawals)}));

 return {hedgeTerms:hedgeTerms(backtest,cfg,[monthEnd(dates[split-1]),...dates.slice(split).map(monthEnd)],vol,histR,{calibrationEnd:calibration?.dates.at(-1)||dates[split-1]}),movement,projectionError,names,historicalHoldings,historicalAverage,rolling,stresses,settings,dates:[monthEnd(dates[split-1]),...dates.slice(split).map(monthEnd)],backtest,projection,checks,model:{method:scenarios.length?'Joint VAR(1) on monthly return proxies; whole-row residual bootstrap':'Historical replay; no VAR projection evaluated',spectralRadius:rho,observations:Y.length,trainingEnd:calibration?.dates.at(-1)||dates[split-1],calibrationVintage:calibration?.asOf||null,evaluationVintage:aligned.vintage||null,forecastOrigin:dates.at(-1),vol,histR,futureR,scenarios:scenarios.length,seed:73129},investment,weights:w};
}

/** Fit on the actual forecast sample, independently of historical hedge calibration. */
export function simulateReturns(Y,horizon){
 const K=Y[0].length,required=Math.max(36,5*(K+1));
 if(Y.length<required)throw Error(`VAR needs ${required} common monthly returns for ${K} holdings; ${Y.length} available. Historical results remain available.`);
 if(!Number.isInteger(horizon)||horizon<1||horizon>24)throw Error('VAR supports up to 24 projected months from the data boundary');
 const fit=fitVar(Y,1);if(!fit)throw Error('Joint VAR singular; remove duplicate or dependent holdings. Historical results remain available.');
 const rho=spectralRadius(fit);if(!Number.isFinite(rho)||rho>=1)throw Error('Joint return VAR is unstable. Historical results remain available; change holdings for a forecast.');
 const residuals=[];
 for(let t=1;t<Y.length;t++)residuals.push(Y[t].map((v,k)=>v-fit.c[k]-fit.A[0][k].reduce((s,a,j)=>s+a*Y[t-1][j],0)));
 let seed=73129;const rand=()=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed/4294967296};
 const rows=[];
 for(let n=0;n<300;n++){
  let prev=Y.at(-1);const path=[];
  for(let t=0;t<horizon;t++){
   const e=residuals[Math.floor(rand()*residuals.length)],row=fit.c.map((c,k)=>c+fit.A[0][k].reduce((s,a,j)=>s+a*prev[j],0)+e[k]);
   if(row.some(r=>!Number.isFinite(r)||r<=-1||r>1))throw Error('VAR leaves supported return range; shorten the horizon or change holdings');
   path.push(row);prev=row;
  }
  rows.push(path);
 }
 return {rows,spectralRadius:rho,observations:Y.length,seed:73129};
}
