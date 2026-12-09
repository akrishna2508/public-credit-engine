/** Portfolio research inputs. No invented individual bonds or historical derivatives. */
import { fredCsv, yahooChart, json, pmap, collapseToMonthly, BOND_DURATION, SPREAD_DURATION } from './_shared.js';
import { US_GRADES, CREDIT_PANEL, COUNTRIES, fetchCountryYield } from './_universe.js';
import {proxyIndex} from './_portfolioSeries.js';
import {fredVintage,treasuryAuctions,validDate,canadaSeries} from './_researchData.js';
import {normalizeAuction} from '../src/portfolio/treasury.js';
export const config = { runtime: 'nodejs' };
export const catalogue = [
 ...Object.entries(US_GRADES).map(([id,s])=>({id:`grade:${id}`,name:`US ${id}`,region:'namerica',rating:id,source:s.id,kind:'spread',duration:SPREAD_DURATION,currency:id==='EM_EUR'?'EUR':'USD'})),
 ...Object.entries(CREDIT_PANEL).filter(([id])=>!id.startsWith('US_')).map(([id,s])=>({id:`credit:${id}`,name:s.label,region:({EM_ASIA:'asia',EM_LATAM:'latam',EM_EMEA:'emea',EM_EUR:'europe'})[id]||'global',source:s.id,kind:'spread',duration:SPREAD_DURATION,currency:id==='EM_EUR'?'EUR':'USD'})),
 ...Object.entries(COUNTRIES).filter(([,s])=>s.yield).map(([iso,s])=>({id:`sovereign:${iso}`,name:`${s.name} 10Y`,source:s.yield,kind:'yield',duration:BOND_DURATION,iso,region:s.region,currency:s.fx?.ccy||'USD'})),
 ...['ANGL','EMB','LEMB','TLT','SHY','LQD','HYG'].map(symbol=>({id:`fund:${symbol}`,name:symbol,source:symbol,kind:'price',duration:null,currency:'USD'}))
];
export async function loadInstrument(spec,asOf=null) {
 if(asOf&&spec.id!=='sovereign:US')return {...spec,unavailable:'Public vintage mode supports US Treasury 10Y only. ICE credit history is restricted; fund/FX vintages are unavailable.'};
 const result = asOf?await fredVintage(spec.source,asOf):spec.iso==='CA'?await canadaSeries('BD.CDN.10YR.DQ.YLD'):spec.kind==='price' ? await yahooChart(spec.source,{adjusted:true}) : spec.iso ? await fetchCountryYield(COUNTRIES[spec.iso]) : await fredCsv(spec.source);
 if(result.unavailable || !result.rows?.length) return {...spec,unavailable:result.unavailable||'No observations'};
 const currentMonth=new Date().toISOString().slice(0,7);
 const rows=collapseToMonthly(result.rows).filter(r=>asOf?r.date.slice(0,7)<=asOf.slice(0,7):r.date.slice(0,7)<currentMonth);
 let rates=null,fx=null,dependencyStale=false;
 if(spec.kind==='spread') {
  const rr=asOf?await fredVintage('DGS10',asOf):await fetchCountryYield(COUNTRIES[spec.currency==='EUR'?'DE':'US']);
  if(!rr.rows?.length)return {...spec,unavailable:'Government rate component unavailable'};dependencyStale ||= !!rr.stale;
  rates=new Map(collapseToMonthly(rr.rows).map(r=>[r.date.slice(0,7),r.v]));
 }
 if(spec.currency!=='USD') {
  const cross=spec.iso?COUNTRIES[spec.iso].fx:COUNTRIES.DE.fx;
  if(!cross)return {...spec,unavailable:'Currency mapping missing'};
  const rr=spec.iso==='CA'?await canadaSeries('FXUSDCAD'):await yahooChart(cross.symbol,{cacheScope:"portfolio15y"});
  if(!rr.rows?.length)return {...spec,unavailable:'Currency history unavailable'};dependencyStale ||= !!rr.stale;
  fx={invert:cross.invert,rows:new Map(collapseToMonthly(rr.rows).map(r=>[r.date.slice(0,7),r.v]))};
 }
 let index;try{index=proxyIndex(rows,spec,rates,fx)}catch(error){return {...spec,unavailable:error.message}}
 const contractInputs=spec.kind==='price'?null:{interpretation:'Observed benchmark yield inputs for explicitly modeled bonds; not issuer coupons, maturity or execution quotes',yields:rows.filter(r=>!rates||rates.has(r.date.slice(0,7))).map(r=>({date:r.date,yieldPct:r.v+(rates?.get(r.date.slice(0,7))||0)}))};
 return {...spec,contractInputs,dataProvider:spec.iso==='CA'?'Bank of Canada Valet: BD.CDN.10YR.DQ.YLD + FXUSDCAD':spec.source,vintage:asOf,sourceKind:spec.kind,originalCurrency:spec.currency,kind:'price',currency:'USD',rows:index,stale:!!result.stale||dependencyStale,asOf:index.at(-1)?.date,
  interpretation:spec.kind==='spread'?'USD corporate total-return proxy: spread carry + government carry, constant proxy rate/spread durations; no explicit defaults':spec.kind==='yield'?'USD-converted rolling sovereign benchmark return proxy; constant duration, no explicit defaults':'USD adjusted-price return; source corporate-action adjustments included'};

}
export default async function handler(req,res) {
 try{
 const url=new URL(req.url,'http://localhost');
 if(url.searchParams.get('action')==='curve'){
  const ids=['DGS3MO','DGS1','DGS2','DGS5','DGS7','DGS10','DGS20','DGS30'];
  const data=await pmap(ids,3,async id=>({id,...await fredCsv(id)}));
  if(data.some(s=>s.unavailable))throw Error('Treasury curve history unavailable');
  return json(res,{status:'OK',series:data,source:'Federal Reserve H.15 via FRED; current revised history',fetchedAt:new Date().toISOString()});
 }
 if(url.searchParams.get('action')==='treasury'){
  const data=await treasuryAuctions(Number(url.searchParams.get('year'))),securities=[];let excluded=0;
  for(const row of data.rows){try{const s=normalizeAuction(row);if(s.issue>new Date().toISOString().slice(0,10)){excluded++;continue;}securities.push(s);}catch{excluded++;}}
  return json(res,{status:'OK',securities,excluded,year:data.year,source:data.source,fetchedAt:data.fetchedAt,stale:data.stale});
 }
 const vintage=url.searchParams.get('vintage');
 if(vintage&&(!validDate(vintage)||vintage>new Date().toISOString().slice(0,10)||new Date(Date.parse(vintage)+86400000).getUTCDate()!==1))return json(res,{status:'ERROR',why:'Vintage must be a completed month-end date'},400);
 const ids=(url.searchParams.get('ids')||'').split(',').filter(Boolean);
 if(!ids.length) return json(res,{status:'OK',catalogue});
 if(ids.length>12 || new Set(ids).size!==ids.length || ids.some(id=>!catalogue.some(s=>s.id===id))) return json(res,{status:'ERROR',why:'Choose 1–12 distinct supported instruments'},400);
 const selected=await pmap(ids,3,id=>loadInstrument(catalogue.find(s=>s.id===id),vintage));
 if(selected.some(s=>s.unavailable))return json(res,{status:'OK',vintage,selected,bills:[],notice:'Requested source coverage unavailable'});
 const bill=vintage?await fredVintage('DGS3MO',vintage):await fredCsv('DGS3MO');
 return json(res,{status:'OK',vintage,generated:new Date().toISOString(),selected,bills:bill.rows?collapseToMonthly(bill.rows):[],notice:'Monthly USD research proxies. Vintage mode uses ALFRED snapshots, not actual security prices. Treasury cashflows are a separate worksheet. Listed-option research is local-only; public overlays remain synthetic.'});
 }catch(error){return json(res,{status:'ERROR',why:error.message},503);}
}
