/** Contract-specific daily mark replay. No inference of executable fills or assignment. */
export function standardContract(c,underlying,type){
 const match=/^([A-Z]+)(\d{6})([PC])(\d{8})$/.exec(c.symbol||'');
 const expiry=match?`20${match[2].slice(0,2)}-${match[2].slice(2,4)}-${match[2].slice(4,6)}`:'';
 if(!match||match[1]!==underlying||match[3]!==({put:'P',call:'C'})[type]||expiry!==c.expiration_date||!Number.isFinite(Date.parse(expiry))||new Date(expiry).toISOString().slice(0,10)!==expiry||Number(match[4])/1000!==Number(c.strike_price))throw Error('Contract symbol and metadata disagree');
 if(c.underlying_symbol!==underlying||c.root_symbol!==underlying||c.type!==type||c.style!=='american'||Number(c.multiplier)!==100||Number(c.size)!==100||!new RegExp(`^${underlying}\\d{6}[PC]\\d{8}$`).test(c.symbol)||!Number.isFinite(Number(c.strike_price))||Number(c.strike_price)<=0)throw Error('Unsupported or adjusted option contract');
 return c;
}
export function listedReplay({underlying,stock,put,call=null,putBars,callBars=[],dividends=[],splits=[]},cfg={}){
 standardContract(put,underlying,'put');if(call)standardContract(call,underlying,'call');
 if(call&&(call.expiration_date!==put.expiration_date||Number(call.strike_price)<=Number(put.strike_price)))throw Error('Collar requires same expiry and call strike above put strike');
 if(stock.length<2)throw Error('At least two observed stock sessions required');
 const start=stock[0].t.slice(0,10),end=stock.at(-1).t.slice(0,10);
 if(end>=put.expiration_date)throw Error('Replay must close before expiry; physical exercise is not inferred from daily bars');
 if(splits.some(s=>s.date>=start&&s.date<=end))throw Error('Split in window requires an adjusted-deliverable model');
 const index=bars=>{const m=new Map();for(const b of bars){const d=b.t.slice(0,10);if(m.has(d))throw Error('Duplicate daily bar');if(!Number.isFinite(b.c)||b.c<0||!Number.isFinite(b.v)||b.v<=0)throw Error('Invalid or untraded daily bar');m.set(d,b);}return m;};
 const stocks=index(stock),puts=index(putBars),calls=index(callBars),dates=[...stocks.keys()];
 if(dates.some((d,i)=>i&&d<=dates[i-1]))throw Error('Unsorted stock sessions');
 if(dates.some(d=>!puts.has(d)||(call&&!calls.has(d))))throw Error('Missing option bar on stock trading session; no forward fill allowed');
 const capital=cfg.capital??100000,fee=cfg.contractFee??.65,stockBps=cfg.stockFeeBps??5,s0=stock[0].c,p0=puts.get(start).c,c0=call?calls.get(start).c:0;
 const shares=cfg.shares??100*Math.floor(.9*capital/(100*(s0+p0))),contracts=cfg.contracts??Math.floor(shares/100);
 if(![capital,fee,stockBps,shares,contracts].every(Number.isFinite)||capital<=0||fee<0||stockBps<0||stockBps>=10000||!Number.isInteger(shares)||shares<=0||!Number.isInteger(contracts)||contracts<0||contracts*100>shares||s0<=0)throw Error('Invalid sizing/costs or uncovered contracts');
 const prem=contracts*100*p0,credit=contracts*100*c0,stockFee=shares*s0*stockBps/10000,fees=[stockFee,stockFee+contracts*fee,...(call?[stockFee+2*contracts*fee]:[])],cash=[capital-shares*s0,capital-shares*s0-prem,...(call?[capital-shares*s0-prem+credit]:[])].map((v,i)=>v-fees[i]);
 if(cash.some(v=>v<0))throw Error('Entry is not fully cash-funded');
 const labels=['Unhedged ETF','Listed protective put',...(call?['Listed collar']:[])],rows=[];let dividendReceivable=0;
 for(const d of dividends)if(!Number.isFinite(d.amount)||d.amount<0||!/^\d{4}-\d{2}-\d{2}$/.test(d.date))throw Error('Invalid dividend');
 for(let i=0;i<dates.length;i++){
  const date=dates[i],s=stocks.get(date).c,p=puts.get(date).c,c=call?calls.get(date).c:0;
  // Position opens at the first close: no entitlement to that day's ex-dividend.
  dividendReceivable=shares*dividends.filter(d=>d.date>start&&d.date<=date).reduce((sum,d)=>sum+d.amount,0);
  const legs=[0,contracts*100*p,...(call?[contracts*100*(p-c)]:[])],exit=i===dates.length-1,exitStock=exit?shares*s*stockBps/10000:0;
  const exitFees=[exitStock,exitStock+(exit?contracts*fee:0),...(call?[exitStock+(exit?2*contracts*fee:0)]:[])];
  const equity=cash.map((v,k)=>v+shares*s+legs[k]+dividendReceivable-exitFees[k]);
  if(equity.some(v=>!Number.isFinite(v)))throw Error('Listed valuation overflow');
  rows.push({date,stock:s,put:p,call:call?c:null,dividendReceivable,equity,exitFees});
 }
 return {labels,capital,shares,contracts,initialCash:cash,entryFees:fees,rows,pnl:rows.at(-1).equity.map(v=>v-capital),returnPct:rows.at(-1).equity.map(v=>100*(v/capital-1)),earlyAssignmentRisk:!!call&&dates.some(d=>stocks.get(d).c>Number(call.strike_price)),limitations:['Daily last-trade marks may be asynchronous and stale; fees are assumptions, no bid/ask execution claim.','Contract choice is user-specified retrospectively; this is not a strategy-selection backtest.','American exercise/assignment not observed or simulated; collar paths are conditional on no early assignment.','Dividends accrue economically on ex-date; payment dates and liquidity are not modelled.','Cash interest, taxes, borrowing, rolls and rebalancing are not modelled.']};
}
