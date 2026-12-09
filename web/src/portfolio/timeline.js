/** Calendar selection and cashflow-aware chart data for monthly research. */
export const monthEnd=m=>new Date(Date.UTC(Number(m.slice(0,4)),Number(m.slice(5,7)),0)).toISOString().slice(0,10);
export function shiftMonth(month,n){return new Date(Date.UTC(Number(month.slice(0,4)),Number(month.slice(5,7))-1+n,1)).toISOString().slice(0,7);}
export function startMonth(date){
 if(!/^\d{4}-\d{2}-\d{2}$/.test(date||'')||!Number.isFinite(Date.parse(date))||new Date(date).toISOString().slice(0,10)!==date)throw Error('Choose a valid start date');
 const month=date.slice(0,7);return date===monthEnd(month)?month:shiftMonth(month,-1);
}
export function windowFromStart(aligned,date,horizon){
 if(!Number.isInteger(horizon)||horizon<1||horizon>24)throw Error('Horizon must be 1–24 months');
 const start=startMonth(date),end=shiftMonth(start,horizon),index=aligned.dates.indexOf(start);
 if(index<0||index+1<24)throw Error('Choose a later start date with at least 24 prior monthly returns');
 if(!aligned.dates.includes(end))throw Error('Start date plus horizon exceeds common historical coverage');
 return {...aligned,Y:aligned.Y.filter((_,i)=>aligned.dates[i]<=end),dates:aligned.dates.filter(d=>d<=end),effectiveStart:monthEnd(start),requestedStart:date};
}
export const monthsBetween=(a,b)=>(Number(b.slice(0,4))-Number(a.slice(0,4)))*12+Number(b.slice(5,7))-Number(a.slice(5,7));
/** The common data boundary, rather than today's date, separates observations from forecasts. */
export function planWindow(aligned,mode,date,horizon){
 if(!['backtest','forecast','dated'].includes(mode))throw Error('Choose an analysis mode');
 if(!Number.isInteger(horizon)||horizon<1||horizon>24)throw Error('Horizon must be 1–24 months');
 const latest=aligned.dates.at(-1),start=mode==='backtest'?shiftMonth(latest,-horizon):mode==='forecast'?latest:startMonth(date),end=shiftMonth(start,horizon);
 const trainingCount=aligned.dates.filter(d=>d<=start).length;
 if(trainingCount<24)throw Error(mode==='backtest'?`Latest backtest supports at most ${aligned.Y.length-24} months with this history; choose a shorter horizon or VAR forecast`:`Choose a start on or after ${monthEnd(aligned.dates[23])}: hedges need 24 prior monthly returns`);
 const observedMonths=Math.max(0,Math.min(horizon,monthsBetween(start,latest))),leadMonths=Math.max(0,monthsBetween(latest,start)),forecastMonths=horizon-observedMonths;
 if(forecastMonths+leadMonths>24)throw Error('The end date must be within 24 months of the last common observation; shorten the horizon or choose an earlier start');
 return {mode,requestedStart:mode==='dated'?date:null,effectiveStart:monthEnd(start),end:monthEnd(end),dataThrough:monthEnd(latest),horizon,trainingCount,observedMonths,forecastMonths,leadMonths,kind:observedMonths===horizon?'historical':observedMonths?'mixed':'forecast',dates:Array.from({length:horizon+1},(_,i)=>monthEnd(shiftMonth(start,i)))};
}
export function calibrationRows(aligned,plan){return aligned.Y.filter((_,i)=>aligned.dates[i]<=plan.effectiveStart.slice(0,7));}
export function itemReturns(rows){
 const paths=rows[0].map(()=>[0]),levels=rows[0].map(()=>1);
 for(const row of rows)row.forEach((r,k)=>{levels[k]*=1+r;paths[k].push(100*(levels[k]-1));});return paths;
}
export function portfolioReturns(replay,capital){
 let paid=0;const withdrawals=replay.withdrawals.map(x=>(paid+=x));
 return replay.curves.map(curve=>curve.map((v,t)=>100*((v+withdrawals[t])/capital-1)));
}
export function hedgeContributions(replay,capital){return replay.curves.map(curve=>curve.map((v,t)=>100*(v-replay.curves[0][t])/capital));}
