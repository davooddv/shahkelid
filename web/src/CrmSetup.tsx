import { useState } from 'react';
import { api, fmt, useApp, useData } from './api';
import { Button, ConfirmButton, Loading } from './ui';

const names={ highlevel_mcp:'GoHighLevel', hubspot:'HubSpot', salesforce:'Salesforce' };
type Provider=keyof typeof names;
type Candidate={ref:string; label:string};
type Check={ref:string; proof:string; identity:string};
type Status={signedIn:boolean;binding?:{provider:Provider;identity:string;checkedAt:string}};

export function CrmSetup({initial,fa=false}:{initial?:unknown;fa?:boolean}) {
  const {ws}=useApp();
  const t=(en:string,f:string)=>fa?f:en;
  const path='/ws/'+ws.id+'/connections/';
  const {data,error,reload}=useData<Status>(path+'crm',['connection']);
  const [provider,choose]=useState<Provider>(typeof initial==='string' && Object.hasOwn(names,initial) ? initial as Provider : 'highlevel_mcp');
  const [busy,setBusy]=useState(false);
  const [problem,setProblem]=useState('');
  const [list,setList]=useState<Candidate[]>();
  const [checked,verify]=useState<Check>();
  const [url,setUrl]=useState('');
  const reset=()=>{setList(undefined); verify(undefined); setUrl(''); setProblem('');};
  const act=async(action:string,ref?:string)=>{
    setBusy(true);setProblem('');setUrl('');
    try {
      const result=await api(path+'crm',{body:{action,provider,ref,proof:checked?.proof}});
      if(action==='list') {setList(result.accounts);verify(undefined);}
      if(action==='add') setUrl(result.url);
      if(action==='check') verify({...result,ref});
      if(action==='bind'||action==='unlink') {reset();await reload();}
    }catch{reset();setProblem(t('Could not verify access. Check the CRM account and Composio sign-in.','دسترسی تأیید نشد. حساب CRM و ورود به Composio را بررسی کن.'));}
    finally{setBusy(false);}
  };
  return <section className="col connection-controls crm-setup" dir={fa?'rtl':'ltr'}>
    <b>CRM · <bdi>{ws.name}</bdi></b>
    <div className="row wrap">{(Object.keys(names) as Provider[]).map(key=><button type="button" className={'btn '+(provider===key?'primary':'')} key={key} aria-pressed={provider===key} disabled={busy} onClick={()=>{choose(key);reset();}}>{names[key]}</button>)}</div>
    <p className="small muted">{t('Verify account details only. Sales reports use a separate import.','فقط مشخصات حساب خوانده می‌شود. آمار فروش از بخش ورود داده‌های گزارش می‌آید.')}</p>
    {(error||problem)&&<p role="alert">{problem||error}</p>}
    {!data&&!error && <Loading rows={1}/>}
    {data?.binding && <div className="small">{t('Last verified','آخرین تأیید')} · {fmt.dateTime(data.binding.checkedAt)} · {names[data.binding.provider]} · <bdi>{data.binding.identity}</bdi>
      {data.binding.provider===provider && <ConfirmButton text={t('Unlink','حذف ارتباط')} label={t('Unlink only this business? The Composio grant stays active.','فقط ارتباط این کسب‌وکار حذف شود؟ مجوز در Composio باقی می‌ماند.')} confirmLabel={t('Unlink','حذف')} disabled={busy} onConfirm={()=>act('unlink')} />}</div>}
    {data && (!data.signedIn ? <div className="row wrap">
      <a className="btn primary" target="_blank" rel="noreferrer" href={'/api'+path+'composio/authorize'}>{t('Sign in to Composio','ورود به Composio')}</a>
      <Button onClick={reload}>{t('I signed in','وارد شدم')}</Button>
    </div> : <>
      <div className="row wrap"><Button busy={busy} onClick={()=>act('list')}>{t('Check existing accounts','بررسی حساب‌های موجود')}</Button>
      {list && <Button disabled={busy} onClick={()=>act('add')}>{t('Add account','افزودن حساب')}</Button>}</div>
      {list?.length===0 && <span>{t('No active accounts found.','حساب فعالی پیدا نشد.')}</span>}
      {url&&<a className="btn primary" href={url} target="_blank" rel="noreferrer">{t('Authorize, then check accounts again','مجوز بده و دوباره حساب‌ها را بررسی کن')} · {names[provider]}</a>}
      {list?.map(a=><div className="row wrap" key={a.ref}><bdi>{a.label}</bdi><Button disabled={busy} onClick={()=>act('check',a.ref)}>{t('Verify identity','بررسی هویت حساب')}</Button></div>)}
      {checked&&<div className="col"><bdi>{checked.identity}</bdi>
        <Button busy={busy} variant="primary" onClick={()=>act('bind',checked.ref)}>{data.binding?t('Replace CRM for ','جایگزینی CRM برای '):t('Link to ','اتصال به ')}{ws.name}</Button></div>}
    </>)}
  </section>;
}
