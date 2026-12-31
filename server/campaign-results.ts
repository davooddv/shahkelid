import {z} from 'zod';
import {all,db,exec,now,workspace} from './db.ts';
import {binding,channelReport} from './live-ads.ts';
import {shift} from './performance.ts';
import {rates,type AdChannel,type PeriodRead,type Delivery,type WindowDays} from '../shared/ads-audit.ts';

type Business=NonNullable<ReturnType<typeof workspace>>;
db.exec(`CREATE TABLE IF NOT EXISTS campaign_cohorts(
 workspace_id TEXT,platform TEXT,account TEXT,zone TEXT,campaign TEXT,day TEXT,currency TEXT,
 leads INTEGER,qualified INTEGER,sales INTEGER,revenue REAL,closed INTEGER,updated TEXT,
 PRIMARY KEY(workspace_id,platform,account,zone,campaign,day,currency))`);

const count=z.string().regex(/^\d{1,8}$/).transform(Number);
const schema=z.tuple([z.iso.date(),z.enum(['meta','google_ads']),z.string().regex(/^\d+$/),z.string().regex(/^\d+$/),
 z.string().regex(/^[A-Z]{3}$/),count,count,count,z.string().regex(/^\d{1,12}(?:\.\d{1,6})?$/).transform(Number),z.enum(['0','1'])]);
export const columns='day,platform,account,campaign,currency,leads,qualified,sales,revenue,closed';
function check(ok:unknown,message:string):asserts ok {
 if(!ok)throw Object.assign(Error(message),{status:400});
}
function range(read:PeriodRead,days:WindowDays){
 const [period,zone]=read.period.split(' · ');
 const [start,end]=period.split(' – ');
 if(!zone||days===1||!z.iso.date().safeParse(start).success||shift(start,days-1)!==end)return;
 const prior=shift(start,-days);
 return {start,end,zone,prior,matched:read.priorPeriod===prior+' – '+shift(start,-1)};
}
export function importCampaignRows(w:Business,p:AdChannel,read:PeriodRead,days:WindowDays,csv:string,save:boolean){
 const window=range(read,days);
 check(window&&!read.accountMismatch&&Date.now()-Date.parse(read.at)<300000,'Refresh a dated, reconciled 7, 30 or 90 day report.');
 const account=binding(w,p).id;
 const campaigns=new Map([...read.previous??[],...read.campaigns].map(c=>[c.id,c.currency]));
 check(typeof csv==='string'&&csv.length<900000,'Choose a CSV under 900 KB.');
 const [header,...lines]=csv.trim().split(/\r?\n/);
 check(header===columns&&lines.length>0&&lines.length<=10000,'Use the template header and 1–10000 daily rows.');
 const keys=new Set<string>();
 const rows=lines.map((line,i)=>{
   const parsed=schema.safeParse(line.split(',').map(v=>v.trim()));
   const error='Check row '+(i+2)+'. ';
   check(parsed.success,error+'Use the template with plain numbers and no personal data.');
   const [day,platform,id,campaign,currency,leads,qualified,sales,revenue,closed]=parsed.data;
   check(id===account&&platform===p&&campaigns.get(campaign)===currency,error+'Check account, campaign, platform and currency.');
   check(day>=window.prior&&day<=window.end&&!keys.has(day+'/'+campaign),error+'Duplicate or out-of-period day.');
   check(sales<=qualified&&qualified<=leads&&(sales>0||!revenue),error+'Check funnel counts and revenue.');
   keys.add(day+'/'+campaign);
   return [w.id,p,id,window.zone,campaign,day,currency,leads,qualified,sales,revenue,Number(closed)];
 });
 const existing=new Set(all('SELECT day,campaign,currency FROM campaign_cohorts WHERE workspace_id=? AND platform=? AND account=? AND zone=? AND day BETWEEN ? AND ?',w.id,p,account,window.zone,window.prior,window.end).map(r=>[r.day,r.campaign,r.currency].join('/')));
 if(save){
   db.exec('BEGIN IMMEDIATE');
   try{
     const updated=now();
     for(const row of rows)exec('INSERT OR REPLACE INTO campaign_cohorts VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)',...row,updated);
     db.exec('COMMIT');
   }catch(e){db.exec('ROLLBACK');throw e;}
 }
 return {rows:rows.length,replaced:rows.filter(r=>existing.has([r[5],r[4],r[6]].join('/'))).length,campaigns:new Set(rows.map(r=>r[4])).size};
}
const divide=(a:number,b:number)=>b>0?a/b:null;
function funnel(rows:any[],days:number,c:Delivery){
 if(!rows.length)return null;
 const sum=(k:string)=>rows.reduce((s,r)=>s+r[k],0);
 const coverage={days:rows.length,closed:sum('closed'),updated:rows.map(r=>r.updated).sort()[0]};
 if(rows.length!==days||coverage.closed!==days||c.spend==null)return {...coverage,metrics:null};
 const leads=sum('leads'),qualified=sum('qualified'),sales=sum('sales'),revenue=sum('revenue');
 return {...coverage,metrics:{leads,qualified,sales,revenue,qualification:divide(qualified,leads),closeRate:divide(sales,qualified),
   cpql:divide(c.spend,qualified),cac:divide(c.spend,sales),roas:divide(revenue,c.spend)}};
}
export function decisions(w:Business,p:AdChannel,read:PeriodRead,days:WindowDays){
 const dates=range(read,days),account=binding(w,p).id;
 if(!dates||!account||read.accountMismatch)return;
 const rows=all('SELECT * FROM campaign_cohorts WHERE workspace_id=? AND platform=? AND account=? AND zone=? AND day BETWEEN ? AND ?',w.id,p,account,dates.zone,dates.prior,dates.end);
 const groups=new Map<string,any[]>();
 for(const row of rows){
   const key=row.campaign+'/'+row.currency;
   if(!groups.has(key))groups.set(key,[]);
   groups.get(key)!.push(row);
 }
 const prior=new Map(read.previous?.map(c=>[c.id,c]));
 const lag=w.settings[p+'_lag_days']??w.settings.alert_ignore_days;
 const minimum=Number(w.settings.alert_min_results??10);
 const items=read.campaigns.map(c=>{
   const prev=prior.get(c.id),list=groups.get(c.id+'/'+c.currency)??[];
   const crm=funnel(list.filter(r=>r.day>=dates.start),days,c);
   const previousCRM=prev&&dates.matched&&c.currency===prev.currency?funnel(list.filter(r=>r.day<dates.start),days,prev):null;
   const compatible=prev&&dates.matched&&c.currency&&prev.currency===c.currency&&c.event&&c.event===prev.event&&c.attribution===prev.attribution&&c.goal===prev.goal&&c.goal!=='awareness'&&c.goal!=='traffic';
   const before=compatible?rates(prev!):undefined,after=rates(c);
   const factors=before?.cpm&&before.ctr&&before.cvr&&after.cpm&&after.ctr&&after.cvr?
     {auction:after.cpm/before.cpm,click:before.ctr/after.ctr,conversion:before.cvr/after.cvr}:null;
   const driver=factors?Object.entries(factors).sort((a,b)=>Math.abs(Math.log(b[1]))-Math.abs(Math.log(a[1])))[0][0]:null;
   const drift=before?.cpa&&after.cpa!=null?after.cpa/before.cpa-1:null;
   const sales=crm?.metrics,old=previousCRM?.metrics;
   const conflict=!!(sales&&old&&sales.roas!=null&&old.roas!=null&&sales.roas<old.roas&&drift!=null&&drift<0);
   const reason=!['ACTIVE','ENABLED'].includes(c.state)?'inactive':crm&&!sales?'open':conflict?'quality':
     sales&&sales.qualified>0&&!sales.sales?'pipeline':!compatible||!factors?'coverage':
     lag==null||lag===''?'lag':Math.min(c.results??0,prev?.results??0)<minimum?'sample':
     drift!=null&&drift>=0.15?driver:drift!=null&&drift<=-0.15?'protect':'monitor';
   return {id:c.id,currency:c.currency,spend:c.spend,crm,previousCRM,driver,factors,drift,reason};
 });
 return {dates,account,columns,minimum,lag:lag??null,items};
}
export async function savedDecisions(w:Business,p:AdChannel){
 const days=w.settings.report_profile?.days===90?90:w.settings.report_profile?.days===30?30:7;
 const state=await channelReport(w,p,days,'saved');
 if(!state.read)return;
 const d=decisions(w,p,state.read,days);
 if(d)return {as_of:state.read.at,period:state.read.period,prior:state.read.priorPeriod,lag:d.lag,
   caution:'Historical context only. Recheck live. Imported CRM by acquisition day, no cross-channel attribution. Factors are multiplicative, not causal.',
   campaigns:d.items.sort((a,b)=>Number(!!b.crm)-Number(!!a.crm)).slice(0,12)};
}
