import {useState} from 'react';
import {api,useApp} from '../api';
import {Button} from '../ui';
import type {AdChannel,Delivery} from '../../../shared/ads-audit';
type Metrics={leads:number;qualified:number;sales:number;revenue:number;cac:number|null;cpql:number|null;roas:number|null};
type Funnel={days:number;closed:number;updated:string;metrics:Metrics|null};
export type Decisions={account:string;columns:string;minimum:number;lag:string|number|null;dates:{zone:string;start:string;end:string;prior:string};
 items:{id:string;reason:string;currency:string|null;spend:number|null;drift:number|null;factors:Record<string,number>|null;crm:Funnel|null;previousCRM:Funnel|null}[]};
type Preview={rows:number;campaigns:number;replaced:number};
export function CampaignResults({analysis:d,fa,platform,days,at,campaigns,refresh,choose}:{analysis:Decisions;fa:boolean;platform:AdChannel;days:number;at:string;campaigns:Delivery[];refresh:()=>void;choose:(id:string)=>void}){
 const {ws}=useApp();
 const [csv,update]=useState(''),[preview,show]=useState<Preview>(),[message,notify]=useState(''),[busy,wait]=useState(false);
 const t=(en:string,faText:string)=>fa?faText:en;
 const names:Record<string,string>={
   inactive:t('Check current delivery before acting.','ابتدا وضعیت پخش فعلی را بررسی کنید.'),
   open:t('Wait for complete CRM cohorts.','دادهٔ فروش هنوز کامل نیست.'),
   quality:t('CPA fell but CRM return fell too. Review lead quality before scaling.','هزینهٔ هر نتیجه و بازده فروش هر دو افت کرده‌اند. قبل از افزایش بودجه کیفیت لید را بررسی کنید.'),
   pipeline:t('Qualified leads without sales. Review follow-up.','لید واجد شرایط دارید اما فروش ثبت نشده. پیگیری فروش را بررسی کنید.'),
   coverage:t('Check event, attribution and missing data.','تعریف تبدیل، انتساب و داده‌های ناموجود را بررسی کنید.'),
   sample:t('Fewer than '+d.minimum+' results in one period. Collect more data.','در یک بازه کمتر از '+d.minimum+' نتیجه دارید. دادهٔ بیشتری جمع کنید.'),
   lag:t('Set the conversion delay in Settings before deciding.','قبل از تصمیم، تأخیر تبدیل را در تنظیمات وارد کنید.'),
   auction:t('Inspect auction pressure and delivery mix.','هزینهٔ مزایده و ترکیب نمایش‌ها را بررسی کنید.'),
   click:platform==='meta'?t('Test one creative with the same audience.','یک طرح را با مخاطب ثابت آزمایش کنید.'):t('Review search intent and ad relevance.','ارتباط عبارت جستجو و آگهی را بررسی کنید.'),
   conversion:t('Test the destination and verify conversion tracking.','صفحهٔ مقصد و ثبت تبدیل را آزمایش کنید.'),
   protect:t('Preserve the current setup and check sales quality.','تنظیمات فعلی را حفظ و کیفیت فروش را بررسی کنید.'),
   monitor:t('Monitor before changing spend.','قبل از تغییر بودجه روند را زیر نظر بگیرید.')};
 const fmt=(n:number|null)=>n==null?'—':n.toLocaleString('en-US',{maximumFractionDigits:2});
 const selected=new Map(campaigns.map(c=>[c.id,c]));
 const rows=d.items.filter(i=>selected.has(i.id));
 function download(){
   const template=[d.columns,...rows.flatMap(r=>r.currency?Array.from({length:days*2},(_,i)=>[new Date(Date.parse(d.dates.prior)+i*86400000).toISOString().slice(0,10),platform,d.account,r.id,r.currency,'','','','',''].join(',')):[])].join('\n');
   const link=document.createElement('a');
   const url=URL.createObjectURL(new Blob([template],{type:'text/csv'}));
   link.href=url;link.download=platform+'-cohorts.csv';link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
 }
 async function send(save:boolean){
   wait(true);notify('');
   try{
     const result=await api<Preview>('/ws/'+ws.id+'/paid/'+platform+'/results',{body:{days,at,csv,save}});
     if(save){show(undefined);update('');notify(t('Saved','ذخیره شد'));refresh();}
     else show(result);
   }catch(e){show(undefined);notify(String(e));}finally{wait(false);}
 }
 function funnel(f:Funnel|null){
   if(!f)return t('No CRM data','فروش وارد نشده');
   const m=f.metrics;
   if(!m)return t('Closed days','روزهای نهایی‌شده')+' '+f.closed+'/'+days;
   return <span title={f.updated}>{t('Leads → qualified → sales','لید، واجد شرایط، فروش')} <bdi>{m.leads} → {m.qualified} → {m.sales}</bdi>
     {' · '}{t('Revenue','درآمد')} {fmt(m.revenue)} · CPQL {fmt(m.cpql)} · CAC {fmt(m.cac)} · ROAS {fmt(m.roas)}</span>;
 }
 return <section className="rp-box la-cohorts">
 <div className="rp-range"><h2>{t('Campaign decisions & sales','تصمیم‌ها و فروش کمپین‌ها')}</h2>
 <small>{t('Conversion delay','تأخیر تبدیل')} · {d.lag??'—'} {t('days','روز')}</small></div>
 <small>{t('CPA change vs previous period. Multipliers above 1 increase CPA. Check attribution before acting.','تغییر هزینهٔ هر نتیجه نسبت به دورهٔ قبل. ضریب بالای ۱ هزینه را افزایش می‌دهد. قبل از تصمیم انتساب را بررسی کنید.')}</small>
 {rows.slice(0,6).map(r=><article key={r.id}>
  <div className="rp-range"><Button size="sm" onClick={()=>choose(r.id)}>{selected.get(r.id)?.name}</Button><bdi>{r.currency} · CPA {r.drift==null?'—':fmt(r.drift*100)+'%'}</bdi></div>
  <strong>{names[r.reason]}</strong>
  {r.factors&&<small dir="ltr">CPM ×{fmt(r.factors.auction)} · 1/CTR ×{fmt(r.factors.click)} · 1/CVR ×{fmt(r.factors.conversion)}</small>}
  <div>{funnel(r.crm)}</div>{r.previousCRM&&<small>{t('Previous','قبلی')} · {funnel(r.previousCRM)}</small>}
 </article>)}
 {rows.length>6&&<small>{t('First six by spend. Select a campaign above to inspect it.','شش کمپین اول بر اساس هزینه. برای جزئیات کمپین را از بالا انتخاب کنید.')}</small>}
 <details><summary>{t('Import campaign sales from CRM','ورود اطلاعات فروش کمپین از CRM')}</summary>
 <p>{t('One row per campaign and acquisition day, including zeros. Count unique leads, qualified leads and buyers. Only mark closed=1 after the sales window closes. Use account currency and timezone. Keep IDs as text. No personal data.','هر ردیف برای یک کمپین و روز جذب، حتی روزهای صفر. لید، لید واجد شرایط و خریدار یکتا را بشمارید. فقط بعد از نهایی شدن فروش، closed را ۱ کنید. ارز و منطقه زمانی حساب را رعایت کنید. شناسه‌ها متنی و بدون اطلاعات شخصی باشند.')}</p>
 <p dir="ltr">{d.dates.prior} – {d.dates.end} · {d.dates.zone}</p>
 <div className="rp-controls">{rows.length*days*2>10000?<small>{t('Select a campaign up top to download a smaller template.','برای دریافت قالب کوچک‌تر، از بالا یک کمپین انتخاب کنید.')}</small>:<Button size="sm" onClick={download}>{t('CSV template','قالب CSV')}</Button>}
 <input aria-label="CSV" type="file" accept=".csv" disabled={busy} onChange={async e=>{const f=e.target.files?.[0];show(undefined);notify('');update('');if(f&&f.size<900000)update(await f.text());else notify('CSV < 900 KB');}}/>
 <Button disabled={!csv} busy={busy} onClick={()=>send(false)}>{t('Preview','پیش‌نمایش')}</Button></div>
 {preview&&<div className="rp-controls"><span>{preview.rows} {t('rows','ردیف')} · {preview.campaigns} {t('campaigns','کمپین')} · {preview.replaced} {t('replacements','جایگزینی')}</span>
 <Button busy={busy} onClick={()=>send(true)}>{t('Save sales','ذخیرهٔ فروش')}</Button></div>}
 <p role="status">{message}</p></details></section>;
}
