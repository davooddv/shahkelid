import {createHash} from 'node:crypto';
import {one} from './db.ts';
import {metaCents} from './meta-execution.ts';

function fail(message:string):never{
 throw Object.assign(Error(message),{status:409});
}
export function metaBrief(ws:string,id:string,payload:any,cap?:number){
 const row=one("SELECT config FROM campaigns WHERE id=? AND workspace_id=? AND platform='meta' AND archived_at IS NULL",id,ws);
 if(!row)fail('Missing Meta campaign brief.');
 const config=JSON.parse(row.config),steps:any[]=payload.steps??[];
 const version=createHash('sha256').update(row.config).digest('hex');
 if(payload.meta_version&&version!==payload.meta_version)fail('Meta brief changed. Request a new proposal.');
 const kind=(s:any)=>s.tool?.replace(/^(?:mcp__meta-ads__|meta-ads__)/,'');
 const campaigns=steps.filter(s=>kind(s)==='ads_create_campaign');
 const sets=steps.filter(s=>kind(s)==='ads_create_ad_set');
 const ads=steps.filter(s=>kind(s)==='ads_create_ad');
 if(config.mode==='clone'||config.source_ref||campaigns.length!==1)fail('Use one new Meta campaign per brief.');
 const parent=campaigns[0];
 if(parent.params.source_campaign_id!=null||sets.some(s=>s.params.campaign_id!=='$'+parent.order+'.id')||
    ads.some(a=>!sets.some(s=>(a.params.ad_set_id??a.params.adset_id)==='$'+s.order+'.id')))
   fail('Every new ad set and ad must reference its parent from this build.');
 const daily=(step:any)=>{
   const p=step.params,values=[p.campaign_daily_budget,p.daily_budget].filter(v=>v!=null);
   if(p.lifetime_budget!=null||p.campaign_lifetime_budget!=null||values.length>1)fail('Use one daily budget per budget owner.');
   if(!values.length)return 0;
   if(!/^[1-9]\d*$/.test(String(values[0]))||!Number.isSafeInteger(Number(values[0])))fail('Use whole minor units.');
   return Number(values[0]);
 };
 const campaign=daily(parent),allocation=sets.map(daily),total=campaign+allocation.reduce((a,b)=>a+b,0);
 if(campaign&&allocation.some(Boolean)||!campaign&&(!sets.length||allocation.some(v=>!v)))fail('Use campaign budget or a budget for every ad set.');
 if(!total||metaCents(config.daily_budget)!==total||cap&&cap>0&&total/100>cap)fail('Combined Meta daily budget differs from the brief or exceeds the cap.');
 return {meta_brief:id,meta_version:version};
}
export function recheckMeta(ws:string,payload:any,cap?:number){
 if(payload.meta_brief)metaBrief(ws,payload.meta_brief,payload,cap);
}
