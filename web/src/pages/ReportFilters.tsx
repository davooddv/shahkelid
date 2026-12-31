// Narrows the whole report to some campaigns. Everything below the bar follows it.
import { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, Search, X } from 'lucide-react';
import { campaignTotals, running, type CampaignDay, type CampaignFilter, type Channel } from '../../../server/performance';
import { goalName } from './ReportParts';
import { useLabels } from './report-labels';

export const noFilter:CampaignFilter={campaigns:[],state:'all',goal:'all'};
export const filtering=(f:CampaignFilter)=>f.campaigns.length>0||f.state!=='all'||f.goal!=='all';

export function FilterBar({rows,channel,value,onChange}:{rows:CampaignDay[];channel:Channel|'all';value:CampaignFilter;onChange:(f:CampaignFilter)=>void}) {
  const {t,source,money,number}=useLabels();
  const [open,setOpen]=useState(false),[query,setQuery]=useState(''),box=useRef<HTMLDivElement>(null);
  const list=useMemo(()=>campaignTotals(rows,'0000','9999',channel),[rows,channel]);
  const goals=[...new Set(list.map(c=>c.goal))].sort();
  useEffect(()=>{
    if(!open)return;
    const away=(e:Event)=>{if(!box.current?.contains(e.target as Node))setOpen(false);};
    const key=(e:KeyboardEvent)=>{if(e.key==='Escape'){setOpen(false);box.current?.querySelector('button')?.focus();}};
    document.addEventListener('pointerdown',away);document.addEventListener('keydown',key);
    return()=>{document.removeEventListener('pointerdown',away);document.removeEventListener('keydown',key);};
  },[open]);
  if(!list.length)return null;
  const found=list.filter(c=>c.name.toLowerCase().includes(query.trim().toLowerCase())),picked=new Set(value.campaigns);
  const toggle=(key:string)=>onChange({...value,campaigns:picked.has(key)?value.campaigns.filter(k=>k!==key):[...value.campaigns,key]});
  const one=value.campaigns.length===1?list.find(c=>c.channel+c.id===value.campaigns[0])?.name:null;
  return <div className="mp-filter" role="group" aria-label={t('Filter the report','فیلتر ریپورت')}>
    <div className="mp-pick" ref={box}>
      <button type="button" className={value.campaigns.length?'on':''} aria-expanded={open} onClick={()=>setOpen(!open)}><span dir="auto">{one??(value.campaigns.length?number(value.campaigns.length)+t(' campaigns',' کمپین'):t('All campaigns','همهٔ کمپین‌ها'))}</span><ChevronDown aria-hidden/></button>
      {open&&<div className="mp-pop">
        <label className="rg-find"><Search aria-hidden/><input type="search" autoFocus value={query} onChange={e=>setQuery(e.target.value)} placeholder={t('Find a campaign','جست‌وجوی کمپین')} aria-label={t('Find a campaign','جست‌وجوی کمپین')}/></label>
        <ul>{found.slice(0,200).map(c=>{const key=c.channel+c.id;return <li key={key}><label><input type="checkbox" checked={picked.has(key)} onChange={()=>toggle(key)}/><span><b dir="auto">{c.name}</b><small><span className={'src-'+c.channel}><i/>{source(c.channel)}</span> {running(c.state)?t('Active','فعال'):t('Not running','غیرفعال')} <bdi>{money(c.spend,c.currency??undefined)}</bdi></small></span></label></li>;})}
          {!found.length&&<li><p>{t('No campaign has this name.','کمپینی با این نام نیست.')}</p></li>}</ul>
        {value.campaigns.length>0&&<button type="button" className="linkish" onClick={()=>onChange({...value,campaigns:[]})}>{t('Choose all again','برگشت به همهٔ کمپین‌ها')}</button>}
      </div>}
    </div>
    <select aria-label={t('Campaign status','وضعیت کمپین')} className={value.state!=='all'?'on':''} value={value.state} onChange={e=>onChange({...value,state:e.target.value as CampaignFilter['state']})}><option value="all">{t('Any status','هر وضعیتی')}</option><option value="on">{t('Active','فعال')}</option><option value="off">{t('Not running','غیرفعال')}</option></select>
    {(goals.length>1||value.goal!=='all')&&<select aria-label={t('Campaign goal','هدف کمپین')} className={value.goal!=='all'?'on':''} value={value.goal} onChange={e=>onChange({...value,goal:e.target.value})}><option value="all">{t('Any goal','هر هدفی')}</option>{[...new Set([...goals,...(value.goal==='all'?[]:[value.goal])])].map(g=><option key={g} value={g}>{goalName(g,t)}</option>)}</select>}
    {filtering(value)&&<button type="button" className="mp-clear" onClick={()=>onChange(noFilter)}><X aria-hidden/>{t('Clear filters','پاک کردن فیلترها')}</button>}
  </div>;
}
