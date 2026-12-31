import {pairedEvidence,spendGaps} from '../shared/paid-comparison.ts';
import {activityContext} from './meta-history.ts';
import {createHash} from 'node:crypto';
import {z} from 'zod';
import {db,one,all,exec,uid,J,now,workspace} from './db.ts';
import {reviewDue,latestOutcomes} from './trust.ts';
import {changesLive,addDays,MIN_REVIEW_DAYS} from './checks.ts';
import {accountId} from './paid.ts';
import {metaReadEnabled} from './meta-access.ts';
import {agentById} from './registry.ts';
import {channelReport,daysFor} from './live-ads.ts';
import {delivered,totals,rates,pausedDelivery,type AdChannel,type Delivery,type PeriodRead,type Stat} from '../shared/ads-audit.ts';
import type {ActionCheck,AuditStory,NextStep,Snapshot,TrackedChange,MeasurePoint} from '../shared/audit-story.ts';

db.exec(`
CREATE TABLE IF NOT EXISTS audit_visuals (
  report_id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, snapshots TEXT NOT NULL, steps TEXT NOT NULL, rebuilt INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS audit_visual_workspace ON audit_visuals(workspace_id);
CREATE TABLE IF NOT EXISTS audit_changes (
 id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, account TEXT NOT NULL, platform TEXT NOT NULL, report_id TEXT NOT NULL,
 step INTEGER, entity_id TEXT NOT NULL, kind TEXT NOT NULL, title TEXT NOT NULL, changed TEXT NOT NULL, due TEXT NOT NULL,
 metric TEXT NOT NULL, baseline TEXT NOT NULL, period TEXT NOT NULL, automatic INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS external_change_once ON audit_changes(workspace_id,account,platform,kind,entity_id,changed,title) WHERE automatic=0;
CREATE INDEX IF NOT EXISTS audit_change_workspace ON audit_changes(workspace_id,platform,changed);
CREATE TABLE IF NOT EXISTS audit_measurements (
 change_id TEXT NOT NULL, period TEXT NOT NULL, measured_at TEXT NOT NULL, value REAL NOT NULL, overlap INTEGER NOT NULL,
 PRIMARY KEY(change_id,period)
);`);
type Workspace=NonNullable<ReturnType<typeof workspace>>;
export type BoundSnapshot=Snapshot&{binding:string};
const accountKey=(w:Workspace,p:AdChannel)=>createHash('sha256').update(JSON.stringify([w.id,p,accountId(w,p)])).digest('hex');
const permitted=(w:Workspace,p:AdChannel)=>!!accountId(w,p)&&(p!=='meta'||metaReadEnabled(w.id,'report-analyst',agentById('report-analyst')!.tools));
const strip=(r:Delivery)=>{const {preview,copy,...safe}=r;return safe;};
const active=(rows:Delivery[])=>rows.filter(r=>delivered(r)||['ACTIVE','ENABLED'].includes(r.state)).map(strip);

export function snapshot(w:Workspace,platform:AdChannel,days:number,account:string|null,read:PeriodRead):BoundSnapshot{
  const campaigns=active(read.campaigns),sets=active(read.sets??[]),ads=read.ads.filter(delivered);
  return {binding:accountKey(w,platform),platform,days,account,at:read.at,period:read.period,priorPeriod:read.priorPeriod,
    matched:pairedEvidence(platform,read).slice(0,8),gaps:spendGaps(read).slice(0,5),
    campaigns:campaigns.slice(0,100),previous:read.previous?active(read.previous).slice(0,100):null,
    sets:sets.slice(0,100),priorSets:active(read.previousSets??[]).slice(0,100),ads:ads.slice(0,60).map(strip),
    spendPaused:totals(pausedDelivery(ads)).metrics.spend,campaignCount:campaigns.length,adCount:ads.length,
    partial:!!(read.accountMismatch||read.adsIncomplete||read.setsIncomplete||campaigns.length>100||sets.length>100||read.previous&&active(read.previous).length>100)};
}

export const stepSchema=z.object({
  task:z.string().trim().min(3).max(130),measure:z.string().trim().min(2).max(100),
  owner:z.string().trim().min(2).max(46),review:z.iso.date()
});
export function storeVisual(wsId:string,report:string,panels:BoundSnapshot[],steps:NextStep[],rebuilt=false){
  if(!one("SELECT id FROM reports WHERE workspace_id=? AND id=? AND agent_id='report-analyst'",wsId,report))throw Error('Audit not found.');
  exec('INSERT INTO audit_visuals(report_id,workspace_id,snapshots,steps,rebuilt) VALUES(?,?,?,?,?)',report,wsId,JSON.stringify(panels),
    JSON.stringify(z.array(stepSchema).min(1).max(3).parse(steps)),rebuilt);
}
function stored(w:Workspace,report:string){
  const row=one('SELECT * FROM audit_visuals WHERE workspace_id=? AND report_id=?',w.id,report);
  if(!row)return null;
  const panels=J<BoundSnapshot[]>(row.snapshots,[]).filter(p=>permitted(w,p.platform)&&p.binding===accountKey(w,p.platform));
  return {panels,steps:J<NextStep[]>(row.steps,[]),rebuilt:!!row.rebuilt};
}
type Kind='campaigns'|'sets'|'ads';
const metrics=['cpa','results','ctr','cpc','cpm','roas','clicks','impressions','leads','messages','purchases','costPerThousandReached'] as const;
export const changeSchema=z.object({step:z.number().int().min(-1).max(2),platform:z.enum(['meta','google_ads']),kind:z.enum(['campaigns','sets','ads']),
  entity:z.string().regex(/^\d+(~\d+)?$/),metric:z.enum(metrics),title:z.string().trim().min(4).max(180),confirmed:z.literal(true)}).strict();
function dates(period:string){
  const match=/^(\d{4}-\d\d-\d\d) – (\d{4}-\d\d-\d\d) · (.+)$/.exec(period);
  if(!match||addDays(match[1],6)!==match[2])return null;
  return {start:match[1],end:match[2],zone:match[3]};
}
function localDay(iso:string,zone:string){
  return new Intl.DateTimeFormat('sv-SE',{timeZone:zone,year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(iso));
}
function register(w:Workspace,report:string,step:number,p:BoundSnapshot,kind:Kind,row:Delivery,title:string,metric:Stat,changed:string,action?:any){
  const range=dates(p.period);
  if(!range||p.partial||p.days!==7||range.end>=changed||rates(row)[metric]==null||!row.currency)return false;
  const due=[addDays(changed,(MIN_REVIEW_DAYS[p.platform]??7)+1),action?.review_on].filter(Boolean).sort().at(-1);
  return !!exec(`INSERT OR IGNORE INTO audit_changes(id,workspace_id,account,platform,report_id,step,entity_id,kind,title,changed,due,metric,baseline,period,automatic)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,action?.id??uid('track'),w.id,p.binding,p.platform,report,action?null:step,row.id,kind,title,changed,due,metric,JSON.stringify(strip(row)),p.period,!!action).changes;
}
export function logChange(w:Workspace,report:string,body:unknown){
  const a=changeSchema.parse(body),data=stored(w,report);
  const p=data?.panels.find(s=>s.platform===a.platform);
  const row=p?.[a.kind].find(r=>r.id===a.entity);
  const window=p&&dates(p.period);
  if((a.step!==-1&&!data?.steps[a.step])||!row||!p||!window)throw Error('Invalid baseline');
  const changed=localDay(now(),window.zone);
  if(changed>addDays(window.end,7)||!register(w,report,a.step,p,a.kind,row,a.title,a.metric,changed))throw Error('Use a recent complete baseline, a measured KPI and a new change.');
}
function applied(w:Workspace){
  return all("SELECT * FROM actions WHERE workspace_id=? AND status='done' AND applied_at IS NOT NULL AND platform IN ('meta','google_ads') AND expectation IS NOT NULL ORDER BY applied_at DESC",w.id)
    .filter(a=>{
      const payload=J<any>(a.payload,{});
      const ids=a.platform==='google_ads'?[payload.google_customer]:
        (payload.steps??[]).filter((s:any)=>s.tool||s.params).map((s:any)=>s.params?.ad_account_id);
      return changesLive(a.platform,a.type)&&!payload.draft_only&&!payload.review_only&&J<any>(a.result,{}).success===true&&permitted(w,a.platform)&&
        ids.length>0&&ids.every((id:unknown)=>!!id&&String(id).replace(/^act_/,'').replace(/[- ]/g,'')===accountId(w,a.platform));
    });
}
export function actionChecks(w:Workspace):ActionCheck[]{
  const last=latestOutcomes(w.id);
  return applied(w).map(a=>{
    const m=J<any>(a.expectation,{})?.measure,after=last[a.id];
    return {id:a.id,title:a.title,platform:a.platform,changed:a.applied_at.slice(0,10),due:reviewDue(a)??'',metric:m?.name,before:m?.current_value,
      after:after?.observed_value,range:after?.date_range,verdict:after?.verdict};
  });
}
function autoTrack(w:Workspace,p:BoundSnapshot){
  const candidates=applied(w).filter(a=>a.platform===p.platform&&!one('SELECT id FROM audit_changes WHERE id=?',a.id));
  if(!candidates.length)return;
  const rows=all(`SELECT v.report_id,v.snapshots FROM audit_visuals v JOIN reports r ON r.id=v.report_id
    WHERE v.workspace_id=? AND r.created_at>=? ORDER BY r.created_at DESC`,w.id,addDays(candidates.at(-1).applied_at,-8));
  for(const a of candidates){
    const payload=J<any>(a.payload,{}),steps=payload.steps??[];
    const ids=[...new Set<string>([payload.entity?.id,payload.campaign_id,payload.entity_id,...steps.map((s:any)=>s.params?.entity_id)].filter(Boolean).map(String))];
    if(ids.length!==1)continue;
    const edits=(payload.changes??[]).filter((c:any)=>c.from!=null&&c.to!=null&&/^(daily_budget|lifetime_budget|status|bid_amount)$/.test(c.field))
      .map((c:any)=>c.field+' '+c.from+' → '+c.to).join(', ');
    const title=edits?(a.title+' · '+edits).slice(0,240):a.title;
    const name=String(J<any>(a.expectation,{}).measure?.name??'').trim().toLowerCase();
    const metric:Stat|undefined=({cpl:'cpa','cost per lead':'cpa','cost per result':'cpa',cpa:'cpa',ctr:'ctr',cpc:'cpc',cpm:'cpm',roas:'roas',leads:'leads',results:'results',clicks:'clicks',impressions:'impressions'} as Record<string,Stat>)[name];
    if(!metric)continue;
    for(const entry of rows){
      const base=J<BoundSnapshot[]>(entry.snapshots,[]).find(s=>s.platform===p.platform&&s.binding===p.binding&&s.days===7&&s.at<=a.applied_at);
      const window=base&&dates(base.period);
      if(!base||!window||base.partial)continue;
      const changed=localDay(a.applied_at,window.zone);
      if(changed>addDays(window.end,7))continue;
      for(const kind of ['campaigns','sets','ads'] as const){
        const row=base[kind].find(r=>r.id===ids[0]);
        if(row&&(!['cpl','cost per lead'].includes(name)||row.goal==='leads')&&register(w,entry.report_id,-1,base,kind,row,title,metric,changed,a))break;
      }
      if(one('SELECT id FROM audit_changes WHERE id=?',a.id))break;
    }
  }
}

export function observe(w:Workspace,p:BoundSnapshot){
  const period=dates(p.period);
  if(!period||p.partial||p.days!==7||!permitted(w,p.platform)||p.binding!==accountKey(w,p.platform))return;
  autoTrack(w,p);
  const tracked=all('SELECT * FROM audit_changes WHERE workspace_id=? AND account=? AND platform=?',w.id,p.binding,p.platform);
  for(const t of tracked){
    if(period.start<=t.changed||addDays(period.end,1)<t.due||period.zone!==dates(t.period)?.zone)continue;
    const old=J<Delivery|null>(t.baseline,null),row=p[t.kind as Kind].find(r=>r.id===t.entity_id);
    if(!row||!old||row.groupId!==old.groupId||row.campaign!==old.campaign||row.currency!==old.currency||row.event!==old.event||row.attribution!==old.attribution||row.goal!==old.goal)continue;
    const value=rates(row)[t.metric as Stat];
    if(value==null)continue;
    const overlap=tracked.some(u=>u.id!==t.id&&J<any>(u.baseline,{}).campaign===row.campaign&&u.changed>dates(t.period)!.end&&u.changed<=period.end);
    exec(`INSERT INTO audit_measurements(change_id,period,measured_at,value,overlap) VALUES(?,?,?,?,?)
      ON CONFLICT(change_id,period) DO UPDATE SET measured_at=excluded.measured_at,value=excluded.value,overlap=excluded.overlap
      WHERE excluded.measured_at>audit_measurements.measured_at`,t.id,p.period,p.at,value,overlap);
  }
}
export function journal(w:Workspace):TrackedChange[]{
  return all('SELECT * FROM audit_changes WHERE workspace_id=? ORDER BY changed DESC,rowid DESC',w.id)
    .filter(t=>permitted(w,t.platform)&&accountKey(w,t.platform)===t.account).map(t=>{
      const r=J<Delivery>(t.baseline,{} as Delivery);
      const points:MeasurePoint[]=all('SELECT period,measured_at AS at,value,overlap FROM audit_measurements WHERE change_id=? ORDER BY period',t.id).map(a=>({...a,overlap:!!a.overlap}));
      return {id:t.id,title:t.title,entity:r.name,entityId:r.id,campaign:r.campaign,goal:r.goal,event:r.event,attribution:r.attribution,platform:t.platform,metric:t.metric,currency:r.currency,before:rates(r)[t.metric as Stat]!,period:t.period,
        changed:t.changed,due:t.due,points,report:t.report_id,step:t.step??-1,automatic:!!t.automatic};
    });
}
export function remembered(w:Workspace,platforms:AdChannel[],focus=''){
  return {meta_activity:platforms.includes('meta')?activityContext(w,focus):undefined,
    observations:journal(w).filter(t=>platforms.includes(t.platform)&&(!focus||t.campaign===focus)).slice(0,16).map(t=>({...t,points:t.points.slice(-3)})),
    applied:actionChecks(w).filter(t=>platforms.includes(t.platform as AdChannel)).slice(0,16)};
}
export async function story(w:Workspace,report:string):Promise<AuditStory|null>{
  const data=stored(w,report);
  if(!data)return null;
  const panels=await Promise.all(data.panels.map(async p=>{
    const {binding,...view}=p;
    const cache=await channelReport(w,p.platform,daysFor(p.days),'saved');
    const ads=new Map(cache.read?.ads.map(a=>[a.id,a]));
    return {...view,ads:p.ads.map(a=>{
      const latest=ads.get(a.id);
      return latest?.creative&&a.creative===latest.creative?{...a,preview:latest.preview}:a;
    })};
  }));
  return {...data,panels,changes:journal(w),actions:actionChecks(w)};
}
