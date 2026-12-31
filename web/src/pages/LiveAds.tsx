import { useState,useEffect,useMemo,useRef } from 'react';
import { ArrowDown,ArrowUp,ArrowUpDown,RefreshCw,ShieldCheck,Image as ImageIcon,ScanSearch,ChevronDown,Search } from 'lucide-react';
import { api,useApp,useData } from '../api';
import { Button,Loading } from '../ui';
import { ReportDrawer } from '../shared';
import { activity,delivered,pausedDelivery,setChecks,creativeChecks,diagnose,totals,rates,primary,objective,type Delivery,type WindowDays,type ReportChannel,type Stat,type AdChannel,type Objective,type Issue,type AuditResult } from '../../../shared/ads-audit';
import './live-ads.css';
import {MatchedResults} from './MatchedResults';
import {CampaignResults,type Decisions} from './CampaignResults';
type ReportData=ReportChannel&{decisions?:Decisions};

const channels={meta:'Meta Ads',google_ads:'Google Ads'};
const money=new Set<Stat>(['spend','value','cpa','cpc','cpm','costPerThousandReached']);
const ratios=new Set<Stat>(['ctr','cvr','leadRate','landingRate']);
const cost=new Set<Stat>(['cpa','cpc','cpm']);
function labels(fa:boolean,platform:AdChannel){
  const t=(en:string,faText:string)=>fa?faText:en;
  const stats:Record<Stat,string>={
    costPerThousandReached:t('Cost / 1K reached','هزینهٔ دسترسی به هزار نفر'),landingViews:t('Landing views','بازدید فرود'),landingRate:t('Views / clicks','فرود به کلیک'),
    spend:t('Spend','هزینه'),value:t('Conversion value','ارزش تبدیل'),results:t('Results','نتیجه'),leads:t('Leads','لید'),
    messages:t('Conversations started','شروع گفتگو'),purchases:t('Purchases','خرید'),impressions:t('Impressions','نمایش'),
    clicks:platform==='meta'?t('Link clicks','کلیک لینک'):t('Clicks','کلیک'),cpa:t('Cost / result','هزینه هر نتیجه'),
    ctr:'CTR',cpm:'CPM',cpc:'CPC',cvr:t('Results / clicks','نتیجه به کلیک'),roas:'ROAS',leadRate:t('Leads / messages','لید به پیام')
  };
  const goals:Record<Objective,string>={leads:t('Lead generation','جذب لید'),traffic:t('Traffic','ترافیک'),sales:t('Sales','فروش'),awareness:t('Awareness','آگاهی از برند'),messages:t('Conversations','گفتگو'),results:t('Platform results','نتیجه پلتفرم')};
  const action:Record<Issue,string>={
    peer:t('Cost per result is at least twice that of comparable active ad sets in this campaign. Check lead quality and market mix before moving budget.','هزینهٔ هر نتیجه حداقل دو برابر ادست‌های فعال مشابه در همین کمپین است. کیفیت سرنخ و تفاوت بازارها را پیش از تغییر بودجه مقایسه کن.'),
    cost:t('Cost per result rose ≥25%. Compare the cost of traffic and post-click performance separately.','هزینهٔ هر نتیجه حداقل ۲۵٪ بیشتر شده. هزینهٔ ترافیک و عملکرد پس از کلیک را جدا بررسی کن.'),
    blocked:t('Delivery issue. Inspect rejected assets and policy notices before changing bids.','مانع نمایش دارد. اول پیام خطای حساب و وضعیت تأیید آگهی را ببین.'),
    missing:t('Incomplete measurement. Check reporting fields, currency and the selected event.','داده ناقص است. واحد پول، فیلدهای گزارش و رویداد انتخابی را بررسی کن.'),
    zero:t('Spend without results. Test the conversion event end to end and check attribution lag before scaling.','هزینه بدون نتیجه ثبت‌شده. پیش از افزایش بودجه، مسیر تبدیل و تأخیر ثبت رویداد را تست کن.'),
    target:t('Above the lead cost target. Compare lead quality and isolate expensive segments.','هزینه لید بالاتر از هدف است. کیفیت سرنخ و بخش‌های پرهزینه را جداگانه بررسی کن.'),
    delivery:t('Impressions stopped. Check eligibility, dates, budget and constraints.','نمایش متوقف شده. شرایط انتشار، زمان‌بندی، بودجه و محدودیت‌ها را بررسی کن.'),
    clicks:t('No clicks after 1,000 impressions. Test the destination, relevance and call to action.','پس از هزار نمایش کلیکی ثبت نشده. لینک مقصد، ارتباط متن و دعوت به اقدام را بررسی کن.'),
    conversion:t('Results per click fell ≥25%. Check the form, event tracking and traffic mix.','نسبت نتیجه به کلیک حداقل ۲۵٪ افت کرده. فرم، ثبت تبدیل و ترکیب ترافیک را بررسی کن.'),
    traffic:t('CTR fell ≥20%. Compare targeting, queries and creative by segment.','CTR حداقل ۲۰٪ افت کرده. هدف‌گیری، عبارت‌های جستجو و پیام آگهی را در هر بخش مقایسه کن.'),
    fatigue:t('CTR fell as frequency rose. Test a new creative against the original in the same audience.','با افزایش تکرار، CTR افت کرده. یک طرح تازه را کنار آگهی فعلی برای همان مخاطب تست کن.'),
    auction:t('CPM rose ≥25%. Break down placements and audience mix before adjusting bids.','CPM حداقل ۲۵٪ رشد کرده. پیش از تغییر پیشنهاد قیمت، جایگاه‌ها و ترکیب مخاطبان را مقایسه کن.'),
    return:t('ROAS fell ≥20%. Reconcile order value, cancellations and attribution.','ROAS حداقل ۲۰٪ پایین آمده. ارزش سفارش، لغوها و نحوه انتساب فروش را تطبیق بده.')
  };
  const num=new Intl.NumberFormat(fa?'fa-IR':'en-US',{maximumFractionDigits:2});
  const fmt=(stat:Stat,v:number|null,unit:string|null)=>v==null?'—':num.format(v*(ratios.has(stat)?100:1))+(ratios.has(stat)?'%':stat==='roas'?'×':money.has(stat)?' '+(unit??'?'):'');
  return {t,stats,fmt,goals,action};
}

function useReport(path:string,days:WindowDays){
  const [data,set]=useState<ReportData>(),[busy,wait]=useState(true),[error,fail]=useState(false);
  const refresh=useRef(()=>{});
  useEffect(()=>{
    let active=true,loading=false;
    const get=(mode:string)=>api<ReportData>(path,{body:{mode,days}});
    async function read(mode:string){
      if(loading||document.hidden)return;
      loading=true;wait(true);
      try{
        const result=await get(mode);
        if(!active)return;
        set(result);fail(false);
        if(mode==='saved'&&result.available&&(!result.read||Date.now()-Date.parse(result.read.at)>=300000)){
          const updated=await get('auto');
          if(active)set(updated);
        }
      }catch{if(active)fail(true);}
      finally{loading=false;if(active)wait(false);}
    }
    const check=()=>void read('auto');
    refresh.current=()=>void read('refresh');
    void read('saved');
    const timer=window.setInterval(check,300000);
    document.addEventListener('visibilitychange',check);
    return ()=>{active=false;clearInterval(timer);document.removeEventListener('visibilitychange',check);};
  },[path,days]);
  return {data,busy,error,refresh:()=>refresh.current()};
}
type Scope={fa:boolean;days:WindowDays;platform:AdChannel};
function Analyst({fa,platform,days,focus,disabled,notice}:Scope&{focus:string;disabled:boolean;notice?:React.ReactNode}){
  const {ws,toast,route,go}=useApp(),{t}=labels(fa,platform);
  const [delegate,allow]=useState(false),[both,combine]=useState(false),[saving,wait]=useState(false),[open,show]=useState('');
  const {data,reload}=useData<{latest:(AuditResult&{note?:string})|null}>('/ws/'+ws.id+'/performance/audit',['pipeline','report']);
  const last=data?.latest;
  const linked=route[2]===ws.id&&/^rep_[a-z0-9]+$/i.test(route[3]??'')?route[3]:'';
  const start=async()=>{
    wait(true);
    try{
      await api('/ws/'+ws.id+'/pipelines/performance-audit/run',{body:{params:{days,platform:both?'all':platform,delegate:days!==1&&delegate,...(focus?{focus_id:focus}:{})}}});
      await reload();toast(t('Performance audit started','تحلیل عملکرد شروع شد'));
    }catch(e:any){toast(e.message,true);}finally{wait(false);}
  };
  return <section className="rp-box la-analyst">
    <div className="rp-range"><h2><ScanSearch/>{t('Performance analyst','تحلیلگر عملکرد')}</h2>
      <Button className="la-audit" variant="primary" icon={<ShieldCheck/>} busy={saving||last?.status==='running'} disabled={disabled} onClick={start}>
        {last?.status==='running'?t('Auditing','در حال تحلیل'):t('Run AI audit','تحلیل با ایجنت')}</Button></div>
    <p>{t('Check causes, prioritize tests and save the report. Uses the workspace model. Changes require approval.','بررسی علت‌ها، اولویت‌بندی آزمایش‌ها و ذخیره گزارش با مدل بیزینس انجام می‌شود. اجرای تغییرات نیاز به تأیید دارد.')}</p>
    <div className="rp-controls">
      {!focus&&<label><input type="checkbox" checked={both} onChange={e=>combine(e.target.checked)}/>{t('Audit both channels','تحلیل هر دو کانال')}</label>}
      {days!==1&&<label><input type="checkbox" checked={delegate} onChange={e=>allow(e.target.checked)}/>{t('Send warranted cases to specialists for review','ارجاع موارد مستند به متخصص‌ها برای بازبینی')}</label>}
    </div>
    {last&&<div className="la-latest">
      <small>{t('Latest business audit','آخرین تحلیل بیزینس')} · {new Date(last.at).toLocaleString(fa?'fa-IR':'en-GB',{dateStyle:'medium',timeStyle:'short'})}{last.status!=='succeeded'&&<> · {t('not finished','ناتمام')}</>}</small>
      {last.report&&<Button size="sm" onClick={()=>show(last.report!)}>{t('Read report','مشاهده گزارش')}</Button>}
      {last.brief&&<p dir="auto">{last.brief}</p>}{last.note&&<small>{last.note}</small>}
      {last.children.map(c=><small key={c.pipeline_id}>{c.pipeline_id==='meta-review'?'Meta Ads':'Google Ads'} · {c.status}</small>)}
    </div>}
    {(open||linked)&&<ReportDrawer id={open||linked} expectedWorkspace={ws.id} auditNotice={notice} onClose={()=>{show('');if(linked)go('/reports/live/'+ws.id);}}/>}
  </section>;
}
function Preview({row}:{row:Delivery}){
  const [failed,fail]=useState('');
  return <div className="la-preview">{row.preview&&row.preview!==failed?<img src={row.preview} alt="" loading="lazy" decoding="async" referrerPolicy="no-referrer" onError={()=>fail(row.preview!)}/>:<ImageIcon/>}</div>;
}

function Ranking({fa,platform,rows,ads,toggle,goal,select,checks}:{checks:Map<string,Issue>;fa:boolean;platform:AdChannel;rows:Delivery[];ads:boolean;toggle:()=>void;goal:Objective;select:(id:string)=>void}){
  const {t,fmt,stats,goals,action}=labels(fa,platform);
  const [q,search]=useState(''),[limit,more]=useState(15);
  const [order,sort]=useState<{key:Stat;desc:boolean}>({key:'spend',desc:true});
  const cols=[...new Set<Stat>(['spend',...primary(goal),'results','cpa','messages','leads','purchases','clicks','landingViews','landingRate','impressions','ctr','cpc','cpm','cvr','value','roas'])].filter(k=>k==='spend'||rows.some(r=>rates(r)[k]!=null));
  const key=cols.includes(order.key)?order.key:'spend';
  const matches=useMemo(()=>{
    const value=q.trim().toLowerCase();
    return rows.filter(r=>!value||[r.name,r.campaignName,r.group,r.id,r.creative,r.copy,r.event].join(' ').toLowerCase().includes(value))
      .map(row=>({row,m:rates(row)})).sort((a,b)=>{
        const x=a.m[key],y=b.m[key];
        return x==null?(y==null?0:1):y==null?-1:(x-y)*(order.desc?-1:1);
      });
  },[rows,key,order,q]);
  const max=matches.reduce((v,r)=>Math.max(v,r.m.spend??0),0);
  return <section className="rp-box la-ranking">
    <div className="rp-range">
      <div className="la-pill"><button aria-pressed={ads} onClick={()=>!ads&&toggle()}>{t('Ad creatives','آگهی‌ها')}</button>
      <button aria-pressed={!ads} onClick={()=>ads&&toggle()}>{t('Campaigns','کمپین‌ها')}</button></div>
      <div className="rp-controls"><Search size={16}/><input aria-label={t('Search','جستجو')} type="search" placeholder={t('Search name, text or ID','جستجوی نام، متن یا شناسه')} value={q} onChange={e=>{search(e.target.value);more(15);}}/><small>{matches.length} / {rows.length}</small></div>
    </div>
    {!matches.length?<p>{t('No matching records for this filter.','ردیفی با این فیلتر پیدا نشد.')}</p>:<div className="la-scroll" tabIndex={0}>
    <table><thead><tr><th>{ads?t('Creative & campaign','آگهی و کمپین'):t('Campaign & objective','کمپین و هدف')}</th>
      {cols.map(k=><th key={k} aria-sort={k===key?(order.desc?'descending':'ascending'):'none'}><button onClick={()=>sort({key:k,desc:key===k?!order.desc:!cost.has(k)})}>
        {stats[k]}{key===k?order.desc?<ArrowDown/>:<ArrowUp/>:<ArrowUpDown/>}</button></th>)}</tr></thead>
      <tbody>{matches.slice(0,limit).map(({row,m},i)=><tr key={row.id}><td>
        <div className="la-entity"><small>{i+1}</small>{ads&&<Preview row={row}/>}
          <div><b dir="auto">{ads?row.name:<button onClick={()=>select(row.id)}>{row.name}</button>}</b>
          {ads&&checks.has(row.id)&&<small className="la-ad-warning">{action[checks.get(row.id)!]}</small>}
          {ads&&row.copy&&row.copy!==row.name&&<small dir="auto">{row.copy}</small>}
          {ads&&<small dir="auto">{[row.campaignName,row.group].filter(Boolean).join(' · ')}</small>}
          <small>{goals[row.goal]} · <bdi>{row.event||'—'}</bdi></small>
          <small dir="ltr">{row.state} · {row.id}{row.creative?' / '+row.creative:''}</small></div>
        </div></td>
        {cols.map(k=><td key={k}><bdi>{k==='cpa'&&row.event==='reach'?'—':fmt(k,m[k],row.currency)}</bdi>{k==='spend'&&max>0&&row.spend!=null&&<div className="la-bar"><i style={{width:row.spend/max*100+'%'}}/></div>}</td>)}</tr>)}
      </tbody>
    </table></div>}
    {matches.length>limit&&<Button onClick={()=>more(limit+25)} icon={<ChevronDown/>}>{t('Show more','نمایش بیشتر')}</Button>}
  </section>;
}

function SetBreakdown({fa,rows,prior,choose}:{fa:boolean;rows:Delivery[];prior:Delivery[];choose:(id:string)=>void}){
  const {t,stats,fmt}=labels(fa,'meta');
  const previous=new Map(prior.map(s=>[s.id,s]));
  const sets=rows.filter(s=>delivered(s)||s.state==='ACTIVE');
  if(!sets.length)return null;
  return <section className="rp-box la-sets"><h2>{t('Ad sets with delivery or active status','ادست‌های فعال یا دارای عملکرد')}</h2>
    <div className="la-scroll" tabIndex={0}><table>
      <thead><tr>{[t('Ad set / campaign','ادست و کمپین'),stats.spend,stats.results,stats.cpa,t('Previous cost / result','هزینهٔ قبلی هر نتیجه'),stats.clicks,stats.ctr,stats.cpc,stats.messages,t('Landing page views','بازدید صفحه فرود'),t('Frequency','تکرار'),stats.cpm].map(h=><th key={h}>{h}</th>)}</tr></thead>
      <tbody>{sets.map(row=>{
        const old=previous.get(row.id);
        const before=old&&old.currency===row.currency&&old.event===row.event&&old.attribution===row.attribution?rates(old).cpa:null;
        const m=rates(row),reach=row.event==='reach';
        return <tr key={row.id}><td><div className="la-entity"><div>
          <button onClick={()=>choose(row.campaign)}>{row.name}</button><small>{row.campaignName}</small>
          <small dir="ltr">{row.event.split('.').at(-1)} · {row.id}</small>
          {row.attribution&&<small dir="ltr">{row.attribution}</small>}</div></div></td>
          <td>{fmt('spend',m.spend,row.currency)}</td><td>{fmt('results',m.results,null)}</td>
          <td>{reach?'—':fmt('cpa',m.cpa,row.currency)}</td><td>{reach?'—':fmt('cpa',before,row.currency)}</td>
          <td>{fmt('clicks',m.clicks,null)}</td><td>{fmt('ctr',m.ctr,null)}</td><td>{fmt('cpc',m.cpc,row.currency)}</td>
          <td>{fmt('messages',m.messages,null)}</td><td>{fmt('clicks',row.landingViews??null,null)}</td>
          <td>{fmt('impressions',row.frequency??null,null)}</td><td>{fmt('cpm',m.cpm,row.currency)}</td></tr>;
      })}</tbody>
    </table></div>
    <small>{t('Compare identical events only. Conversation starts may include repeat contacts. Reach is unique within each row.','فقط رویدادهای یکسان را مقایسه کن. شروع گفتگو می‌تواند شامل مخاطب قبلی باشد. دسترسی در هر ردیف یکتاست.')}</small>
  </section>;
}
import {MetaTimeline} from '../MetaTimeline';
function Board({fa,platform,days}:Scope){
  const {ws,go}=useApp();
  const {data,busy,error,refresh}=useReport('/ws/'+ws.id+'/paid/'+platform+'/report',days);
  const {t,stats,fmt,goals,action}=labels(fa,platform);
  const [id,select]=useState(''),[mode,setMode]=useState<'ads'|'campaigns'>();
  const r=data?.read;
  const focus=r?.campaigns.find(c=>c.id===id)?.id??'';
  const campaigns=useMemo(()=>r?.campaigns.filter(c=>!focus||focus===c.id)??[],[r,focus]);
  const ads=useMemo(()=>r?.ads.filter(c=>!focus||focus===c.campaign)??[],[r,focus]);
  const showAds=mode?mode==='ads':!!ads.length;
  const settings=ws.settings;
  const sets=useMemo(()=>r?.sets?.filter(s=>!focus||s.campaign===focus)??[],[r,focus]);
  const findings=useMemo(()=>{
    if(!r)return [];
    const byId=new Map(sets.map(s=>[s.id,s.campaign]));
    const all=diagnose({...r,campaigns},days,settings);
    const seen=new Set(all.map(f=>[f.id,f.issue,f.current,f.baseline].join('|')));
    const detail=setChecks({...r,sets},days,settings).map(f=>({...f,campaign:byId.get(f.id)}))
      .filter(f=>!seen.has([f.campaign,f.issue,f.current,f.baseline].join('|')));
    return [...all,...detail].sort((a,b)=>b.priority-a.priority);
  },[r,campaigns,sets,days,settings]);
  const checks=useMemo(()=>new Map(r?creativeChecks({...r,ads},days,settings).reverse().map(f=>[f.id,f.issue]):[]),[ads,days,settings,r]);
  const {metrics,unit,mixed}=totals(campaigns);
  const previous=r?.previous?.filter(c=>!focus||focus===c.id)??[];
  const prior=totals(previous);
  const active=activity(campaigns),oldActive=activity(previous);
  const goal=active.length&&active.every(row=>row.goal===active[0].goal)?active[0].goal:objective(settings.ads_conversion_event,settings.report_profile?.metric,settings.goal);
  const cols:Stat[]=mixed?['spend','impressions','clicks','ctr','cpc']:['spend',...primary(goal)];
  const stale=!!(error||data?.error);
  const paused=pausedDelivery(ads),pausedTotals=totals(paused);
  const notice=paused.length&&r?<div className="la-warning" dir={fa?'rtl':'ltr'}>
    <b>{t('Spend on ads now paused','هزینهٔ آگهی‌های اکنون متوقف')} · <bdi>{fmt('spend',pausedTotals.metrics.spend,pausedTotals.unit)}</bdi></b>
    <p>{t('Dashboard selection','انتخاب داشبورد')} · <bdi>{r.period}</bdi> · {t('Status at','وضعیت در زمان دریافت')} {new Date(r.at).toLocaleString(fa?'fa-IR':'en-GB')}</p>
    <p>{t('These ads already stopped. Their historical spend is included above. Check current delivery before proposing a test.','هزینهٔ این آگهی‌ها مربوط به بازهٔ گزارش است. آن‌ها در زمان دریافت متوقف بوده‌اند. برای آزمایش ابتدا وضعیت و علت توقف را بررسی کن.')}</p>
    <details><summary>{t('Paused ads','آگهی‌های متوقف')} ({paused.length})</summary>
      {paused.slice(0,30).map(a=><p key={a.id}><bdi>{a.name} · {a.id}</bdi> · <bdi>{fmt('spend',a.spend,a.currency)}</bdi></p>)}
      {paused.length>30&&<small>{t('Top 30 by spend','۳۰ آگهی اول به ترتیب هزینه')}</small>}</details>
  </div>:undefined;
  const choose=(v:string)=>{select(v);setMode(undefined);};
  return <>
    <div className="rp-range">
      <div className="rp-controls">
        <select className="la-campaign" value={focus} disabled={!r} aria-label={t('Campaign','کمپین')} onChange={e=>choose(e.target.value)}>
          <option value="">{t('All campaigns','همه کمپین‌ها')} {r?'('+r.campaigns.length+')':''}</option>
          {r?.campaigns.map(c=><option key={c.id} value={c.id}>{c.name} · {c.id}</option>)}
        </select>
        {!!campaigns.length&&<strong className="la-tag">{mixed?t('Multiple result types','چند نوع نتیجه'):goals[goal]}</strong>}
        {!mixed&&active[0]?.event&&<small dir="auto">{active[0].event}</small>}
        {active.some(c=>c.goalSource==='business')&&<small>{t('Using business goal where campaign goal is unavailable','هدف بیزینس برای کمپین‌های بدون هدف مشخص استفاده شده')}</small>}
      </div>
      <Button busy={busy} onClick={refresh} icon={<RefreshCw/>}>{t('Refresh','به‌روزرسانی')}</Button>
    </div>
    <div className="la-source" aria-live="polite">
      <span className={r&&!stale&&!busy?'la-ready':''}/><small>
        <bdi>{r?.via||channels[platform]} {data?.account}{r?.period&&<> · {r.period==='today'?t('Today','امروز'):r.period.startsWith('last_')?days+t(' days',' روز'):r.period}</>}</bdi>
        {r&&<> · {stale?t('Last valid read','آخرین دریافت معتبر'):t('Fetched','دریافت')} {new Date(r.at).toLocaleString(fa?'fa-IR':'en-GB')}</>}
        {' · '}{t('Refresh every 5 min while visible. Provider data may lag.','هر ۵ دقیقه در صفحه باز، با احتمال تأخیر منبع')}
      </small>
    </div>
    {busy&&!r&&<Loading/>}
    {stale&&<div className="la-warning" role="alert">{t('Refresh failed. Check source access. Any figures below are from the last successful read.','دریافت تازه ناموفق بود. دسترسی منبع را بررسی کن. ارقام موجود از آخرین دریافت موفق هستند.')}</div>}
    {!busy&&!r&&<section className="rp-box">
      <h2>{t('No verified performance data','آمار تأییدشده در دسترس نیست')}</h2>
      <p>{t('Select an ad account for this business and check read access.','حساب تبلیغاتی این بیزینس و دسترسی خواندن آن را بررسی کن.')}</p>
      <div><Button onClick={()=>go('/connections/'+(platform==='meta'?'meta-ads':'google-ads'))}>{t('Check connection','بررسی اتصال')}</Button></div>
    </section>}
    {r&&!campaigns.length&&<p>{t('The provider returned no campaigns in this period.','در این بازه کمپینی از منبع دریافت نشد.')}</p>}
    {!!r&&!!campaigns.length&&<>
      <section className="la-grid">{cols.map(k=>{
        const current=metrics[k],before=prior.metrics[k];
        const safe=prior.unit===unit&&(!['results','cpa','roas','value','cvr','costPerThousandReached'].includes(k)||
          (!prior.mixed&&oldActive[0]?.event===active[0].event&&oldActive[0]?.goal===goal&&oldActive[0]?.attribution===active[0].attribution));
        const change=safe&&before!=null&&before>0&&current!=null?(current/before-1)*100:null;
        return <div key={k} className="rp-metric">
          <small>{k==='results'&&active[0]?.event==='reach'?t('Reach','دسترسی'):k==='results'&&active[0]?.event==='actions:lead'?stats.leads:k==='cpa'&&active[0]?.event==='actions:lead'?'CPL':stats[k]}</small><strong><bdi>{fmt(k,current,unit)}</bdi></strong>
          {change!=null&&<span className={k==='spend'||!change?'':(change<0)===cost.has(k)?'la-good':'la-bad'} dir="ltr">{change>0?'+':''}{change.toFixed(1)}%</span>}
        </div>;
      })}</section>
      <small>{days===1?t('Today is incomplete. Performance thresholds are paused.','امروز کامل نشده و هشدارهای مبتنی بر عملکرد غیرفعال‌اند.'):r.previous?t('Compared with ','مقایسه با ')+r.priorPeriod:t('No comparable prior window returned.','دورهٔ قبلی برای مقایسه دریافت نشد.')}
      {' · '}{t('Platform attribution only. Dashes indicate missing or incompatible data.','بر اساس انتساب پلتفرم. خط تیره یعنی داده ناموجود یا ناسازگار.')}</small>
    </>}
    {r&&metrics.messages!==null&&metrics.leads!==null&&<div className="rp-controls">
      <strong className="la-tag">{stats.messages} · {fmt('messages',metrics.messages,null)}</strong>
      <strong className="la-tag">{stats.leadRate} · {fmt('leadRate',metrics.leadRate,null)}</strong>
      <small>{t('Aggregate ratio, not a matched funnel.','نسبت آماری است. مسیر تک‌تک کاربران تطبیق داده نشده است.')}</small></div>}
    {r?.accountMismatch&&<p className="la-warning" role="alert">{t('Campaign spend differs from the account. Refresh before making decisions.','جمع هزینهٔ کمپین‌ها با حساب هم‌خوانی ندارد. پیش از تصمیم‌گیری به‌روز کن.')}</p>}
    {active.some(c=>/fb_pixel_custom\..*click/i.test(c.event))&&<p className="la-warning">{t('A custom click is an expression of interest. Verify completed orders and revenue separately.','رویداد کلیک سفارشی نشانهٔ علاقه است. سفارش قطعی و درآمد به تأیید جدا نیاز دارند.')}</p>}
    <div className="la-split">
      <section className="rp-box">
        <h2>{t('What needs attention','موارد نیازمند بررسی')} <span className="la-tag">{findings.length}</span></h2>
        {!findings.length?<p>{!campaigns.length?t('Waiting for data','منتظر دریافت آمار'):t('No threshold crossed in the available data. Check attribution and sample size before drawing conclusions.','در دادهٔ موجود هشداری ثبت نشد. برای نتیجه‌گیری، انتساب و حجم نمونه را بررسی کن.')}</p>:
          <div className="la-findings">{findings.map(f=><article key={f.id+f.issue}>
            <button onClick={()=>choose('campaign' in f&&typeof f.campaign==='string'?f.campaign:f.id)}><bdi>{f.name} · {f.id}</bdi></button>
            <p>{action[f.issue]}</p>
            <small>{f.issue!=='missing'&&<>{stats[f.stat]} <bdi>{fmt(f.stat,f.current,f.currency)}</bdi>
              {f.baseline!=null&&<> · {f.issue==='target'?t('Target','هدف'):f.issue==='peer'?t('Other ad sets','سایر ادست‌ها'):t('Previous','قبلی')} <bdi>{fmt(f.stat,f.baseline,f.currency)}</bdi></>} · </>}
              {stats.spend} <bdi>{fmt('spend',f.spend,f.currency)}</bdi></small>
          </article>)}</div>}
      </section>
      <Analyst notice={notice} key={focus} fa={fa} platform={platform} days={days} focus={focus} disabled={busy||stale||!!r?.accountMismatch||!campaigns.length}/>
    </div>
    {r&&<>
      {notice}
      {platform==='meta'&&<MetaTimeline key={ws.id} workspace={ws.id} fa={fa} focus={focus} stamp={r.at}/>}
      {!stale&&days!==1&&!r.accountMismatch&&<MatchedResults fa={fa} platform={platform} read={{...r,campaigns,ads,previous}}/>}
      {!stale&&data?.decisions&&<CampaignResults key={r.at} analysis={data.decisions} {...{fa,platform,days,campaigns,refresh,choose}} at={r.at}/>}
      {r.setsIncomplete&&<p className="la-warning">{t('Ad set coverage is incomplete. Use campaign totals.','اطلاعات ادست‌ها کامل نیست. جمع کمپین‌ها را مبنا قرار بده.')}</p>}
      <SetBreakdown fa={fa} rows={sets} prior={r.previousSets??[]} choose={choose}/>
      {active.length>1&&!!metrics.spend&&<details className="rp-box la-shares">
        <summary>{t('Where the budget went','سهم کمپین‌ها از هزینه و نتیجه')}</summary>
        <p>{t('Top campaigns by spend. Compare within this channel only.','کمپین‌ها به ترتیب هزینه. مقایسه فقط در همین کانال انجام می‌شود.')}</p>
        {campaigns.filter(c=>c.spend).slice(0,8).map(c=>{
          const k:'clicks'|'impressions'|'results'=goal==='traffic'?'clicks':goal==='awareness'?'impressions':mixed?'clicks':'results';
          return <div key={c.id} className="la-share">
            <Button size="sm" onClick={()=>choose(c.id)}>{c.name}</Button>
            <div>{(['spend',k] as const).map(key=>{
              const total=metrics[key],value=c[key];
              if(!total||value==null)return null;
              const pct=100*value/total;
              return <div className="la-band" key={key}><small>{stats[key]}</small>
                <div className="la-bar"><i style={{width:pct+'%'}}/></div><bdi>{pct.toFixed(1)}%</bdi></div>;
            })}</div>
          </div>;
        })}
      </details>}
      {(r.adsIncomplete||r.ads.some(a=>!a.campaign))&&<p className="la-warning">{r.adsIncomplete?t('Ad breakdown is incomplete or spend does not reconcile. Use campaign totals.','جزئیات آگهی‌ها ناقص است یا هزینه‌ها تطبیق ندارند. جمع کمپین‌ها را مبنا قرار بده.'):t('Some ads lack campaign IDs and only appear under All campaigns.','بعضی آگهی‌ها شناسه کمپین ندارند و فقط در همهٔ کمپین‌ها نمایش داده می‌شوند.')}</p>}
      <Ranking checks={checks} key={focus+showAds} fa={fa} platform={platform} rows={showAds?ads:campaigns} ads={showAds} toggle={()=>setMode(showAds?'campaigns':'ads')} goal={goal} select={choose}/>
    </>}
  </>;
}

export function LiveAds({fa}:{fa:boolean}){
  const {ws,boot,setWs,route}=useApp(),s=ws.settings;
  const [platform,set]=useState<AdChannel>(route[2]==='google_ads'||route[2]!=='meta'&&s.google_ads_customer_id&&!s.meta_account_id?'google_ads':'meta');
  const [days,period]=useState<WindowDays>(s.report_profile?.days===90?90:s.report_profile?.days===30?30:7);
  const {t}=labels(fa,platform);
  return <div className="la">
    <div className="rp-range">
      <div className="la-pill">{(['meta','google_ads'] as const).map(p=><button key={p} aria-pressed={p===platform} onClick={()=>set(p)}>{channels[p]}</button>)}</div>
      <div className="rp-controls">
        <select aria-label={t('Business','بیزینس')} value={ws.id} onChange={e=>setWs(e.target.value,'/reports/live/'+e.target.value)}>{boot.workspaces.map(w=><option key={w.id} value={w.id}>{w.name}</option>)}</select>
        <select className="la-days" aria-label={t('Period','بازه')} value={days} onChange={e=>period(+e.target.value as WindowDays)}>
          <option value={1}>{t('Today','امروز')}</option><option value={7}>{t('Last 7 days','۷ روز گذشته')}</option><option value={30}>{t('Last 30 days','۳۰ روز گذشته')}</option><option value={90}>{t('Last 90 days','۹۰ روز گذشته')}</option>
        </select>
      </div>
    </div>
    <Board key={ws.id+platform+days} {...{fa,platform,days}}/>
  </div>;
}
