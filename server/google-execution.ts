// One approved Google campaign edit. No agent-supplied query, tool name or mutation body.
import { createHash } from 'node:crypto';
import { db,exec,kvGet,kvSet,now,one,uid,workspace } from './db.ts';
import { connectAuthorization,runComposioTool } from './composio-connect.ts';
import {validateKeywords,executeKeywords} from './google-keywords.ts';
import {editType,validateEdit,executeEdit} from './google-edits.ts';
import {validateFormat,channel} from './google-formats.ts';
import { createCampaign, validateBuild, checkSearchBrief } from './google-search-build.ts';
import { budgetGuard } from './policy.ts';

type Business = {id:string; site_url?:string|null; settings?:Record<string,any>};
const customer=(w:Business)=>String(w.settings?.google_ads_customer_id??'').replace(/[- ]/g,'');
/** The selected Google Ads customer, or null while none is selected. */
export const googleCustomer=(w:Business)=>/^\d{10}$/.test(customer(w))?customer(w):null;
const key=(id:string)=>'approved_google_writes_'+id;
export function setGoogleEdits(w:Business,on:boolean) {
  kvSet(key(w.id),on ? {customer:customer(w),version:uid('gate')} : null);
}
function binding(w:Business) {
  const grant=connectAuthorization(w.id), account=grant?.accounts?.googleads;
  return grant && account ? createHash('sha256').update(JSON.stringify([w.id,customer(w),grant.id,account])).digest('hex') : '';
}
/** The account is selected and signed in, so an exact change can be prepared and checked with Google even while applying is off. */
export const googleBound=(w:Business)=>/^\d{10}$/.test(customer(w))&&!!binding(w);
export function googleAccess(w:Business) {
  const gate=kvGet<{customer:string;version:string}|null>(key(w.id),null);
  const on=!!gate && gate.customer===customer(w);
  const reason=!on?'Approved Google edits are off for this business.':
    !/^\d{10}$/.test(customer(w))?'Select a Google Ads customer ID.':
    !binding(w)?'Sign in to Composio for this business and check the matching Google Ads account.':
    one("SELECT enabled FROM agent_config WHERE workspace_id=? AND agent_id='executor'",w.id)?.enabled===0?'Enable the Execution Operator.':null;
  return {on,reason,version:gate?.version};
}
/** Why a change cannot be prepared for one click. While applying is off it is still prepared and tested; only Apply stays locked. */
export const googlePrepare=(w:Business)=>googleBound(w)?null:
  !/^\d{10}$/.test(customer(w))?'Select a Google Ads customer ID.':'Sign in to Composio for this business and check the matching Google Ads account.';
const fail=(msg:string):never=>{throw Object.assign(new Error(msg),{status:409});};
function micros(amount:string) {
  if(typeof amount!=='string'|| !/^\d{1,9}(\.\d{1,6})?$/.test(amount)||Number(amount)<=0) fail('Specify a positive daily amount in account currency.');
  return String(Math.round(Number(amount)*1e6));
}
function searchBrief(wsId:string,briefId:string){
  const brief=one("SELECT config FROM campaigns WHERE id=? AND workspace_id=? AND platform='google_ads' AND archived_at IS NULL",briefId,wsId);
  if(!brief)fail('Missing campaign brief.');
  return {config:JSON.parse(brief.config),version:createHash('sha256').update(brief.config).digest('hex')};
}
export function googlePlan(w:Business,type:string,p:any) {
  const id=p?.entity?.id, change=p?.changes?.[0], cid=customer(w);
  if (!/^\d{10}$/.test(cid) || p?.google_customer!==cid || p?.google_binding!==binding(w) || !p.google_binding)
    fail('The proposal needs a fresh read of the selected Google Ads account. Request a new proposal.');
  if(type==='create_campaign_structure'){
    if(p.execution!=='api'||Object.keys(p).some(k=>!['google_search','google_format','search_brief','brief_version','google_customer','google_binding','execution','currency','notes','rollback','files'].includes(k)))
      fail('Use one typed campaign build and optional notes or rollback.');
    if(!!p.google_search===!!p.google_format)fail('Choose exactly one build.');
    if(!p.search_brief)fail('Missing campaign brief.');
    const brief=searchBrief(w.id,p.search_brief);
    if(brief.version!==p.brief_version)fail('The campaign brief changed. Request a fresh review.');
    if(p.google_format){
      const build=validateFormat(p.google_format,w.settings,brief.config);
      if(p.currency!==build.currency)fail('Check the approved currency.');
      return {cid,build};
    }
    const build=validateBuild(p.google_search,w.settings);
    checkSearchBrief(brief.config,build);
    if(p.currency!==build.currency)fail('Check the approved currency.');
    return {cid,build};
  }
  if(p.google_keywords){
    const keywords=validateKeywords(p,type);
    return {cid,id:keywords.campaign,keywords};
  }
  if(p.google_edit){
    const edit=validateEdit(p,type,w.settings);
    return {cid,id:edit.campaign,edit};
  }
  if(p.google_search||p.google_format) fail('Request a separate Search build.');
  if(p.entity?.level!=='campaign'|| typeof id!=='string'|| !/^[1-9]\d{0,19}$/.test(id)|| !Array.isArray(p.changes)||p.changes.length!==1||!change||p.steps?.length||p.files?.length)
    fail('Only one campaign setting can be applied. Use google_edit for changes inside a campaign, or Editor for anything it does not cover.');
  const budget=type==='update_budget'&&change.field==='daily_budget';
  const pause=type==='pause_entity'&&change.field==='status'&&change.from==='ENABLED'&&change.to==='PAUSED';
  const enable=type==='activate_entity'&&change.field==='status'&&change.from==='PAUSED'&&change.to==='ENABLED';
  if(!budget&&!pause&&!enable) fail('For a campaign itself use one change: type update_budget with field daily_budget, type pause_entity with status ENABLED to PAUSED, or type activate_entity with status PAUSED to ENABLED.');
  const from=budget?micros(change.from):change.from,to=budget?micros(change.to):change.to;
  if(from===to) fail('Nothing has changed.');
  if(budget&&(!/^[A-Z]{3}$/.test(p.currency)||p.currency!==w.settings?.currency)) fail('Set the account currency and request a fresh budget proposal.');
  const over=budgetGuard({platform:'google_ads',type,payload:p},w.settings?.guardrails??{});
  if(over) fail(over);
  return {id,cid,budget,from,to,change};
}
/** The action type a typed Google change belongs to. The change itself decides it, so a different word never costs another round. */
export function googleType(p:any):string|null {
  if(p?.google_edit)return editType(p.google_edit);
  if(p?.google_keywords)return p.google_keywords.mode==='pause'?'pause_keywords':'create_keywords';
  const c=p?.entity?.level==='campaign'&&p.changes?.length===1?p.changes[0]:null;
  if(c?.field==='daily_budget')return 'update_budget';
  if(c?.field==='status'&&c.from==='ENABLED'&&c.to==='PAUSED')return 'pause_entity';
  if(c?.field==='status'&&c.from==='PAUSED'&&c.to==='ENABLED')return 'activate_entity';
  return null;
}
export function googleProposal(w:Business,type:string,p:any) {
  const payload={...p,...(type==='create_campaign_structure'?{brief_version:searchBrief(w.id,p.search_brief).version}:{}),google_customer:customer(w),google_binding:binding(w),currency:w.settings?.currency};
  googlePlan(w,type,payload);
  return payload;
}

type Call=(tool:string,args:any,write?:boolean)=>Promise<any>;
/** Google's own words for a refusal, so the owner sees what to correct. */
function reasons(value:any,found=new Set<string>(),depth=0):string[] {
  if(typeof value==='string'&&depth&&/^\s*[{[]/.test(value)){try{return reasons(JSON.parse(value),found,depth+1);}catch{/* plain text */}}
  if(value&&typeof value==='object'&&depth<9)for(const [k,v] of Object.entries(value)){
    if(/^(message|error)$/.test(k)&&typeof v==='string'&&v.trim()&&!/^\s*[{[]/.test(v))found.add(v.replace(/\s+/g,' ').trim().slice(0,240));
    else reasons(v,found,depth+1);
  }
  return [...found];
}
function answer(envelope:any) {
  const item=envelope.results?.[0],result=item?.response??item;
  if(!result || envelope.results?.length !== 1 || [envelope,item,result,result.data].some(x =>
    x?.error || x?.successful === false || x?.success === false || x?.partialFailureError || x?.partial_failure_error)) {
    const said=reasons(envelope).slice(0,4).join(' · ');
    fail('Google Ads rejected the request.'+(said?' '+said:''));
  }
  return result.data??result;
}
/** Reads, checks with Google, writes once and reads back. The caller decides whether a write may leave. */
async function perform(w:Business,plan:ReturnType<typeof googlePlan>,p:any,call:Call,created:(id:string)=>void):Promise<string> {
  const {id,cid,budget,from,to,change,build,keywords,edit}=plan;
  const read=async()=>{
    const fields=budget?', campaign_budget.resource_name, campaign_budget.amount_micros, campaign_budget.explicitly_shared, campaign_budget.reference_count, campaign_budget.period':'';
    const result=await call('GOOGLEADS_SEARCH_GAQL',{query:'SELECT customer.id, customer.currency_code, campaign.id, campaign.status'+fields+' FROM campaign WHERE campaign.id = '+id+' LIMIT 1'});
    const row=result.results?.[0];
    if(result.results?.length!==1||String(row?.customer?.id)!==cid||String(row?.campaign?.id)!==id||!['PAUSED','ENABLED'].includes(row.campaign.status)) fail('Could not confirm campaign.');
    if(!budget) return {value:row.campaign.status,resource:'customers/'+cid+'/campaigns/'+id};
    const b=row.campaignBudget??row.campaign_budget,resource=b?.resourceName??b?.resource_name;
    if((row.customer.currencyCode??row.customer.currency_code)!==p.currency||!new RegExp('^customers/'+cid+'/campaignBudgets/[0-9]+$').test(resource)||
       (b?.explicitlyShared??b?.explicitly_shared)!==false||Number(b.referenceCount??b.reference_count)!==1||b.period!=='DAILY')
      fail('Only a confirmed non-shared daily budget can be edited.');
    return {value:String(b.amountMicros??b.amount_micros),resource};
  };
    if(keywords){
      return await executeKeywords(cid,keywords,call);
    }else if(edit){
      return await executeEdit(cid,edit,{currency:p.currency,site:w.site_url},call);
    }else if(build){
      const campaignId=await createCampaign(cid,build,call,created);
      return 'Verified PAUSED '+('type' in build?channel[build.type]:'Search')+' campaign '+campaignId+' · '+build.daily_budget+' '+build.currency+'/day · '+('groups' in build?build.groups.length:1)+' group(s)';
    }else{
    const before=await read();
    if(before.value!==from) fail('Live value changed.');
    const operation=budget?{update:{resource_name:before.resource,amount_micros:to},update_mask:'amount_micros'}:
      {operation_type:'update',update:{resource_name:before.resource,status:to.toLowerCase()}};
    const tool=budget?'GOOGLEADS_MUTATE_CAMPAIGN_BUDGETS':'GOOGLEADS_MUTATE_CAMPAIGNS';
    const request={operations:[operation],partial_failure:false};
    await call(tool,{...request,validate_only:true});
    const live=await read();
    if(live.resource!==before.resource||live.value!==from) fail('Live value changed.');
    await call(tool,{...request,validate_only:false},true);
    const after=await read();
    if(after.value!==to || after.resource!==before.resource) fail('Verification failed.');
    return 'Verified campaign '+id+' · '+change.field+' '+change.from+' → '+change.to+(budget?' '+p.currency:'');
    }
}

export async function executeGoogle(a:any,p:any,notify:(run:{id:string;status:string})=>void) {
  const wsId=a.workspace_id, w=workspace(wsId)!;
  const gate=googleAccess(w);
  if(gate.reason) fail(gate.reason);
  const plan=googlePlan(w,a.type,p),{cid}=plan;
  let campaignId:string|undefined=plan.id;
  const run=uid('run'),start=now(),account=connectAuthorization(wsId)!.accounts.googleads;
  db.exec('BEGIN IMMEDIATE');
  try {
    const claimed=exec("UPDATE actions SET status='executing',exec_run_id=? WHERE workspace_id=? AND id=? AND platform='google_ads' AND type=? AND status='approved' AND hash=? AND payload=?",
      run,wsId,a.id,a.type,a.hash,JSON.stringify(p));
    if(!claimed.changes) fail('This approval has changed or was already claimed.');
    exec("INSERT INTO runs(id,workspace_id,agent_id,trigger,mode,status,action_id,created_at,started_at) VALUES (?,?,'executor','approval','execute','running',?,?,?)",run,wsId,a.id,start,start);
    db.exec('COMMIT');
  }catch(e){db.exec('ROLLBACK');throw e;}
  notify({id:run,status:'running'});
  let submitted=false, success=false, summary='';
  const check=(write:boolean)=>{
    const current=workspace(wsId);
    if(!current||binding(current)!==p.google_binding) fail('Account changed.');
    if(write) {
      const currentGate=googleAccess(current!);
      if(currentGate.reason||currentGate.version!==gate.version||
        !one("SELECT 1 FROM actions WHERE id=? AND status='executing' AND exec_run_id=? AND hash=? AND payload=?",a.id,run,a.hash,JSON.stringify(p))) fail('Approval or access changed.');
      googlePlan(current!,a.type,p);
    }
  };
  const call=async(tool_slug:string,args:any,write=false)=>{
    const envelope=await runComposioTool(wsId,{tool_slug,account,arguments:{customer_id:cid,...args}},()=>{check(write);if(write)submitted=true;});
    check(false);
    return answer(envelope);
  };
  try {
    summary=await perform(w,plan,p,call,value=>{campaignId=value;});
    success=true;
  } catch(e:any) {
    summary=submitted?'Write attempted. Result unconfirmed. Inspect Google Ads before further changes.':
      'No change sent. '+String(e?.message??'Check Google permissions and campaign settings.').slice(0,900);
  }
  const end=now();
  db.exec('BEGIN IMMEDIATE');
  try {
    exec("UPDATE actions SET status=?,result=?,applied_at=? WHERE id=? AND exec_run_id=?",success?'done':'failed',JSON.stringify({success,summary,platform_ids:campaignId?[campaignId]:[],verification:success?'Confirmed by live read-back.':null}),success?end:null,a.id,run);
    exec('UPDATE runs SET status=?,finished_at=?,summary=?,error=? WHERE id=?',success?'succeeded':'failed',end,summary,success?null:summary,run);
    exec("INSERT INTO reports(id,workspace_id,run_id,agent_id,department,kind,title,summary,markdown,created_at) VALUES (?,?,?,'executor','exec','report',?,?,?,?)",uid('rep'),wsId,run,'Google Ads · '+(campaignId??'Campaign build'),summary,summary,end);
    db.exec('COMMIT');
  }catch(e){db.exec('ROLLBACK');throw e;}
  notify({id:run,status:success?'succeeded':'failed'});
  return {run_id:run,success,summary};
}

const REHEARSED=Symbol('rehearsed');
/** The whole path of one proposal up to the write: same account checks, same live values, and Google's own validation of the exact request.
 * The write itself is never sent, so this works before approval and while applying is off. */
export async function checkGoogle(a:any,p:any):Promise<{ok:boolean;summary:string}> {
  const w=workspace(a.workspace_id)!,plan=googlePlan(w,a.type,p),account=connectAuthorization(w.id)!.accounts.googleads;
  let checked=false;
  try {
    await perform(w,plan,p,async(tool_slug,args,write=false)=>{
      if(write)throw REHEARSED;
      const changes=tool_slug!=='GOOGLEADS_SEARCH_GAQL';
      if(changes&&args.validate_only!==true)fail('This check never sends a change.');
      const envelope=await runComposioTool(w.id,{tool_slug,account,arguments:{customer_id:plan.cid,...args}},()=>{
        if(binding(workspace(w.id)!)!==p.google_binding)fail('Account changed.');
      });
      const data=answer(envelope);
      if(changes)checked=true;
      return data;
    },()=>{});
  } catch(e:any) {
    if(e===REHEARSED&&checked)return {ok:true,summary:'Google accepted this exact change in a test. Nothing was changed in the account.'};
    return {ok:false,summary:'Google did not accept this change in a test. Nothing was changed. '+String(e?.message??'Check the connection.').slice(0,900)};
  }
  return {ok:false,summary:'The check could not finish. Nothing was changed.'};
}
