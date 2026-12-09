/** Nominal Treasury contractual cashflows; not secondary-market price history. */
const date=s=>typeof s==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(s)&&Number.isFinite(Date.parse(s))&&new Date(s).toISOString().slice(0,10)===s;
const num=s=>s==null||s===''||s==='null'?NaN:Number(s);
const days=(a,b)=>(Date.parse(b)-Date.parse(a))/86400000;
function couponDate(maturity,offset){
 const m=new Date(maturity),y=m.getUTCFullYear(),month=m.getUTCMonth()+offset,day=m.getUTCDate();
 const last=new Date(Date.UTC(y,month+1,0)).getUTCDate();
 const endOfMonth=day===new Date(Date.UTC(y,m.getUTCMonth()+1,0)).getUTCDate();
 return new Date(Date.UTC(y,month,endOfMonth?last:Math.min(day,last))).toISOString().slice(0,10);
}
export function normalizeAuction(row){
 if(!['Note','Bond'].includes(row.security_type)||row.inflation_index_security!=='No'||row.floating_rate!=='No'||row.callable!=='No'||row.first_int_period!=='Normal'||row.int_payment_frequency!=='Semi-Annual')throw Error('Only regular nominal noncallable fixed-rate notes/bonds supported');
 const s={cusip:row.cusip,auction:row.auction_date,issue:row.issue_date,maturity:row.maturity_date,dated:row.dated_date,firstCoupon:row.first_int_payment_date,coupon:num(row.int_rate),price:num(row.price_per100),yield:num(row.high_yield),accrued:num(row.accrued_int_per1000)/10,minFace:num(row.min_bid_amt),increment:num(row.multiples_to_bid)};
 if(!/^[A-Z0-9]{9}$/.test(s.cusip)||![s.auction,s.issue,s.maturity,s.dated,s.firstCoupon].every(date)||s.auction>s.issue||s.issue>=s.maturity||s.firstCoupon<=s.issue||s.firstCoupon>s.maturity||s.dated>s.issue||![s.coupon,s.price,s.yield,s.minFace,s.increment].every(Number.isFinite)||s.coupon<=0||s.price<=0||s.yield<=-100||s.minFace<=0||s.increment<=0)throw Error('Incomplete or invalid auction terms/results');
 if(!Number.isFinite(s.accrued)&&s.issue===s.dated)s.accrued=0;
 if(!Number.isFinite(s.accrued)||s.accrued<0)throw Error('Auction accrued interest unavailable');
 return s;
}
export function treasuryCashflows(s,face){
 if(!Number.isFinite(face)||face<s.minFace||Math.abs(face/s.increment-Math.round(face/s.increment))>1e-7)throw Error('Face amount must satisfy auction minimum and increment');
 const dates=[];for(let n=0;n<100;n++){const d=couponDate(s.maturity,-6*n);if(d<s.firstCoupon)break;dates.unshift(d);}
 if(dates[0]!==s.firstCoupon||dates.at(-1)!==s.maturity)throw Error('Unsupported irregular coupon schedule');
 const previous=couponDate(s.maturity,-6*dates.length),fraction=days(s.issue,dates[0])/days(previous,dates[0]);
 if(fraction<=0||fraction>1)throw Error('Issue date outside coupon interval');
 const flows=dates.map(d=>({date:d,coupon:face*s.coupon/200,principal:d===s.maturity?face:0}));
 const pv=y=>flows.reduce((sum,f,i)=>sum+(f.coupon+f.principal)/((1+y/200*fraction)*(1+y/200)**i),0);
 const cleanCost=face*s.price/100,accruedCost=face*s.accrued/100,dirtyCost=cleanCost+accruedCost,totalPaid=flows.reduce((sum,f)=>sum+f.coupon+f.principal,0),modelPV=pv(s.yield);
 const result={face,cleanCost,accruedCost,dirtyCost,flows,totalPaid,holdToMaturityPnl:totalPaid-dirtyCost,modelPV,priceResidual:modelPV-dirtyCost,dv01:(pv(s.yield-.01)-pv(s.yield+.01))/2};
 if(Object.values(result).some(v=>typeof v==='number'&&!Number.isFinite(v)))throw Error('Treasury valuation overflow');
 return result;
}
