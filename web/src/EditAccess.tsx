import { tx } from './i18n';
import {useEffect,useRef,useState} from 'react';
import {ChevronDown,TriangleAlert} from 'lucide-react';
import {api,useApp,useData,useOffline} from './api';
import {Toggle} from './ui';

/** Without a platform the change covers Meta Ads and Google Ads together. */
function setAdWrite(base:string,write:boolean,platform?:'meta'|'google_ads') {
  return api(base+'/edit-access',{method:'PUT',body:{write,platform}});
}

export function DirectorAccess({fa,scope}:{fa:boolean;scope:string[]}) {
  const {boot,ws,setWs}=useApp();
  const t=(en:string,f:string)=>fa?f:en;
  const businesses=boot.workspaces.filter(w=>!scope.length||scope.includes(w.id));
  const initial=businesses.find(w=>w.id===ws.id)??businesses[0];
  const [selected,select]=useState('');
  const business=businesses.find(w=>w.id===selected)??initial;
  const [open,show]=useState(false);
  const trigger=useRef<HTMLButtonElement>(null);
  const panel=useRef<HTMLDivElement>(null);
  const [busy,setBusy]=useState(false);
  const [failure,fail]=useState('');
  const offline=useOffline();
  const base='/ws/'+business?.id;
  const {data,error,reload}=useData(business?base+'/edit-access':null,['meta_access','connection','workspace','agent']);
  useEffect(()=>{
    const refresh=()=>{if(!document.hidden)void reload();};
    document.addEventListener('visibilitychange',refresh);
    return ()=>document.removeEventListener('visibilitychange',refresh);
  },[reload]);
  useEffect(()=>{
    if(!open)return;
    const outside=(e:Event)=>{
      if(!panel.current?.contains(e.target as Node)&&!trigger.current?.contains(e.target as Node))show(false);
    };
    const escape=(e:KeyboardEvent)=>{
      if(e.key==='Escape'){show(false);trigger.current?.focus();}
    };
    document.addEventListener('pointerdown',outside);
    document.addEventListener('focusin',outside);
    document.addEventListener('keydown',escape);
    return ()=>{
      document.removeEventListener('pointerdown',outside);
      document.removeEventListener('focusin',outside);
      document.removeEventListener('keydown',escape);
    };
  },[open]);
  if(!business)return null;
  const title=t('Ad edit access','دسترسی تغییرات');
  const platforms=!data?[]:[
    {id:'meta' as const,name:'Meta Ads',path:'/meta/connection',on:data.metaOn,setUp:data.metaSetUp,blocked:data.metaBroad,reason:data.metaReason},
    {id:'google_ads' as const,name:'Google Ads',path:'/connections/google-ads',on:data.googleOn,setUp:data.googleSetUp,blocked:false,reason:data.googleReason},
  ];
  // A project rule can block a platform the switch cannot open. The rest still decide whether it is fully on.
  const switchable=platforms.filter(p=>!p.blocked);
  const some=switchable.some(p=>p.on), on=some&&switchable.every(p=>p.on), mixed=some&&!on;
  const state=offline||error||busy||!data?'unknown':on?'on':mixed?'mixed':'off';
  const label={unknown:t('Unknown','نامشخص'),on:t('On','باز'),mixed:t('Partly on','بخشی باز'),off:t('Off','بسته')}[state];
  // An advertising platform this business does not use is not a fault, unless there is nothing to edit at all.
  const warning=(state==='on'||state==='mixed')&&(platforms.some(p=>p.setUp&&(p.blocked||p.on&&p.reason))||!platforms.some(p=>p.setUp));
  const summary=[title,business.name,label+(warning?t(' (needs attention)',' (نیاز به بررسی)'):'')].join(' · ');
  const update=async(write:boolean,platform?:'meta'|'google_ads')=>{
    setBusy(true);fail('');
    try { await setAdWrite(base,write,platform); }
    catch(e){ fail((e as Error).message); }
    finally { await reload();setBusy(false); }
  };
  return <>
    <button ref={trigger} type="button" className="dh-access-btn" aria-label={summary} title={summary}
      aria-expanded={open} aria-controls={open?'ad-write-panel':undefined} onClick={()=>{fail('');show(!open);}}>
      <span className="dh-access-context"><bdi>{business.name}</bdi>{t('Ad edits','دسترسی تغییرات')}</span>
      <span className="dh-access-state" data-state={state}>
        <i/><bdi>{label}</bdi>{warning&&<TriangleAlert aria-hidden/>}
      </span>
      <ChevronDown aria-hidden/>
    </button>
    {open&&<div className="dh-access" id="ad-write-panel" role="group" aria-label={title} dir={fa?'rtl':'ltr'} ref={panel}>
      <strong>{title}</strong>
      {businesses.length>1?<select aria-label={t('Business','کسب‌وکار')} value={business.id} disabled={busy}
        onChange={e=>{select(e.target.value);fail('');}}>
        {businesses.map(w=><option key={w.id} value={w.id}>{w.name}</option>)}
      </select>:<bdi>{business.name}</bdi>}
      {error||offline?<div role="alert">{offline?t('Offline','ارتباط قطع است'):error} <button className="linkish" onClick={reload}>{t('Retry','تلاش دوباره')}</button></div>
        :!data?<small role="status">{t('Loading…','در حال دریافت…')}</small>:
          <>
            <label className="dh-access-switch"><input type="checkbox" checked={on} disabled={busy}
              ref={box=>{if(box)box.indeterminate=mixed;}} onChange={()=>void update(!on)}/>
              {t('Allow ad edits','اجازهٔ تغییر تبلیغات')}<small>{label}</small></label>
            {platforms.map(p=>{
              const fault=p.blocked||p.setUp&&p.on&&!!p.reason;
              return <div className="dh-access-row" key={p.name} data-platform={p.name} data-fault={fault||undefined}>
                <label><bdi>{p.name}</bdi><small>{!p.setUp?t('No account connected','حسابی وصل نیست')
                  :fault?t('Needs attention','نیاز به بررسی'):p.on?t('Ready','آماده'):t('Off','بسته')}</small>
                  <Toggle on={p.on} disabled={busy||p.blocked} label={p.name+' · '+title} onChange={write=>void update(write,p.id)}/></label>
                {fault&&<small dir="auto">{p.blocked?t('Blocked by project rules','محدودیت پروژه اجازهٔ تغییر نمی‌دهد'):tx(p.reason)}</small>}
                {(fault||!p.setUp)&&<button type="button" className="linkish" onClick={()=>{show(false);setWs(business.id,p.path);}}>
                  {p.setUp?t('Open connection','باز کردن اتصال'):t('Connect','اتصال حساب')}</button>}
              </div>;
            })}
          </>}
      <small role="status">{busy?t('Saving…','در حال ذخیره…'):t('Each change still needs your approval.','اجرای هر تغییر همچنان به تأیید شما نیاز دارد.')}</small>
      {failure&&<div role="alert">{failure}</div>}
    </div>}
  </>;
}

export function EditAccess({platform,fa=false}:{platform:'meta'|'google_ads';fa?:boolean}){
  const {ws,toast}=useApp();
  const base='/ws/'+ws.id;
  const {data,reload,error}=useData<any>(base+'/edit-access',['meta_access','connection','workspace']);
  const [busy,wait]=useState(false);
  const meta=platform==='meta', name=meta?'Meta Ads':'Google Ads';
  const t=(en:string,f:string)=>fa?f:en;
  if(!data)return error?<span role="alert">{error}</span>:null;
  const on=meta?data.metaOn:data.googleOn, issue=tx((meta?data.metaReason:data.googleReason)??'');
  const update=async(write:boolean)=>{
    wait(true);
    try{
      await setAdWrite(base,write,platform);
      await reload();
    }catch(e){toast((e as Error).message,true);}
    finally{wait(false);}
  };
  return <section className="row wrap ad-edit-control" dir={fa?'rtl':'ltr'} style={{padding:'12px 16px',border:'1px solid var(--line)',borderRadius:12,background:'var(--surface)'}}>
    <Toggle on={on} label={name+' · '+t('Approved edits','ویرایش با تأیید')} onChange={update} disabled={busy||meta&&data.metaBroad}/>
    <div className="grow" style={{minWidth:155}}>
      <b>{t('Approved edits','ویرایش با تأیید')} · {on?t('On','روشن'):t('Off','خاموش')}</b>
      <div className="small muted">{on&&issue?issue:!on?t('Review and propose only.','فقط بررسی و پیشنهاد.'):t('Approve, then apply one change at a time.','هر تغییر را جداگانه تأیید و اجرا کن.')}</div>
      {!meta&&<small>{t('Covers paused campaign builds, keywords and negatives, ad text, assets and promotions, bids and targets, locations, networks, hours, devices, audiences, own and shared budgets, and switching items on or off.','ساخت کمپین متوقف، کلمات کلیدی و منفی، متن آگهی، افزونه‌ها و پروموشن، قیمت و هدف، مناطق، شبکه‌ها، ساعت نمایش، دستگاه‌ها، مخاطبان، بودجهٔ مستقل و مشترک، و روشن یا خاموش کردن.')}</small>}
    </div>
    {meta?<a className="linkish" href="#/meta/connection">{t('Connection','اتصال')}</a>:location.hash!=='#/connections/google-ads'&&<a href="#/connections/google-ads" className="linkish">{t('Connection','اتصال')}</a>}
  </section>;
}
