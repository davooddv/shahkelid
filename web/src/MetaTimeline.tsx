import {useEffect,useState} from 'react';
import {History,RefreshCw,CalendarClock,ChevronDown,TriangleAlert} from 'lucide-react';
import {api} from './api';
import type {MetaHistory,EditEffect,MetaEdit,WindowStats} from '../../shared/meta-history';
import './meta-timeline.css';

function labels(fa:boolean){
  const t=(en:string,faText:string)=>fa?faText:en;
  const number=(x?:number|null,digits=2)=>x==null?'—':x.toLocaleString(fa?'fa-IR':'en-US',{maximumFractionDigits:digits});
  const kind=(e:MetaEdit)=>({
    budget:t('Budget','بودجه'),status:t('Status','وضعیت'),creative:t('Creative','محتوای آگهی'),targeting:t('Targeting','هدف‌گیری'),
    schedule:t('Schedule','زمان‌بندی'),created:t('Created','ایجاد'),bid:t('Bidding','پیشنهاد قیمت'),settings:t('Edit','ویرایش')
  })[e.kind];
  const metric=(p?:WindowStats)=>p?.metric==='cpm'?'CPM':p?.metric==='cpc'?'CPC':p?.event==='actions:lead'?'CPL':
    /OrderOnlineClick/i.test(p?.event??'')?t('Cost / order click','هزینهٔ کلیک سفارش'):t('Cost / result','هزینهٔ هر نتیجه');
  const result=(p:WindowStats)=>p.event==='actions:lead'?t('Leads','لید'):p.event==='reach'?t('Reach','دسترسی'):
    /OrderOnlineClick/i.test(p.event)?t('Order clicks','کلیک سفارش'):t('Results','نتیجه');
  return {t,number,kind,metric,result};
}
function Evidence({g,fa,zone}:{g:EditEffect;fa:boolean;zone:string}){
  const {t,number,kind,metric,result}=labels(fa);
  const a=g.before,b=g.after[0],primary=g.edits[0];
  const delta=g.state==='measured'&&a?.cost&&b?.cost!=null?(b.cost/a.cost-1)*100:null;
  const high=Math.max(a?.cost??0,b?.cost??0,.001);
  const title=g.level==='campaign'?t('Campaign','کمپین'):g.level==='adset'?t('Ad set','ادست'):t('Ad','آگهی');
  const message={
    pending:t('Review from ','بازبینی از ')+g.due,missing:t('No matching window','بازهٔ متناظر موجود نیست'),
    unmapped:t('Entity unavailable','شناسه در دادهٔ فعلی نیست'),changed:t('Metrics differ','تعریف شاخص متفاوت است'),
    insufficient:t('Insufficient delivery or results','هزینه یا نتیجه برای مقایسه کافی نیست'),measured:''
  }[g.state];
  const change=(e:MetaEdit)=>e.to?<bdi dir="ltr">{e.from||'—'} → {e.to}</bdi>:null;
  return <article className="mh-item">
    <div className="mh-heading"><b>{kind(primary)} {g.edits.length>1&&g.edits.every(e=>e.kind==='status')?t('Multiple switches','چند تغییر وضعیت'):change(primary)}</b><small><bdi dir="ltr">{g.day}</bdi></small></div>
    <div className="mh-entity"><small>{title}</small> <strong dir="auto" title={g.name}>{g.name}</strong></div>
    {delta!=null&&a&&b?<div className="mh-pair">
      <div><small>{metric(a)} · {a.currency}</small><bdi dir="ltr">{number(a.cost)} → {number(b.cost)}</bdi></div>
      <div className="mh-bars" aria-hidden="true"><i style={{width:(a.cost??0)/high*100+'%'}}/><i style={{width:(b.cost??0)/high*100+'%'}}/></div>
      <b dir="ltr" className={delta>0?'mh-worse':delta<0?'mh-better':''}>{delta>0?'+':''}{number(delta,1)}%</b>
    </div>:<div className="mh-pending"><CalendarClock size={14}/><span>{g.state==='pending'?<>{t('Review from ','بازبینی از ')}<bdi dir="ltr">{g.due}</bdi></>:message}</span>
      {a?.cost!=null&&<small>{t('Baseline','مبنا')} · {metric(a)} <bdi>{number(a.cost)} {a.currency}</bdi></small>}</div>}
    {g.early&&<div className="mh-note"><span>{t('Early • first day vs same weekday','اولیه • روز اول در برابر همان روز هفتهٔ قبل')}</span>
      <span>{metric(g.early[0])} <bdi dir="ltr">{number(g.early[0].cost)} → {number(g.early[1].cost)} {g.early[0].currency}</bdi></span>
      <span>{result(g.early[0])} <bdi dir="ltr">{number(g.early[0].results)} → {number(g.early[1].results)}</bdi></span>
    </div>}
    <div className="mh-note">
      {delta!=null&&a&&b&&<span>{result(a)} <bdi dir="ltr">{number(a.results)} → {number(b.results)}</bdi></span>}
      {g.overlap&&<span><TriangleAlert size={13}/> {t('Other edits in window','چند تغییر در بازه')}</span>}
      {g.limited&&<span>{t('Incomplete edit history for baseline','بخشی از سابقهٔ تغییراتِ دورهٔ مبنا در دسترس نیست')}</span>}
    </div>
    <details>
      <summary>{number(g.edits.length)} {t('events and evidence','رویداد و شواهد')} <ChevronDown size={13}/></summary>
      <small dir="ltr">{zone} · {g.entity}</small>
      {g.edits.map(e=><div className="mh-event" key={e.key}><bdi>{e.at.slice(11)}</bdi>
        <span><bdi>{e.label}</bdi> {change(e)} · <bdi>{e.name}</bdi></span>
        <small>{e.origin==='panel'?t('Possible panel match','احتمالاً از پنل'):e.origin==='manager'?'Ads Manager':e.origin==='automation'?t('Automated','خودکار'):'Meta'}</small>
      </div>)}
      {[...(a?[a]:[]),...g.after,...(g.early??[])].map(p=><div className="mh-window" key={p.start}>
        <bdi>{p.start}{p.start!==p.end&&' – '+p.end}</bdi>
        <span>{t('Spend','هزینه')} <bdi>{number(p.spend)} {p.currency}</bdi></span>
        <span>{result(p)} {number(p.results)}</span><span>{metric(p)} {number(p.cost)}</span>
      </div>)}
      {a&&<small dir="ltr">{a.event} · {a.attribution}</small>}
    </details>
  </article>;
}
export function MetaTimeline({workspace,fa,focus='',stamp}:{workspace:string;fa:boolean;focus?:string;stamp?:string}){
  const {t,number}=labels(fa);
  const [history,set]=useState<MetaHistory|null>(null),[limit,show]=useState(3),[error,fail]=useState(false),[reload,retry]=useState(0);
  useEffect(()=>{
    let live=true,timer:number|undefined;
    set(null);show(3);fail(false);
    const load=async(sync=false)=>{
      try{
        const {history:h}=await api<{history:MetaHistory|null}>('/ws/'+workspace+'/paid/meta/history'+(sync?'/sync':''),sync?{body:{}}:{});
        if(!live)return;
        set(h);
        if(h?.running)timer=window.setTimeout(()=>load(),6000);
      }catch{if(live)fail(true);}
    };
    void load(reload>0);
    return ()=>{live=false;clearTimeout(timer);};
  },[workspace,stamp,reload]);
  if(!history&&!error)return null;
  const items=history?.effects.filter(g=>!focus||g.campaign===focus)??[];
  const measured=items.filter(g=>g.state==='measured'),pending=items.filter(g=>g.state==='pending');
  const priority=(list:EditEffect[])=>list.find(g=>g.edits.some(e=>e.kind==='budget'))??list[0];
  const picks=[...new Set([priority(pending),priority(measured),...pending.filter(g=>g.edits.some(e=>e.kind==='budget')),...items.filter(g=>g.state!=='unmapped'),...items].filter(Boolean))];
  return <section className="mh" dir={fa?'rtl':'ltr'}>
    <header><h3><History size={18}/>{t('Meta change history','تاریخچهٔ تغییرات متا')}</h3>
      <button disabled={history?.running} onClick={()=>retry(n=>n+1)}><RefreshCw size={13}/>{history?.running?t('Reading','در حال دریافت'):t('Sync','به‌روزرسانی')}</button></header>
    {history&&<div className="mh-summary">
      <span>{number(items.reduce((n,g)=>n+g.edits.length,0))} {t('events','رویداد')}</span>
      <span>{number(measured.length)} {t('comparisons','مقایسه')}</span>
      <span>{number(pending.length)} {t('awaiting data','در انتظار داده')}</span>
      {history.checked&&<small>{t('Last checked','آخرین بررسی')} · {new Date(history.checked).toLocaleString(fa?'fa-IR':'en-GB',{dateStyle:'short',timeStyle:'short'})}</small>}
    </div>}
    {(error||history?.failed||history?.incomplete)&&<div className="mh-warning">{t('History is incomplete. Only received events are shown.','تاریخچه کامل نیست. فقط رویدادهای دریافت‌شده نمایش داده می‌شوند.')}</div>}
    {!!items.length&&<small>{t('Seven full days before and after each edit, excluding its day. Other factors can affect the outcome.','هفت روز کامل قبل و بعد، بدون روز تغییر. عوامل دیگر هم می‌توانند بر نتیجه اثر بگذارند.')}</small>}
    {picks.slice(0,limit).map(g=><Evidence key={g.day+g.level+g.entity} g={g} fa={fa} zone={history!.zone}/>)}
    {picks.length>3&&<button onClick={()=>show(n=>n>=picks.length?3:n+8)}>{limit>=picks.length?t('Show less','نمایش کمتر'):t('More changes','تغییرات بیشتر')} <ChevronDown size={14}/></button>}
  </section>;
}
