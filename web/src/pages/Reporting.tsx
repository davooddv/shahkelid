import { tx } from '../i18n';
import { useState } from 'react';
import { ArrowUpRight, ChartNoAxesCombined, FileInput, Maximize2, Minimize2, Radio, Target, Files } from 'lucide-react';
import { api, fmt, useApp, useData } from '../api';
import { Avatar, Button, Drawer, Loading, Seg } from '../ui';
import { Learned, ReportDrawer, RunDrawer } from '../shared';
import { parseLeadDetails, parseCohorts, type Metric } from '../../../server/performance';
import { CrmSetup } from '../CrmSetup';
import './reporting.css';
import { LiveAds } from './LiveAds';
import { Overview } from './ReportOverview';
import { Freshness } from './ReportParts';
import { names, short, useLabels, type AgentSummary, type Archived, type Data, type ModelResults } from './report-labels';

const goals:Metric[]=['results','leads','sales','revenue','roas','cpl','organic'];

function AgentView({agents,archived,id,decisions}:{decisions:ModelResults[];agents:AgentSummary[];archived:Archived[];id?:string}) {
  const {ws,boot,go}=useApp(), {fa,t}=useLabels();
  const [filter,setFilter]=useState('');
  const [query,search]=useState('');
  const [report,open]=useState(''),[run,inspect]=useState('');
  const archive=archived.find(a=>a.id===id);
  const former=archived.filter(a=>a.name.toLowerCase().includes(query.trim().toLowerCase()));
  const selected=boot.agents.find(a=>a.id===id) ?? archive;
  const [term,find]=useState('');
  const countReports=(n:number)=>n+' '+t(n===1?'report':'reports','گزارش');
  const placeholder=t('Search report titles and summaries','جست‌وجو در عنوان و خلاصهٔ گزارش‌ها');
  const base=selected?'/ws/'+ws.id+'/agents/'+id:null;
  const journal=useData<any>(base?base+'/journal':null,['report','run','action']);
  const memory=useData<any>(base&&!archive?base+'/memory':null,['report','note','action','run']);
  const people=agents.map(row=>({...row,person:boot.agents.find(a=>a.id===row.id)}))
    .filter(r=>r.person&&(!filter||r.person.dept===filter)&&(r.person.name+' '+r.person.title).toLowerCase().includes(query.trim().toLowerCase()))
    .sort((a,b)=>(b.latest||'').localeCompare(a.latest||''));
  if(!selected) return <>
    <div className="rp-controls">
      <input type="search" aria-label={tx('Agent')} placeholder={t('Find an agent','جست‌وجوی ایجنت')} value={query} onChange={e=>search(e.target.value)}/>
      <select aria-label={tx('Department')} value={filter} onChange={e=>setFilter(e.target.value)}><option value="">{t('All departments','همهٔ بخش‌ها')}</option>
        {boot.departments.map(d=><option key={d.id} value={d.id}>{d.name}</option>)}</select>
      <span>{people.length} {t('agents','ایجنت')}</span>
    </div>
    {!filter&&!query&&<details className="rp-box">
      <summary>{t('Ad decisions by model','نتیجهٔ تصمیم‌های تبلیغاتی به تفکیک مدل')}</summary>
      <p>{t('All applied changes with a review plan for this business. Counts use the most recent review and the proposing model. Different tasks and owner edits can affect results.','تمام تغییرات اجراشدهٔ این کسب‌وکار با برنامهٔ ارزیابی، بر اساس آخرین بررسی و مدل پیشنهاددهنده. نوع کار و ویرایش شما می‌تواند بر نتیجه اثر بگذارد.')}</p>
      {!decisions.length&&<small>{t('No eligible changes yet.','هنوز تغییر واجد شرایطی ثبت نشده است.')}</small>}
      {decisions.map(d=><article key={d.platform+d.model}>
        <strong>{names[d.platform]} · <bdi>{d.model}</bdi></strong>
        <div className="rp-counts">{[[t('Applied','اجرا'),d.applied],[t('Met goal','موفق'),d.kept],[t('Missed goal','ناموفق'),d.missed],[t('Inconclusive','نامشخص'),d.inconclusive],[t('Awaiting review','در انتظار بررسی'),d.pending],[t('Owner edited','ویرایش شما'),d.edited]].map(([label,n])=><span key={label}>{label} {n}</span>)}</div>
      </article>)}
    </details>}
    {!filter&&former.length>0&&<details className="rp-box rp-archive">
      <summary>{t('Archived agents','ایجنت‌های پیشین')} · {countReports(former.reduce((v,r)=>v+r.reports,0))}</summary>
      {former.map(a=><button key={a.id} className="rp-entry" onClick={()=>go('/reports/agents/'+a.id)}><b>{a.name} · {a.reports}</b><span>{short(a.latest.slice(0,10),fa)}</span></button>)}
    </details>}
    <div className="rp-roster">{people.map(r=><button type="button" className="rp-person" key={r.id} onClick={()=>go('/reports/agents/'+r.id)}>
      <Avatar agentId={r.id} lg/><div><strong>{r.person.name}</strong><p>{r.person.title}</p></div><ArrowUpRight/>
      <div className="rp-counts"><b>{countReports(r.reports)}</b>
        <span>{r.latest?short(r.latest.slice(0,10),fa):t('No reports yet','هنوز گزارشی نیست')}</span></div>
      <small>{r.completed} {t(r.completed===1?'completed job':'completed jobs','کار موفق')} · {r.failed} {t('failed','ناموفق')}</small></button>)}</div>
  </>;
  const entries=journal.data?.reports.filter((r:any)=>(r.title+' '+r.digest).toLowerCase().includes(term.trim().toLowerCase()))??[];
  const m=memory.data;
  return <>
    <div className="rp-controls"><button className="btn" onClick={()=>go('/reports/agents')}>{t('All agents','همهٔ ایجنت‌ها')}</button>
      {!archive&&<Avatar agentId={selected.id} lg/>}<h2>{selected.name}</h2><span>{archive?t('Archived role','نقش پیشین'):selected.title}</span></div>
    {(journal.error||memory.error)&&<p role="alert">{journal.error||memory.error}</p>}
    {!archive&&<section className="rp-box">
      <h2>{t('What carries into the next job','آنچه به کار بعدی می‌رسد')}</h2>
      <p>{t('Only this business. The last three completed reports, recent feedback and working notes inform regular work.','فقط برای همین کسب‌وکار. سه گزارش موفق اخیر، بازخوردها و یادداشت‌ها برای کارهای عادی استفاده می‌شوند.')}</p>
      {m&&<><div className="rp-counts">
        <span>{m.own.length} {t('prior reports','گزارش قبلی')}</span><span>{m.notes.length} {t('working notes','یادداشت')}</span>
        <span>{m.feedback.length} {t('direct reviews','بازخورد مستقیم')}</span><span>{m.track.length} {t('outcomes','نتیجهٔ ثبت‌شده')}</span>
      </div>
      {m.review && <button className="rp-entry" onClick={()=>open(m.review.id)}><b>{t('Manager review of a shared cycle','نظر مدیر دربارهٔ کار تیمی')} · {m.review.title}</b><span>{m.review.text}</span></button>}
      {m.feedback.map((f:any,i:number)=><p key={i}><b>{f.by} · {f.score}/100</b> {f.note}</p>)}
      <details><summary>{t('View notes, reviews and outcomes','دیدن یادداشت‌ها، بازخوردها و نتایج')}</summary><Learned agentId={selected.id}/></details></>}
    </section>}
    {journal.data&&<>
      <section className="rp-box"><h2>{t('Reports','گزارش‌ها')} · {journal.data.reports.length}</h2>
        {!journal.data.reports.length&&<p>{t('No saved reports from this agent for this business.','برای این کسب‌وکار هنوز گزارشی از این ایجنت ثبت نشده است.')}</p>}
        {journal.data.reports.length>0&&<div className="rp-controls"><input type="search" value={term} onChange={e=>find(e.target.value)} aria-label={placeholder} placeholder={placeholder}/></div>}
        {term.trim()&&!entries.length&&<p>{t('No matching reports.','گزارشی با این عبارت پیدا نشد.')}</p>}
        {entries.map((r:any)=><button key={r.id} className="rp-entry" onClick={()=>open(r.id)}>
          <small>{short(r.created_at.slice(0,10),fa)} · {r.kind} {r.agent_id!==id&&' · '+(boot.retired_agents?.[r.agent_id]?.name??r.agent_id)} {r.status && r.status!=='succeeded' && ' · '+r.status}</small>
          <b dir="auto">{r.title}</b><span dir="auto">{r.digest}</span></button>)}</section>
      <section className="rp-box"><h2>{t('Recent work','کارهای اخیر')}</h2>
        {!journal.data.jobs.length&&<p>{t('No runs yet.','هنوز کاری اجرا نشده.')}</p>}
        {journal.data.jobs.map((r:any)=><button className="rp-entry" key={r.id} onClick={()=>inspect(r.id)}><b>{fmt.dateTime(r.created_at)} · {r.mode} · {r.status} {r.decision&&' · '+r.decision}</b>
          {r.status!=='succeeded'&&<small>{t('Open run details','مشاهدهٔ جزئیات اجرا')}</small>}</button>)}</section>
    </>}
    {report&&<ReportDrawer id={report} onClose={()=>open('')}/>}
    {run&&<RunDrawer id={run} onClose={()=>inspect('')}/>}
  </>;
}

function Options({close,imp,reload}:{close:()=>void;imp:boolean;reload:()=>Promise<void>}) {
  const {ws,reloadBoot,toast}=useApp(),{fa,t,labels}=useLabels();
  const s=ws.settings;
  const [goal,setGoal]=useState(s.goal||''),[event,setEvent]=useState(s.ads_conversion_event||'');
  const [currency,setCurrency]=useState(s.currency||'');
  const [metric,setMetric]=useState<Metric>(s.report_profile?.metric||'results');
  const [target,setTarget]=useState(String(s.report_profile?.target??''));
  const [days,setDays]=useState(s.report_profile?.days??30);
  const [quality,pick]=useState<string[]>(s.report_profile?.qualityStages||[]);
  const [csv,write]=useState(''),[detail,setDetail]=useState(false),[codes,setCodes]=useState(s.target_postcodes||'');
  const [bad,fail]=useState(''),[busy,wait]=useState(false);
  const save=async()=>{
    fail(''); wait(true);
    try {
      if(imp){
        const rows=detail?parseLeadDetails(csv):parseCohorts(csv);
        await api('/ws/'+ws.id+'/performance/cohorts',{body:{currency,rows}});
        await reload();
        toast(rows.length+t(' rows saved',' ردیف ذخیره شد'));
      }else{
        await api('/workspaces/'+ws.id,{method:'PUT',body:{settings:{goal:goal.trim(),currency,target_postcodes:codes.trim(),ads_conversion_event:event.trim(),
          report_profile:{metric,days,qualityStages:quality,target:target?Number(target):null}}}});
        await reloadBoot();toast(t('Reporting goal saved','هدف گزارش ذخیره شد'));
      }
      close();
    }catch{fail(imp?t('Check the CSV header, dates, currency and counts. Use one row per day and source.','عنوان ستون‌ها، تاریخ، واحد پول و تعدادها را بررسی کن. برای هر روز و هر منبع یک ردیف مجاز است.'):t('Check the target and currency.','مقدار هدف و واحد پول را بررسی کن.'));}
    finally{wait(false);}
  };
  return <Drawer onClose={close} title={imp?t('CRM results','نتایج CRM'):t('Reporting goal','هدف گزارش')} sub={ws.name} dir={fa?'rtl':'ltr'}>
    {imp&&<CrmSetup fa={fa}/>}
    <form className="rp-form" onSubmit={e=>{e.preventDefault();void save();}}>
      {imp?<>
        <h3>{t('Import results','ورود نتایج')}</h3><small>{t('Replacing a day and channel with totals also removes its earlier stage details.','ورود جمع روزانه، جزئیات قبلی همان روز و کانال را نیز جایگزین می‌کند.')}</small>
        <label>{t('Import format','نوع ورودی')}<select value={detail?'leads':'daily'} onChange={e=>{setDetail(e.target.value==='leads');write('');}}><option value="daily">{t('Daily totals','جمع روزانه')}</option><option value="leads">{t('Anonymous leads and deals','لیدها و فروش بدون مشخصات شخصی')}</option></select></label>
        {detail?<><p>{t('One row per lead. Use its creation date, current stage and value, won date only for sales, and optional postcode. Include all leads for each day and channel being replaced. Never include contact details.','هر ردیف برای یک لید با تاریخ ایجاد، مرحله و مبلغ فعلی، تاریخ فروش فقط برای فروش قطعی و کدپستی اختیاری. تمام لیدهای هر روز و کانال را وارد کن تا جایگزین شوند. مشخصات تماس را وارد نکن.')}</p>
          <code dir="ltr">date,channel,stage,value,won_on,postcode</code>
          <small dir="ltr">stage = new / quoted / negotiation / won / lost</small>
          <code dir="ltr">2026-01-03,meta,won,450,2026-01-10,2000</code></>:<>
        <p>{t('Paste CSV totals by lead creation date. Count only those leads that went on to buy and their revenue. Never paste names, contact details or tokens. Matching days and sources are replaced.','آمار تجمیعی را بر اساس تاریخ ایجاد لید وارد کن. فقط فروش و درآمد همان لیدها را بشمار. نام، اطلاعات تماس یا کلید ورود را وارد نکن. اعداد همان تاریخ و منبع جایگزین می‌شوند.')}</p>
        <code dir="ltr">date,channel,leads,sales,revenue</code></>}
        <small dir="ltr">channel = meta / google_ads / offline / organic / other</small>
        <b>{currency||t('Set your reporting currency first.','ابتدا واحد پول را تنظیم کن.')}</b>
        <textarea required aria-label="CSV" dir="ltr" rows={6} placeholder={detail?'date,channel,stage,value,won_on,postcode':'date,channel,leads,sales,revenue'} value={csv} onChange={e=>write(e.target.value)} />
      </>:<>
        <label>{t('Business goal','هدف کسب‌وکار')}<textarea dir="auto" rows={3} value={goal} maxLength={400} onChange={e=>setGoal(e.target.value)}/></label>
        <label>{t('Conversion event','رویداد تبدیل')}<input dir="auto" maxLength={160} value={event} onChange={e=>setEvent(e.target.value)}/></label>
        <label>{t('Currency code','کد واحد پول')}<input pattern="[A-Z]{3}" maxLength={3} dir="ltr" placeholder="USD" value={currency} onChange={e=>setCurrency(e.target.value.toUpperCase())}/></label>
        <label>{t('Target postcodes · comma separated','کدپستی مناطق هدف با ویرگول')}<input dir="ltr" maxLength={5000} value={codes} onChange={e=>setCodes(e.target.value)}/></label>
        <div><b>{t('Which stages count as a qualified lead?','کدام مرحله‌ها برای این کسب‌وکار لید واجد شرایط هستند؟')}</b>
          <div className="row wrap" style={{marginTop:8}}>{['new','quoted','negotiation','won','lost'].map((stage,i)=><button type="button" className={'btn sm '+(quality.includes(stage)?'primary':'')} key={stage} aria-pressed={quality.includes(stage)} onClick={()=>pick(quality.includes(stage)?quality.filter(k=>k!==stage):[...quality,stage])}>{fa?['جدید','قیمت داده شده','مذاکره','موفق','از دست رفته'][i]:stage}</button>)}</div>
        </div>
        <label>{t('Primary metric','شاخص اصلی')}<select value={metric} onChange={e=>{setMetric(e.target.value as Metric);setTarget('');}}>{goals.map(k=><option key={k} value={k}>{labels[k]}</option>)}</select></label>
        <label>{metric==='cpl'?t('Maximum','حداکثر'):t('Target','هدف')}<input type="number" step="any" min="0.000001" max="1000000000000" value={target} onChange={e=>setTarget(e.target.value)}/></label>
        <label>{t('Goal period','بازهٔ هدف')}<select value={days} onChange={e=>setDays(Number(e.target.value))}>{[7,30,90].map(d=><option value={d} key={d}>{d} {t('days','روز')}</option>)}</select></label>
        <p>{t('This changes the reporting goal and agent brief. Ad delivery and tracking settings stay unchanged.','هدف گزارش و اطلاعات ایجنت‌ها تغییر می‌کند. انتشار تبلیغ و تنظیمات ردیابی تغییری نمی‌کنند.')}</p>
      </>}
      {bad&&<div role="alert">{bad}</div>}
      <Button busy={busy} type="submit" variant="primary" disabled={imp&&!currency}>{imp?t('Import and replace matching rows','ورود و جایگزینی ردیف‌های مشابه'):t('Save goal','ذخیرهٔ هدف')}</Button>
    </form>
  </Drawer>;
}

export function Reporting({library}:{library:React.ReactNode}) {
  const {ws,route,go,toast}=useApp(),{fa,t}=useLabels();
  const tab=route[1]==='live'?'live':route[1]==='agents'?'agents':route[1]==='library'?'library':'overview';
  const [modal,show]=useState(route[1]==='business'&&route[3]==='import'?'import':'');
  const [wide,setWide]=useState(false);
  const {data,error,reload}=useData<Data>(tab==='live'?null:'/ws/'+ws.id+'/performance',['metrics','report','run','pipeline','workspace']);
  const refreshing=!!data?.refresh.sources.some(s=>s.running||s.ads_running);
  const refresh=async()=>{
    try{await api('/ws/'+ws.id+'/performance/refresh',{body:{}});await reload();}
    catch(e){toast((e as Error).message,true);}
  };
  return <div dir={fa?'rtl':'ltr'} className={'page rp '+(tab==='overview'?(wide?'mp mp-wide':'mp'):'')}>
    <header className="rp-head">
      <div className="grow"><h1 dir="auto">{t('Report','ریپورت')} <span>{ws.name}</span></h1>
        {data&&tab==='overview'?<Freshness data={data} refreshing={refreshing} onRefresh={()=>void refresh()}/>:<small>{tab==='live'?t('Campaigns, ads and performance audits, read from the accounts now','کمپین‌ها، آگهی‌ها و تحلیل عملکرد، خوانده‌شده از خود حساب‌ها'):tab==='agents'?t('What each agent has written and learned for this business','نوشته‌ها و آموخته‌های هر ایجنت برای این کسب‌وکار'):tab==='library'?t('Every finished report','همهٔ گزارش‌های تمام‌شده'):''}</small>}</div>
      <div className="row wrap">{tab==='overview'&&
        <button className="btn" aria-pressed={wide} onClick={()=>setWide(!wide)}>{wide?<Minimize2/>:<Maximize2/>}{wide?t('Exit full screen','خروج از تمام‌صفحه'):t('Full screen','تمام‌صفحه')}</button>
      }<Button icon={<FileInput/>} onClick={()=>show('import')}>{t('CRM and sales','CRM و فروش')}</Button><Button variant="primary" icon={<Target/>} onClick={()=>show('goal')}>{t('Set goals','تنظیم اهداف')}</Button></div></header>
    <nav aria-label={t('Report sections','بخش‌های ریپورت')}>{[['overview',t('Overview','عملکرد'),<ChartNoAxesCombined/>],['live',t('Live ads','تبلیغات زنده'),<Radio/>],['library',t('Written reports','گزارش‌های نوشته‌شده'),<Files/>]].map(([key,title,icon])=>
      <button key={String(key)} aria-pressed={tab===key||key==='library'&&tab==='agents'} onClick={()=>go('/reports/'+key)}>{icon}{title}</button>)}</nav>
    {error&&<p role="alert">{error}</p>}
    {(tab==='library'||tab==='agents'&&!route[2])&&<div><Seg value={tab} onChange={v=>go('/reports/'+v)} options={[{value:'library',label:t('All reports','همهٔ گزارش‌ها')},{value:'agents',label:t('By agent','به تفکیک ایجنت')}]}/></div>}
    {tab==='live'?<LiveAds fa={fa} key={JSON.stringify([ws.id,ws.settings.google_ads_customer_id,ws.settings.meta_account_id,ws.settings.report_profile,ws.settings.goal,ws.settings.ads_conversion_event,ws.settings.google_ads_lag_days,ws.settings.meta_lag_days,ws.settings.alert_ignore_days])}/>:tab==='library'?library:data?(tab==='agents'?<AgentView decisions={data.decisionResults??[]} agents={data.agents} archived={data.archived??[]} id={route[2]} key={route[2]}/>:<Overview data={data} importData={()=>show('import')} openGoal={()=>show('goal')} reload={reload} key={ws.settings.report_profile?.days}/> ):!error&&<Loading/>}
    {modal&&<Options close={()=>show('')} imp={modal==='import'} reload={reload}/>}
  </div>;
}
