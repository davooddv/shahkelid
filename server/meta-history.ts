import {createHash,randomUUID} from 'node:crypto';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {db,one,all,exec,now,J,workspace} from './db.ts';
import {metaReadEnabled} from './meta-access.ts';
import {agentById} from './registry.ts';
import {connectorTransport} from './connector-transport.ts';
import {metaConnector} from './project-connectors.ts';
import {binding,normalizeDelivery} from './live-ads.ts';
import {metaEntities} from './meta-entities.ts';
import {shift} from './performance.ts';
import {rates,type PeriodRead} from '../shared/ads-audit.ts';
import type {EditEffect,EditKind,EditLevel,MetaEdit,MetaHistory,WindowStats} from '../shared/meta-history.ts';

type Business=NonNullable<ReturnType<typeof workspace>>;
type Scope={w:Business;id:string;key:string;binding:string;zone:string;read:PeriodRead};
type Call=(name:'ads_account_get_activity_logs'|'ads_get_ad_entities',args:Record<string,unknown>)=>Promise<any>;
type Progress={since?:string;checked?:string;incomplete:boolean;failed:boolean;skipped:number;resume?:string};
db.exec('CREATE TABLE IF NOT EXISTS meta_edit_log(scope TEXT, fingerprint TEXT, day TEXT, item TEXT NOT NULL, PRIMARY KEY(scope,fingerprint));'+
 'CREATE INDEX IF NOT EXISTS meta_edit_days ON meta_edit_log(scope,day);'+
 'CREATE TABLE IF NOT EXISTS meta_edit_sync(scope TEXT PRIMARY KEY, progress TEXT NOT NULL);'+
 'CREATE TABLE IF NOT EXISTS meta_edit_windows(scope TEXT, target TEXT, start TEXT, result TEXT, checked TEXT, PRIMARY KEY(scope,target,start));');
const hash=(v:unknown)=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const digits=(v:unknown)=>typeof v==='string'&&/^\d+$/.test(v)?v:'';
const dayAt=(zone:string)=>new Intl.DateTimeFormat('sv-SE',{timeZone:zone,year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
const allowed=(w:Business)=>metaReadEnabled(w.id,'report-analyst',agentById('report-analyst')!.tools);
function scope(w:Business):Scope|null{
  if(!allowed(w))return null;
  const b=binding(w,'meta');
  if(!b.id||!b.via||!metaConnector(w))return null;
  const read=J<PeriodRead|null>(one('SELECT data FROM ad_performance WHERE workspace_id=? AND binding=? AND platform=? ORDER BY days=7 DESC LIMIT 1',w.id,b.key,'meta')?.data,null);
  const zone=read?.period.split(' · ')[1];
  if(!read||!zone||read.accountMismatch)return null;
  try{dayAt(zone);}catch{return null;}
  return {w,id:b.id,key:hash([w.id,b.id,zone]),binding:b.key,zone,read};
}
function verify(s:Scope){
  const current=workspace(s.w.id);
  if(!current||!allowed(current)||binding(current,'meta').key!==s.binding)throw Error('History access changed');
}
function progress(s:Scope):Progress{
  return J(one('SELECT progress FROM meta_edit_sync WHERE scope=?',s.key)?.progress,{incomplete:true,failed:false,skipped:0});
}
function saveProgress(s:Scope,state:Progress){
  exec('INSERT OR REPLACE INTO meta_edit_sync VALUES (?,?)',s.key,JSON.stringify(state));
}
export function localStamp(input:string){
  const m=/^(\d{1,2})\/(\d{1,2})\/(\d{4}) at (\d{1,2}):(\d\d)\s*([AP]M)$/i.exec(input?.replace(/\s+/g,' ').trim());
  if(!m||+m[4]>12||+m[4]<1||+m[5]>59)return '';
  const day=m[3]+'-'+m[1].padStart(2,'0')+'-'+m[2].padStart(2,'0');
  if(!Number.isFinite(Date.parse(day))||shift(day,0)!==day)return '';
  return day+'T'+String(+m[4]%12+(m[6].toUpperCase()==='PM'?12:0)).padStart(2,'0')+':'+m[5];
}
const plain=(v:unknown,max=120)=>typeof v==='string'?v.replace(/[\x00-\x1f]/g,' ').trim().slice(0,max):'';
function amount(x:any,key:'old_value'|'new_value'){
  if(x?.type!=='payment_amount'||!(/^[A-Z]{3}$/).test(x.currency)||!Number.isSafeInteger(x[key])||x[key]<0)return '';
  const places=new Intl.NumberFormat('en',{style:'currency',currency:x.currency}).resolvedOptions().maximumFractionDigits;
  if(places==null)return '';
  return String(x[key]/10**places)+' '+x.currency;
}
export function decodeEdit(i:any,read:PeriodRead):MetaEdit|null{
  const label=plain(i?.event_type),entity=digits(i?.object_id),at=localStamp(plain(i?.datetime));
  const app=plain(i?.application_name),actor=plain(i?.actor_name);
  if(!entity||!at||!label||/^(meta|facebook|instagram|system)$/i.test(actor)||
    /billed|deliver(ed|y started)|review|payment|receipt|disapproved|approved|learning phase|account charged|rejected|impression|notification/i.test(label))return null;
  const extra=typeof i.extra_data==='string'?J<any>(i.extra_data,{}):i.extra_data??{};
  const ad=read.ads.find(r=>r.id===entity),set=read.sets?.find(r=>r.id===entity),camp=read.campaigns.find(r=>r.id===entity);
  const level:EditLevel|undefined=ad?'ad':set?'adset':camp?'campaign':/ad set/i.test(label)?'adset':/campaign/i.test(label)?'campaign':/\bad\b/i.test(label)?'ad':undefined;
  if(!level||/account|audience created|custom audience/i.test(label))return null;
  const kind:EditKind=/budget/i.test(label)?'budget':/created|duplicated/i.test(label)?'created':/status|paused|resumed|activated|deleted/i.test(label)?'status':
    /target|audience|location|placement|age range/i.test(label)?'targeting':/creative|image|video|text|link|headline/i.test(label)?'creative':
    /schedule|start date|end date|time updated/i.test(label)?'schedule':/bid|cost cap/i.test(label)?'bid':'settings';
  if(kind==='settings'&&!/updated|changed|edited|removed|added/i.test(label))return null;
  if(/name updated|renamed/i.test(label))return null;
  const status=(v:any)=>typeof v==='string'&&/^(active|paused|inactive|archived|deleted|pending process|pending review|not delivering|enabled|disabled)$/i.test(v)?v:'';
  let from='',to='';
  if(kind==='budget'){from=amount(extra.old_value,'old_value');to=amount(extra.new_value,'new_value');}
  if(kind==='status'){
    from=status(extra.old_value);to=status(extra.new_value);
    if(/^pending/i.test(to)||/pending review/i.test(from)||from&&from===to)return null;
  }
  const campaign=level==='campaign'?entity:set?.campaign||ad?.campaign||digits(extra.campaign_id);
  const group=level==='adset'?entity:ad?.groupId||digits(extra.adset_id);
  const key=hash([entity,at,label,extra,app]);
  const origin=/automated|rule/i.test(app)?'automation':/power editor|ads manager|business suite/i.test(app)?'manager':'other';
  return {key,at,level,entity,campaign,group,kind,label,from,to,origin,name:plain(i.object_name)||ad?.name||set?.name||camp?.name||entity};
}
function checked(reply:any,s:Scope){
  const body=reply?.data??reply;
  for(const r of [reply,body]){
    if(!r||r.error||r.isError||r.success===false||r.truncated||[r.ad_account_id,r.account_id].some(v=>v!=null&&String(v).replace(/^act_/,'')!==s.id))throw Error('History account not confirmed');
  }
  return body;
}
const common=(s:Scope)=>({ad_account_id:s.id,advertiser_request:'Check changes made in Meta Ads and compare performance before and after each edit',
  advertiser_job:'assess_and_optimize_performance',client_model:'agency-os',client_conversation_id:randomUUID()});
export async function collect(s:Scope,call:Call,since:string,until:string,budgetOnly=false){
  const args={...common(s),start_time:since,end_time:until,limit:1000,...(budgetOnly?{event_category:'budget'}:{})};
  const seen=new Set<string>();
  let cursor:string|undefined,skipped=0,invalid=0;
  do{
    verify(s);
    const body=checked(await call('ads_account_get_activity_logs',{...args,...(cursor?{cursor}:{})}),s);
    const rows=metaEntities(body.result);
    if(!Array.isArray(rows)||rows.length>1000)throw Error('Incomplete activity log');
    verify(s);
    for(const row of rows){
      if(!row||typeof row!=='object'||!localStamp(plain(row.datetime))){invalid++;continue;}
      checked(row,s);
      const edit=decodeEdit(row,s.read);
      if(!edit){skipped++;continue;}
      exec('INSERT OR IGNORE INTO meta_edit_log VALUES (?,?,?,?)',s.key,edit.key,edit.at.slice(0,10),JSON.stringify(edit));
    }
    cursor=body.next_cursor;
    if(cursor!=null&&(typeof cursor!=='string'||!cursor||seen.has(cursor)||seen.size>=120))throw Error('Incomplete activity pages '+seen.size);
    if(cursor)seen.add(cursor);
  }while(cursor);
  if(invalid)throw Error('Unrecognized history dates');
  return skipped;
}
export function edits(s:Scope):MetaEdit[]{
  return all('SELECT item FROM meta_edit_log WHERE scope=? ORDER BY day DESC',s.key).map(r=>JSON.parse(r.item)).sort((a,b)=>b.at.localeCompare(a.at));
}
async function connection(s:Scope,run:(call:Call)=>Promise<void>){
  const config=metaConnector(s.w);
  const client=new Client({name:'agency-os',version:'1.0.0'});
  try{
    await client.connect(connectorTransport({...config,env:{npm_config_prefer_offline:'true',npm_config_update_notifier:'false',...config.env}},s.w.cwd),{signal:AbortSignal.timeout(45000)});
    await run(async(name,args)=>{
      verify(s);
      const r=await client.callTool({name,arguments:args},undefined,{signal:AbortSignal.timeout(45000)});
      if(r.isError)throw Error('History read rejected');
      const data=r.structuredContent??J(Array.isArray(r.content)&&r.content.find(t=>t.type==='text')?.text,null);
      verify(s);
      return data;
    });
  }finally{await client.close().catch(()=>{});}
}
const levelRows=(s:Scope,level:EditLevel)=>level==='campaign'?s.read.campaigns:level==='adset'?s.read.sets??[]:s.read.ads;
function panelMatches(s:Scope){
  const found=new Set<string>();
  const format=new Intl.DateTimeFormat('sv-SE',{timeZone:s.zone,hourCycle:'h23',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit'});
  for(const a of all("SELECT payload,result,applied_at FROM actions WHERE workspace_id=? AND platform='meta' AND status='done' AND applied_at IS NOT NULL",s.w.id)){
    const payload=J<any>(a.payload,{});
    if(payload.draft_only||payload.review_only||J<any>(a.result,{}).success!==true)continue;
    for(const step of payload.steps??[]){
      if(String(step.params?.ad_account_id??'').replace(/^act_/,'')!==s.id)continue;
      const entity=step.params?.entity_id??payload.entity?.id;
      if(!entity)continue;
      for(let m=-5;m<=2;m++)found.add(entity+'|'+format.format(new Date(Date.parse(a.applied_at)+m*60000)).replace(' ','T'));
    }
  }
  return found;
}
function bundles(s:Scope){
  const groups=new Map<string,EditEffect>();
  const lag=Number(s.w.settings.meta_lag_days??s.w.settings.alert_ignore_days??0);
  const items=edits(s),matches=panelMatches(s);
  for(const e of items){
    if(matches.has(e.entity+'|'+e.at))e.origin='panel';
    if(e.level==='ad'&&!e.group){
      const current=s.read.ads.find(r=>r.id===e.entity);
      if(current){e.group=current.groupId??'';e.campaign=current.campaign;}
    }
    // When ads start or stop, measure the set that reallocates their spend. Keep the affected ad IDs in the evidence.
    const level=e.level==='ad'&&e.group?'adset':e.level==='ad'&&e.campaign?'campaign':e.level;
    const entity=level===e.level?e.entity:level==='adset'?e.group:e.campaign;
    const day=e.at.slice(0,10),key=[day,level,entity].join('|');
    const row=levelRows(s,level).find(v=>v.id===entity);
    const group:EditEffect=groups.get(key)??{day,entity,level,name:row?.name||e.name,campaign:e.campaign||row?.campaign||'',edits:[],overlap:false,limited:false,
      after:[],due:shift(day,8+lag),state:row?'pending':'unmapped'};
    group.edits.push(e);groups.set(key,group);
  }
  for(const group of groups.values()){
    const raw=group.edits;
    group.edits=raw.filter(e=>!(e.kind==='status'&&/^pending process$/i.test(e.from)&&e.to==='Active'&&
      raw.some(r=>r!==e&&r.at===e.at&&r.entity===e.entity&&r.kind!=='status')));
    group.edits.sort((a,b)=>Number(b.kind==='budget')-Number(a.kind==='budget'));
  }
  return [...groups.values()];
}
const matches=(x:WindowStats,y:WindowStats)=>!!x.currency&&!!x.event&&!!x.attribution&&x.attribution!=='na'&&
  x.currency===y.currency&&x.event===y.event&&x.attribution===y.attribution&&x.metric===y.metric;
const running=new Map<string,Promise<void>>();
export function metaHistory(w:Business,focus=''):MetaHistory|undefined{
  const s=scope(w);if(!s)return;
  const state=progress(s),today=dayAt(s.zone);
  const stored=new Map<string,WindowStats>(all('SELECT * FROM meta_edit_windows WHERE scope=? AND result IS NOT NULL',s.key)
    .map(r=>[r.target+'|'+r.start,JSON.parse(r.result)]));
  const history=bundles(s);
  for(const group of history){
    if(group.state==='unmapped')continue;
    const target=group.level+'/'+group.entity+'|';
    group.before=stored.get(target+shift(group.day,-7));
    if(today<group.due){
      const a=stored.get(group.level+'/'+group.entity+':day|'+shift(group.day,-6));
      const b=stored.get(group.level+'/'+group.entity+':day|'+shift(group.day,1));
      if(a&&b&&matches(a,b)&&a.spend&&b.spend&&a.cost&&b.cost)group.early=[a,b];
    }
    const days=[0,7,14,21].filter(offset=>shift(group.due,offset)<=today);
    const after=days.map(offset=>stored.get(target+shift(group.day,1+offset))).filter((r):r is WindowStats=>!!r);
    const base=group.before;
    for(const point of [...after,...(base?[base]:[])])if(!point.spend)point.cost=null;
    group.after=base?after.filter(row=>matches(base,row)):[];
    group.state=!days.length?'pending':!base||!after.length||after[0].start!==shift(group.day,1)?'missing':
      !matches(base,after[0])?'changed':base.cost==null||after[0].cost==null?'insufficient':'measured';
    group.limited=state.incomplete||!state.since||shift(group.day,-7)<=state.since.slice(0,10);
    group.overlap=group.edits.length>1||history.some(h=>h!==group&&h.campaign&&h.campaign===group.campaign&&
      h.day>=shift(group.day,-7)&&h.day<=(group.after.at(-1)?.end??shift(group.day,7)));
  }
  const effects=history.filter(g=>!focus||g.campaign===focus);
  const lag=s.w.settings.meta_lag_days??s.w.settings.alert_ignore_days;
  return {...state,lag:lag==null||lag===''?null:Number(lag),running:running.has(s.key),zone:s.zone,count:effects.reduce((n,g)=>n+g.edits.length,0),effects};
}
export function activityContext(w:Business,focus=''){
  const history=metaHistory(w,focus);
  if(!history)return;
  const {effects,...state}=history;
  const targets=effects.filter(g=>g.state!=='unmapped');
  const budgets=targets.filter(g=>g.edits.some(e=>e.kind==='budget'&&e.to)&&['pending','measured'].includes(g.state));
  const top=[...new Set([...budgets.slice(0,5),...targets.slice(0,4),...targets.filter(g=>g.state==='measured'),...targets])].slice(0,10);
  return {...state,groupCount:effects.length,effects:top.map(g=>({...g,edits:g.edits.slice(0,2).map(({at,entity,level,kind,label,from,to,origin})=>
    ({at,entity,level,kind,label,from,to,origin})),editCount:g.edits.length,kinds:[...new Set(g.edits.map(e=>e.kind))],
    after:g.after.length>2?[g.after[0],g.after.at(-1)!]:g.after}))};
}
async function resolveArchived(s:Scope,call:Call){
  const missing=edits(s).filter(e=>e.level==='ad'&&!e.group);
  const ids=[...new Set(missing.map(e=>e.entity))];
  for(let n=0;n<ids.length;n+=500){
    const object_ids=ids.slice(n,n+500);
    verify(s);
    const body=checked(await call('ads_get_ad_entities',{...common(s),level:'ad',object_ids,fields:['id','adset_id','campaign_id','effective_status']}),s);
    const rows=metaEntities(body.ad_entities);
    if(!Array.isArray(rows))throw Error('Missing archived IDs');
    const seen=new Set<string>();
    for(const row of rows){
      checked(row,s);
      if(!object_ids.includes(row.id)||seen.has(row.id))throw Error('Invalid archive match');
      seen.add(row.id);
    }
    verify(s);
    for(const row of rows){
      const parent=s.read.sets?.find(set=>set.id===digits(row.adset_id));
      if(!parent||parent.campaign!==digits(row.campaign_id))continue;
      for(const e of missing.filter(x=>x.entity===row.id)){
        exec('UPDATE meta_edit_log SET item=? WHERE scope=? AND fingerprint=?',
          JSON.stringify({...e,campaign:parent.campaign,group:parent.id}),s.key,e.key);
      }
    }
  }
}
async function windows(s:Scope,call:Call){
  await resolveArchived(s,call);
  const groups=bundles(s),today=dayAt(s.zone);
  const store=new Map(all('SELECT * FROM meta_edit_windows WHERE scope=?',s.key).map(r=>[r.target+'|'+r.start,r]));
  const jobs=new Map<string,{level:EditLevel;start:string;ids:Set<string>;important:boolean;daily:boolean}>();
  for(const g of groups){
    if(g.state==='unmapped')continue;
    const starts=[shift(g.day,-7),...[0,7,14,21].filter(d=>shift(g.due,d)<=today).map(d=>shift(g.day,1+d))];
    const interim=today>=shift(g.due,-6)&&today<g.due&&g.edits.some(e=>e.kind==='budget'&&e.to)
      ?[shift(g.day,-6),shift(g.day,1)]:[];
    for(const start of [...starts,...interim]){
      const daily=interim.includes(start);
      const prev=store.get(g.level+'/'+g.entity+(daily?':day':'')+'|'+start);
      if(prev&&(Date.now()-Date.parse(prev.checked)<86400000||prev.checked.slice(0,10)>=shift(start,15)))continue;
      const key=g.level+'|'+start+'|'+daily;
      const job=jobs.get(key)??{level:g.level,start,ids:new Set<string>(),important:false,daily};
      job.ids.add(g.entity);job.important||=g.edits.some(e=>e.kind==='budget');jobs.set(key,job);
    }
  }
  const queue=[...jobs.values()].sort((a,b)=>Number(b.important)-Number(a.important));
  const run=async()=>{
    while(queue.length){
      const job=queue.shift()!;const {level,start}=job;
      const end=job.daily?start:shift(start,6);
      const ids=[...job.ids];
      verify(s);
      const body=checked(await call('ads_get_ad_entities',{...common(s),level,object_ids:ids,time_range:JSON.stringify({since:start,until:end}),
        time_increment:job.daily?'1':'7',fields:['id','amount_spent','impressions','link_click','results','attribution_setting']}),s);
      const rows=metaEntities(body.ad_entities);
      const pagination=typeof body.pagination==='string'?J<any>(body.pagination,null):body.pagination;
      if(!Array.isArray(rows)||body.next_cursor||pagination?.next_cursor||pagination?.has_more||rows.some(r=>!job.ids.has(r.id)||
        r.date_start!==start||r.date_stop!==end))throw Error('Incorrect history window');
      const normalized=normalizeDelivery(s.w,'meta',level,rows);
      verify(s);
      for(const id of ids){
        const row=normalized.find(r=>r.id===id);
        let point:WindowStats|undefined;
        if(row){
          const m=rates(row),metric=row.event==='reach'?'cpm':row.event==='actions:link_click'?'cpc':'cpa';
          point={start,end,currency:row.currency??'',event:row.event,attribution:row.attribution??'',metric,
            spend:row.spend,results:row.results,impressions:row.impressions,clicks:row.clicks,cost:row.spend?m[metric]:null};
        }
        const target=level+'/'+id+(job.daily?':day':'');
        if(point||!store.get(target+'|'+start)?.result)
          exec('INSERT OR REPLACE INTO meta_edit_windows VALUES(?,?,?,?,?)',s.key,target,start,point?JSON.stringify(point):null,now());
      }
    }
  };
  const tasks=await Promise.allSettled([run(),run()]);
  if(tasks.some(t=>t.status==='rejected'))throw Error('Could not complete activity measurements');
}
export async function refreshWindows(w:Business,reader?:Call){
  const s=scope(w);if(!s)return;
  if(reader)await windows(s,reader);else await connection(s,call=>windows(s,call));
}
export async function importEdits(w:Business,read?:Call){
  const s=scope(w);if(!s)return;
  const state=progress(s),until=now();
  const since=state.resume??new Date((state.checked?Date.parse(state.checked)-86400000:Date.now()-21*86400000)).toISOString();
  state.incomplete=true;state.failed=false;saveProgress(s,state);
  const run=async(call:Call)=>{
    let skipped=0;
    state.since??=since;
    const windows:{start:string;end:string}[]=[];
    for(let start=Date.parse(since);start<Date.parse(until);start+=3*86400000){
      windows.push({start:new Date(start).toISOString(),end:new Date(Math.min(Date.parse(until),start+3*86400000)).toISOString()});
    }
    for(let n=0;n<windows.length;n+=2){
      const batch=windows.slice(n,n+2);
      state.resume=batch[0].start;saveProgress(s,state);
      const pages=await Promise.allSettled(batch.map(part=>collect(s,call,part.start,part.end)));
      for(const page of pages){if(page.status==='rejected')throw page.reason;skipped+=page.value;}
    }
    verify(s);
    saveProgress(s,{incomplete:false,failed:false,skipped,checked:until,since:state.since});
  };
  try{if(read)await run(read);else await connection(s,run);}
  catch(e){saveProgress(s,{...state,failed:true});throw e;}
  return edits(s);
}
const attempted=new Map<string,number>();
export async function syncMetaHistory(w:Business,interval=2*3600000){
  const s=scope(w);if(!s)return;
  const job=running.get(s.key);if(job)return job;
  const last=progress(s);
  if(Date.now()-(attempted.get(s.key)??0)<60000||(!last.failed&&!last.incomplete&&last.checked&&Date.now()-Date.parse(last.checked)<interval))return;
  attempted.set(s.key,Date.now());
  const task=connection(s,async call=>{
    verify(s);
    await importEdits(w,call);
    verify(s);
    await windows(s,call);
  }).catch(()=>{
    saveProgress(s,{...progress(s),failed:true});
  }).finally(()=>running.delete(s.key));
  running.set(s.key,task);
  return task;
}
export async function auditHistory(w:Business){
  let timer:ReturnType<typeof setTimeout>|undefined;
  try{
    await Promise.race([syncMetaHistory(w,15*60000),new Promise<void>(resolve=>{timer=setTimeout(resolve,25000);})]);
  }finally{clearTimeout(timer);}
}
export function scheduledMetaHistory(){
  for(const row of all("SELECT workspace_id FROM schedules WHERE enabled=1 AND pipeline_id='performance-audit'")){
    const w=workspace(row.workspace_id);
    if(w)void syncMetaHistory(w,24*3600000).catch(()=>{});
  }
}
