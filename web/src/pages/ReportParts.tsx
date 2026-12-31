// The pieces of a business report. Each one shows saved figures only and says plainly what is missing.
import { Fragment, useEffect, useId, useMemo, useRef, useState } from 'react';
import { ArrowDownRight, ArrowUpRight, Check, CircleAlert, Download, FileText, Minus, Plug, RefreshCw, Target } from 'lucide-react';
import { api, useApp } from '../api';
import { Button } from '../ui';
import { ReportDrawer } from '../shared';
import { campaignTotals, insightText, outcomeGoal, shift, span, type CampaignDay, type Channel, type Insight, type Metric } from '../../../server/performance';
import type { SourceStatus } from '../../../shared/report';
import { saveTable, short, sourceNames, useLabels, type Data } from './report-labels';

export type Point={day:string;now:number|null;before:number|null;beforeDay:string|null};

/** One measure over time, with the earlier period behind it. Arrow keys and the pointer read exact values. */
export function TrendChart({points,metric,compared}:{points:Point[];metric:Metric;compared:boolean}) {
  const {fa,t,labels,format}=useLabels();
  const box=useRef<HTMLDivElement>(null),[width,setWidth]=useState(760),[at,setAt]=useState<number|null>(null),title=useId();
  useEffect(()=>{
    const el=box.current;
    if(!el)return;
    const watch=new ResizeObserver(([entry])=>setWidth(Math.max(280,entry.contentRect.width)));
    watch.observe(el);
    return()=>watch.disconnect();
  },[]);
  const height=width<520?210:270,left=width<520?46:62,right=14,top=16,bottom=30;
  const values=points.flatMap(p=>[p.now,compared?p.before:null]).filter((v):v is number=>v!=null);
  const max=Math.max(...values,0),step=niceStep(max/4),ceiling=Math.max(step*Math.ceil(max/step),step);
  const x=(i:number)=>points.length<2?(left+width-right)/2:left+(width-left-right)*i/(points.length-1);
  const y=(v:number)=>top+(height-top-bottom)*(1-v/ceiling);
  const line=(key:'now'|'before')=>{
    let pen=false;
    return points.map((p,i)=>{const v=p[key];if(v==null){pen=false;return '';}const c=(pen?'L':'M')+x(i).toFixed(1)+' '+y(v).toFixed(1);pen=true;return c;}).join('');
  };
  // A single recorded day between two gaps has no line, so it gets a dot.
  const alone=points.map((p,i)=>p.now!=null&&points[i-1]?.now==null&&points[i+1]?.now==null?i:-1).filter(i=>i>=0);
  const ticks=Array.from({length:Math.round(ceiling/step)+1},(_,i)=>i*step);
  const every=Math.max(1,Math.ceil(points.length/(width<520?4:8)));
  const read=(clientX:number)=>{
    const rect=box.current!.getBoundingClientRect();
    setAt(Math.min(points.length-1,Math.max(0,Math.round((clientX-rect.left-left)/(width-left-right)*(points.length-1)))));
  };
  const seen=at==null?null:points[at];
  if(!values.length)return <p className="rt-none">{t('There are no daily figures for this measure in the period.','برای این شاخص در این دوره آمار روزانه نیست.')}</p>;
  return <figure className="rt-chart" dir="ltr">
    <div className="rt-key" dir={fa?'rtl':'ltr'}><span><i className="rt-now"/>{t('This period','این دوره')}</span>{compared&&<span><i className="rt-before"/>{t('Comparison period','دورهٔ مقایسه')}</span>}</div>
    <div ref={box} className="rt-plot" tabIndex={0} role="img" aria-labelledby={title}
      onPointerMove={e=>read(e.clientX)} onPointerDown={e=>read(e.clientX)} onPointerLeave={()=>setAt(null)} onBlur={()=>setAt(null)}
      onKeyDown={e=>{if(e.key==='ArrowRight'||e.key==='ArrowLeft'){e.preventDefault();setAt(i=>Math.min(points.length-1,Math.max(0,(i??(e.key==='ArrowRight'?-1:points.length))+(e.key==='ArrowRight'?1:-1))));}if(e.key==='Escape')setAt(null);}}>
      <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`}>
        <title id={title}>{labels[metric]}</title>
        {ticks.map(v=><g key={v}><line x1={left} x2={width-right} y1={y(v)} y2={y(v)} className={v?'rt-grid':'rt-base'}/><text x={left-9} y={y(v)+4} textAnchor="end">{format(metric,v)}</text></g>)}
        {points.map((p,i)=>i%every===0&&<text key={p.day} x={x(i)} y={height-8} textAnchor={i===0&&points.length>1?'start':'middle'}>{short(p.day,fa,false)}</text>)}
        {compared&&<path d={line('before')} className="rt-line rt-before"/>}
        <path d={line('now')} className="rt-line rt-now"/>
        {alone.map(i=><circle key={i} cx={x(i)} cy={y(points[i].now!)} r={3} className="rt-dot"/>)}
        {seen&&<><line x1={x(at!)} x2={x(at!)} y1={top} y2={height-bottom} className="rt-cross"/>
          {compared&&seen.before!=null&&<circle cx={x(at!)} cy={y(seen.before)} r={4} className="rt-dot rt-was"/>}
          {seen.now!=null&&<circle cx={x(at!)} cy={y(seen.now)} r={5} className="rt-dot"/>}</>}
      </svg>
      {seen&&<div className="rt-tip" dir={fa?'rtl':'ltr'} role="status" style={{left:Math.min(Math.max(x(at!),92),width-92)}}>
        <b>{format(metric,seen.now)}</b><span>{short(seen.day,fa)}</span>
        {compared&&seen.beforeDay&&<small>{short(seen.beforeDay,fa,false)}: {format(metric,seen.before)}</small>}</div>}
    </div>
    <details className="rt-table" dir={fa?'rtl':'ltr'}><summary>{t('Show as a table','نمایش به شکل جدول')}</summary>
      <div className="mp-scroll"><table><thead><tr><th>{t('Day','روز')}</th><th>{labels[metric]}</th>{compared&&<th>{t('Comparison period','دورهٔ مقایسه')}</th>}</tr></thead>
        <tbody>{points.map(p=><tr key={p.day}><th>{short(p.day,fa)}</th><td>{format(metric,p.now)}</td>{compared&&<td>{format(metric,p.before)}</td>}</tr>)}</tbody></table></div></details>
  </figure>;
}
function niceStep(raw:number){
  if(!(raw>0))return 1;
  const unit=10**Math.floor(Math.log10(raw)),n=raw/unit;
  return (n<=1?1:n<=2?2:n<=2.5?2.5:n<=5?5:10)*unit;
}

/** How current each connected source is, and what to do when one could not be read. */
export function Freshness({data,refreshing,onRefresh}:{data:Data;refreshing:boolean;onRefresh:()=>void}) {
  const {fa,t,ago}=useLabels();
  const mine=data.refresh.sources.filter(s=>s.selected);
  const text=(s:SourceStatus)=>{
    if(s.running)return t('Reading now','در حال خواندن');
    if(!s.connected)return t('Connection needs attention','اتصال نیاز به بررسی دارد');
    if(s.problem==='access')return t('Sign in again','ورود دوباره لازم است');
    if(s.problem==='unsupported')return t('No daily figures from this connection','این اتصال آمار روزانه نمی‌دهد');
    if(s.problem)return t('Last read failed. It will retry.','خواندن آخر ناموفق بود. دوباره امتحان می‌شود.');
    return s.through?t('Up to ','تا ')+short(s.through,fa,false):t('Not read yet','هنوز خوانده نشده');
  };
  const problem=(s:SourceStatus)=>!s.running&&(!s.connected||!!s.problem);
  const link=(s:SourceStatus)=>'#/connections/'+(s.source==='meta'?'meta-ads':s.source==='google_ads'?'google-ads':'gsc');
  return <div className="rf">
    {mine.map(s=>{const body=<><i className={'src-'+(s.source==='gsc'?'organic':s.source)}/><b>{sourceNames[s.source]}</b><span>{text(s)}</span>{s.ok_at&&!problem(s)&&!s.running&&<small>{s.ads_running?t('reading single ads','در حال خواندن تک‌تک آگهی‌ها'):ago(s.ok_at)}</small>}</>;
      return problem(s)&&(!s.connected||s.problem==='access')?<a key={s.source} className="rf-source bad" href={link(s)}>{body}</a>:<div key={s.source} className={'rf-source'+(problem(s)?' bad':'')}>{body}</div>;})}
    {mine.length>0&&<Button size="sm" icon={<RefreshCw className={refreshing?'spin':''}/>} disabled={refreshing} onClick={onRefresh}>{refreshing?t('Updating…','در حال به‌روزرسانی…'):t('Update now','به‌روزرسانی')}</Button>}
  </div>;
}

const icons={good:ArrowUpRight,bad:CircleAlert,warn:Target,neutral:Minus};
export function Findings({list}:{list:Insight[]}) {
  const {fa,t,money,labels}=useLabels();
  const tone={good:t('Going well','خوب پیش می‌رود'),bad:t('Needs attention','نیاز به توجه'),warn:t('Keep in mind','در نظر داشته باش'),neutral:t('Compare','مقایسه')};
  return <ul className="ri">{list.map(i=>{const Icon=i.tone==='good'&&(i.change??0)<0?ArrowDownRight:icons[i.tone];
    return <li key={i.id+(i.name??'')+(i.channel??'')} className={'ri-'+i.tone}><span className="ri-mark"><Icon aria-hidden/>{tone[i.tone]}</span><p>{insightText(i,fa,money,k=>labels[k])}</p></li>;})}</ul>;
}

/** The Reporting Specialist's latest briefing, and the one way to ask for a new one. */
export function BriefingCard({data,days,reload}:{data:Data;days:number;reload:()=>Promise<void>}) {
  const {ws,toast}=useApp(),{fa,t}=useLabels();
  const [open,setOpen]=useState(false),[busy,setBusy]=useState(false);
  const b=data.briefing,working=!!data.briefing_run||busy;
  const write=async()=>{
    setBusy(true);
    try{await api('/ws/'+ws.id+'/pipelines/business-report/run',{body:{params:[7,30,90].includes(days)?{days}:{}}});await reload();toast(t('The Reporting Specialist has started','متخصص ریپورت شروع کرد'));}
    catch(e){toast((e as Error).message,true);}finally{setBusy(false);}
  };
  return <section className="mp-box rb"><div className="rb-head"><h3>{t('Written briefing','گزارش نوشته‌شده')}</h3>{b&&<small>{short(b.created_at.slice(0,10),fa)}</small>}</div>
    {b?<><strong dir="auto">{b.title}</strong><div className="rb-text" dir="auto">{b.brief.split(/\r?\n/).filter(Boolean).map((l,i)=><p key={i}>{l}</p>)}</div></>
      :<p>{t('The Reporting Specialist can turn these figures into a short text: what changed, why, and what to do next.','متخصص ریپورت این اعداد را به متنی کوتاه تبدیل می‌کند: چه چیزی عوض شد، چرا، و قدم بعدی چیست.')}</p>}
    <div className="row wrap">{b&&<Button size="sm" icon={<FileText/>} onClick={()=>setOpen(true)}>{t('Read in full','خواندن کامل')}</Button>}
      <Button size="sm" variant={b?undefined:'primary'} disabled={working} busy={busy} onClick={()=>void write()}>{working?t('Writing…','در حال نوشتن…'):b?t('Write a new briefing','نوشتن گزارش جدید'):t('Write the briefing','نوشتن گزارش')}</Button></div>
    {open&&b&&<ReportDrawer id={b.id} onClose={()=>setOpen(false)}/>}
  </section>;
}

type SortKey='spend'|'results'|'cpr'|'ctr'|'cpc';
/** The share of a whole as a thin line under a figure. */
export const Share=({channel,part,label}:{channel:string;part:number;label:string})=><span className={'rc-bar src-'+channel} title={label}><span style={{width:Math.max(2,part*100)+'%'}}/></span>;
/** Every campaign that ran in the selected dates, next to its own earlier period. Choosing a name narrows the whole report to it. */
export function CampaignTable({rows,start,end,before,until,channel,compared,picked,onPick}:{rows:CampaignDay[];start:string;end:string;before:string;until:string;channel:Channel|'all';compared:boolean;picked:string[];onPick:(key:string)=>void}) {
  const {t,source,money,number,percent}=useLabels();
  const [sort,setSort]=useState<SortKey>('spend'),[more,setMore]=useState(false);
  const now=useMemo(()=>campaignTotals(rows,start,end,channel),[rows,start,end,channel]);
  const old=useMemo(()=>new Map(campaignTotals(rows,before,until,channel).map(c=>[c.channel+c.id,c])),[rows,before,until,channel]);
  if(!now.length)return <p>{t('No campaign ran in these dates.','در این تاریخ‌ها کمپینی اجرا نشده است.')}</p>;
  // Unknown values always go last, whichever way a column sorts.
  const lower=(k:SortKey)=>k==='cpr'||k==='cpc';
  const list=[...now].sort((a,b)=>{const x=a[sort],y=b[sort];return x==null||y==null?Number(x==null)-Number(y==null)||b.spend-a.spend:lower(sort)?x-y:y-x;});
  const complete=compared&&rows.some(r=>r.day<=before);
  const groups=(['meta','google_ads'] as const).map(c=>({c,list:list.filter(x=>x.channel===c)})).filter(g=>g.list.length);
  const sum=(items:typeof now)=>{
    const spend=items.reduce((n,x)=>n+x.spend,0),clicks=items.reduce((n,x)=>n+x.clicks,0),impressions=items.reduce((n,x)=>n+x.impressions,0);
    const counted=items.filter(x=>x.results!=null&&outcomeGoal(x.goal)),results=counted.length?counted.reduce((n,x)=>n+x.results!,0):null;
    return {spend,clicks,impressions,results,currency:items[0].currency,ctr:impressions?clicks/impressions:null,cpc:clicks?spend/clicks:null,cpr:results?spend/results:null};
  };
  const head=(key:SortKey,label:string)=><th aria-sort={sort===key?(lower(key)?'ascending':'descending'):undefined}><button className="rc-sort" aria-pressed={sort===key} onClick={()=>setSort(key)}>{label}</button></th>;
  const move=(now:number|null,was:number|null|undefined,lower=false,neutral=false)=>{
    if(!complete||now==null||!was)return null;
    const change=(now-was)/was;
    if(Math.abs(change)<.005)return null;
    return <small className="mp-change"><b dir="ltr" className={neutral||Math.abs(change)<.05?'':(change>0)!==lower?'up':'down'}>{change>0?'▲':'▼'} {percent(Math.abs(change))}</b></small>;
  };
  const total=(label:React.ReactNode,items:typeof now,key:string)=>{const s=sum(items),cash=(v:number|null)=>v==null?'—':money(v,s.currency??undefined);
    return <tr className="sum" key={key}><th>{label}</th><td>{cash(s.spend)}</td><td>{number(s.impressions)}</td><td>{number(s.clicks)}</td><td>{s.ctr==null?'—':percent(s.ctr,2)}</td><td>{cash(s.cpc)}</td><td>{s.results==null?'—':number(s.results,1)}</td><td>{cash(s.cpr)}</td></tr>;};
  const oneCurrency=new Set(now.map(c=>c.currency)).size===1;
  return <><div className="mp-scroll"><table className="rc"><thead><tr><th>{t('Campaign','کمپین')}</th>{head('spend',t('Spend','هزینه'))}<th>{t('Impressions','نمایش')}</th><th>{t('Clicks','کلیک')}</th>{head('ctr',t('Click rate','نرخ کلیک'))}{head('cpc',t('Cost per click','هزینهٔ هر کلیک'))}{head('results',t('Results','نتیجه'))}{head('cpr',t('Cost per result','هزینهٔ هر نتیجه'))}</tr></thead>
    <tbody>{groups.map(g=><Fragment key={g.c}>{(more?g.list:g.list.slice(0,8)).map(c=>{const key=c.channel+c.id,was=old.get(key),all=sum(g.list).spend,part=all?c.spend/all:0,same=!!was&&was.event===c.event;
      return <tr key={key}><th><div className="rc-name"><span className={'src-'+c.channel}><i/>{source(c.channel)}</span><State value={c.state}/></div>
          <button className="mp-link rc-pick" aria-pressed={picked.includes(key)} title={picked.includes(key)?t('Show every campaign again','نمایش دوبارهٔ همهٔ کمپین‌ها'):t('Show only this campaign','فقط همین کمپین را نشان بده')} onClick={()=>onPick(key)} dir="auto">{c.name}</button></th>
        <td>{money(c.spend,c.currency??undefined)}{move(c.spend,was?.spend,false,true)}<Share channel={c.channel} part={part} label={percent(part)}/></td>
        <td>{number(c.impressions)}</td><td>{number(c.clicks)}</td><td>{c.ctr==null?'—':percent(c.ctr,2)}</td><td>{c.cpc==null?'—':money(c.cpc,c.currency??undefined)}</td>
        <td>{c.results==null?'—':number(c.results,1)}{same&&outcomeGoal(c.goal)&&move(c.results,was!.results)}<small className="rc-event">{eventName(c.event,c.goal,t)}</small></td>
        <td>{c.cpr==null?'—':money(c.cpr,c.currency??undefined)}{same&&move(c.cpr,was!.cpr,true)}</td></tr>;})}
      {g.list.length>1&&total(<span className={'src-'+g.c}><i/>{t('Total ','جمع ')+source(g.c)}</span>,g.list,g.c)}</Fragment>)}
      {groups.length>1&&oneCurrency&&total(t('All campaigns','همهٔ کمپین‌ها'),now,'all')}</tbody></table></div>
    <div className="row wrap">{groups.some(g=>g.list.length>8)&&<Button size="sm" onClick={()=>setMore(!more)}>{more?t('Show fewer','نمایش کمتر'):t('Show all campaigns','نمایش همهٔ کمپین‌ها')+' ('+number(now.length)+')'}</Button>}
      <Button size="sm" variant="ghost" icon={<Download/>} onClick={()=>saveTable(`campaigns ${start} ${end}`,[['Platform','Campaign','Status','Spend','Currency','Impressions','Clicks','Click rate','Cost per click','Results','Result','Cost per result'],
        ...list.map(c=>[c.channel,c.name,c.state,c.spend,c.currency,c.impressions,c.clicks,c.ctr,c.cpc,c.results,c.event,c.cpr])])}>{t('Download for Excel','دانلود برای اکسل')}</Button></div></>;
}
/** The direction of a measure at a glance. Exact values are in the big chart. */
export function Spark({values}:{values:(number|null)[]}) {
  const known=values.filter((v):v is number=>v!=null);
  if(known.length<3)return null;
  const max=Math.max(...known),min=Math.min(...known,0),y=(v:number)=>26-24*(max===min?.5:(v-min)/(max-min));
  let pen=false;
  const path=values.map((v,i)=>{if(v==null){pen=false;return '';}const c=(pen?'L':'M')+(100*i/(values.length-1)).toFixed(2)+' '+y(v).toFixed(2);pen=true;return c;}).join('');
  return <svg className="mp-spark" viewBox="0 0 100 28" preserveAspectRatio="none" aria-hidden><path d={path} vectorEffect="non-scaling-stroke"/></svg>;
}
export const goalName=(goal:string,t:(en:string,fa:string)=>string)=>eventName(goal==='results'?t('Other results','نتیجه‌های دیگر'):'',goal,t);
export function eventName(event:string,goal:string,t:(en:string,fa:string)=>string){
  const known:Record<string,[string,string]>={leads:['Leads','لید'],sales:['Purchases','خرید'],messages:['Conversations','گفت‌وگو'],traffic:['Clicks to the site','کلیک به سایت'],awareness:['Reach','دیده‌شدن']};
  if(known[goal])return t(...known[goal]);
  return event?event.split(/[:.]/).at(-1)!.replaceAll('_',' '):t('Not reported','گزارش نشده');
}
export function State({value}:{value:string}) {
  const {t}=useLabels();
  const on=/^(?:ACTIVE|ENABLED)$/.test(value),off=/PAUSED|REMOVED|ARCHIVED|DELETED/.test(value);
  return <span className={'rs '+(on?'on':off?'off':'')}>{on?t('Active','فعال'):/REMOVED|DELETED/.test(value)?t('Removed','حذف‌شده'):/ARCHIVED/.test(value)?t('Archived','آرشیو'):off?t('Paused','متوقف'):value.toLowerCase().replaceAll('_',' ')}</span>;
}

/** What a business without figures does first. Finished steps stay visible so progress is clear. */
export function FirstSteps({data,openGoal,openImport}:{data:Data;openGoal:()=>void;openImport:()=>void}) {
  const {ws}=useApp(),{t}=useLabels();
  const status=(k:string)=>data.refresh.sources.find(s=>s.source===k);
  const step=(k:'meta'|'google_ads'|'gsc',href:string,title:string,why:string)=>{const s=status(k);return {done:!!s?.connected,title,why,action:<a className="btn sm" href={'#/connections/'+href}><Plug/>{s?.selected?t('Check','بررسی'):t('Connect','اتصال')}</a>};};
  const steps=[
    step('meta','meta-ads','Meta Ads',t('Spend, results and the ads themselves from Facebook and Instagram','هزینه، نتیجه و خود آگهی‌های فیسبوک و اینستاگرام')),
    step('google_ads','google-ads','Google Ads',t('Spend and conversions from Google campaigns','هزینه و تبدیل کمپین‌های گوگل')),
    step('gsc','gsc','Search Console',t('Visits from unpaid Google results','بازدید از نتایج رایگان گوگل')),
    {done:!!(ws.settings.goal&&ws.settings.report_profile?.target),title:t('A target','هدف عددی'),why:t('Lets the report say whether the period went well','تا ریپورت بگوید دوره خوب بوده یا نه'),action:<Button size="sm" icon={<Target/>} onClick={openGoal}>{t('Set target','تعیین هدف')}</Button>},
    {done:data.cohorts.length>0,title:t('Leads and sales','لید و فروش'),why:t('Shows real sales next to what the ad platforms claim','فروش واقعی را کنار عدد پلتفرم‌ها نشان می‌دهد'),action:<Button size="sm" onClick={openImport}>{t('Connect or import','اتصال یا ورود داده')}</Button>},
  ];
  const next=steps.findIndex(s=>!s.done);
  return <section className="mp-box rp-empty rn"><h2>{steps.some(s=>s.done)&&status('meta')?.connected||status('google_ads')?.connected?t('Figures are on their way','آمار در راه است'):t('Connect one account to start this report','برای شروع ریپورت یک حساب را وصل کن')}</h2>
    <p>{t('One connected account is enough. The panel then reads its figures every day by itself.','یک حساب وصل‌شده کافی است. بعد از آن پنل هر روز خودش آمار را می‌خواند.')}</p>
    <ul>{steps.map((s,i)=><li key={s.title} className={s.done?'done':i===next?'next':''}><span className="rn-mark">{s.done?<Check aria-label={t('Done','انجام شد')}/>:null}</span><div><b>{s.title}</b><small>{s.why}</small></div>{!s.done&&s.action}</li>)}</ul></section>;
}

/** Daily points for the chart. Ratios are worked out per day from the same totals, never averaged. */
export function trendPoints(start:string,end:string,before:string,value:(day:string)=>number|null,compared:boolean,until:string):Point[]{
  // Long periods are drawn by day up to six months; the axis thins its labels instead of hiding days.
  const n=Math.min(span(start,end),3660),earlier=compared?span(before,until):0;
  return Array.from({length:n},(_,i)=>{const day=shift(start,i),beforeDay=i<earlier?shift(before,i):null;
    return {day,now:value(day),before:beforeDay?value(beforeDay):null,beforeDay};});
}
