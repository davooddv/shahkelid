import { randomUUID,createHash } from 'node:crypto';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { db, now, one, all, exec, J, workspace } from './db.ts';
import { accountId,source,googleConnector,metaResult } from './paid.ts';
import { metaConnector } from './project-connectors.ts';
import { connectorTransport } from './connector-transport.ts';
import { metaEntities } from './meta-entities.ts';
import { metaReadEnabled } from './meta-access.ts';
import { metaConnectionStatus } from './meta-connection.ts';
import { composioRead,COMPOSIO_TOOLS } from './connection-setup.ts';
import { connectAuthorization } from './composio-connect.ts';
import { shift } from './performance.ts';
import { conversionGoal,objective,reconciles,type Delivery,type WindowDays,type PeriodRead,type ReportChannel,type AdChannel } from '../shared/ads-audit.ts';

type Business=NonNullable<ReturnType<typeof workspace>>;
export const channels:AdChannel[]=['meta','google_ads'];
export const daysFor=(value:unknown):WindowDays=>Number(value)===1?1:Number(value)===30?30:Number(value)===90?90:7;
const lifetime=5*60_000;
const flight=new Map<string,Promise<PeriodRead>>();
db.exec('CREATE TABLE IF NOT EXISTS ad_performance(workspace_id TEXT,platform TEXT,days INTEGER,binding TEXT NOT NULL,data TEXT NOT NULL,PRIMARY KEY(workspace_id,platform,days))');
const numeric=(v:any):number|null=>metaResult(v);
const clean=(v:unknown)=>typeof v==='string'?v.trim().slice(0,320):'';
const identifier=(v:unknown)=>{
  if(!/^\d+$/.test(String(v))||typeof v==='number'&&!Number.isSafeInteger(v))throw Error('Invalid provider identifier');
  return String(v);
};
const thumbnail=(v:unknown)=>{
  if(typeof v!=='string'||v.length>3000)return;
  const u=URL.parse(v);
  if(u&&u.protocol==='https:'&&!u.username&&!u.password&&!u.port&&/(^|\.)(fbcdn\.net|fbsbx\.com|googleusercontent\.com|gstatic\.com)$/i.test(u.hostname))return u.href;
};
function checked(body:any,id:string){
  if(!body||body.error||body.success===false||body.successful===false||body.truncated||
     [body.account_id,body.ad_account_id].some(v=>v!=null&&String(v).replace(/^act_/,'')!==id))throw Error('Unconfirmed provider response');
}
export function binding(w:Business,platform:AdChannel){
  const via=source(w,platform),id=accountId(w,platform);
  const identity=via==='Composio'?connectAuthorization(w.id)?.accounts.googleads:
    platform==='meta'?metaConnector(w):googleConnector(w);
  const key=createHash('sha256').update(JSON.stringify(['report-v3',w.settings[platform+'_lag_days'],w.settings.alert_ignore_days,w.cwd,platform,id,via,identity,w.settings.currency,w.settings.goal,
    w.settings.ads_conversion_event,w.settings.report_profile,w.settings.ads_timezone,w.settings.timezone,platform==='meta'?metaConnectionStatus(w).accounts?.find(a=>a.id===id)?.timezone:null])).digest('hex');
  return {via,id,key};
}
export function normalizeDelivery(w:Business,platform:AdChannel,level:'campaign'|'ad'|'adset',rows:any[],currency?:string):Delivery[]{
  const meta=platform==='meta',account=accountId(w,platform),seen=new Set<string>();
  if(!account||!Array.isArray(rows)||rows.length>10000)throw Error('Incomplete report');
  return rows.map(r=>{
    checked(r,account);
    const c=meta?r:r.campaign;
    const adGroup=r.adGroupAd??r.ad_group_ad;
    const ad=meta?r:adGroup?.ad;
    const item=level==='ad'?ad:c;
    const id=identifier(item?.id),groupId=level==='ad'&&!meta?identifier(r.adGroup?.id??r.ad_group?.id):'';
    const key=groupId?groupId+'~'+id:id;
    if(seen.has(key))throw Error('Duplicate row');
    seen.add(key);
    const campaign=level==='campaign'?id:meta?(r.campaign_id||r.campaign?.id?identifier(r.campaign_id??r.campaign.id):''):identifier(c?.id);
    const metrics=r.metrics??r.insights??r;
    const unit=meta?metrics.amount_spent?.unit??r.account_currency:r.customer?.currencyCode??r.customer?.currency_code;
    if((!meta&&String(r.customer?.id)!==account)||(unit&&currency&&unit!==currency)||
       (meta&&unit&&r.account_currency&&unit!==r.account_currency))throw Error('Provider identity mismatch');
    const event=clean(metrics.results?.indicator??r.result_type)||(!meta?'Conversions':'');
    const goalSource=objective(event)!=='results'?'event' as const:objective(c?.objective,c?.campaignObjective,r.optimization_goal)!=='results'?'campaign' as const:'business' as const;
    const stated=objective(event,c?.objective,c?.campaignObjective,r.optimization_goal,w.settings.ads_conversion_event,
      w.settings.report_profile?.metric,w.settings.goal);
    // Google only reports conversions as results, so a goal written as visits or reach must not rename them.
    const goal=!meta&&(stated==='traffic'||stated==='awareness')?'results':stated;
    const micros=numeric(metrics.costMicros??metrics.cost_micros);
    const base=meta?numeric(metrics.results):numeric(metrics.conversions);
    const purchases=numeric(metrics.omni_purchase??metrics.purchases??metrics.purchase)??(objective(event)==='sales'?base:null);
    const leads=numeric(metrics.leads??metrics.lead)??(objective(event)==='leads'?base:null);
    const messages=numeric(metrics['actions:onsite_conversion.messaging_conversation_started_7d']??metrics.messaging_conversations_started??metrics.messages)??(objective(event)==='messages'?base:null);
    const results=base??(goal==='leads'?leads:goal==='messages'?messages:goal==='sales'?purchases:null);
    const creative=r.creative??{};
    const rsa=ad?.responsiveSearchAd??ad?.responsive_search_ad;
    const copy=clean(creative.title??creative.body??r.headline??rsa?.headlines?.[0]?.text);
    const name=clean(item.name)||copy||id;
    const state=clean((meta?r.effective_status:level==='ad'?adGroup?.status:c.status)??r.status).toUpperCase()||'UNKNOWN';
    return {id:key,name,state,campaign,campaignName:level==='campaign'?name:clean(meta?r.campaign_name??r.campaign?.name:c.name),
      groupId:level==='adset'?id:clean(r.adset_id)||groupId,attribution:clean(r.attribution_setting),optimization:clean(r.optimization_goal),
      reach:numeric(metrics.reach),landingViews:numeric(metrics.landing_page_view),
      group:clean(meta?r.adset_name??r.ad_set_name:r.adGroup?.name??r.ad_group?.name),event,goal,goalSource,
      creative:clean(r.creative_id??creative.id),preview:thumbnail(creative.image_url)??thumbnail(creative.thumbnail_url??r.thumbnail_url),copy,
      currency:/^[A-Z]{3}$/.test(unit??currency)?unit??currency!:null,
      spend:meta?numeric(metrics.amount_spent??metrics.spend):micros===null?null:micros/1e6,
      impressions:numeric(metrics.impressions),clicks:numeric(meta?metrics.link_click??metrics.inline_link_clicks:metrics.clicks),
      frequency:numeric(metrics.frequency),results,value:numeric(meta?metrics.omni_purchase_values??metrics.purchase_conversion_value??metrics.purchase_value:metrics.conversionsValue??metrics.conversions_value),
      leads,messages,purchases};
  }).sort((a,b)=>(b.spend??-1)-(a.spend??-1));
}

function dates(zone:string,days:WindowDays,lag=0){
  if(!Number.isInteger(lag)||lag<0||lag>90)throw Error('Invalid conversion delay');
  const today=new Intl.DateTimeFormat('sv-SE',{timeZone:zone,year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
  const end=days===1?today:shift(today,-1-lag),start=shift(end,1-days);
  return {current:{since:start,until:end},prior:{since:shift(start,-days),until:shift(start,-1)}};
}
type Range={since:string;until:string};
const period=(r:Range)=>r.since===r.until?r.since:r.since+' – '+r.until;
type Call=(args:Record<string,unknown>)=>Promise<any>;
/** Only publish category counts that reconcile with the same campaign and window. */
export function attachConversions(campaigns:Delivery[],rows:any[],id:string){
  const found=new Map<string,Map<string,number>>();
  for(const row of rows){
    const campaign=String(row?.campaign?.id??'');
    const category=row?.segments?.conversionActionCategory??row?.segments?.conversion_action_category;
    const value=numeric(row?.metrics?.conversions);
    if(String(row?.customer?.id)!==id||!/^\d+$/.test(campaign)||typeof category!=='string'||!/^[A-Z][A-Z_0-9]{0,80}$/.test(category)||value==null)return;
    const items=found.get(campaign)??new Map<string,number>();
    if(items.has(category))return;
    items.set(category,value);found.set(campaign,items);
  }
  for(const c of campaigns){
    const items=found.get(c.id);
    if(!items||c.results==null)continue;
    const total=[...items.values()].reduce((a,b)=>a+b,0);
    if(Math.abs(total-c.results)<0.0001)c.conversionMix=Object.fromEntries(items);
  }
}
/** The conversion categories each campaign is set to optimise for. */
export function googleTargets(goals:any[],id:string){
  const categories=new Map<string,Set<string>>();
  for(const entry of goals){
    const g=entry?.campaignConversionGoal??entry?.campaign_conversion_goal;
    const key=String(entry?.campaign?.id);
    if(!/^\d+$/.test(key)||g?.biddable!==true||!clean(g.category)||entry.customer&&String(entry.customer.id)!==id)continue;
    if(!categories.has(key))categories.set(key,new Set());
    categories.get(key)!.add(clean(g.category));
  }
  return categories;
}
/** The conversion categories each campaign really received. */
export function googleCounted(rows:any[]){
  const found=new Map<string,Set<string>>();
  for(const row of rows){
    const key=String(row?.campaign?.id),category=clean(row?.segments?.conversionActionCategory??row?.segments?.conversion_action_category);
    if(!/^\d+$/.test(key)||!category||!(numeric(row?.metrics?.conversions)!>0))continue;
    if(!found.has(key))found.set(key,new Set());
    found.get(key)!.add(category);
  }
  return found;
}
/** A campaign set up for one kind of result is measured on it. With mixed targets, what really came in decides. */
export function googleGoal(targets?:Iterable<string>,counted?:Iterable<string>){
  const set=conversionGoal(targets??[]);
  return set!=='results'||!counted?set:conversionGoal(counted);
}
async function googleRead(w:Business,id:string,days:WindowDays,call:Call){
  async function query(query:string){
    const rows:any[]=[];
    let page_token:string|undefined;
    for(let i=0;i<10;i++){
      const payload=await call({customer_id:id,query,...(page_token?{page_token}:{})});
      const body=payload?.data??payload;
      checked(payload,id);checked(body,id);
      if(!Array.isArray(body.results)||[payload,body].some(v=>v.has_more||v.hasMore||v.paging?.next))throw Error('Incomplete page');
      rows.push(...body.results);
      page_token=body.next_page_token??body.nextPageToken??payload.next_page_token??payload.nextPageToken;
      if(!page_token)return rows;
    }
    throw Error('Too many pages');
  }
  const customer=(await query('SELECT customer.id, customer.currency_code, customer.time_zone FROM customer LIMIT 1'))[0]?.customer;
  if(String(customer?.id)!==id||!(customer.timeZone??customer.time_zone))throw Error('No selected customer');
  const zone=customer.timeZone??customer.time_zone,{current,prior}=dates(zone,days,Number(w.settings.google_ads_lag_days??w.settings.alert_ignore_days??0));
  async function load(level:'campaign'|'ad',range:Range){
    const ad=level==='ad';
    const sql='SELECT customer.id, customer.currency_code, campaign.id, campaign.name, campaign.status, '+
      (ad?'ad_group.id, ad_group.name, ad_group_ad.ad.id, ad_group_ad.ad.name, ad_group_ad.status, ad_group_ad.ad.responsive_search_ad.headlines, ':'')+
      'metrics.impressions, metrics.clicks, metrics.cost_micros, metrics.conversions, metrics.conversions_value FROM '+
      (ad?'ad_group_ad':'campaign')+" WHERE campaign.status != 'REMOVED' AND segments.date BETWEEN '"+range.since+"' AND '"+range.until+"'";
    return normalizeDelivery(w,'google_ads',level,await query(sql),customer.currencyCode??customer.currency_code);
  }
  const categoriesFor=(range:Range)=>query('SELECT customer.id, campaign.id, segments.conversion_action_category, metrics.conversions FROM campaign '+
    "WHERE campaign.status != 'REMOVED' AND segments.date BETWEEN '"+range.since+"' AND '"+range.until+"' AND metrics.conversions > 0").catch(()=>[]);
  const [campaigns,ads,previous,goals,observed,before]=await Promise.all([load('campaign',current),load('ad',current).catch(()=>null),
    days===1?null:load('campaign',prior).catch(()=>null),
    query('SELECT campaign.id, campaign_conversion_goal.category, campaign_conversion_goal.biddable FROM campaign_conversion_goal WHERE campaign_conversion_goal.biddable = TRUE').catch(()=>[]),
    categoriesFor(current),days===1?[]:categoriesFor(prior)]);
  attachConversions(campaigns,observed,id);
  if(previous)attachConversions(previous,before,id);
  const categories=googleTargets(goals,id),counted=googleCounted([...observed,...before]);
  for(const row of [...campaigns,...ads??[],...previous??[]]){
    const seen=categories.get(row.campaign),real=counted.get(row.campaign);
    if(!seen?.size&&!real)continue;
    row.goal=googleGoal(seen,real);
    row.goalSource='campaign';
    if(seen?.size)row.event='Conversions · '+[...seen].sort().join(' + ');
  }
  return {campaigns,ads:ads??[],adsIncomplete:ads===null,previous,period:period(current)+' · '+zone,priorPeriod:period(prior)};
}

export async function metaRead(w:Business,id:string,days:WindowDays,call:Call,props:any,description:string){
  const meta=metaConnectionStatus(w).accounts?.find(a=>a.id.replace(/^act_/,'')===id);
  const preset=days===1?'today':'last_'+days+'d';
  const native=description.includes('timezone_name')&&description.includes('adset_id');
  const common={ad_account_id:id,advertiser_request:'Read campaign and ad performance',client_model:'agency-os',
    advertiser_job:'assess_and_optimize_performance',client_conversation_id:randomUUID()};
  let zone=meta?.timezone||w.settings.ads_timezone||w.settings.timezone;
  let accountSpend:number|null=null;
  if(native&&metaReadEnabled(w.id)){
    const response=await call({...common,level:'ad_account',date_preset:days===90?'last_7d':preset,fields:['id','timezone_name','amount_spent','impressions','link_click']}).catch(()=>null);
    if(response){
      const body=response.data??response;
      checked(response,id);checked(body,id);
      const accounts=metaEntities(body.ad_entities);
      if(Array.isArray(accounts)&&accounts.length){
        if(accounts.length!==1||String(accounts[0].id).replace(/^act_/,'')!==id)throw Error('Different account');
        zone=clean(accounts[0].timezone_name)||zone;
        accountSpend=numeric(accounts[0].amount_spent);
      }
    }
  }
  let ranges:ReturnType<typeof dates>|null=null;
  if(props?.time_range&&zone){
    try{ranges=dates(zone,days,Number(w.settings.meta_lag_days??w.settings.alert_ignore_days??0));}catch{/* An invalid zone must not silently shift the window. */}
  }
  if(days===90||days!==1&&Number(w.settings.meta_lag_days??w.settings.alert_ignore_days)){
    if(!ranges)throw Error('Date ranges required for long or delayed reports.');
    accountSpend=null;
    if(native&&metaReadEnabled(w.id)){
      const range=ranges.current;
      const response=await call({...common,level:'ad_account',time_range:props.time_range.type==='string'?JSON.stringify(range):range,fields:['id','amount_spent']});
      const body=response.data??response;
      checked(response,id);checked(body,id);
      const accounts=metaEntities(body.ad_entities);
      if(!Array.isArray(accounts)||accounts.length!==1||String(accounts[0].id).replace(/^act_/,'')!==id)throw Error('Different account');
      accountSpend=numeric(accounts[0].amount_spent);
      if(accountSpend==null)throw Error('Missing account spend');
    }
  }
  const valid=props?.fields?.items?.enum;
  const automatic=['id','name','effective_status','amount_spent','impressions','link_click','results'];
  async function load(level:'campaign'|'ad'|'adset',range?:Range){
    const extras=level==='ad'?['campaign_id','adset_id','adset_name','creative_id']:level==='adset'?['campaign_id','optimization_goal']:['objective'];
    const optional=['frequency','reach','landing_page_view','lead','omni_purchase','omni_purchase_values','attribution_setting',
      'actions:onsite_conversion.messaging_conversation_started_7d',...extras];
    const fields=[...automatic,...(Array.isArray(valid)?optional.filter(f=>valid.includes(f)):native?optional:level==='ad'?['campaign_id','creative']:['objective'])];
    const args={...common,level,...(range?{time_range:props.time_range.type==='string'?JSON.stringify(range):range}:{date_preset:preset}),
      ...(props?.limit?{limit:Math.min(500,props.limit.maximum??500)}:{})};
    let cursor:string|undefined;
    const rows:any[]=[];
    for(let i=0;i<25;i++){
      if(!metaReadEnabled(w.id))throw Error('Meta disabled');
      const data=await call({...args,fields,...(cursor?{cursor}:{})}).catch(error=>{
        if(cursor||fields.length===automatic.length||!metaReadEnabled(w.id))throw error;
        fields.splice(automatic.length,fields.length,...(native?extras:[]));
        return call({...args,fields});
      });
      const body=data?.data??data;
      checked(data,id);checked(body,id);
      const page=metaEntities(Array.isArray(body)?body:body.ad_entities??(level==='ad'?body.ads:body.campaigns)??body.entities??body.results);
      if(!Array.isArray(page))throw Error('Unrecognized fields');
      rows.push(...page);
      const raw=body.pagination??data.pagination;
      const paging=typeof raw==='string'?J<any>(raw,null):raw;
      if(raw!=null&&(!paging||typeof paging!=='object'))throw Error('Invalid pagination');
      const next=paging?.next_cursor??body.next_cursor??data.next_cursor??(body.paging?.next?body.paging?.cursors?.after:null);
      if(!next&&!paging?.has_more&&!paging?.has_next_page&&!body.has_more&&!data.has_more&&!body.hasMore&&!body.paging?.next&&!body.next_page_token&&!body.nextPageToken&&!data.paging?.next&&!data.next_page_token&&!data.nextPageToken&&!data.hasMore)
        return normalizeDelivery(w,'meta',level,rows,meta?.currency);
      if(!props.cursor||typeof next!=='string'||!next||next===cursor)throw Error('Incomplete page');
      cursor=next;
    }
    throw Error('Too many pages');
  }
  const [campaigns,ads,previous,sets,previousSets]=await Promise.all([load('campaign',ranges?.current),load('ad',ranges?.current).catch(()=>null),
    days===1||!ranges?null:load('campaign',ranges.prior).catch(()=>null),
    native?load('adset',ranges?.current).catch(()=>null):null,
    native&&days!==1&&ranges?load('adset',ranges.prior).catch(()=>null):null]);
  const parents=new Map(campaigns.map(r=>[r.id,r]));
  for(const ad of [...ads??[],...sets??[]]){
    const parent=parents.get(ad.campaign);
    if(!parent)continue;
    ad.campaignName=parent.name;
    if(ad.goalSource==='business'&&parent.goalSource!=='business'){ad.goal=parent.goal;ad.goalSource='campaign';}
  }
  const accountMismatch=accountSpend!=null&&Math.abs(accountSpend-campaigns.reduce((sum,c)=>sum+(c.spend??0),0))>.015;
  return {campaigns,ads:ads??[],adsIncomplete:ads===null||!reconciles(campaigns,ads),previous,accountMismatch,
    sets:sets??undefined,previousSets,setsIncomplete:native&&(!sets||!reconciles(campaigns,sets)),period:ranges?period(ranges.current)+' · '+zone:preset,priorPeriod:ranges?period(ranges.prior):undefined};
}

// Enrich the leading ads with at most three bounded metadata requests. Provider media stays on the CDN.
async function enrichCreatives(ads:Delivery[],id:string,fields:any,call:Call){
  const ids=[...new Set(ads.filter(a=>!a.preview&&/^\d+$/.test(a.creative??'')).map(a=>a.creative!))].slice(0,120);
  for(let i=0;i<ids.length;i+=40)await enrichBatch(ads,ids.slice(i,i+40),id,fields,call);
}
async function enrichBatch(ads:Delivery[],ids:string[],id:string,fields:any,call:Call){
  const allowed=fields?.items?.enum;
  const wanted=['id','title','body','thumbnail_url','image_url'].filter(f=>!Array.isArray(allowed)||allowed.includes(f));
  if(!wanted.includes('id')||wanted.length<2)return;
  const payload=await call({ad_account_id:id,creative_ids:ids,fields:wanted});
  const body=payload?.data??payload;
  checked(payload,id);checked(body,id);
  const items=metaEntities(body.ad_creatives);
  if(!Array.isArray(items))return;
  const meta=new Map<string,any>();
  for(const item of items){
    checked(item,id);
    const key=identifier(item.id);
    if(!ids.includes(key)||meta.has(key))throw Error('Ambiguous creative');
    meta.set(key,item);
  }
  for(const ad of ads){
    const item=meta.get(ad.creative??'');
    if(!item)continue;
    // The thumbnail is 64 pixels wide, so the full picture comes first. A video has only the thumbnail.
    ad.preview??=thumbnail(item.image_url)??thumbnail(item.thumbnail_url);
    ad.copy||=clean(item.title||item.body);
  }
}

async function pull(w:Business,p:AdChannel,days:WindowDays,scope:ReturnType<typeof binding>):Promise<PeriodRead>{
  const {via,id}=scope;
  if(!via||!id)throw Error('Not connected');
  const client=new Client({name:'agency-os',version:'1.0.0'});
  const request={signal:AbortSignal.timeout(120000),timeout:85000};
  try{
    let result;
    if(via==='Composio'){
      result=await googleRead(w,id,days,args=>composioRead(w.id,COMPOSIO_TOOLS.ads,args));
    }else{
      const meta=p==='meta';
      const config=meta?metaConnector(w):googleConnector(w);
      // A pinned project bridge can reuse npm's existing package cache on every poll.
      const pinned=meta&&/^npx(?:\.cmd)?$/i.test(config?.command??'')&&config.args?.some((v:string)=>/^mcp-remote@\d+\.\d+\.\d+$/.test(v));
      const bridge=pinned?{...config,env:{npm_config_prefer_offline:'true',npm_config_update_notifier:'false',...config.env}}:config;
      await client.connect(connectorTransport(bridge,w.cwd),request);
      const name=meta?'ads_get_ad_entities':'search_search';
      let cursor:string|undefined,spec,creatives;
      do{
        const page=await client.listTools({cursor},request);
        spec=page.tools.find(t=>t.name===name);
        creatives??=page.tools.find(t=>t.name==='ads_get_creatives');
        cursor=page.nextCursor;
      }while(cursor&&!spec);
      if(!spec)throw Error('Read tool unavailable');
      const invoke=(name:string):Call=>async args=>{
        if(meta&&!metaReadEnabled(w.id))throw Error('Meta disabled');
        const reply=await client.callTool({name,arguments:args},undefined,request);
        if(reply.isError)throw Error('Read rejected');
        return reply.structuredContent??J(Array.isArray(reply.content)&&reply.content.find(t=>t.type==='text')?.text,null);
      };
      const call=invoke(name);
      result=meta?await metaRead(w,id,days,call,spec.inputSchema.properties??{},spec.description??''):await googleRead(w,id,days,call);
      if(meta&&creatives)await enrichCreatives(result.ads,id,creatives.inputSchema.properties?.fields,invoke('ads_get_creatives')).catch(()=>{});
    }
    const current=workspace(w.id);
    if(!current||binding(current,p).key!==scope.key)throw Error('Account changed');
    const read={...result,at:now(),via};
    exec('INSERT OR REPLACE INTO ad_performance(workspace_id,platform,days,binding,data) VALUES(?,?,?,?,?)',w.id,p,days,scope.key,JSON.stringify(read));
    return read;
  }finally{await client.close().catch(()=>{});}
}

export function transientReportError(e:unknown){
  if(!(e instanceof Error))return false;
  const code=(e as Error&{code?:unknown}).code;
  if(/unauthori[sz]ed|forbidden|permission|authentication|401|403|429|rate limit/i.test(e.message))return false;
  return code===-32000||code===-32001||/connection closed|timed? ?out|timeout|fetch failed|ECONNRESET|ETIMEDOUT|EAI_AGAIN|socket hang up/i.test(e.message);
}

async function refreshReport(w:Business,p:AdChannel,days:WindowDays,scope:ReturnType<typeof binding>){
  const started=Date.now();
  try{return await pull(w,p,days,scope);}
  catch(error){
    if(p!=='meta'||Date.now()-started>60000||!transientReportError(error))throw error;
    await new Promise(resolve=>setTimeout(resolve,900));
    const current=workspace(w.id);
    if(!current||binding(current,p).key!==scope.key)throw error;
    return pull(current,p,days,scope);
  }
}

export async function channelReport(w:Business,p:AdChannel,days:WindowDays,mode:'saved'|'auto'|'refresh'):Promise<ReportChannel>{
  const scope=binding(w,p);
  const state:ReportChannel={platform:p,account:scope.id?'…'+scope.id.slice(-4):null,available:!!(scope.id&&scope.via),cached:true,read:null};
  if(!state.available)return state;
  const row=one('SELECT data FROM ad_performance WHERE workspace_id=? AND platform=? AND days=? AND binding=?',w.id,p,days,scope.key);
  state.read=J<PeriodRead|null>(row?.data,null);
  if(mode==='saved'||(state.read&&Date.now()-Date.parse(state.read.at)<(mode==='auto'?lifetime:15000)))return state;
  const key=JSON.stringify([w.id,p,scope.key,days]);
  if(!flight.has(key))flight.set(key,refreshReport(w,p,days,scope).finally(()=>flight.delete(key)));
  try{return {...state,cached:false,read:await flight.get(key)!};}
  catch{
    const current=workspace(w.id);
    if(!current||binding(current,p).key!==scope.key)state.read=null;
    return {...state,error:'read_failed'};
  }
}

export function latestAudit(wsId:string){
  const row=one("SELECT p.id,p.status,p.started_at AS 'at',p.note,r.id report,r.brief FROM pipeline_runs p LEFT JOIN reports r ON p.id=r.pipeline_run_id AND p.workspace_id=r.workspace_id AND r.agent_id='report-analyst' WHERE p.workspace_id=? AND p.pipeline_id='performance-audit' ORDER BY p.rowid DESC LIMIT 1",wsId);
  if(!row)return null;
  return {...row,children:all("SELECT pipeline_id,status FROM pipeline_runs WHERE workspace_id=? AND trigger='audit' AND json_extract(params,'$.audit_id')=? ORDER BY rowid",wsId,row.id)};
}
