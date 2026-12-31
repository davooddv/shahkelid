// The ads of a business: what each one looked like and what it brought in the dates the reader chose.
import { useMemo, useState } from 'react';
import { Check, Download, ImageOff, LayoutGrid, MessageCircle, Rows3, Search } from 'lucide-react';
import { useApp } from '../api';
import { Button, Drawer } from '../ui';
import { outcomeGoal, running, shift, span, type Channel } from '../../../server/performance';
import type { AdCoverage, ReportAd } from '../../../shared/report';
import { saveTable, short, useKept, useLabels } from './report-labels';
import { eventName, Share, State, TrendChart } from './ReportParts';

type Figures={spend:number;impressions:number|null;clicks:number|null;results:number|null;cost:number|null;ctr:number|null;cpc:number|null};
type Shown=ReportAd & {now:Figures;was:Figures|null};
type AdSort='spend'|'results'|'cost'|'ctr'|'cpc';
type View={state:'all'|'on'|'off';sort:AdSort;as:'cards'|'table'};

const finish=(ad:ReportAd,f:{spend:number;impressions:number|null;clicks:number|null;results:number|null}):Figures=>({...f,
  cost:outcomeGoal(ad.goal)&&f.results?f.spend/f.results:null,ctr:f.impressions&&f.clicks!=null?f.clicks/f.impressions:null,cpc:f.clicks?f.spend/f.clicks:null});
/** One ad over a period. An ad that reports results on other days counts zero here; one that never does stays unknown. */
export function adFigures(ad:ReportAd,start:string,end:string):Figures{
  const sum={spend:0,impressions:0,clicks:0,results:ad.results==null?null:0 as number|null};
  for(const [day,spend,impressions,clicks,results] of ad.days??[])if(day>=start&&day<=end){sum.spend+=spend;sum.impressions+=impressions;sum.clicks+=clicks;if(results!=null)sum.results=(sum.results??0)+results;}
  return finish(ad,sum);
}

export function AdsSection({ads,coverage={},keep,channel,start,end,before,until,compared,onCampaign}:{ads:ReportAd[];coverage?:AdCoverage;/** Campaign keys left by the report's filter, or null for all. */ keep:Set<string>|null;
  channel:Channel|'all';start:string;end:string;before:string;until:string;compared:boolean;onCampaign:(key:string)=>void}) {
  const {ws}=useApp(),{fa,t,money,number,percent,source}=useLabels();
  const [view,setView]=useKept<View>('report.ads.'+ws.id,{state:'all',sort:'spend',as:'cards'});
  const [query,setQuery]=useState(''),[more,setMore]=useState(false),[open,setOpen]=useState<string|null>(null);
  const mine=useMemo(()=>ads.filter(a=>(channel==='all'||a.channel===channel)&&(!keep||keep.has(a.channel+a.campaignId))),[ads,channel,keep]);
  const rows=useMemo(()=>mine.flatMap((a):Shown[]=>{
    const cover=coverage[a.channel];
    if(!a.days||!cover)return [{...a,now:finish(a,a),was:null}];
    const now=adFigures(a,start,end);
    if(!now.spend&&!now.impressions)return [];
    return [{...a,now,was:compared&&before>=cover.from?adFigures(a,before,until):null}];
  }),[mine,coverage,start,end,before,until,compared]);
  if(!mine.length)return null;
  const words=query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const list=rows.filter(a=>(view.state==='all'||running(a.state)===(view.state==='on'))&&words.every(w=>[a.name,a.copy,a.campaign,a.group,a.id].join(' ').toLowerCase().includes(w)));
  const value=(a:Shown)=>view.sort==='spend'?a.now.spend:view.sort==='results'?(outcomeGoal(a.goal)?a.now.results:null):a.now[view.sort];
  const cheap=view.sort==='cost'||view.sort==='cpc';
  const sorted=[...list].sort((a,b)=>{const x=value(a),y=value(b);return x==null||y==null?Number(x==null)-Number(y==null)||b.now.spend-a.now.spend:cheap?x-y:y-x;});
  // "Lowest cost" needs a fair field: the same platform and event, and at least five results.
  const best=new Set((['meta','google_ads'] as const).flatMap(c=>{
    const field=rows.filter(a=>a.channel===c&&(a.now.results??0)>=5&&a.now.cost!=null);
    if(field.length<2||new Set(field.map(a=>a.event)).size>1)return [];
    return [field.sort((a,b)=>a.now.cost!-b.now.cost!)[0].id];
  }));
  const spent=(c:string)=>rows.filter(a=>a.channel===c).reduce((n,a)=>n+a.now.spend,0);
  const currencies=new Set(list.map(a=>a.currency)),spend=list.reduce((n,a)=>n+a.now.spend,0);
  const counted=list.filter(a=>outcomeGoal(a.goal)&&a.now.results!=null),results=counted.reduce((n,a)=>n+a.now.results!,0),events=new Set(counted.map(a=>eventName(a.event,a.goal,t)));
  const shown=more?sorted:sorted.slice(0,view.as==='cards'?8:15),current=rows.find(a=>a.channel+a.id===open);
  // Say so when the dates reach further back than the ads were read, or when the platform gave one total only.
  const notes=(['meta','google_ads'] as const).filter(c=>mine.some(a=>a.channel===c)).flatMap(c=>{
    const cover=coverage[c];
    if(!cover){const one=mine.find(a=>a.channel===c)!;return [source(c)+t(': figures of ',': آمار ')+one.period.split(/\s*[–]\s*/).map(d=>/^\d{4}-\d\d-\d\d$/.test(d)?short(d,fa):d).join(t(' to ',' تا '))+t(', whatever dates you choose above. Update the report to get daily figures.','، مستقل از تاریخ انتخابی. برای آمار روزانه ریپورت را به‌روزرسانی کن.')];}
    return start<cover.from?[source(c)+t(': single ads are known from ',': آمار تک‌تک آگهی‌ها از ')+short(cover.from,fa)+t('.',' موجود است.')]:[];
  });
  const cash=(a:Shown,v:number|null)=>v==null?'—':money(v,a.currency??undefined);
  const set=(patch:Partial<View>)=>{setView({...view,...patch});setMore(false);};
  return <section className="mp-section" id="ads"><div className="rg-head"><div><h2>{t('Ads','آگهی‌ها')}</h2>
      <p>{list.length?<>{number(list.length)} {t(list.length===1?'ad':'ads','آگهی')}{currencies.size===1&&<>{t(', ','، ')}{money(spend,[...currencies][0]??undefined)} {t('spent','هزینه')}</>}{results>0&&events.size===1&&<>{t(', ','، ')}{number(results,1)} {[...events][0]}{currencies.size===1&&<>{t(', ','، ')}{money(counted.reduce((n,a)=>n+a.now.spend,0)/results,[...currencies][0]??undefined)} {t('each','هرکدام')}</>}</>}</>:t('No ad matches.','آگهی‌ای پیدا نشد.')}</p></div>
    <div className="row wrap">
      <label className="rg-find"><Search aria-hidden/><input type="search" value={query} onChange={e=>{setQuery(e.target.value);setMore(false);}} placeholder={t('Search ads, text, campaign','جست‌وجو در نام، متن و کمپین')} aria-label={t('Search ads','جست‌وجوی آگهی')}/></label>
      <select aria-label={t('Ad status','وضعیت آگهی')} value={view.state} onChange={e=>set({state:e.target.value as View['state']})}><option value="all">{t('Active and paused','فعال و متوقف')}</option><option value="on">{t('Active only','فقط فعال‌ها')}</option><option value="off">{t('Paused only','فقط متوقف‌ها')}</option></select>
      <select aria-label={t('Sort ads by','مرتب‌سازی آگهی‌ها')} value={view.sort} onChange={e=>set({sort:e.target.value as AdSort})}><option value="spend">{t('Highest spend','بیشترین هزینه')}</option><option value="results">{t('Most results','بیشترین نتیجه')}</option><option value="cost">{t('Lowest cost per result','ارزان‌ترین نتیجه')}</option><option value="ctr">{t('Highest click rate','بیشترین نرخ کلیک')}</option><option value="cpc">{t('Lowest cost per click','ارزان‌ترین کلیک')}</option></select>
      <span className="rg-view" role="group" aria-label={t('Show ads as','نمایش آگهی‌ها')}><button type="button" className="icon-btn" aria-pressed={view.as==='cards'} title={t('Cards','کارت')} aria-label={t('Cards','کارت')} onClick={()=>set({as:'cards'})}><LayoutGrid/></button><button type="button" className="icon-btn" aria-pressed={view.as==='table'} title={t('Table','جدول')} aria-label={t('Table','جدول')} onClick={()=>set({as:'table'})}><Rows3/></button></span>
    </div></div>
    {notes.map(n=><p key={n} className="rg-note">{n}</p>)}
    {!rows.length?<p>{t('No single ad was read for these dates.','برای این تاریخ‌ها آماری از تک‌تک آگهی‌ها نیست.')}</p>:!list.length?<div><Button size="sm" onClick={()=>{setQuery('');set({state:'all'});}}>{t('Show all ads','نمایش همهٔ آگهی‌ها')}</Button></div>:view.as==='cards'
      ?<div className="rg">{shown.map(a=><AdCard key={a.channel+a.id} ad={a} best={best.has(a.id)} share={spent(a.channel)?a.now.spend/spent(a.channel):0} onOpen={()=>setOpen(a.channel+a.id)}/>)}</div>
      :<div className="mp-scroll"><table className="rc rg-table"><thead><tr><th>{t('Ad','آگهی')}</th><th>{t('Spend','هزینه')}</th><th>{t('Impressions','نمایش')}</th><th>{t('Clicks','کلیک')}</th><th>{t('Click rate','نرخ کلیک')}</th><th>{t('Cost per click','هزینهٔ هر کلیک')}</th><th>{t('Results','نتیجه')}</th><th>{t('Cost per result','هزینهٔ هر نتیجه')}</th></tr></thead>
        <tbody>{shown.map(a=><tr key={a.channel+a.id}><th><div className="rg-cell"><Art ad={a} small/><div><div className="rc-name"><span className={'src-'+a.channel}><i/>{source(a.channel)}</span><State value={a.state}/></div><button className="mp-link" dir="auto" onClick={()=>setOpen(a.channel+a.id)}>{a.name}</button><small dir="auto">{a.campaign}</small></div></div></th>
          <td>{cash(a,a.now.spend)}</td><td>{a.now.impressions==null?'—':number(a.now.impressions)}</td><td>{a.now.clicks==null?'—':number(a.now.clicks)}</td><td>{a.now.ctr==null?'—':percent(a.now.ctr,2)}</td><td>{cash(a,a.now.cpc)}</td>
          <td>{a.now.results==null?'—':number(a.now.results,1)}<small className="rc-event">{eventName(a.event,a.goal,t)}</small></td><td>{cash(a,a.now.cost)}</td></tr>)}</tbody></table></div>}
    {list.length>0&&<div className="row wrap">{sorted.length>shown.length||more?<Button size="sm" onClick={()=>setMore(!more)}>{more?t('Show fewer','نمایش کمتر'):t('Show all ads','نمایش همهٔ آگهی‌ها')+' ('+number(sorted.length)+')'}</Button>:null}
      <Button size="sm" variant="ghost" icon={<Download/>} onClick={()=>saveTable(`ads ${start} ${end}`,[['Platform','Ad','Status','Campaign','Ad set','Spend','Currency','Impressions','Clicks','Click rate','Cost per click','Results','Result','Cost per result','Text'],
        ...sorted.map(a=>[a.channel,a.name,a.state,a.campaign,a.group,a.now.spend,a.currency,a.now.impressions,a.now.clicks,a.now.ctr,a.now.cpc,a.now.results,a.event,a.now.cost,a.copy])])}>{t('Download for Excel','دانلود برای اکسل')}</Button></div>}
    {current&&<AdDrawer ad={current} start={start} end={end} before={before} compared={!!current.was} onClose={()=>setOpen(null)} onCampaign={current.campaignId?()=>{onCampaign(current.channel+current.campaignId);setOpen(null);}:undefined}/>}
  </section>;
}

/** The picture comes from the ad platform and may expire. A search ad has none, so its text stands in. */
function Art({ad,small}:{ad:ReportAd;small?:boolean}) {
  const {t}=useLabels(),[broken,setBroken]=useState(false),[tiny,setTiny]=useState(false);
  // Meta gives a video only a 64 pixel still. Stretched it is a blur, so it is shown small on a soft backdrop of itself.
  const picture=<img src={ad.preview??''} alt="" loading="lazy" referrerPolicy="no-referrer" onLoad={e=>setTiny(e.currentTarget.naturalWidth<160)} onError={()=>setBroken(true)}/>;
  if(ad.preview&&!broken)return small||!tiny?picture:<span className="rg-tiny"><img src={ad.preview} alt="" aria-hidden referrerPolicy="no-referrer"/>{picture}</span>;
  if(small)return <span className="rg-none"><ImageOff aria-hidden/></span>;
  return <div className="rg-text" dir="auto">{ad.copy||(ad.channel==='google_ads'?ad.name:<><ImageOff aria-hidden/>{t('Picture unavailable','تصویر در دسترس نیست')}</>)}</div>;
}
function Move({now,was,lower}:{now:number|null;was:number|null|undefined;lower?:boolean}) {
  const {percent}=useLabels();
  if(now==null||!was)return null;
  const change=(now-was)/was;
  return Math.abs(change)<.05?null:<b dir="ltr" className={(change>0)!==!!lower?'up':'down'}>{change>0?'▲':'▼'} {percent(Math.abs(change))}</b>;
}
function AdCard({ad,best,share,onOpen}:{ad:Shown;best:boolean;share:number;onOpen:()=>void}) {
  const {t,source,money,number,percent}=useLabels();
  const cash=(v:number|null)=>v==null?'—':money(v,ad.currency??undefined),f=ad.now;
  // Changes on a handful of results are noise, so they are left out.
  const fair=(f.results??0)>=5&&(ad.was?.results??0)>=5;
  return <article className="rg-ad"><button type="button" className="rg-open" onClick={onOpen} aria-label={t('Open ','باز کردن ')+ad.name}>
      <div className="rg-art"><Art ad={ad}/>{best&&<span className="rg-best"><Check aria-hidden/>{t('Lowest cost','کمترین هزینه')}</span>}</div></button>
    <div className="rg-body"><div className="rc-name"><span className={'src-'+ad.channel}><i/>{source(ad.channel)}</span><State value={ad.state}/></div>
      <div><b className="rg-name" dir="auto" title={ad.name}>{ad.name}</b>{ad.campaign&&<small className="rg-of" dir="auto" title={ad.campaign}>{ad.campaign}</small>}</div>
      <dl><div><dt>{t('Spend','هزینه')}</dt><dd>{cash(f.spend)}</dd></div><div><dt>{eventName(ad.event,ad.goal,t)}</dt><dd>{f.results==null?'—':number(f.results,1)} {fair&&outcomeGoal(ad.goal)&&<Move now={f.results} was={ad.was!.results}/>}</dd></div>
        <div><dt>{t('Cost each','هزینهٔ هرکدام')}</dt><dd>{cash(f.cost)} {fair&&<Move now={f.cost} was={ad.was!.cost} lower/>}</dd></div><div><dt>{t('Click rate','نرخ کلیک')}</dt><dd>{f.ctr==null?'—':percent(f.ctr,2)}</dd></div>
        <div><dt>{t('Impressions','نمایش')}</dt><dd>{f.impressions==null?'—':number(f.impressions)}</dd></div><div><dt>{t('Cost per click','هزینهٔ هر کلیک')}</dt><dd>{cash(f.cpc)}</dd></div></dl>
      <div><Share channel={ad.channel} part={share} label={percent(share)}/><small>{percent(share,share<.1?1:0)} {t('of ad spend on this platform','از هزینهٔ این پلتفرم')}</small></div>
    </div></article>;
}

/** Everything known about one ad: its picture and text, its figures against the earlier period, and each day. */
function AdDrawer({ad,start,end,before,compared,onClose,onCampaign}:{ad:Shown;start:string;end:string;before:string;compared:boolean;onClose:()=>void;onCampaign?:()=>void}) {
  const {go}=useApp(),{fa,t,source,money,number,percent}=useLabels();
  const [shown,setShown]=useState<'spend'|'results'>(ad.now.results?'results':'spend');
  const byDay=useMemo(()=>new Map(ad.days?.map(d=>[d[0],d])),[ad.days]);
  const at=(day:string)=>{const d=byDay.get(day);return shown==='spend'?d?.[1]??0:ad.results==null?null:d?.[4]??0;};
  const points=Array.from({length:Math.min(span(start,end),400)},(_,i)=>{const day=shift(start,i),old=compared?shift(before,i):null;return {day,now:at(day),before:old?at(old):null,beforeDay:old};});
  const cash=(v:number|null|undefined)=>v==null?'—':money(v,ad.currency??undefined),n=(v:number|null|undefined,d=0)=>v==null?'—':number(v,d);
  const rows:[string,string,string][]=[[t('Spend','هزینه'),cash(ad.now.spend),cash(ad.was?.spend)],[eventName(ad.event,ad.goal,t),n(ad.now.results,1),n(ad.was?.results,1)],[t('Cost per result','هزینهٔ هر نتیجه'),cash(ad.now.cost),cash(ad.was?.cost)],
    [t('Impressions','نمایش'),n(ad.now.impressions),n(ad.was?.impressions)],[t('Clicks','کلیک'),n(ad.now.clicks),n(ad.was?.clicks)],[t('Click rate','نرخ کلیک'),ad.now.ctr==null?'—':percent(ad.now.ctr,2),ad.was?.ctr==null?'—':percent(ad.was.ctr,2)],[t('Cost per click','هزینهٔ هر کلیک'),cash(ad.now.cpc),cash(ad.was?.cpc)]];
  const ask=()=>{sessionStorage.setItem('agency.draft',t(`Look at the ${source(ad.channel)} ad "${ad.name}" (${ad.id}) in the campaign "${ad.campaign}" and tell me what to do with it.`,`آگهی «${ad.name}» (${ad.id}) در کمپین «${ad.campaign}» در ${source(ad.channel)} را بررسی کن و بگو با آن چه کار کنیم.`));go('/desk');};
  return <Drawer onClose={onClose} title={<bdi>{ad.name}</bdi>} sub={<><bdi>{ad.campaign}</bdi>{ad.group&&<>{t(', ','، ')}<bdi>{ad.group}</bdi></>}</>} dir={fa?'rtl':'ltr'}
    foot={<><Button variant="primary" icon={<MessageCircle/>} onClick={ask}>{t('Ask the Director about it','پرسیدن از مدیر')}</Button>{onCampaign&&<Button onClick={onCampaign}>{t('Report for this campaign','ریپورت همین کمپین')}</Button>}</>}>
    <div className="mp ad-view" dir={fa?'rtl':'ltr'}><div className="rc-name"><span className={'src-'+ad.channel}><i/>{source(ad.channel)}</span><State value={ad.state}/></div>
      <div className="ad-art"><Art ad={ad}/></div>
      {ad.copy&&ad.preview&&<p className="ad-copy" dir="auto">{ad.copy}</p>}
      <div className="mp-scroll"><table><thead><tr><th/><th>{t('This period','این دوره')}</th>{ad.was&&<th>{t('Before','دورهٔ قبل')}</th>}</tr></thead><tbody>{rows.map(([label,now,was])=><tr key={label}><th>{label}</th><td>{now}</td>{ad.was&&<td>{was}</td>}</tr>)}</tbody></table></div>
      {ad.days&&points.length>1&&<><div className="rt-head"><h3>{t('Day by day','روز به روز')}</h3><select aria-label={t('Measure','شاخص')} value={shown} onChange={e=>setShown(e.target.value as 'spend'|'results')}><option value="spend">{t('Spend','هزینه')}</option>{ad.results!=null&&<option value="results">{t('Results','نتیجه')}</option>}</select></div>
        <TrendChart points={points} metric={shown} compared={compared}/></>}
    </div></Drawer>;
}
