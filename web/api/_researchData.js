/** Official historical inputs. Vintage caches never share current-series keys. */
import {cachedJson} from './_shared.js';
export async function canadaSeries(id){
 if(!['BD.CDN.10YR.DQ.YLD','FXUSDCAD'].includes(id))throw Error('Unsupported Canada series');
 const result=await cachedJson('bankofcanada',id,21600000,async()=>{
  const j=await sourceJson(`https://www.bankofcanada.ca/valet/observations/${id}/json?start_date=2005-01-01`);
  if(!j.seriesDetail?.[id]||!Array.isArray(j.observations))throw Error('Canada source schema mismatch');
  const rows=j.observations.filter(o=>validDate(o.d)&&o[id]?.v!==''&&o[id]?.v!=null&&Number.isFinite(Number(o[id].v))).map(o=>({date:o.d,v:Number(o[id].v)}));
  if(!rows.length)throw Error('Canada source has no observations');
  return {rows,source:'Bank of Canada Valet',series:id,fetchedAt:new Date().toISOString()};
 });return {...result.doc,stale:result.stale};
}
export function validDate(value){return /^\d{4}-\d{2}-\d{2}$/.test(value||'')&&Number.isFinite(Date.parse(value))&&new Date(value).toISOString().slice(0,10)===value;}
export async function sourceJson(url){
 let response;
 try{response=await fetch(url,{signal:AbortSignal.timeout(25000)});}catch{throw Error('Source connection failed');}
 if(!response.ok)throw Error(`Source HTTP ${response.status}`);
 try{return await response.json();}catch{throw Error('Source returned invalid JSON');}
}
export function vintageRows(j,asOf){
 if(j.realtime_start!==asOf||j.realtime_end!==asOf||!Array.isArray(j.observations)||!Number.isInteger(j.count)||j.count!==j.observations.length)throw Error('Incomplete or mismatched ALFRED snapshot');
 const rows=j.observations.filter(o=>validDate(o.date)&&o.date<=asOf&&o.value!=null&&o.value!=='.'&&o.value!==''&&Number.isFinite(Number(o.value))).map(o=>({date:o.date,v:Number(o.value)}));
 if(!rows.length)throw Error('No observations available at requested vintage');
 return rows;
}
export async function fredVintage(id,asOf){
 if(!/^[A-Z0-9_]+$/.test(id)||!validDate(asOf)||asOf>new Date().toISOString().slice(0,10))throw Error('Invalid ALFRED series or vintage date');
 const result=await cachedJson('alfred',`${id}_${asOf}`,86400000,async()=>{
  if(!process.env.FRED_API_KEY)throw Error('FRED key unavailable for vintage data');
  const params=new URLSearchParams({series_id:id,api_key:process.env.FRED_API_KEY,file_type:'json',realtime_start:asOf,realtime_end:asOf,observation_start:'2005-01-01',observation_end:asOf,limit:'100000',sort_order:'asc'});
  const rows=vintageRows(await sourceJson('https://api.stlouisfed.org/fred/series/observations?'+params),asOf);
  return {rows,asOf,source:'ALFRED',fetchedAt:new Date().toISOString()};
 });
 return {...result.doc,stale:result.stale};
}
export async function treasuryAuctions(year){
 if(!Number.isInteger(year)||year<2005||year>new Date().getUTCFullYear())throw Error('Auction year outside supported range');
 const result=await cachedJson('treasury-auctions',String(year),86400000,async()=>{
  const rows=[];let page=1,totalPages=1;
  do{
   const params=new URLSearchParams({filter:`auction_date:gte:${year}-01-01,auction_date:lte:${year}-12-31,inflation_index_security:eq:No,floating_rate:eq:No`,sort:'-auction_date','page[size]':'1000','page[number]':String(page)});
   const j=await sourceJson('https://api.fiscaldata.treasury.gov/services/api/fiscal_service/v1/accounting/od/auctions_query?'+params);
   if(!Array.isArray(j.data)||!Number.isInteger(j.meta?.['total-pages']))throw Error('Invalid Treasury response');
   rows.push(...j.data);totalPages=j.meta['total-pages'];if(totalPages>10)throw Error('Unexpected Treasury pagination');page++;
  }while(page<=totalPages);
  return {rows,year,fetchedAt:new Date().toISOString(),source:'US Treasury Fiscal Data auctions_query'};
 });
 return {...result.doc,stale:result.stale};
}
