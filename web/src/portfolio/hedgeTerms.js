/** Read terms from the actual ledger. Future roll prices must not leak one arbitrary scenario. */
export function hedgeTerms(replay,cfg,dates,vol,rate,{knownMonths=dates.length-1,calibrationEnd=null,requestedStart=null}={}){
 return {
  basis:'USD value of the entire invested basket, excluding cash and hedge assets; not a listed option or per-bond strike',
  requestedStart,openingDate:dates[0],endDate:dates.at(-1),horizon:dates.length-1,
  capital:cfg.capital,investment:replay.ledger[0].underlying,coveragePct:cfg.coverage,
  putDistancePct:cfg.putDistance,callDistancePct:cfg.callDistance,rollMonths:cfg.hedgeMonths||dates.length-1,
  annualVolatility:vol,annualCashRate:rate,calibrationEnd,feeBps:cfg.feeBps,
  initialCash:replay.cash,initialFreeCash:replay.ledger[0].freeCash,initialCollateral:replay.ledger[0].collateral,
  reserve:cfg.capital*cfg.reserve/100,premiumBudget:cfg.capital*cfg.premiumBudget/100,marginBudget:cfg.capital*cfg.marginBudget/100,
  schedule:replay.rollEvents.map(e=>{
   const known=e.month===0||e.month<=knownMonths;
   return {month:e.month,openingDate:dates[e.month],expiryDate:dates[e.expiry],termMonths:e.expiry-e.month,
    valuation:e.month===0?'Specified opening holdings':known?'Historical proxy holdings':'Depends on future VAR path',
    underlying:known?e.underlying:null,putStrike:known?e.putStrike:null,callStrike:known?e.callStrike:null,
    putPremium:known?e.putPremium:null,callPremium:known?e.callPremium:null,
    netPremiums:known?e.premiums:null,fees:known?e.fees:null,futuresEntry:known?e.futuresEntry:null};
  })
 };
}
