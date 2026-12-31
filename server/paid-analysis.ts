import {z} from 'zod';

export const copyInputs={
  variants:z.array(z.object({text:z.string().min(1).max(5000),limit:z.number().int().positive().max(5000)})).min(1).max(150)
};
export function measureCopy(input:unknown){
  const {variants}=z.object(copyInputs).parse(input);
  return variants.map(({text,limit},index)=>{
    const characters=Array.from(text).length;
    return {index,characters,limit,over:Math.max(0,characters-limit)};
  });
}

const quantity=z.number().finite().nonnegative().max(Number.MAX_SAFE_INTEGER);
const period=z.strictObject({
  start:z.iso.date(),end:z.iso.date(),spend:quantity,impressions:quantity.int(),clicks:quantity.int(),
  results:quantity,conversion_value:quantity.optional(),
  attribution:z.string().trim().min(1),conversion:z.string().trim().min(1)
});
export const analysisInputs={
  entity:z.string().trim().min(1),source:z.string().trim().min(1),currency:z.string().regex(/^[A-Z]{3}$/),
  mature_through:z.iso.date().describe('Last complete account-local date after the measured conversion delay.'),
  tracking_trusted:z.boolean(),previous:period,current:period
};
const schema=z.strictObject(analysisInputs);
const ratio=(a:number,b:number)=>b>0?a/b:null;
type Rates=Record<'spend'|'results'|'impressions'|'clicks'|'cpm'|'ctr'|'cpc'|'cvr'|'cpa'|'roas',number|null>;
function metrics(p:z.infer<typeof period>):Rates{
  return {spend:p.spend,results:p.results,impressions:p.impressions,clicks:p.clicks,
    cpm:ratio(p.spend*1000,p.impressions),ctr:ratio(p.clicks,p.impressions),cpc:ratio(p.spend,p.clicks),
    cvr:ratio(p.results,p.clicks),cpa:ratio(p.spend,p.results),roas:p.conversion_value===undefined?null:ratio(p.conversion_value,p.spend)};
}
export function comparePaid(input:unknown){
  const a=schema.parse(input),p=a.previous,c=a.current;
  const duration=(v:typeof p)=>Date.parse(v.end)-Date.parse(v.start);
  if(duration(p)<0||duration(c)!==duration(p)||p.end>=c.start)
    throw Error('Use two ordered, non-overlapping windows of the same length.');
  const warnings:string[]=[];
  if(!a.tracking_trusted)warnings.push('Tracking unverified');
  if(c.end>a.mature_through)warnings.push('Incomplete conversion window');
  if(p.conversion!==c.conversion||p.attribution!==c.attribution)warnings.push('Conversion or attribution changed');
  const previous=metrics(p),current=metrics(c);
  const changes:Record<string,number|null>={};
  for(const key of Object.keys(previous) as (keyof typeof previous)[]){
    const from=previous[key],to=current[key];
    if(warnings.length&&['results','cvr','cpa','roas'].includes(key)){
      previous[key]=current[key]=changes[key]=null;
    }else changes[key]=from&&to!=null?(to/from-1)*100:null;
  }
  // CPA ratio = CPM ratio × inverse CTR ratio × inverse CVR ratio.
  const factors=previous.cpa&&current.cpa&&previous.ctr&&current.ctr&&previous.cvr&&current.cvr&&previous.cpm&&current.cpm
    ? {cpm:current.cpm/previous.cpm,inverse_ctr:previous.ctr/current.ctr,inverse_cvr:previous.cvr/current.cvr}:null;
  return {entity:a.entity,source:a.source,currency:a.currency,days:duration(p)/86400000+1,
    windows:[[p.start,p.end],[c.start,c.end]],previous,current,change_pct:changes,cpa_factors:factors,warnings,
    interpretation:'Rates are fractions. Factors above 1 increase CPA. Arithmetic only, no causal attribution. Null is unavailable.'};
}

/** A comparison that shows a clearly dearer result over a mature window, in one line; null when it does not. */
export function worsened(r:ReturnType<typeof comparePaid>){
  const was=r.previous.cpa,is=r.current.cpa;
  if(r.warnings.length||r.days<14||!was||(r.previous.results??0)<15)return null;
  const stopped=r.current.results===0&&(r.current.spend??0)>=(r.previous.spend??0)/2;
  if(!stopped&&!(is&&is/was>=1.25))return null;
  return `${r.entity}: cost per result ${was.toFixed(2)} to ${stopped?'no result':is!.toFixed(2)} ${r.currency} (${r.windows[0].join(' to ')} against ${r.windows[1].join(' to ')})`;
}
export const holdInput=z.array(z.object({
  cause:z.string().trim().min(10).max(300).describe('One of the largest causes of the loss, with its figures.'),
  smallest_step:z.string().trim().min(10).max(300).describe('The smallest reversible step against this cause: entity, field, current and new value.'),
  why_not_now:z.string().trim().min(30).max(500).describe('What this step would lose or break if taken today, with figures. "Needs more data", a missing owner target or missing CRM data alone is not a reason.'),
  act_when:z.string().trim().min(10).max(300).describe('The measured condition and date at which the step is proposed.'),
})).max(6);
/** Why a review of a worse account cannot be filed yet; null when it proposes a step or argues each hold. */
export function holdProblem(worse:string[],proposals:number,hold:z.infer<typeof holdInput>|undefined){
  if(!worse.length||proposals>0||(hold?.length??0)>=3)return null;
  return `Not saved. Your own comparison shows a materially worse result (${worse.slice(0,3).join('; ')}) and this review proposes nothing. `
    +'Go through the three largest causes. Where a small reversible step follows from the figures (a budget step inside the limit, a safe negative, a new paused ad, a page fix, a paused new keyword), queue it with propose_action and its check and rollback; use manual execution when edits are off. '
    +'If no step is right for a cause, file it in hold: cause, smallest_step, why_not_now, act_when. Three are needed when nothing is proposed. Then save the report again.';
}
