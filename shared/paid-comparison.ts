import type {AdChannel,Delivery,PeriodRead} from './ads-audit.ts';

function ratio(n:number,d:number){return d>0?n/d:null;}
function complete(c:Delivery){
  return !!c.currency&&!!c.event&&c.spend!=null&&c.results!=null&&c.clicks!=null&&c.results>=0&&c.spend>=0&&c.clicks>=0&&
    c.goal!=='awareness'&&c.goal!=='traffic';
}
function movement(row:Delivery,prior:Delivery){
  const before=ratio(prior.results!,prior.clicks!),after=ratio(row.results!,row.clicks!);
  const delta=row.results!-prior.results!;
  // Midpoint split allocates the interaction equally. This is an identity, not a causal model.
  const traffic=before!=null&&after!=null?(row.clicks!-prior.clicks!)*(before+after)/2:null;
  return {id:row.id,delta,priorRate:before,rate:after,clickContribution:traffic,rateContribution:traffic==null?null:delta-traffic};
}
function summary(rows:Delivery[]){
  const spend=rows.reduce((v,r)=>v+r.spend!,0),results=rows.reduce((v,r)=>v+r.results!,0);
  const mix:Record<string,number>={};
  const known=rows.every(r=>r.results===0||r.conversionMix);
  if(known)for(const r of rows)for(const [k,v] of Object.entries(r.conversionMix??{}))mix[k]=(mix[k]??0)+v;
  return {spend,results,cpa:ratio(spend,results),observedCategories:known?mix:null};
}
export function pairedEvidence(p:AdChannel,read:PeriodRead){
  if(read.accountMismatch||!read.previous?.length||!read.priorPeriod)return [];
  const previous=new Map(read.previous.map(c=>[c.id,c]));
  const groups=new Map<string,{current:Delivery[];prior:Delivery[]}>();
  for(const c of read.campaigns){
    const b=previous.get(c.id);
    if(!b||!complete(c)||!complete(b)||c.currency!==b.currency||c.event!==b.event||c.goal!==b.goal||
      c.attribution!==b.attribution||!(c.spend||b.spend||c.results||b.results))continue;
    // Google conversions are a platform count, not sales. Combine heterogeneous bidding goals only
    // when the measured categories reconcile for both windows and consist solely of lead actions.
    const leadOnly=(r:Delivery)=>!!r.conversionMix&&Object.keys(r.conversionMix).length>0&&
      Object.keys(r.conversionMix).every(k=>['PHONE_CALL_LEAD','REQUEST_QUOTE','SUBMIT_LEAD_FORM'].includes(k));
    const key=JSON.stringify([c.currency,c.attribution,p==='google_ads'&&leadOnly(c)&&leadOnly(b)?'observed_lead_actions':[c.goal,c.event]]);
    if(!groups.has(key))groups.set(key,{current:[],prior:[]});
    const group=groups.get(key)!;group.current.push(c);group.prior.push(b);
  }
  return [...groups.values()].map(({current,prior})=>{
    const from=summary(prior),to=summary(current);
    const rows=current.map((c,i)=>movement(c,prior[i])).sort((a,b)=>a.delta-b.delta);
    const loss=from.results-to.results;
    const largest=rows[0].delta<0?rows[0]:null;
    const events=[...new Set(current.map(c=>c.event))];
    return {event:events.length===1?events[0]:'Google lead actions',currency:current[0].currency,
      before:from,after:to,matched:rows.length,ids:rows.slice(0,20).map(v=>v.id),
      cpaChange:from.cpa&&to.cpa!=null?to.cpa/from.cpa-1:null,
      largestLoss:largest?{...largest,shareOfNetLoss:loss>0?-largest.delta/loss:null}:null};
  }).sort((a,b)=>b.after.spend-a.after.spend);
}

export function spendGaps(read:PeriodRead){
  const sums=new Map<string,number>(),unknown=new Set<string>();
  const parents=new Map(read.campaigns.map(c=>[c.id,c]));
  for(const a of read.ads){
    if(a.spend==null||!a.currency||parents.get(a.campaign)?.currency!==a.currency)unknown.add(a.campaign);
    else sums.set(a.campaign,(sums.get(a.campaign)??0)+a.spend);
  }
  return read.campaigns.flatMap(c=>{
    const ads=sums.get(c.id);
    if(c.spend==null||ads==null||unknown.has(c.id)||Math.abs(c.spend-ads)<=0.015)return [];
    return [{id:c.id,currency:c.currency,campaignSpend:c.spend,adSpend:ads,gap:c.spend-ads}];
  }).sort((a,b)=>Math.abs(b.gap)-Math.abs(a.gap));
}
