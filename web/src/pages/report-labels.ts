import { useState } from 'react';
import { isPersian } from '../i18n';
import { fmt, useApp } from '../api';
import type { Channel, Metric } from '../../../server/performance';
import type { AdCoverage, Briefing, RefreshStatus, RefreshSource, ReportAd } from '../../../shared/report';
import type { CampaignDay, Sources } from '../../../server/performance';

export type AgentSummary={id:string;latest:string|null;reports:number;completed:number;failed:number};
export type Archived={id:string;name:string;reports:number;latest:string};
export type ModelResults={platform:'meta'|'google_ads';model:string;applied:number;kept:number;missed:number;inconclusive:number;pending:number;edited:number};
export type Data=Sources & {decisionResults?:ModelResults[];campaignDays:CampaignDay[];ads:ReportAd[];adCoverage?:AdCoverage;refresh:RefreshStatus;briefing:Briefing|null;briefing_run:string|null;
  campaigns:{name:string;id:string;channel:Channel;at:string;state:string;currency?:string;spend:number|null;results:number|null;clicks:number|null;impressions:number|null}[];agents:AgentSummary[];archived:Archived[]};

export const names:Record<Channel,string>={meta:'Meta Ads',google_ads:'Google Ads',offline:'Walk-ins',organic:'Organic search',other:'Other'};
export const sourceNames:Record<RefreshSource,string>={meta:'Meta Ads',google_ads:'Google Ads',gsc:'Search Console'};
export const short=(day:string,fa:boolean,year=true)=>new Date(day+'T00:00:00Z').toLocaleDateString(fa?'fa-IR':'en-GB',{day:'numeric',month:'short',...(year?{year:'numeric'}:{}),timeZone:'UTC'});
export const latest=(dates:string[])=>dates.sort().at(-1)||'';
export const moneyMetric=(k:Metric)=>['spend','revenue','cpl','average','platformCost','cpc'].includes(k);
/** State that survives leaving the page and coming back, for this browser tab only. */
export function useKept<T>(key:string,initial:T):[T,(value:T)=>void]{
  const read=():T=>{try{const v=sessionStorage.getItem(key);return v==null?initial:JSON.parse(v) as T;}catch{return initial;}};
  const [value,set]=useState<T>(read);
  return [value,next=>{set(next);try{sessionStorage.setItem(key,JSON.stringify(next));}catch{/* private mode keeps it in memory */}}];
}
/** Saves a table the reader sees. A leading = or + would run as a formula in a spreadsheet, so text is made inert. */
export function saveTable(name:string,rows:(string|number|null|undefined)[][]){
  const cell=(v:string|number|null|undefined)=>v==null?'':typeof v==='number'?String(Math.round(v*10000)/10000):'"'+(/^[=+\-@\t\r]/.test(v)?"'"+v:v).replaceAll('"','""')+'"';
  const url=URL.createObjectURL(new Blob(['\uFEFF'+rows.map(r=>r.map(cell).join(',')).join('\r\n')],{type:'text/csv;charset=utf-8'}));
  const a=document.createElement('a');a.href=url;a.download=name.replace(/[\\/:*?"<>|]+/g,' ').trim()+'.csv';a.click();
  setTimeout(()=>URL.revokeObjectURL(url),2000);
}

export function useLabels(){
  const {ws}=useApp();
  const fa=isPersian();
  const t=(en:string,f:string)=>fa?f:en;
  const labels:Record<Metric,string>={
    spend:t('Ad spend','هزینهٔ تبلیغات'),results:t('Platform results','نتیجهٔ ثبت‌شده در تبلیغات'),platformCost:t('Cost per result','هزینهٔ هر نتیجه'),
    leads:t('CRM leads','لید CRM'),sales:t('Sales won','فروش قطعی'),revenue:t('Revenue','درآمد'),roas:t('Paid ROAS','بازده تبلیغات'),
    cpl:t('Cost per CRM lead','هزینهٔ لید تبلیغاتی'),average:t('Average sale','میانگین فروش'),close:t('Close rate','نرخ تبدیل به فروش'),organic:t('Organic clicks','کلیک ارگانیک'),
    impressions:t('Impressions','نمایش'),clicks:t('Ad clicks','کلیک تبلیغات'),ctr:t('Click rate','نرخ کلیک'),cpc:t('Cost per click','هزینهٔ هر کلیک')
  };
  const source=(key:Channel)=>fa?({offline:'مراجعهٔ حضوری',organic:'جست‌وجوی ارگانیک',other:'سایر'} as Record<string,string>)[key]??names[key]:names[key];
  const currency:string=/^[A-Z]{3}$/.test(ws.settings.currency)?ws.settings.currency:'';
  const money=(v:number,code=currency)=>code?new Intl.NumberFormat(fa?'fa-IR':'en-US',{style:'currency',currency:code,currencyDisplay:'narrowSymbol',maximumFractionDigits:Math.abs(v)<100?2:0,minimumFractionDigits:0}).format(v):number(v,2);
  const number=(v:number,digits=0)=>v.toLocaleString(fa?'fa-IR':'en-US',{maximumFractionDigits:digits});
  const percent=(v:number,digits=0)=>v.toLocaleString(fa?'fa-IR':'en-US',{style:'percent',maximumFractionDigits:digits});
  const format=(k:Metric,v:number|null|undefined)=>v==null?'—':k==='roas'?number(v,1)+'×':k==='close'?percent(v,1):k==='ctr'?percent(v,2):moneyMetric(k)?money(v):number(v,Number.isInteger(v)?0:1);
  const ago=(at:string|null)=>{
    if(!at)return t('never','هرگز');
    const minutes=Math.round((Date.now()-Date.parse(at))/60000);
    if(!fa)return fmt.ago(at);
    if(minutes<1)return 'همین الان';
    if(minutes<60)return number(minutes)+' دقیقه پیش';
    if(minutes<1440)return number(Math.round(minutes/60))+' ساعت پیش';
    return number(Math.round(minutes/1440))+' روز پیش';
  };
  return {fa,t,labels,source,currency,money,number,percent,format,ago};
}
