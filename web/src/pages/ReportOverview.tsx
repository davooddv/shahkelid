import { tx } from '../i18n';
import { useMemo, useState } from 'react';
import { FileInput } from 'lucide-react';
import { useApp } from '../api';
import { Button } from '../ui';
import { campaignRows, channels, filterCampaigns, insights, insightText, organicLag, qualityStats, shift, span, summarize, type Channel, type CampaignFilter, type Metric, type Sources } from '../../../server/performance';
import { latest, short, useKept, useLabels, type Data } from './report-labels';
import { BriefingCard, CampaignTable, Findings, FirstSteps, Spark, TrendChart, trendPoints } from './ReportParts';
import { AdsSection } from './ReportAds';
import { FilterBar, filtering, noFilter } from './ReportFilters';

const today=()=>new Date().toISOString().slice(0,10);
function monthBefore(date:string){
  const first=date.slice(0,7)+'-01',end=shift(first,-1);
  return end.slice(0,8)+String(Math.min(+date.slice(-2),+end.slice(-2))).padStart(2,'0');
}
const rising:Metric[]=['results','leads','sales','revenue','roas','average','close','organic','ctr'],falling:Metric[]=['platformCost','cpl','cpc'];

export function Overview({data,importData,openGoal,reload}:{data:Data;importData:()=>void;openGoal:()=>void;reload:()=>Promise<void>}) {
  const {ws}=useApp(),{fa,t,labels,source,currency,money,number,percent,format}=useLabels();
  const s=ws.settings,profile=s.report_profile;
  const at='report.'+ws.id+'.';
  const [channel,setChannel]=useKept<Channel|'all'>(at+'channel','all'),[filter,setFilter]=useKept<CampaignFilter>(at+'filter',noFilter);
  const [preset,setPreset]=useKept(at+'preset',String(profile?.days??30)),[compare,setCompare]=useKept(at+'compare','previous');
  const [dates,selectDates]=useKept(at+'dates',{from:'',to:''}),[prior,setPrior]=useKept(at+'prior',{from:'',to:''});
  const [picked,pick]=useState<Metric|null>(null);
  const all=[...data.daily,...data.cohorts],selected=all.filter(r=>channel==='all'||r.channel===channel);
  const last=latest(selected.map(r=>r.day)),until=last||latest(all.map(r=>r.day))||today();
  const first=until.slice(0,7)+'-01';
  const end=preset==='custom'?dates.to:preset==='prior'?shift(first,-1):until;
  const start=preset==='custom'?dates.from:preset==='all'?selected.map(r=>r.day).sort()[0]||end:
    ['month','prior'].includes(preset)?end.slice(0,7)+'-01':shift(end,1-Number(preset));
  const days=span(start,end);
  const valid=days>=1&&days<=3660&&start>='2000-01-01'&&end<='2100-12-31';
  const before=compare==='custom'?prior.from:!valid?'':compare==='month'?monthBefore(start):shift(start,-days);
  const prevEnd=compare==='custom'?prior.to:!valid?'':compare==='month'?monthBefore(end):shift(start,-1);
  const presets:Record<string,string>={'1':t('Latest day','آخرین روز'),'7':t('Last 7 days','۷ روز اخیر'),'30':t('Last 30 days','۳۰ روز اخیر'),'90':t('Last 90 days','۹۰ روز اخیر'),month:t('This month','ماه آخرین داده'),prior:t('Last month','ماه قبل'),all:t('All data','کل داده‌ها'),custom:t('Custom dates','بازهٔ دلخواه')};
  const sourceName=(c:Channel|'all')=>c==='all'?t('All platforms','همهٔ منابع'):c==='meta'?'Meta':c==='google_ads'?'Google':c==='offline'?t('Walk-ins','حضوری'):source(c);
  const dateField=(label:string,v:string,fn:(v:string)=>void)=><input type="date" aria-label={label} value={v} min="2000-01-01" max="2100-12-31" dir="ltr" onChange={e=>fn(e.target.value)}/>;
  const controls=<div className="rp-controls mp-tools">
    <div className="mp-platforms" role="group" aria-label={t('Platform','پلتفرم')}>{(['all','meta','google_ads','organic','offline','other'] as const).filter(c=>!['offline','other'].includes(c)||channel===c||all.some(r=>r.channel===c)).map(c=><button type="button" className={'src-'+c} key={c} aria-pressed={channel===c} onClick={()=>{setChannel(c);if(filter.campaigns.length)setFilter({...filter,campaigns:c==='all'?filter.campaigns:filter.campaigns.filter(k=>k.startsWith(c))});}}>{c!=='all'&&<i/>}{sourceName(c)}</button>)}</div>
    <div className="mp-fields">
      <label>{t('Period','بازه')}<select aria-label={tx('Period')} value={preset} onChange={e=>{selectDates({from:start,to:end});setPreset(e.target.value);}}>{Object.entries(presets).map(([v,name])=><option key={v} value={v}>{name}</option>)}</select></label>
      {dateField(tx('Period start'),start,from=>{selectDates({from,to:end});setPreset('custom');})}
      {dateField(tx('Period end'),end,to=>{selectDates({from:start,to});setPreset('custom');})}
      <label>{t('Compare','مقایسه')}<select aria-label={tx('Compare')} value={compare} onChange={e=>{setPrior({from:before,to:prevEnd});setCompare(e.target.value);}}>
        <option value="previous">{t('Previous period','دورهٔ قبلی')}</option><option value="month">{t('Same dates last month','همان تاریخ ماه قبل')}</option><option value="custom">{presets.custom}</option><option value="none">{t('Off','خاموش')}</option>
      </select></label>
      {compare==='custom'&&<>{dateField(tx('Compare start'),before,from=>setPrior({...prior,from}))}{dateField(tx('Compare end'),prevEnd,to=>setPrior({...prior,to}))}</>}
    </div>
    {['all','meta','google_ads'].includes(channel)&&<FilterBar rows={data.campaignDays} channel={channel} value={filter} onChange={setFilter}/>}
  </div>;
  const compared=compare!=='none';
  // A campaign filter rebuilds the ad figures from the chosen campaigns. Leads, sales and unpaid search are not recorded per campaign.
  const paidOnly=channel==='all'||channel==='meta'||channel==='google_ads',narrowed=paidOnly&&filtering(filter);
  const chosen=useMemo(()=>narrowed?filterCampaigns(data.campaignDays,filter):data.campaignDays,[data.campaignDays,filter,narrowed]);
  const src=useMemo<Sources>(()=>narrowed?{daily:campaignRows(chosen,data.campaignDays),cohorts:[]}:data,[data,narrowed,chosen]);
  const keep=useMemo(()=>narrowed?new Set(chosen.map(r=>r.channel+r.id)):null,[narrowed,chosen]);
  const onCampaign=(key:string)=>setFilter({...noFilter,campaigns:filter.campaigns.length===1&&filter.campaigns[0]===key?[]:[key]});
  const usable=valid&&(!compared||!!(before&&prevEnd&&span(before,prevEnd)>0&&span(before,prevEnd)<=3660));
  // Each day once per source: the chart needs hundreds of sums and must not scan every record for each of them.
  const byDay=useMemo(()=>{
    const map=new Map<string,Sources>();
    const at=(day:string)=>{let m=map.get(day);if(!m)map.set(day,m={daily:[],cohorts:[]});return m;};
    for(const r of src.daily)at(r.day).daily.push(r);
    for(const r of src.cohorts)at(r.day).cohorts.push(r);
    return map;
  },[src]);
  if(!usable)return <>{controls}<div className="mp-body"><p role="alert">{t('Select valid dates for both periods.','تاریخ‌های معتبر برای هر دو بازه انتخاب کن.')}</p></div></>;

  const lag=organicLag(src,end);
  const calc=(c:Channel|'all',a=start,b=end,from:Sources=src)=>summarize(from,a,b,c,currency);
  const info=(c:Channel|'all',from:Sources=src)=>({current:calc(c,start,end,from),prev:calc(c,before,prevEnd,from)});
  const combined=info(channel),period=combined.current,stats=period.metrics;
  const table=channels.map(c=>({id:c,...info(c)})).filter(r=>r.current.has&&(channel==='all'||channel===r.id));
  const paid=info('all',{daily:src.daily.filter(r=>['meta','google_ads'].includes(r.channel)),cohorts:src.cohorts.filter(r=>['meta','google_ads'].includes(r.channel))});
  // Search Console publishes late, so its comparison ends on its own last day in both periods.
  const search={now:summarize(src,shift(start,-lag),shift(end,-lag),'organic',currency),was:compared?summarize(src,shift(before,-lag),shift(prevEnd,-lag),'organic',currency):null};
  const target:Metric|undefined=profile?.metric;
  const showGoal=!narrowed&&target&&profile?.target&&profile.days===days&&channel==='all'&&period.coverageFor(target)&&stats[target]!=null;
  const met=showGoal&&(target==='cpl'?stats[target]!<=profile.target:stats[target]!>=profile.target);
  const aged=!!last&&Date.now()-Date.parse(last)>3*86400000;
  // Lead with what this business can actually measure. The target comes second, right after the spend that bought it.
  const possible:Metric[]=stats.leads==null?['spend','results','platformCost',...(narrowed||channel==='all'&&!data.cohorts.length||channel==='meta'||channel==='google_ads'?['clicks','ctr','cpc','impressions'] as const:[]),'organic']:['spend','leads','cpl','revenue','roas','sales','close','average','results','platformCost','organic'];
  const have=possible.filter(k=>stats[k]!=null),order=target&&have.includes(target)?[...new Set<Metric>([...have.slice(0,1),target,...have])]:have;
  const main=order.slice(0,4),rest=order.slice(4);
  const shown=picked&&have.includes(picked)?picked:target&&have.includes(target)&&!['close','roas','cpl'].includes(target)?target:main.find(k=>k!=='spend')??main[0]??'spend';
  const change=(k:Metric,{current,prev}=combined)=>{
    const late=k==='organic'&&lag>0&&search.was;
    const [a,b]=late?[search.now,search.was!]:[current,prev],v=a.metrics[k],p=b.metrics[k],scope=a.coverageFor(k);
    if(!compared||v==null||p==null||!scope||scope!==b.coverageFor(k))return null;
    return {was:p,change:p===0?null:(v-p)/p};
  };
  const trend=(k:Metric,pair=combined,compact=false)=>{
    const c=change(k,pair);
    if(!c)return null;
    const good=c.change&&Math.abs(c.change)>=.05?rising.includes(k)?c.change>0:falling.includes(k)?c.change<0:null:null;
    return <small className="mp-change">{c.change!=null&&<b dir="ltr" className={good===null?'':good?'up':'down'}>{c.change>0?'▲ ':c.change<0?'▼ ':''}{percent(Math.abs(c.change),1)}</b>}{!compact&&<> {t('was','قبلاً')} <bdi>{format(k,c.was)}</bdi></>}</small>;
  };
  const daily=(day:string)=>{const at=byDay.get(day);return at?summarize(at,day,day,channel,currency).metrics[shown]:null;};
  const points=trendPoints(start,end,before,daily,compared,prevEnd);
  // Up to forty steps over the period, each added up from its own days.
  const steps=Math.min(days,40),stepAt=(i:number)=>Math.floor(i*days/steps);
  const buckets=Array.from({length:steps},(_,i)=>{const b:Sources={daily:[],cohorts:[]};for(let d=stepAt(i);d<stepAt(i+1);d++){const m=byDay.get(shift(start,d));if(m){b.daily.push(...m.daily);b.cohorts.push(...m.cohorts);}}return summarize(b,start,end,channel,currency).metrics;});
  const found=insights(src,chosen,{start,end,...(compared?{prevStart:before,prevEnd}:{}),channel,currency,goal:narrowed?undefined:profile??undefined});
  const monthly=[...new Set((narrowed?src.daily.filter(r=>channel==='all'||r.channel===channel):selected).map(r=>r.day.slice(0,7)))].sort().reverse();
  const metrics=(['spend','leads','cpl','sales','close','revenue','average','roas','results','platformCost','organic'] as Metric[]).filter(k=>table.some(r=>r.current.metrics[k]!=null)||stats[k]!=null);
  const headings=(cols:Metric[])=>cols.map(k=><th key={k}>{labels[k]}</th>);
  const score=(r:typeof combined)=>metrics.map(k=><td key={k}><bdi>{format(k,r.current.metrics[k])}</bdi>{trend(k,r,true)}</td>);
  const badge=(c:Channel)=><span className={'src-'+c}><i/>{sourceName(c)}</span>;
  const detailed=(narrowed?[]:data.cohorts).filter(r=>channel==='all'||r.channel===channel).flatMap(r=>(r.details||[]).map(d=>({...d,day:r.day,channel:r.channel,currency:r.currency})));
  const leads=detailed.filter(r=>r.day>=start&&r.day<=end);
  const won=detailed.filter(r=>r.won_on>=start&&r.won_on<=end).sort((a,b)=>b.won_on.localeCompare(a.won_on));
  const stages=['new','quoted','negotiation','won','lost'] as const;
  const quality:string[]=profile?.qualityStages||[];
  const stageNames=fa?['جدید','قیمت داده شده','مذاکره','موفق','از دست رفته']:['New','Quoted','Negotiation','Won','Lost'];
  const codes=new Set<string>(String(s.target_postcodes||'').toUpperCase().split(/[,،\n]+/).map(x=>x.trim()).filter(Boolean));
  const adLeads=leads.filter(d=>['meta','google_ads'].includes(d.channel));
  const places=[...new Set(adLeads.map(d=>d.postcode).filter(Boolean))].map(code=>({code,n:adLeads.filter(d=>d.postcode===code).length})).sort((a,b)=>b.n-a.n);
  const open=detailed.filter(d=>['quoted','negotiation'].includes(d.stage)).sort((a,b)=>a.day.localeCompare(b.day));
  const delivery=table.filter(r=>['meta','google_ads'].includes(r.id)&&(r.current.metrics.impressions??0)>0);
  const sumOf=(rows:{value:number;currency?:string}[])=>rows.length&&rows.every(r=>r.currency===rows[0].currency)?money(rows.reduce((n,r)=>n+r.value,0),rows[0].currency):'—';
  const notes=[
    narrowed&&(data.cohorts.length>0||all.some(r=>r.channel==='organic'))&&t('Showing the ad figures of the campaigns you chose. Leads, sales and unpaid search are not recorded per campaign, so they are hidden.','فقط آمار تبلیغات کمپین‌های انتخابی نشان داده می‌شود. لید، فروش و جست‌وجوی رایگان به تفکیک کمپین ثبت نمی‌شوند، پس پنهان‌اند.'),
    aged&&t('The newest figures are from ','تازه‌ترین آمار مربوط به ')+short(last,fa)+t('. Update before changing budgets.',' است. پیش از تغییر بودجه به‌روزرسانی کن.'),
    period.partial&&!aged&&t('Some days or sources are missing, so only recorded days are counted.','بعضی روزها یا منابع آمار ندارند و فقط روزهای ثبت‌شده حساب شده‌اند.'),
    !currency&&period.has&&t('Set the account currency in Set goals.','واحد پول را در تنظیم اهداف مشخص کن.'),
    !period.valid&&t('Revenue is hidden because the sales file uses another currency.','درآمد پنهان است چون فایل فروش واحد پول دیگری دارد.'),
    stats.spend!=null&&stats.leads!=null&&!period.aligned&&t('Paid ROAS needs sales records for the same days as the ads.','بازده تبلیغات به آمار فروش همان روزهای تبلیغ نیاز دارد.'),
  ].filter(Boolean) as string[];
  const goal=<div className="rp-objective">
    <div><small>{t('Business goal','هدف کسب‌وکار')}</small><strong dir="auto">{s.goal||t('Not set','تعریف نشده')}</strong></div>
    <div><small>{t('Conversion event','رویداد تبدیل')}</small><strong dir="auto">{s.ads_conversion_event||t('Not set','تعریف نشده')}</strong></div>
    <div><small>{t('Period target','هدف دوره')}</small><strong>{target&&profile?.target?labels[target]+' '+format(target,profile.target)+t(' in ',' در ')+number(profile.days)+t(' days',' روز'):t('Not set','تعریف نشده')}</strong>
    {!!showGoal&&<span className={met?'up':'down'}>{met?t('Met this period','در این دوره محقق شد'):t('Missed this period','در این دوره محقق نشد')}</span>}</div>
  </div>;
  if(!all.length)return <div className="mp-body"><FirstSteps data={data} openGoal={openGoal} openImport={importData}/>{(s.goal||profile)&&<section className="mp-box">{goal}</section>}</div>;
  const headline=found[0]?insightText(found[0],fa,money,k=>labels[k]):!period.has?t('No figures for this selection.','برای این انتخاب آماری نیست.')
    :stats.spend!=null?(fa?'در این دوره '+money(stats.spend)+' هزینه شد'+(stats.results!=null?' و '+number(stats.results,1)+' نتیجه ثبت شد.':'.'):money(stats.spend)+' spent'+(stats.results!=null?' for '+number(stats.results,1)+' results':'')+' in this period.')
    :stats.organic!=null?number(stats.organic)+t(' visits from unpaid search in this period.',' بازدید از جست‌وجوی رایگان در این دوره.'):t('Figures for this period','آمار این دوره');
  const tile=(k:Metric,small=false)=><button type="button" key={k} className={'rp-metric '+(small?'rp-small ':'')+(k===target?'rp-priority ':'')} aria-pressed={k===shown} onClick={()=>pick(k)}>
    <span className="rp-label">{labels[k]}{k===target&&<em>{t('Your target','هدف تو')}</em>}</span>
    <strong><bdi>{format(k,stats[k])}</bdi></strong>
    <span className="mp-delta">{trend(k,combined,small)}</span>
    {!small&&<Spark values={buckets.map(m=>m[k])}/>}
    {!small&&table.length>1&&<span className="rp-split">{table.filter(r=>r.current.metrics[k]!=null).map(r=><span key={r.id}>{badge(r.id)} <bdi>{format(k,r.current.metrics[k])}</bdi></span>)}</span>}
  </button>;
  return <>{controls}
    <div className="mp-body">
      <div className="mp-title"><h2 className="rp-headline">{headline}</h2>
        <p>{presets[preset]}, {short(start,fa)} {t('to','تا')} {short(end,fa)}{compared&&<> {t('compared with','در مقایسه با')} {short(before,fa)} {t('to','تا')} {short(prevEnd,fa)}</>}</p></div>
      {notes.length>0&&<div className="mp-notes">{notes.map(n=><p key={n}>{n}</p>)}</div>}
      {!period.has?<section className="mp-box rp-empty"><h3>{t('No daily figures for this selection','برای این انتخاب آمار روزانه نیست')}</h3><p>{t('Choose other dates or platforms, or check the connection.','تاریخ یا پلتفرم دیگری انتخاب کن یا اتصال را بررسی کن.')}</p><div className="row wrap">{narrowed&&<Button size="sm" variant="primary" onClick={()=>setFilter(noFilter)}>{t('Clear filters','پاک کردن فیلترها')}</Button>}<a className="btn sm" href="#/connections">{t('Check connections','بررسی اتصال‌ها')}</a><Button size="sm" icon={<FileInput/>} onClick={importData}>{t('Add sales data','افزودن آمار فروش')}</Button></div></section>:<>
      <div className="mp-grid" data-n={main.length}>{main.map(k=>tile(k))}</div>
      {rest.length>0&&<div className="mp-grid mp-more">{rest.map(k=>tile(k,true))}</div>}
      <section className="mp-box rt"><div className="rt-head"><h3>{labels[shown]}{t(' by day',' در هر روز')}</h3><small>{t('Choose a tile above to change the chart.','برای تغییر نمودار یکی از کارت‌های بالا را انتخاب کن.')}</small></div>
        <TrendChart key={shown+channel+start+end} points={points} metric={shown} compared={compared}/></section>
      {delivery.length>0&&<div className="mp-delivery">{delivery.map(r=>{const m=r.current.metrics;return <section className="mp-box" key={r.id}><h3>{badge(r.id)}</h3><dl>
        {([[t('Impressions','نمایش'),'impressions'],[t('Clicks','کلیک'),'clicks'],[t('Click rate','نرخ کلیک'),'ctr'],[t('Cost per click','هزینهٔ هر کلیک'),'cpc']] as const).map(([label,k])=><div key={k}><dt>{label}</dt><dd>{format(k,m[k])}</dd>{trend(k,r,true)}</div>)}
        <div><dt>{t('Cost per 1,000 views','هزینهٔ هر ۱۰۰۰ نمایش')}</dt><dd>{m.spend==null?'—':money(m.spend/m.impressions!*1000)}</dd></div></dl></section>;})}</div>}
      </>}
      <div className={narrowed?"":"rp-pair"}><section className="mp-box"><h3>{t('What stands out','نکات کلیدی')}</h3>
        {found.length?<Findings list={found.length>1?found.slice(1):found}/>:<p>{period.has?t('Nothing moved enough to act on, or there are too few results to judge fairly.','چیزی آن‌قدر تغییر نکرده که کاری لازم باشد، یا تعداد نتیجه برای قضاوت کم است.'):t('There is nothing to compare yet.','هنوز چیزی برای مقایسه نیست.')}</p>}
        {!narrowed&&goal}</section>
        {!narrowed&&<BriefingCard data={data} days={days} reload={reload}/>}</div>
      {table.length>1&&<section className="mp-section"><h2>{t('Spend and return by platform','هزینه و بازده هر پلتفرم')}</h2>
        <div className="mp-scroll"><table><thead><tr><th>{t('Source','منبع')}</th>{headings(metrics)}</tr></thead>
          <tbody>{table.map(r=><tr key={r.id}><th><button className="mp-link" onClick={()=>setChannel(r.id)}>{badge(r.id)}</button></th>{score(r)}</tr>)}
            {paid.current.has&&table.some(r=>['offline','other'].includes(r.id))&&<tr className="sum"><th>{t('Paid sources','تبلیغات')}</th>{score(paid)}</tr>}
            <tr className="sum"><th>{sourceName('all')}</th>{score(combined)}</tr></tbody></table></div>
        <div className="mp-box mp-share"><h3>{t('Who brings what','سهم هر پلتفرم')}</h3>
          <div className="mp-legend">{table.map(r=><span key={r.id}>{badge(r.id)}</span>)}</div>
          {(['spend','leads','sales','revenue','results'] as Metric[]).filter(k=>k!=='results'||stats.leads==null).map(k=>(stats[k]??0)>0&&<div className="mp-stack" key={k}><b>{labels[k]}</b><div>{table.map(r=>{
            const v=(r.current.metrics[k]||0)/stats[k]!;
            return v>0&&<span key={r.id} title={sourceName(r.id)+' '+percent(v)} className={'src-'+r.id} style={{width:v*100+'%'}}>{v>=.11?percent(v):''}</span>;
          })}</div></div>)}
        </div>
      </section>}
      {paidOnly&&(data.campaignDays.length>0||stats.spend!=null)&&<section className="mp-section"><h2>{t('Campaigns','کمپین‌ها')}</h2>
        <p>{t('Campaigns that ran in these dates. Results are counted by the ad platform. Choose a name to see the report for that campaign only.','کمپین‌هایی که در این تاریخ‌ها اجرا شده‌اند. نتیجه را خود پلتفرم تبلیغات می‌شمارد. روی نام هر کمپین بزن تا ریپورت فقط همان را نشان بدهد.')}</p>
        {data.campaignDays.length?<CampaignTable rows={chosen} start={start} end={end} before={before} until={prevEnd} channel={channel} compared={compared} picked={filter.campaigns} onPick={onCampaign}/>
          :<p>{t('Update the report to read each campaign.','برای خواندن هر کمپین، ریپورت را به‌روزرسانی کن.')}</p>}
      </section>}
      {paidOnly&&<AdsSection ads={data.ads} coverage={data.adCoverage} keep={keep} channel={channel} start={start} end={end} before={before} until={prevEnd} compared={compared} onCampaign={onCampaign}/>}
      {monthly.length>1&&<section className="mp-section"><h2>{t('Month by month','ماه به ماه')}</h2>
        <p>{t('An asterisk marks a month with missing days.','ستاره یعنی بعضی روزهای آن ماه آمار ندارد.')}</p>
        <div className="mp-scroll"><table><thead><tr><th>{t('Month','ماه')}</th>{headings(metrics)}</tr></thead><tbody>
          {monthly.map(m=>{
            const first=m+'-01',last=shift(shift(first,32).slice(0,7)+'-01',-1),r=calc(channel,first,last);
            return <tr key={m}><th><button className="mp-link" onClick={()=>{selectDates({from:first,to:last});setPreset('custom');}}>{new Date(first+'T00:00:00Z').toLocaleDateString(fa?'fa-IR-u-ca-gregory':'en-GB',{month:'long',year:'numeric',timeZone:'UTC'})}{r.partial?' *':''}</button></th>{metrics.map(k=><td key={k}>{format(k,r.metrics[k])}</td>)}</tr>;
          })}
        </tbody></table></div>
      </section>}
      {narrowed?null:!detailed.length?<section className="mp-box mp-next"><div><h3>{t('Add real sales to this report','فروش واقعی را به ریپورت اضافه کن')}</h3><p>{t('With lead and sale records the report shows which platform brings buyers, how long they take to decide and where they live.','با آمار لید و فروش، ریپورت نشان می‌دهد کدام پلتفرم خریدار می‌آورد، چقدر طول می‌کشد تصمیم بگیرند و از کجا هستند.')}</p></div>
        <Button icon={<FileInput/>} onClick={importData}>{t('Connect or import','اتصال یا ورود داده')}</Button></section>:<>
      {paidOnly&&adLeads.length>0&&<section className="mp-section"><h2>{t('Where ad leads come from','لیدهای تبلیغات از کجا آمده‌اند')}</h2>
          {!codes.size&&<p>{t('Add target postcodes in Set goals to classify locations.','در تنظیم اهداف، کدپستی مناطق هدف را وارد کن.')}</p>}
          <div className="mp-scroll"><table><thead><tr>{(fa?['کانال','لید دارای جزئیات','داخل هدف','خارج هدف','فاقد کدپستی']:['Platform','Detailed leads','In area','Outside','Unknown postcode']).map(k=><th key={k}>{k}</th>)}</tr></thead>
          <tbody>{(['meta','google_ads'] as const).map(c=>{
            const list=adLeads.filter(d=>d.channel===c),inside=list.filter(d=>codes.has(d.postcode)).length,unknown=list.filter(d=>!d.postcode).length;
            return list.length?<tr key={c}><th>{badge(c)}</th><td>{number(list.length)}</td><td>{codes.size?number(inside)+' ('+percent(inside/list.length)+')':'—'}</td><td>{codes.size?number(list.length-unknown-inside):'—'}</td><td>{number(unknown)}</td></tr>:null;
          })}</tbody></table></div>
          {places.length>0&&<div className="mp-places">{(codes.size?[true,false]:[false]).map(inside=><div key={String(inside)} className="mp-box">
            <h3>{!codes.size?t('Top postcodes','کدپستی‌ها'):inside?t('Inside target area','داخل منطقهٔ هدف'):t('Outside target area','خارج از منطقهٔ هدف')}</h3>
            {places.filter(p=>codes.has(p.code)===inside).slice(0,10).map(p=><div key={p.code}><bdi>{p.code}</bdi><b>{number(p.n)}</b></div>)}
          </div>)}</div>}
      </section>}
      <section className="mp-section"><h2>{t('From lead to sale','از لید تا فروش')}</h2>
        <p>{t('Where the leads created in this period stand now.','لیدهای ایجادشده در این دوره الان در چه مرحله‌ای هستند.')} {quality.length?t('Qualified means: ','واجد شرایط یعنی: ')+stages.map((k,i)=>quality.includes(k)?stageNames[i]:'').filter(Boolean).join(t(', ','، ')):t('Choose what counts as qualified in Set goals.','در تنظیم اهداف مشخص کن کدام مرحله‌ها واجد شرایط‌اند.')}</p>
          <div className="mp-box mp-share mp-stages"><div className="mp-legend">{stages.map((k,i)=><span key={k}><i className={'st-'+k}/>{stageNames[i]}</span>)}</div>
            {table.map(r=>{const l=leads.filter(d=>d.channel===r.id);return l.length>0&&<div className="mp-stack" key={r.id}><b>{badge(r.id)}</b><div>{stages.map((k,i)=>{const n=l.filter(d=>d.stage===k).length;return n>0&&<span key={k} className={'st-'+k} title={stageNames[i]+' '+number(n)} style={{width:n/l.length*100+'%'}}>{n/l.length>=.08?number(n):''}</span>;})}</div></div>;})}</div>
          <div className="mp-scroll"><table><thead><tr>{[t('Source','کانال'),labels.leads,...stageNames,labels.close,t('Qualified','واجد شرایط'),t('Cost per qualified lead','هزینهٔ لید واجد شرایط'),t('Median days to buy','میانه روز تا خرید')].map(k=><th key={k}>{k}</th>)}</tr></thead>
          <tbody>{table.map(r=>{
            const l=leads.filter(d=>d.channel===r.id),counts=stages.map(stage=>l.filter(d=>d.stage===stage).length);
            const q=qualityStats(src,start,end,r.id,quality);
            const cost=r.current.aligned&&q.qualified&&r.current.metrics.spend!=null?money(r.current.metrics.spend/q.qualified):'—';
            return l.length?<tr key={r.id}><th>{badge(r.id)}</th><td>{number(l.length)}</td>{counts.map((n,i)=><td key={i}>{number(n)}</td>)}<td>{percent(counts[3]/l.length)}</td><td>{q.rate!=null?number(q.qualified!)+' ('+percent(q.rate)+')':'—'}</td><td>{cost}</td><td>{q.median??'—'}</td></tr>:null;
          })}</tbody></table></div>
          <h3>{t('Open opportunities, all dates','فرصت‌های باز، همهٔ تاریخ‌ها')}</h3>
          <div className="mp-grid">{['new','quoted','negotiation','aged'].map((key,i)=>{
            const l=detailed.filter(d=>key==='aged'?['quoted','negotiation'].includes(d.stage)&&span(d.day,today())>31:d.stage===key);
            return <div key={key} className="mp-box rp-open"><span>{i===3?t('Quotes over 30 days old','پیشنهادهای بیش از ۳۰ روز'):stageNames[i]}</span><strong>{number(l.length)}</strong>
              {!!l.length&&i>0&&l.every(r=>r.currency===currency)&&<small>{money(l.reduce((n,r)=>n+r.value,0))}</small>}</div>;
          })}</div>
          {!!won.length&&<details className="mp-box"><summary>{t('Sales closed in this period','فروش‌های قطعی این دوره')} ({number(won.length)})</summary>
          <p>{t('By closing date, including leads created earlier.','بر اساس تاریخ قطعی شدن فروش، شامل لیدهای قدیمی‌تر.')}</p>
          <div className="mp-scroll mp-sales"><table><thead><tr>{(fa?['تاریخ فروش','منبع','مبلغ','تاریخ لید','روز تا خرید','کدپستی']:['Won on','Source','Value','Lead created','Days to buy','Postcode']).map(k=><th key={k}>{k}</th>)}</tr></thead><tbody>
            {won.slice(0,300).map((r,i)=><tr key={i}><th>{short(r.won_on,fa)}</th><td>{badge(r.channel)}</td><td>{money(r.value,r.currency)}</td><td>{short(r.day,fa)}</td><td>{number(span(r.day,r.won_on)-1)}</td><td>{r.postcode||'—'}</td></tr>)}<tr className="sum"><th>{t('Total','جمع')}</th><td/><td>{sumOf(won)}</td><td/><td/><td/></tr></tbody></table></div></details>}
          {!!open.length&&<details className="mp-box"><summary>{t('Quotes still open, oldest first','پیشنهادهای باز، از قدیمی‌ترین')} ({number(open.length)})</summary>
          <div className="mp-scroll mp-sales"><table><thead><tr>{(fa?['تاریخ لید','منبع','مرحله','مبلغ','روزهای انتظار','کدپستی']:['Lead created','Source','Stage','Value','Days waiting','Postcode']).map(k=><th key={k}>{k}</th>)}</tr></thead><tbody>
            {open.slice(0,300).map((r,i)=><tr key={i}><th>{short(r.day,fa)}</th><td>{badge(r.channel)}</td><td>{stageNames[stages.indexOf(r.stage)]}</td><td>{money(r.value,r.currency)}</td><td>{number(span(r.day,today())-1)}</td><td>{r.postcode||'—'}</td></tr>)}<tr className="sum"><th>{t('Total','جمع')}</th><td/><td/><td>{sumOf(open)}</td><td/><td/></tr></tbody></table></div></details>}
      </section></>}
      <details className="mp-box rp-how"><summary>{t('How these numbers are calculated','این اعداد چطور حساب می‌شوند')}</summary><dl>
        {([[labels.spend+t(', clicks and results','، کلیک و نتیجه'),t('Read from the ad platform every day. Reach and link clicks are never counted as results.','هر روز از پلتفرم تبلیغات خوانده می‌شود. دیده‌شدن و کلیک هیچ‌وقت نتیجه حساب نمی‌شود.')],
          [labels.platformCost,t('Ad spend divided by the results the platform counted.','هزینهٔ تبلیغات تقسیم بر نتیجه‌ای که پلتفرم شمرده است.')],
          [labels.leads+t(' and sales',' و فروش'),t('From your sales records, grouped by the day the lead arrived.','از آمار فروش خودت، بر اساس روزی که لید آمده است.')],
          [labels.roas,t('Revenue from ad leads divided by ad spend. Walk-ins are left out.','درآمد لیدهای تبلیغاتی تقسیم بر هزینهٔ تبلیغات. مراجعهٔ حضوری حساب نمی‌شود.')],
          [t('Changes','تغییرها'),t('Shown only when both periods have every day from the same sources. A dash means the figure is not available.','فقط وقتی نشان داده می‌شود که هر دو دوره همهٔ روزها را از همان منابع داشته باشند. خط تیره یعنی عدد موجود نیست.')]] as const).map(([k,v])=><div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl></details>
    </div>
  </>;
}
