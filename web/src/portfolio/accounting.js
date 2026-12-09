/** Cash needs and self-financing model-portfolio accounting; no contract data implied. */
export function withdrawalsFor(cfg,horizon){
 const result=Array(horizon+1).fill(0);
 for(const flow of cfg.cashflows||[]){
  if(!Number.isInteger(flow.month)||flow.month<1||flow.month>horizon||!Number.isFinite(flow.amount)||flow.amount<0)throw Error('Cash needs require a month within the horizon and a nonnegative amount');
  result[flow.month]+=flow.amount;
 }
 if(!Number.isFinite(cfg.withdrawal)||cfg.withdrawal<0)throw Error('Invalid final withdrawal');
 result[horizon]+=cfg.withdrawal;return result;
}
export function categories(instrument){
 const out=[`type:${(instrument.sourceKind||instrument.kind)==='spread'?'credit':(instrument.sourceKind||instrument.kind)==='yield'?'sovereign':'fund'}`,`currency:${instrument.originalCurrency||instrument.currency||'USD'}`];
 if(instrument.region)out.push(`region:${instrument.region}`);
 if(instrument.rating)out.push(`rating:${instrument.rating}`);
 return out;
}
export function exposureWeights(values,instruments){
 const total=values.reduce((a,b)=>a+b,0),result={};
 if(!total)return result;
 instruments.forEach((s,k)=>categories(s).forEach(key=>result[key]=(result[key]||0)+100*values[k]/total));
 return result;
}
export function holdingPath(rows,amounts,cfg={},instruments=[]){
 let values=[...amounts];const invested=values.reduce((a,b)=>a+b,0),weights=values.map(v=>v/invested),path=[invested],states=[{values:[...values],cost:0,turnover:0}],exposures=[exposureWeights(values,instruments)];
 let maxWeight=100*Math.max(...weights);
 const interval=cfg.rebalanceMonths||0,fee=(cfg.tradingFeeBps||0)/10000;
 if(!Number.isInteger(interval)||interval<0||!Number.isFinite(fee)||fee<0||fee>=1)throw Error('Invalid rebalancing interval or trading fee');
 for(let t=0;t<rows.length;t++){
  rows[t].forEach((r,k)=>values[k]*=1+r);
  const total=values.reduce((a,b)=>a+b,0);let cost=0,turnover=0;
  if(!Number.isFinite(total)||total<=0||values.some(x=>!Number.isFinite(x)||x<0))throw Error('Holdings valuation overflow or invalid return');
  maxWeight=Math.max(maxWeight,...values.map(v=>100*v/total));
  exposures.push(exposureWeights(values,instruments));
  // Rebalance after the observed period; no pointless trade at final liquidation.
  if(interval&&(t+1)%interval===0&&t<rows.length-1){
   let lo=0,hi=total;
   for(let n=0;n<50;n++){const mid=(lo+hi)/2,required=mid+fee*values.reduce((s,v,k)=>s+Math.abs(mid*weights[k]-v),0);if(required>total)hi=mid;else lo=mid;}
   const net=(lo+hi)/2;turnover=values.reduce((s,v,k)=>s+Math.abs(net*weights[k]-v),0);cost=fee*turnover;values=weights.map(w=>w*net);
  }
  path.push(values.reduce((a,b)=>a+b,0));states.push({values:[...values],cost,turnover});
 }
 const limits=cfg.categoryLimits||{};
 for(const [key,limit] of Object.entries(limits))if(!Number.isFinite(limit)||limit<0||limit>100)throw Error(`Invalid exposure limit ${key}`);
 const categoryBreaches=[...new Set(exposures.flatMap(row=>Object.entries(limits).filter(([key,limit])=>(row[key]||0)>limit+1e-7).map(([key])=>key)))];

 return {path,states,exposures,categoryBreaches,maxWeight,totalTradingCost:states.reduce((s,row)=>s+row.cost,0)};
}
