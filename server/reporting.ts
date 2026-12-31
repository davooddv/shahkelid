import { campaignTotals, insights, insightText, outcomeGoal, qualityStats, shift, span, summarize, type CampaignDay, type Metric } from './performance.ts';
import { refreshStatus } from './report-refresh.ts';
import { channelReport } from './live-ads.ts';
import type { AdCoverage, Glance, ReportAd } from '../shared/report.ts';
import { accountId, paidBoard } from './paid.ts';
import { workspace } from './db.ts';
import { z } from 'zod';
import { J, all, db, exec, now, one } from './db.ts';
import { AGENTS, RETIRED_AGENTS } from './registry.ts';

db.exec(`CREATE TABLE IF NOT EXISTS crm_daily(
  workspace_id TEXT NOT NULL, day TEXT NOT NULL, channel TEXT NOT NULL,
  leads INTEGER NOT NULL, sales INTEGER NOT NULL, revenue REAL NOT NULL, currency TEXT NOT NULL,
  imported_at TEXT NOT NULL, PRIMARY KEY(workspace_id,day,channel)
);
CREATE TABLE IF NOT EXISTS lead_detail(workspace_id TEXT NOT NULL,day TEXT NOT NULL,channel TEXT NOT NULL,details TEXT NOT NULL, PRIMARY KEY(workspace_id,day,channel));
CREATE INDEX IF NOT EXISTS agent_reports ON reports(workspace_id,agent_id,created_at DESC);`);

export const reportProfile = z.object({
  metric: z.enum(['results','leads','sales','revenue','roas','organic','cpl']),
  target: z.number().positive().max(1e12).nullable(),
  days: z.union([z.literal(7),z.literal(30),z.literal(90)]),
  qualityStages:z.array(z.enum(['new','quoted','negotiation','won','lost'])).max(5).optional()
}).strict();

const channel = z.enum(['meta','google_ads','offline','organic','other']);
const batch = z.object({
  currency:z.string().regex(/^[A-Z]{3}$/),
  rows:z.array(z.object({
    day:z.iso.date().refine(day=>day <= new Date(Date.now()+86400000).toISOString().slice(0,10)),
    channel, leads:z.number().int().min(0).max(1e8), sales:z.number().int().min(0).max(1e8),
    revenue:z.number().nonnegative().max(1e12),
    details:z.array(z.object({
      stage:z.enum(['new','quoted','negotiation','won','lost']),value:z.number().nonnegative().max(1e12),
      won_on:z.union([z.literal(''),z.iso.date()]),postcode:z.string().regex(/^(?:[A-Z0-9 -]{2,10})?$/)
    }).strict()).max(20000).optional()
  }).strict()).min(1).max(2000)
}).strict();

// Only de-identified daily lead cohorts. Re-importing updates the cohort as leads close.
export function saveCohorts(wsId:string, currency:unknown, body:unknown) {
  const valid = batch.safeParse(body);
  if (!valid.success || valid.data.currency !== currency)
    throw new Error('Check dates, channel, counts and workspace currency. No rows were saved.');
  const rows = valid.data.rows;
  for(const r of rows) if(r.details){
    const won=r.details.filter(d=>d.stage==='won');
    if(r.details.length!==r.leads||won.length!==r.sales||Math.abs(won.reduce((n,d)=>n+d.value,0)-r.revenue)>.005||
      r.details.some(d=>d.stage==='won'?(!d.won_on||d.won_on<r.day||d.won_on>new Date(Date.now()+86400000).toISOString().slice(0,10)):!!d.won_on))
      throw new Error('Lead and sale dates, counts and amounts must match.');
  }
  const keys = new Set(rows.map(r=>r.day+'/'+r.channel));
  if (keys.size !== rows.length || rows.some(r=>r.sales > r.leads || (!r.sales && r.revenue>0)))
    throw new Error('Use one row per day and source. Sales must come from these leads and revenue requires a sale.');
  const at=now();
  db.exec('BEGIN IMMEDIATE');
  try {
    for (const r of rows) {
      exec('DELETE FROM lead_detail WHERE workspace_id=? AND day=? AND channel=?',wsId,r.day,r.channel);
      if(r.details)exec('INSERT INTO lead_detail(workspace_id,day,channel,details) VALUES (?,?,?,?)',wsId,r.day,r.channel,JSON.stringify(r.details));
      exec('INSERT OR REPLACE INTO crm_daily(workspace_id,day,channel,leads,sales,revenue,currency,imported_at) VALUES (?,?,?,?,?,?,?,?)',
        wsId,r.day,r.channel,r.leads,r.sales,r.revenue,currency,at);
    }
    db.exec('COMMIT');
  } catch(e) { db.exec('ROLLBACK'); throw e; }
  return {count:rows.length};
}

function businessSources(wsId:string,detail=false) {
  const stats = all("SELECT source,date,key,value FROM metric_daily WHERE workspace_id=? AND source IN ('meta','google_ads','gsc') AND key IN ('spend','cost','results','conversions','impressions','clicks') ORDER BY date",wsId);
  const daily:Record<string,any> = {};
  for (const r of stats) {
    const source = r.source === 'gsc' ? 'organic' : r.source;
    const day = daily[source+r.date] ??= {channel:source,day:r.date};
    day[r.key==='cost' ? 'spend' : r.key==='conversions' ? 'results' : r.key]=r.value;
  }
  const cohorts = all('SELECT day,channel,leads,sales,revenue,currency,imported_at FROM crm_daily WHERE workspace_id=? ORDER BY day',wsId);
  if(detail){
    const details=new Map(all('SELECT day,channel,details FROM lead_detail WHERE workspace_id=?',wsId).map(r=>[r.day+r.channel,JSON.parse(r.details)]));
    for(const c of cohorts)c.details=details.get(c.day+c.channel);
  }
  return {daily:Object.values(daily),cohorts};
}

/** Collected campaign figures, one row per campaign and day. */
export const campaignDays=(wsId:string)=>all(`SELECT day,platform AS channel,campaign AS id,name,state,goal,event,currency,spend,impressions,clicks,results,value
  FROM ad_daily WHERE workspace_id=? ORDER BY day`,wsId) as unknown as CampaignDay[];

/** Ads with their daily figures, dressed with the picture and text of the latest live report. Never a new provider read. */
export async function savedAds(w:NonNullable<ReturnType<typeof workspace>>):Promise<ReportAd[]>{
  const lists=await Promise.all((['meta','google_ads'] as const).map(async platform=>{
    const saved=await channelReport(w,platform,30,'saved').catch(()=>null);
    const live=saved?.read??(await channelReport(w,platform,7,'saved').catch(()=>null))?.read;
    const read=live&&!live.accountMismatch?live:null;
    const look=new Map(read?.ads.map(a=>[a.id,{preview:a.preview&&/^(?:https:\/\/|\/api\/)/.test(a.preview)?a.preview:null,copy:a.copy?.slice(0,600)??null}]));
    const cover=adCoverage(w)[platform],found=new Map<string,ReportAd>();
    if(cover){
      for(const r of all(`SELECT day,ad,name,state,campaign,campaign_name,ad_group,goal,event,currency,spend,impressions,clicks,results FROM ad_item_daily WHERE workspace_id=? AND platform=? ORDER BY day`,w.id,platform)){
        const ad=found.get(r.ad)??{id:r.ad,channel:platform,spend:0,impressions:0,clicks:0,results:null,preview:look.get(r.ad)?.preview??null,copy:look.get(r.ad)?.copy??null,
          period:cover.from+' – '+cover.to,at:read?.at??'',days:[]} as unknown as ReportAd;
        // The newest row names the ad. A day without a result does not erase what the ad is measured on.
        Object.assign(ad,{name:r.name,state:r.state,campaign:r.campaign_name,campaignId:r.campaign,group:r.ad_group,currency:r.currency,...(r.results!=null||!ad.event?{goal:r.goal,event:r.event}:{})});
        ad.spend+=r.spend??0;ad.impressions!+=r.impressions??0;ad.clicks!+=r.clicks??0;if(r.results!=null)ad.results=(ad.results??0)+r.results;
        ad.days!.push([r.day,Math.round((r.spend??0)*100)/100,r.impressions??0,r.clicks??0,r.results]);
        found.set(r.ad,ad);
      }
      return [...found.values()].sort((a,b)=>b.spend-a.spend).slice(0,300);
    }
    if(!read)return [];
    return read.ads.filter(a=>(a.spend??0)>0).sort((a,b)=>b.spend!-a.spend!).slice(0,100).map(a=>({
      id:a.id,name:a.name,channel:platform,state:a.state,campaign:a.campaignName,campaignId:a.campaign,group:a.group??'',goal:a.goal,event:a.event,currency:a.currency,
      spend:a.spend??0,impressions:a.impressions??null,clicks:a.clicks??null,results:a.results??null,...look.get(a.id)!,period:read.period,at:read.at}));
  }));
  return lists.flat();
}
export function adCoverage(w:{id:string;settings:any}):AdCoverage{
  return Object.fromEntries(all('SELECT platform,account,from_day,to_day FROM ad_item_refresh WHERE workspace_id=?',w.id)
    .filter(r=>r.account===accountId(w as any,r.platform)).map(r=>[r.platform,{from:r.from_day,to:r.to_day}]));
}

const reporterReport=(wsId:string)=>one(`SELECT p.id,p.title,p.brief,p.data,p.created_at FROM reports p LEFT JOIN runs r ON r.id=p.run_id
  WHERE p.workspace_id=? AND p.agent_id='reporter' AND (r.id IS NULL OR r.mode='work') ORDER BY p.created_at DESC,p.rowid DESC LIMIT 1`,wsId);

/** A period asked for in a job, or undefined for the business's own. */
export const reportDays=(value:unknown)=>{const n=Number(value);return Number.isInteger(n)&&n>=1&&n<=90?n:undefined;};

/** The period every report surface uses: the business's own length, ending on the last recorded day. */
function reportWindow(ws:{id:string;settings:any},data:{daily:any[];cohorts:any[]},days?:number){
  const profile=reportProfile.safeParse(ws.settings.report_profile).data;
  const length=days??profile?.days??30,currency=/^[A-Z]{3}$/.test(ws.settings.currency)?ws.settings.currency as string:'';
  const end=[...data.daily,...data.cohorts].map(r=>r.day as string).sort().at(-1);
  if(!end)return null;
  const start=shift(end,1-length);
  return {start,end,days:length,prevStart:shift(start,-length),prevEnd:shift(start,-1),currency,profile};
}
const metricNames=(fa:boolean):Record<Metric,string>=>fa
  ?{spend:'هزینهٔ تبلیغات',results:'نتایج تبلیغات',platformCost:'هزینهٔ هر نتیجه',leads:'لید CRM',sales:'فروش CRM',revenue:'درآمد کل',roas:'بازده تبلیغات',cpl:'هزینهٔ هر لید تبلیغاتی',close:'نرخ فروش',average:'میانگین فروش',organic:'کلیک ارگانیک',impressions:'نمایش',clicks:'کلیک تبلیغات',ctr:'نرخ کلیک',cpc:'هزینهٔ هر کلیک'}
  :{spend:'Ad spend',results:'Platform results',platformCost:'Cost per result',leads:'CRM leads',sales:'CRM sales',revenue:'Total revenue',roas:'Paid ROAS',cpl:'Cost per paid lead',close:'Close rate',average:'Average sale',organic:'Organic clicks',impressions:'Impressions',clicks:'Ad clicks',ctr:'Click rate',cpc:'Cost per click'};
const showMetric=(k:Metric,n:number,currency:string,fa:boolean)=>{
  const text=(value:number,max:number)=>value.toLocaleString(fa?'fa-IR':'en-US',{maximumFractionDigits:max});
  if(k==='close'||k==='ctr')return n.toLocaleString(fa?'fa-IR':'en-US',{style:'percent',maximumFractionDigits:1});
  if(k==='roas')return text(n,2)+'×';
  if(['spend','revenue','cpl','average','platformCost','cpc'].includes(k))return text(n,n<100?2:0)+' '+(currency||(fa?'(واحد پول نامشخص)':'(currency unset)'));
  return text(n,1);
};

/** The figure this business is judged on, for the Director's opening screen. */
export function businessGlance(ws:{id:string;settings:any}):Glance|null{
  const data=businessSources(ws.id),w=reportWindow(ws,data);
  if(!w)return null;
  const now=summarize(data,w.start,w.end,'all',w.currency),old=summarize(data,w.prevStart,w.prevEnd,'all',w.currency);
  const metric=([w.profile?.metric,'leads','results','organic'] as const).find(k=>k&&now.metrics[k]!=null)??null;
  const value=metric?now.metrics[metric]:null,before=metric?old.metrics[metric]:null;
  const fair=metric&&before&&now.coverageFor(metric)&&now.coverageFor(metric)===old.coverageFor(metric);
  return {days:w.days,end:w.end,currency:w.currency,spend:now.metrics.spend,metric:metric as Glance['metric'],value,change:fair?(value!-before)/before:null};
}

/** Headline findings for one business, worked out by the panel. The page shows the same list. */
export function businessInsights(ws:{id:string;settings:any},fa:boolean,days?:number):string[]{
  const data=businessSources(ws.id),w=reportWindow(ws,data,days);
  if(!w)return [];
  const names=metricNames(fa);
  return insights(data,campaignDays(ws.id),{...w,goal:w.profile}).map(i=>insightText(i,fa,n=>showMetric('spend',n,w.currency,fa),k=>names[k]));
}

/**
 * Everything the Reporting agent writes from: both periods, coverage, campaigns and the panel's own findings.
 * The panel puts it in the job itself, so a briefing never depends on the model choosing to look something up.
 */
export function reportEvidence(wsId:string,days?:number){
  const ws=workspace(wsId)!,data=businessSources(wsId,true),w=reportWindow(ws,data,days),status=refreshStatus(wsId);
  const sources=status.sources.map(s=>({source:s.source,connected:s.connected,figures_until:s.through,last_refresh:s.ok_at,problem:s.problem}));
  const last=reporterReport(wsId),previous_briefing=last?{date:last.created_at.slice(0,10),title:last.title,brief:last.brief}:null;
  if(!w)return {no_figures:true,sources,previous_briefing};
  const {start,end,prevStart,prevEnd,currency,profile}=w;
  const round=(o:Record<string,number|null>)=>Object.fromEntries(Object.entries(o).filter(([,v])=>v!=null).map(([k,v])=>[k,Math.round(v!*10000)/10000]));
  const read=(from:string,to:string,channel:Parameters<typeof summarize>[3])=>{
    const s=summarize(data,from,to,channel,currency);
    return {...round(s.metrics),...(s.partial?{incomplete_days:true}:{})};
  };
  const rows=campaignDays(wsId),now=campaignTotals(rows,start,end),old=new Map(campaignTotals(rows,prevStart,prevEnd).map(c=>[c.channel+c.id,c]));
  const channels=(['meta','google_ads','organic','offline','other'] as const).filter(c=>[...data.daily,...data.cohorts].some(r=>r.channel===c&&r.day>=prevStart));
  const quality=profile?.qualityStages?.length?qualityStats(data,start,end,'all',profile.qualityStages):null;
  return {period:{start,end,days:w.days},compared_with:{start:prevStart,end:prevEnd},currency:currency||null,today:new Date().toISOString().slice(0,10),
    age_of_figures_days:Math.max(0,span(end,new Date().toISOString().slice(0,10))-1),sources,
    target:profile?.target?{metric:profile.metric,value:profile.target,days:profile.days}:null,
    totals:{now:read(start,end,'all'),before:read(prevStart,prevEnd,'all')},
    channels:channels.map(c=>({channel:c,now:read(start,end,c),before:read(prevStart,prevEnd,c)})),
    ...(quality?{qualified_leads:{count:quality.qualified,rate:quality.rate}}:{}),
    campaigns:now.slice(0,14).map(c=>{const b=old.get(c.channel+c.id);return {channel:c.channel,id:c.id,name:c.name,state:c.state,result_event:c.event,counts_as_result:outcomeGoal(c.goal),
      spend:Math.round(c.spend*100)/100,clicks:c.clicks,results:c.results,cost_per_result:c.cpr==null?null:Math.round(c.cpr*100)/100,
      before:b?{spend:Math.round(b.spend*100)/100,clicks:b.clicks,results:b.results,cost_per_result:b.cpr==null?null:Math.round(b.cpr*100)/100}:null};}),
    campaigns_not_listed:Math.max(0,now.length-14),panel_findings:businessInsights(ws,false,w.days),previous_briefing};
}

/** The tiles on a briefing come from the same totals as the page, never from the model's own arithmetic. */
export function briefingTiles(wsId:string,days?:number){
  const ws=workspace(wsId)!,data=businessSources(wsId),w=reportWindow(ws,data,days);
  if(!w)return {period:null,highlights:[]};
  const fa=/^fa\b/i.test(ws.settings.locale??''),names=metricNames(fa),now=summarize(data,w.start,w.end,'all',w.currency),old=summarize(data,w.prevStart,w.prevEnd,'all',w.currency);
  const highlights=(['spend','results','platformCost','leads','cpl','sales','revenue','organic'] as Metric[]).filter(k=>now.metrics[k]!=null).map(k=>{
    const value=now.metrics[k]!,before=old.metrics[k],comparable=now.coverageFor(k)&&now.coverageFor(k)===old.coverageFor(k)&&before;
    const change=comparable?(value-before)/before:0,lower=k==='cpl'||k==='platformCost';
    return {label:names[k],value:showMetric(k,value,w.currency,fa),tone:k==='spend'||Math.abs(change)<.1?'neutral':(change>0)!==lower?'good':'bad'};
  });
  return {period:{start:w.start,end:w.end,days:w.days},highlights};
}

/** Attribute the latest review to the proposing run, never the executor or reviewer. */
export function decisionResults(wsId:string){
  if(!one("SELECT 1 FROM sqlite_master WHERE type='table' AND name='action_outcomes'"))return [];
  return all(`WITH decisions AS (
    SELECT a.platform, r.model, a.edited_at, (SELECT o.verdict FROM action_outcomes o
     WHERE o.workspace_id=a.workspace_id AND o.action_id=a.id ORDER BY o.created_at DESC,o.rowid DESC LIMIT 1) AS verdict
    FROM actions a JOIN runs r ON r.workspace_id=a.workspace_id AND r.id=a.run_id
    WHERE a.workspace_id=? AND a.platform IN ('meta','google_ads') AND a.status='done'
      AND a.review_on IS NOT NULL AND r.mode='work' AND r.trigger!='test' AND r.model IS NOT NULL
  )
  SELECT platform,model,COUNT(*) AS applied,SUM(edited_at IS NOT NULL) AS edited,
    SUM(CASE WHEN verdict='kept' THEN 1 ELSE 0 END) AS kept,
    SUM(CASE WHEN verdict='not_kept' THEN 1 ELSE 0 END) AS missed,
    SUM(CASE WHEN verdict IN ('too_early','cannot_tell') THEN 1 ELSE 0 END) AS inconclusive,
    SUM(verdict IS NULL) AS pending
    FROM decisions GROUP BY platform,model ORDER BY platform,applied DESC,model`,wsId);
}

export async function reportingData(wsId:string) {
  const reports = all("SELECT p.agent_id,COUNT(*) n,MAX(p.created_at) last FROM reports p LEFT JOIN runs r ON r.id=p.run_id AND r.workspace_id=p.workspace_id WHERE p.workspace_id=? AND (r.id IS NULL OR r.mode IN ('work','execute')) GROUP BY p.agent_id",wsId);
  const work = all("SELECT agent_id,COUNT(*) jobs,SUM(status='succeeded') completed,SUM(status='failed') failed FROM runs WHERE workspace_id=? AND mode IN ('work','execute') GROUP BY agent_id",wsId);
  const agents = AGENTS.map(a=>{
    const mine=(r:any)=> r.agent_id===a.id || RETIRED_AGENTS[r.agent_id]?.now===a.id;
    const rows=reports.filter(mine);
    const total=(list:any[],key:string)=>list.reduce((sum,r)=>sum+Number(r[key]),0);
    return {id:a.id, reports:total(rows,'n'),latest:rows.map(r=>r.last).sort().at(-1) ?? null,
      completed:total(work.filter(mine),'completed'),failed:total(work.filter(mine),'failed')};
  });
  const archived=reports.filter(r=>Object.hasOwn(RETIRED_AGENTS,r.agent_id) && !RETIRED_AGENTS[r.agent_id].now)
    .map(r=>({id:r.agent_id,name:RETIRED_AGENTS[r.agent_id].name,reports:r.n,latest:r.last}));
  const w=workspace(wsId);
  const campaigns=w?(['meta','google_ads'] as const).flatMap(platform=>{
    const snapshot=paidBoard(w,platform).snapshot;
    return snapshot?.rows.map(r=>({...r,channel:platform,at:snapshot.at}))??[];
  }):[];
  const latest=reporterReport(wsId);
  const working=one("SELECT id FROM pipeline_runs WHERE workspace_id=? AND pipeline_id='business-report' AND status='running' ORDER BY started_at DESC LIMIT 1",wsId)?.id??null;
  return {...businessSources(wsId,true),agents,archived,campaigns,decisionResults:decisionResults(wsId),
    campaignDays:campaignDays(wsId),ads:w?await savedAds(w):[],adCoverage:w?adCoverage(w):{},refresh:w?refreshStatus(wsId):{auto:false,sources:[]},
    briefing:latest?{id:latest.id,title:latest.title,brief:latest.brief,created_at:latest.created_at,period:J<any>(latest.data,{}).report_period??null}:null,briefing_run:working};
}

export function agentJournal(wsId:string,id:string) {
  if (!AGENTS.some(a=>a.id===id) && !(Object.hasOwn(RETIRED_AGENTS,id) && !RETIRED_AGENTS[id].now)) throw new Error('Unknown agent.');
  const ids = [id,...Object.keys(RETIRED_AGENTS).filter(key=>RETIRED_AGENTS[key].now===id)];
  const where = ids.map(()=>'?').join(',');
  const jobs = all("SELECT r.id,r.status,r.mode,r.created_at,r.finished_at,r.pipeline_run_id,r.summary,r.action_id,a.status AS decision FROM runs r LEFT JOIN actions a ON a.id=r.action_id AND a.workspace_id=r.workspace_id WHERE r.workspace_id=? AND r.agent_id IN ("+where+") AND r.mode IN ('work','execute') ORDER BY r.created_at DESC LIMIT 50",wsId,...ids);
  return { jobs, reports:all("SELECT p.id,p.title,p.agent_id,p.run_id,p.kind,p.created_at,substr(COALESCE(NULLIF(p.brief,''),p.summary),1,400) digest,r.status FROM reports p LEFT JOIN runs r ON r.id=p.run_id AND r.workspace_id=p.workspace_id WHERE p.workspace_id=? AND (r.id IS NULL OR r.mode IN ('work','execute')) AND p.agent_id IN ("+where+") ORDER BY p.created_at DESC",wsId,...ids) };
}

// Deliberately use the same date anchor and attribution rules as Reports. One block per business.
export function hasFigures(wsId:string) { const {daily,cohorts}=businessSources(wsId); return daily.length+cohorts.length>0; }
/** Gregorian or Persian calendar, as the reader writes dates. */
const dayText=(day:string,fa:boolean)=>fa?new Date(day+'T12:00:00Z').toLocaleDateString('fa-IR',{timeZone:'UTC',day:'numeric',month:'long',year:'numeric'}):day;
export function performanceSummary(ws:{id:string; settings:any},fa=false,days?:number) {
  const {currency,report_profile}=ws.settings;
  const profile=reportProfile.safeParse(report_profile).data;
  const unit=/^[A-Z]{3}$/.test(currency)?currency:'';
  const data=businessSources(ws.id,!!profile?.qualityStages?.length);
  const end=[...data.daily,...data.cohorts].map(r=>r.day).sort().at(-1);
  if (!end) return fa?'هنوز آمار روزانه‌ای ثبت نشده است.':'No daily figures recorded yet.';
  const start=shift(end,1-(days??profile?.days??30));
  const period=summarize(data,start,end,'all',unit), stats=period.metrics;
  const labels:Partial<Record<Metric,string>>=fa
    ? {spend:'هزینهٔ تبلیغات',results:'نتایج تبلیغات',leads:'لید CRM',sales:'فروش CRM',revenue:'درآمد کل',roas:'بازده تبلیغات',cpl:'هزینهٔ لید تبلیغاتی CRM',organic:'کلیک ارگانیک'}
    : {spend:'Ad spend',results:'Platform results',leads:'CRM leads',sales:'CRM sales',revenue:'Total revenue',roas:'Paid ROAS',cpl:'Paid CRM CPL',organic:'Organic clicks'};
  const value=(k:Metric,n:number)=>n.toLocaleString(fa?'fa-IR':'en-US',{maximumFractionDigits:2})+
    (k==='roas'?'×':['revenue','cpl','spend'].includes(k)?' '+(unit||(fa?'(واحد پول نامشخص)':'(currency unset)')):'');
  const metrics=(Object.keys(labels) as Metric[]).filter(k=>stats[k]!=null).map(k=>labels[k]+' '+value(k,stats[k]!));
  const lines=[(fa?'آمار ذخیره‌شده از ':'Saved figures from ')+dayText(start,fa)+(fa?' تا ':' to ')+dayText(end,fa),
    metrics.join(' · ') || (fa?'شاخص قابل محاسبه نیست.':'No calculable metrics.')];
  if(profile?.qualityStages?.length){
    const q=qualityStats(data,start,end,'all',profile.qualityStages);
    if(q.qualified!=null&&q.rate!=null)lines.push((fa?'لید واجد شرایط ':'Qualified leads ')+q.qualified.toLocaleString(fa?'fa-IR':'en-US')+' · '+q.rate.toLocaleString(fa?'fa-IR':'en-US',{style:'percent'})+' ('+profile.qualityStages.join(', ')+')');
  }
  if(profile?.target&&(days??profile.days)===profile.days) {
    const {metric,target}=profile, n=stats[metric];
    const verdict=n==null || !period.coverageFor(metric) ? (fa?'داده کافی نیست':'Insufficient coverage') :
      (metric==='cpl'?n<=target:n>=target)?(fa?'محقق شد':'Met'):(fa?'محقق نشد':'Missed');
    lines.push((fa?'هدف دوره برای ':'Period target for ')+labels[metric]+' '+value(metric,target)+' · '+verdict);
  }
  const found=businessInsights(ws,fa,days).slice(0,3);
  if(found.length) lines.push(found.map(f=>'- '+f).join('\n'));
  if(Date.now()-Date.parse(end)>3*86400000) lines.push(fa?'داده‌ها قدیمی‌اند.':'Historical data.');
  if(period.partial) lines.push(fa?'پوشش ناقص است. فقط روزهای ثبت‌شده محاسبه شده‌اند.':'Partial coverage. Recorded days only.');
  if(stats.spend!=null&&!period.aligned) lines.push(fa?'برای بازده تبلیغات، تاریخ و منبع داده‌های CRM و تبلیغات باید یکسان باشند.':'Paid ROAS needs CRM totals for matching days and paid channels.');
  if(!period.valid) lines.push(fa?'واحد پول CRM متفاوت است.':'CRM currency mismatch.');
  return lines.join('\n\n');
}
