/** Pure monthly return-index construction. Never bridge missing source coverage. */
export function proxyIndex(rows,spec,rates=null,fx=null){
 const complete=rows.filter(row=>{const month=row.date.slice(0,7);return (!rates||rates.has(month))&&(!fx||fx.rows.has(month))});
 let value=100;const index=[];
 for(let i=0;i<complete.length;i++){
  const now=complete[i],previous=complete[i-1];
  if(!previous){index.push({date:now.date,v:value});continue;}
  const a=previous.date.slice(0,7),b=now.date.slice(0,7),ad=new Date(a+'-01'),bd=new Date(b+'-01');
  if((bd.getUTCFullYear()-ad.getUTCFullYear())*12+bd.getUTCMonth()-ad.getUTCMonth()!==1)throw Error('Source coverage has an interior missing month');
  let ret=spec.kind==='price'?now.v/previous.v-1:previous.v/1200-spec.duration*(now.v-previous.v)/100;
  if(rates)ret+=rates.get(a)/1200-spec.duration*(rates.get(b)-rates.get(a))/100;
  if(fx){const fr=fx.invert?fx.rows.get(a)/fx.rows.get(b):fx.rows.get(b)/fx.rows.get(a);ret=(1+ret)*fr-1;}
  if(!Number.isFinite(ret)||ret<=-1)throw Error('Return proxy outside valid range');
  value*=1+ret;index.push({date:now.date,v:value});
 }
 return index;
}
