import {useRef,useState} from 'react';
import {ArrowDownRight,ArrowUpRight,CalendarCheck2,ChartColumn,Check,ChevronDown,Clock3,History,Images,Layers3,MousePointer2,Pause,RefreshCw,Target,Wallet,Waypoints} from 'lucide-react';
import {api,useApp,useData} from './api';
import {Button,Drawer,Markdown} from './ui';
import {rates,totals,type Delivery,type Stat} from '../../shared/ads-audit';
import type {AuditStory,Snapshot,NextStep} from '../../shared/audit-story';
import {MetaTimeline} from './MetaTimeline';
import './audit-story.css';
import {Comparison} from './pages/MatchedResults';

const money=new Set(['spend','cpa','cpc','cpm','costPerThousandReached']);
const lower=new Set(['cpa','cpc','cpm','costPerThousandReached']);
const locale=(fa:boolean)=>fa?'fa-IR':'en-US';
const channel=(s:Snapshot)=>s.platform==='meta'?'Meta Ads':'Google Ads';
function words(fa:boolean){
  const t=(en:string,faText:string)=>fa?faText:en;
  const label=(k:string)=>({
    spend:t('Spend','هزینه'),results:t('Results','نتیجه'),cpa:t('Cost / result','هزینه هر نتیجه'),impressions:t('Impressions','نمایش'),
    clicks:t('Clicks','کلیک'),messages:t('Conversations','شروع گفتگو'),leads:t('Leads','لید'),purchases:t('Purchases','خرید'),
    ctr:'CTR',cpc:'CPC',cpm:'CPM',roas:'ROAS',costPerThousandReached:t('Cost / 1K reached','هزینهٔ دسترسی به هزار نفر')
  } as Record<string,string>)[k]??k;
  const fmt=(n:number|null,k:string='',unit?:string|null)=>n==null?'—':(k==='ctr'?n*100:n).toLocaleString(locale(fa),{maximumFractionDigits:k==='cpc'?3:2})+(k==='ctr'?'%':k==='roas'?'×':money.has(k)&&unit?' '+unit:'');
  const event=(r:Delivery)=>r.event==='reach'?t('Reach','دسترسی'):r.event==='actions:lead'?label('leads'):/fb_pixel_custom\..*click/i.test(r.event)?t('Intent clicks','کلیک هدف'):r.goal==='messages'?label('messages'):r.event?.split('.').at(-1)||label('results');
  return {t,label,fmt,event};
}
function Change({current,prior,metric,fa}:{current:number|null;prior:number|null;metric:string;fa:boolean}){
  if(prior==null||current==null||prior===0)return null;
  const diff=(current/prior-1)*100;
  const tone=metric==='spend'||Math.abs(diff)<.05?'':(diff<0)===lower.has(metric)?'up':'down';
  return <span className={'av-delta '+tone} dir="ltr">{Math.abs(diff)>=.05&&(diff>0?<ArrowUpRight/>:<ArrowDownRight/>)}{Math.abs(diff).toLocaleString(locale(fa),{maximumFractionDigits:1})}%</span>;
}
function Creative({ad,fa,max}:{ad:Delivery;fa:boolean;max:number}){
  const {t,fmt,event}=words(fa);
  const [loaded,setLoaded]=useState<string>();
  const m=rates(ad),paused=ad.state.includes('PAUSED');
  return <article className="av-ad">
    <div className="av-image">
      {ad.preview&&<img src={ad.preview} alt={ad.name} referrerPolicy="no-referrer" loading="lazy" decoding="async" style={{opacity:loaded===ad.preview?1:0}} onLoad={()=>setLoaded(ad.preview)} onError={()=>setLoaded(undefined)}/>}
      {(!ad.preview||loaded!==ad.preview)&&<svg className="av-fallback" viewBox="0 0 260 104" role="img" aria-label={t('Spend relative to the most expensive ad','سهم هزینه نسبت به پرهزینه‌ترین آگهی')}>
        <rect x="32" y="46" width="196" height="12" rx="6" fill="currentColor" opacity=".14"/>
        <rect x="32" y="46" width={196*(ad.spend??0)/max} height="12" rx="6" fill="currentColor"/>
        <text x="130" y="32" textAnchor="middle" fill="currentColor" fontSize="13">{t('Relative spend','هزینه نسبی')} · {fmt((ad.spend??0)/max*100)}%</text>
        <text x="130" y="82" textAnchor="middle" fill="currentColor" fontSize="13">CTR · {fmt(m.ctr,'ctr')}</text>
      </svg>}
      {paused&&<span><Pause size={12}/>{t('Paused','متوقف')}</span>}
    </div>
    <div className="av-caption">
      <div className="av-spend" role="meter" aria-valuenow={Math.round(100*(ad.spend??0)/max)} aria-valuemin={0} aria-valuemax={100} aria-label={t('Relative spend','هزینه نسبی')}><i style={{width:100*(ad.spend??0)/max+'%'}}/></div>
      <strong dir="auto" title={ad.name}>{ad.name}</strong>
      <small dir="auto" title={ad.group||ad.campaignName}>{ad.group||ad.campaignName}</small>
      <div><b>{fmt(ad.results)} {event(ad)}</b><bdi>{fmt(ad.spend,'spend',ad.currency)}</bdi></div>
      <small>{ad.event==='reach'?'CPM':t('Cost per result','هزینهٔ هر نتیجه')} · <bdi>{fmt(ad.event==='reach'?m.cpm:m.cpa,'cpa',ad.currency)}</bdi></small>
    </div>
  </article>;
}
function Insights({panel:s,fa}:{panel:Snapshot;fa:boolean}){
  const {t,label,fmt,event}=words(fa);
  const [level,setLevel]=useState(s.sets.length>s.campaigns.length?'sets':'campaigns');
  const [filter,pick]=useState('');
  const rows=(level==='sets'?s.sets:s.campaigns).filter(r=>!!r.spend||!!r.impressions).slice(0,8);
  const old=level==='sets'?s.priorSets:s.previous;
  const top=Math.max(1,...rows.map(r=>r.spend??0),...rows.map(r=>old?.find(a=>a.id===r.id)?.spend??0));
  const now=totals(s.campaigns),then=totals(s.previous??[]);
  const primary=s.campaigns.find(c=>c.spend);
  const prior=s.previous?.find(c=>c.spend);
  const similar=primary&&prior&&!now.mixed&&!then.mixed&&primary.event===prior.event&&primary.attribution===prior.attribution&&primary.goal===prior.goal;
  const lead=primary?.event==='actions:lead'&&!now.mixed;
  const keys:Stat[]=now.mixed?['spend','impressions','clicks','ctr']:primary?.event==='reach'?['spend','results','impressions','costPerThousandReached']:
    primary?.goal==='traffic'?['spend','clicks','cpc','ctr']:['spend',lead&&now.metrics.messages!=null?'messages':'clicks','results',primary?.goal==='sales'&&now.metrics.roas!=null?'roas':'cpa'];
  const creatives=s.ads.filter(a=>!!a.spend&&(!filter||a.campaign===filter||a.groupId===filter));
  const maxSpend=Math.max(.001,...creatives.map(a=>a.spend??0));
  const [more,expand]=useState(false);
  return <>
    <div className="av-meta"><span><i/>{channel(s)} <bdi>{s.account}</bdi></span><bdi>{s.period}</bdi>
      {s.previous&&<small>{t('vs','مقایسه با')} <bdi>{s.priorPeriod}</bdi></small>}</div>
    {s.partial&&<p className="av-note">{t('Partial coverage. Check the detailed sources before using these figures.','پوشش داده ناقص است. پیش از تصمیم، جزئیات منبع را بررسی کن.')}</p>}
    <Comparison campaigns={s.campaigns} groups={s.matched??[]} gaps={s.gaps??[]} fa={fa}/>
    <div className="av-tiles">
      {keys.map((k,i)=>{
        const Icon=[Wallet,MousePointer2,Target,ChartColumn][i];
        const current=now.metrics[k],before=then.unit===now.unit&&(!['results','cpa','roas','costPerThousandReached'].includes(k)||similar)?then.metrics[k]:null;
        return <div key={k}><div className="av-kpi"><Icon/>{k==='results'&&primary?event(primary):k==='cpa'&&lead?'CPL':label(k)}</div>
          <strong><bdi>{fmt(current,k,now.unit)}</bdi></strong>
          <div className="av-prev"><Change current={current} prior={before} metric={k} fa={fa}/>
            <small>{before!=null?<bdi>{fmt(before,k)}</bdi>:t('No baseline','بدون مبنا')}</small></div>
        </div>;
      })}
    </div>
    {rows.length>0&&<section className="av-box">
      <header><h3><Layers3/>{t('Spend & results','هزینه و نتیجه')}</h3>
        {!!s.sets.length&&<div className="av-switch">{['campaigns','sets'].map(k=><button key={k} aria-pressed={level===k} onClick={()=>{setLevel(k);pick('');}}>{k==='sets'?t('Ad sets','ادست‌ها'):t('Campaigns','کمپین‌ها')}</button>)}</div>}
      </header>
      <div className="av-key"><i/>{t('This period','این دوره')} <i/>{t('Prior','دورهٔ قبل')} · {t('Select a row to filter creatives','برای دیدن آگهی‌های مرتبط ردیف را انتخاب کن')}</div>
      {rows.map(r=>{
        const before=old?.find(a=>a.id===r.id&&a.currency===r.currency);
        const m=rates(r),reach=r.event==='reach';
        const same=before&&before.goal===r.goal&&before.event===r.event&&before.attribution===r.attribution;
        return <button className="av-line" key={r.id} aria-pressed={filter===r.id} onClick={()=>{pick(filter===r.id?'':r.id);expand(false);}}>
          <span dir="auto">{r.name}</span>
          <div className="av-bars" dir="ltr"><i style={{width:(r.spend??0)/top*100+'%'}}/>{before&&<i style={{width:(before.spend??0)/top*100+'%'}}/>}</div>
          <bdi>{fmt(r.spend,'spend',r.currency)}</bdi>
          <span><b>{fmt(r.results)} {event(r)}</b> {same&&<Change current={r.results} prior={before.results} metric="results" fa={fa}/>}<small>{reach?'CPM':r.event==='actions:lead'?'CPL':t('Cost / result','هزینه هر نتیجه')} · <bdi>{fmt(reach?m.cpm:m.cpa,'cpa',r.currency)}</bdi></small></span>
        </button>;
      })}
      {(s.spendPaused??0)>0&&<div className="av-note"><Pause size={14}/><bdi>{fmt(s.spendPaused,'spend',now.unit)}</bdi> {t('of spend belongs to ads paused at the time of this read.','از هزینه مربوط به آگهی‌هایی است که هنگام دریافت گزارش متوقف بودند.')}</div>}
      {s.campaigns.some(c=>/fb_pixel_custom\..*click/i.test(c.event))&&<div className="av-note">{t('Custom clicks measure intent. Verify paid orders separately.','کلیک هدف نشان‌دهندهٔ قصد کاربر است. سفارش پرداخت‌شده را جدا بررسی کن.')}</div>}
    </section>}
    {!!s.ads.length&&<section className="av-shelf">
      <header><h3><Images/>{t('Top ads by spend','آگهی‌ها به ترتیب هزینه')}</h3>
      {filter&&<button className="av-text" onClick={()=>pick('')}>{t('Clear filter','حذف فیلتر')}</button>}
      {creatives.length>3&&<button className="av-text" onClick={()=>expand(!more)}>{more?t('Show less','نمایش کمتر'):t('See more','بیشتر')} <ChevronDown size={14}/></button>}</header>
      {creatives.length?<div className="av-ads">{creatives.slice(0,more?12:3).map(a=><Creative key={a.id} ad={a} fa={fa} max={maxSpend}/>)}</div>:<small>{t('No matching creative in this snapshot.','در این نمونه آگهی مرتبط موجود نیست.')}</small>}
    </section>}
  </>;
}

type HistoryProps={visual:AuditStory;fa:boolean};
type ActionProps=HistoryProps&{report:any;refresh:()=>void};
function FollowUp({visual,fa,report,refresh}:ActionProps){
  const [adding,show]=useState(false);
  const {t,label,fmt}=words(fa);
  const single=visual.actions.filter(a=>!visual.changes.some(c=>c.id===a.id));
  const count=visual.changes.length+single.length;
  if(!count&&visual.panels.length===1&&visual.panels[0].platform==='meta')return null;
  return <section className="av-box av-history">
    <header><h3><History/>{t('Change history','تغییرات و نتیجه‌ها')}</h3><small>{fmt(count)} {t('recorded','ثبت‌شده')}</small>
      <button className="av-text" aria-expanded={adding} onClick={()=>show(!adding)}>{t('Log external change','ثبت تغییر بیرون پنل')}</button>
    </header>
    {adding&&<LogChange {...{visual,fa,report,refresh,step:-1}} close={()=>show(false)}/>} 
    {!count&&<small>{t('No live changes recorded yet. Drafts are excluded.','هنوز تغییر اجراشده‌ای ثبت نشده. پیش‌نویس‌ها جدا می‌مانند.')}</small>}
    {visual.changes.map(c=>{
      const last=c.points.at(-1);
      const series=[c.before,...c.points.slice(-6).map(p=>p.value)],max=Math.max(.001,...series);
      return <details key={c.id}><summary><span>{c.title}<small>{c.entity} · {c.changed}</small></span>
        <span><bdi dir="ltr">{label(c.metric)} · {fmt(c.before,c.metric,c.currency)} → {fmt(last?.value??null,c.metric,c.currency)}</bdi>
        {last&&<Change current={last.value} prior={c.before} metric={c.metric} fa={fa}/>} 
        <small>{last?last.overlap?t('Concurrent changes','تغییر هم‌زمان'):t('Observed','مشاهده شده'):t('Review from ','بازبینی از ')+c.due}</small></span></summary>
        <p>{t('Baseline','مبنا')} · <bdi>{c.period}</bdi> · {c.automatic?t('Panel','پنل'):t('Owner log','ثبت کاربر')}</p>
        {last&&<div className="av-trend" role="img" aria-label={t('Baseline and latest measurements','مبنا و آخرین اندازه‌گیری‌ها')} dir="ltr">
          {series.map((n,i)=><div key={i}><b>{fmt(n,c.metric)}</b><i style={{height:Math.max(n/max*40,1)}}/></div>)}
        </div>}
        {c.points.map(p=><p key={p.period}><bdi>{p.period}</bdi> · {fmt(p.value,c.metric,c.currency)} {p.overlap&&t('Concurrent edits','تغییر هم‌زمان')}</p>)}
      </details>;
    })}
    {single.map(a=><details key={a.id}><summary><span>{a.title}</span><bdi>{a.metric} · {a.before} → {a.after??'—'}</bdi></summary><p>{a.changed} · {a.range||a.due} · {a.verdict||t('Pending','در انتظار بررسی')}</p></details>)}
    {count>0&&<small>{t('Before and after show an association. Other changes may also affect results.','مقایسهٔ قبل و بعد به‌تنهایی علت تغییر را ثابت نمی‌کند.')}</small>}
  </section>;
}

function LogChange({visual,fa,step,report,close,refresh}:HistoryProps&{step:number;report:any;close:()=>void;refresh:()=>void}){
  const {toast}=useApp(),{t,label,fmt}=words(fa);
  const items=visual.panels.filter(p=>p.days===7&&!p.partial).flatMap(panel=>
    (['campaigns','sets','ads'] as const).flatMap(kind=>panel[kind].map(row=>({row,kind,panel}))));
  const [index,set]=useState(0),[metric,change]=useState<Stat>('cpa'),[title,edit]=useState(''),[confirmed,confirm]=useState(false),[busy,wait]=useState(false);
  const item=items[index];
  if(!item)return <p>{t('Use a complete 7-day report for a baseline.','برای ثبت مبنا یک گزارش هفت‌روزهٔ کامل بگیر.')}</p>;
  const numbers=rates(item.row);
  const options=(['cpa','results','leads','messages','ctr','cpc','cpm','roas','purchases','clicks','impressions','costPerThousandReached'] as Stat[]).filter(k=>numbers[k]!=null);
  const k=options.includes(metric)?metric:options[0];
  const save=async()=>{
    if(!k||!confirmed||busy)return;
    wait(true);
    try{
      await api('/ws/'+report.workspace_id+'/audits/'+report.id+'/change',{body:{step,platform:item.panel.platform,kind:item.kind,entity:item.row.id,metric:k,title:title.trim(),confirmed:true}});
      refresh();close();toast(t('Recorded for follow-up','برای پیگیری ثبت شد'));
    }catch{toast(t('Check for a recent baseline or an existing entry.','مبنای هفت‌روزهٔ تازه لازم است. تغییر تکراری ثبت نمی‌شود.'),true);}finally{wait(false);}
  };
  return <div className="av-form">
    <strong>{t('Log an external change made today','ثبت تغییری که امروز خارج از پنل انجام دادی')}</strong>
    <input required placeholder={t('What exactly changed?','چه چیزی تغییر کرد؟')} value={title} onChange={e=>{edit(e.target.value);confirm(false);}} maxLength={180}/>
    <select dir="ltr" aria-label={t('Entity','کمپین یا آگهی')} value={index} onChange={e=>{set(+e.target.value);confirm(false);}}>
      {items.map(({panel,kind,row},i)=><option key={i} value={i}>{row.name} · {row.id} · {channel(panel)} · {kind}</option>)}
    </select>
    <select aria-label={t('Metric','شاخص')} value={k} onChange={e=>{change(e.target.value as Stat);confirm(false);}}>
      {options.map(v=><option key={v} value={v}>{label(v)} · {fmt(numbers[v],v,item.row.currency)}</option>)}
    </select>
    <small>{t('Baseline','مبنا')} · <bdi>{item.panel.period}</bdi></small>
    <label><input type="checkbox" checked={confirmed} onChange={e=>confirm(e.target.checked)}/> {t('I already made this change. Save a note only.','این تغییر را قبلاً انجام داده‌ام. فقط در سابقه ثبت شود.')}</label>
    <div><Button variant="primary" size="sm" busy={busy} disabled={!confirmed||title.trim().length<4||!k} onClick={save}>{t('Save record','ثبت در سابقه')}</Button> <Button size="sm" onClick={close}>{t('Cancel','انصراف')}</Button></div>
  </div>;
}
function Steps({visual,fa,report,refresh}:ActionProps){
  const {t}=words(fa),[selected,select]=useState(-1);
  return <section className="av-box av-steps">
    <header><h3><Waypoints/>{t('Recommended actions','اقدام‌های پیشنهادی')}</h3><small>{t('In priority order','به ترتیب اولویت')}</small></header>
    {visual.steps.map((s:NextStep,i)=>{
      const tracked=visual.changes.some(c=>c.report===report.id&&c.step===i);
      return <div className="av-step" key={i}>
        <b>{(i+1).toLocaleString(locale(fa))}</b>
        <div><strong>{s.task}</strong><p>{s.measure}</p><small><CalendarCheck2 size={14}/>{s.owner} · <bdi>{s.review}</bdi></small></div>
        {(tracked||visual.panels.some(p=>p.platform!=='meta'))&&<div className="av-log">{tracked&&<small><Check size={14}/>{t('Logged','ثبت شده')}</small>}<button className="av-text" onClick={()=>select(i===selected?-1:i)}>{tracked?t('Add another','ثبت مورد دیگر'):t('Log completed change','ثبت تغییر انجام‌شده')}</button></div>}
        {selected===i&&<LogChange {...{visual,fa,step:i,report,refresh}} close={()=>select(-1)}/>}
      </div>;
    })}
  </section>;
}
function Schedule({workspace,fa}:{workspace:string;fa:boolean}){
  const {t}=words(fa),{toast}=useApp();
  const {data,reload}=useData<any[]>('/ws/'+workspace+'/schedules',['schedule']);
  const [busy,wait]=useState(false);
  const row=data?.find(s=>s.pipeline_id==='performance-audit');
  if(!row)return null;
  const toggle=async()=>{
    wait(true);
    try{await api('/schedules/'+row.id,{method:'PUT',body:{enabled:!row.enabled}});await reload();}
    catch(e:any){toast(e.message,true);}finally{wait(false);}
  };
  return <div className="av-clock">
    <Clock3 size={21}/><div><strong>{row.enabled?t('Next audit','تحلیل بعدی'):t('Follow-up off','پیگیری خاموش')}</strong>
    <small>{row.enabled&&row.next_run_at&&<>{new Date(row.next_run_at).toLocaleString(locale(fa),{dateStyle:'medium',timeStyle:'short'})} · </>}
      {t('Every '+row.every_days+' days, using the workspace model','هر '+row.every_days+' روز با مدل بیزینس')}</small></div>
    <Button size="sm" busy={busy} onClick={toggle}>{row.enabled?t('Pause','توقف'):t('Enable','فعال‌سازی')}</Button>
  </div>;
}

export function VisualAudit({report,fa,onClose,refresh}:{report:any;fa:boolean;onClose:()=>void;refresh:()=>void}){
  const {boot,toast}=useApp(),{t}=words(fa);
  const copy=async()=>{
    try{await navigator.clipboard.writeText(report.markdown);toast(t('Report copied','گزارش کپی شد'));}
    catch{toast(t('Select the evidence to copy it manually.','متن شواهد را برای کپی انتخاب کن.'),true);}
  };
  const v:AuditStory=report.visual;
  const [tab,pick]=useState(0);
  const actions=useRef<HTMLDivElement>(null);
  const s=v.panels[tab]??v.panels[0];
  const business=boot.workspaces.find(w=>w.id===report.workspace_id)?.name;
  return <Drawer wide dir={fa?'rtl':'ltr'} title={business+' · '+t('Performance audit','گزارش عملکرد')} onClose={onClose} closeLabel={t('Close','بستن')}
    sub={<span>{new Date(report.created_at).toLocaleDateString(locale(fa),{dateStyle:'medium'})} · {t('Performance analyst','تحلیلگر عملکرد')}</span>}>
    <div className="av">
      <div className="av-lead"><Target/><span>{report.brief?.split('\n')[0]||report.title}</span>
        <button className="av-text" onClick={()=>actions.current?.scrollIntoView({block:'start'})}>{t('Actions','اقدام‌ها')} <ChevronDown size={14}/></button>
      </div>
      {v.panels.length>1&&<div className="av-switch">{v.panels.map((p,i)=><button key={p.platform} aria-pressed={tab===i} onClick={()=>pick(i)}>{channel(p)}</button>)}</div>}
      {s?<Insights panel={s} fa={fa} key={s.platform}/>:<p className="av-note">{t('No verified account measurements. Check the original source.','دادهٔ تأییدشدهٔ حساب در دسترس نیست. منبع را بررسی کن.')}</p>}
      {s?.platform==='meta'&&<MetaTimeline workspace={report.workspace_id} fa={fa}/>}
      <FollowUp {...{visual:v,fa,report,refresh}}/>
      <div ref={actions}><Steps {...{visual:v,fa,report,refresh}}/></div>
      <Schedule workspace={report.workspace_id} fa={fa}/>
      {s&&<small className="av-stamp"><RefreshCw size={13}/>{v.rebuilt?t('Same period rechecked','بازخوانی همان دوره'):t('Read at','زمان دریافت')} · {new Date(s.at).toLocaleString(locale(fa))} · {t('Platform attribution','انتساب پلتفرم')}</small>}
      <details className="report-full av-detail"><summary>{t('Evidence and calculations','شواهد و محاسبات کامل')}<ChevronDown size={16}/></summary><Markdown text={report.markdown}/>
        <button className="av-text" onClick={copy}>{t('Copy full report','کپی گزارش کامل')}</button>
      </details>
    </div>
  </Drawer>;
}
