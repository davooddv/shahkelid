import '../business-questions.css';
import { isPersian, tx } from '../i18n';
import { useContext, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, ArrowUpRight, Building2, CalendarClock, ChartNoAxesColumn, Check, ChevronDown, Copy, FileText, History,
  Lightbulb, MessageSquare, Mic, MoreHorizontal, PanelRight, Pencil, Plug, RotateCcw, Search, Square, SquarePen, Trash2, Volume2, Paperclip, X } from 'lucide-react';
import { api, useApp, useData, useLive, useOffline } from '../api';
import { Drawer, Markdown } from '../ui';
import { ReportDrawer } from '../shared';
import { BusinessScope } from '../BusinessScope';
import { DirectorAccess } from '../EditAccess';
import { ConnectionActionPanel } from '../ConnectionActions';
import { DeskMessageSetup, isMetaTurn } from '../DeskMessageSetup';
import { useDeskVoice } from '../desk-voice';
import { businessChat } from '../desk-target';
import { ChatIdeas } from '../ChatIdeas';
import { doing } from '../desk-steps';
import { BusinessDesk, BusinessList, ChatDecisions, latestDecisions, type Business } from './BusinessDesk';
import { PanelChangeCard, type DirectorFeed, type DirectorWork, type FeedRow } from './PortfolioFeed';
import '../desk.css';

const persian = (text: string) => /[\u0600-\u06ff]/.test(text);
type Conversation = { id: string; workspace_id: string; title: string; scope: string[]; updated_at: string; unread: boolean };
// An unsent message survives moving to another page or chat, in this tab only.
const HANDOFF = 'agency.draft';
const unsent = (id: string) => HANDOFF + ':' + id;
const base = '/desk/conversations';
const path = (id: string) => '/desk/chat/' + id;
const stamp = (ts: string, fa: boolean) => new Date(ts).toLocaleTimeString(fa ? 'fa-IR' : 'en-GB', { hour: '2-digit', minute: '2-digit' });

function DirectorMark() {
  return <svg className="dh-symbol" viewBox="0 0 52 52" fill="none" aria-hidden>
    <path d="M25 2C27 16 32 22 48 26C32 29 27 35 25 50C22 35 17 29 2 26C17 22 22 16 25 2Z" fill="currentColor"/>
    <path d="M25 2C27 16 32 22 48 26L25 26L2 26C17 22 22 16 25 2Z" fill="white" opacity=".22"/>
    <path d="M43 1Q44 8 51 9Q44 10 43 17Q42 10 35 9Q42 8 43 1Z" fill="#f3a528"/>
  </svg>;
}

/** Every business in this chat on one line: what it spent, what it got, and the way into its report. */
function Businesses({ list, fa }: { list: Business[]; fa: boolean }) {
  const { setWs } = useApp();
  const [all, setAll] = useState(false);
  const t = (en: string, f: string) => fa ? f : en, locale = fa ? 'fa-IR' : 'en-US';
  const names = { leads: t('leads', 'لید'), results: t('ad results', 'نتیجهٔ تبلیغات'), organic: t('organic clicks', 'کلیک ارگانیک'), sales: t('sales', 'فروش'),
    revenue: t('revenue', 'درآمد'), roas: t('paid ROAS', 'بازده تبلیغات'), cpl: t('per lead', 'برای هر لید') };
  const money = (n: number, code: string) => code ? new Intl.NumberFormat(locale, { style: 'currency', currency: code, currencyDisplay: 'narrowSymbol', maximumFractionDigits: n < 100 ? 2 : 0, minimumFractionDigits: 0 }).format(n)
    : n.toLocaleString(locale, { maximumFractionDigits: 0 });
  const shown = all ? list : list.slice(0, 5);
  return <section className="dh-businesses" aria-label={t('Your businesses', 'کسب‌وکارها')}><ul>{shown.map(b => {
    const f = b.figures, metric = f?.metric, cash = metric === 'revenue' || metric === 'cpl';
    const good = f?.change == null || Math.abs(f.change) < .05 ? '' : (f.change > 0) !== (metric === 'cpl') ? 'up' : 'down';
    return <li key={b.id}><button type="button" onClick={() => setWs(b.id, '/reports/business/' + b.id)}>
      <span className="dh-biz"><b><bdi>{b.name}</bdi></b><small>{f ? t(`Last ${f.days} days`, `${f.days.toLocaleString(locale)} روز اخیر`) : t('No figures yet', 'هنوز آماری نیست')}</small></span>
      {f ? <><span className="dh-num">{f.spend != null && <><b>{money(f.spend, f.currency)}</b><small>{t('ad spend', 'هزینهٔ تبلیغات')}</small></>}</span>
        <span className="dh-num">{metric && f.value != null && <><b>{cash ? money(f.value, f.currency) : metric === 'roas' ? f.value.toLocaleString(locale, { maximumFractionDigits: 1 }) + '×' : f.value.toLocaleString(locale, { maximumFractionDigits: 0 })}
          {f.change != null && <i dir="ltr" className={good}>{f.change > 0 ? '▲' : f.change < 0 ? '▼' : ''} {Math.abs(f.change).toLocaleString(locale, { style: 'percent' })}</i>}</b><small>{names[metric]}</small></>}</span></>
        : <span className="dh-start">{t('Start its report', 'شروع ریپورت')}</span>}
    </button></li>; })}</ul>
    {list.length > 5 && <button type="button" className="linkish" onClick={() => setAll(!all)}>{all ? t('Show fewer', 'نمایش کمتر') : t(`Show all ${list.length} businesses`, `نمایش همهٔ ${list.length.toLocaleString(locale)} کسب‌وکار`)}</button>}
  </section>;
}

function resultLabel(meta: FeedRow['meta'], fa: boolean) {
  if (meta.build_action === 'media_restored') return fa ? 'عکس‌ها بازیابی شد' : 'Images restored';
  if (meta.build_action === 'draft_validated') return fa ? 'آگهی‌ها اعتبارسنجی شدند' : 'Draft ads validated';
  if (meta.build_action === 'copy_checked') return fa ? 'محتوای پیش‌نویس تطبیق داده شد' : 'Draft content matched';
  // The team can successfully review a draft and still decide against a build.
  if (meta.build_action === 'none') {
    const outcome = ({
      'meta-clone': fa ? 'نسخهٔ جدید در متا ساخته نشد' : 'No copy created in Meta Ads',
      'meta-build': fa ? 'کمپین در متا ساخته نشد' : 'No campaign created in Meta Ads',
      'gads-clone': fa ? 'نسخهٔ جدید در گوگل ادز ساخته نشد' : 'No copy created in Google Ads',
      'gads-build': fa ? 'کمپین در گوگل ادز ساخته نشد' : 'No campaign created in Google Ads',
    } as Record<string, string>)[meta.pipeline_id ?? ''] ?? (fa ? 'پیشنهادی برای اجرا ثبت نشد' : 'No build proposed');
    const review = meta.status === 'cancelled' ? (fa ? 'بررسی متوقف شد' : 'Review stopped')
      : meta.status === 'failed' ? (fa ? 'بررسی ناموفق بود' : 'Review failed')
      : meta.status === 'partial' ? (fa ? 'بررسی ناقص' : 'Partial review') : '';
    return review ? `${outcome} · ${review}` : outcome;
  }
  if (meta.status === 'cancelled') return fa ? 'متوقف شد' : 'Stopped';
  if (meta.status === 'failed') return fa ? 'ناموفق' : 'Failed';
  if (meta.status === 'partial') return fa ? 'نتیجهٔ ناقص' : 'Partial result';
  if (meta.build_action === 'draft_verified') return fa ? 'پیش‌نویس ثبت شد · منتشر نشده' : 'Draft saved · Unpublished';
  if (meta.build_action === 'draft_unconfirmed') return fa ? 'ثبت پیش‌نویس تأیید نشد' : 'Draft save unconfirmed';
  if (meta.build_action === 'draft_review') return fa ? 'پیش‌نویس بررسی شد' : 'Draft reviewed';
  if (meta.build_action === 'review_incomplete') return fa ? 'بررسی کامل نشد' : 'Review incomplete';
  if (meta.build_action === 'proposed') return fa ? 'منتظر تأیید شما' : 'Awaiting your approval';
  if (meta.build_action === 'approved') return fa ? 'تأیید شده · منتظر اجرا' : 'Approved · Awaiting execution';
  if (meta.build_action === 'executing') return fa ? 'در حال اعمال تغییر' : 'Applying change';
  if (meta.build_action === 'plan_pending') return fa ? 'فقط طرح پیشنهادی' : 'Plan only';
  if (meta.build_action === 'plan_approved') return fa ? 'فقط طرح تأیید شد' : 'Only the plan approved';
  if (meta.build_action === 'done') return fa ? 'اجرا به‌عنوان انجام‌شده ثبت شد' : 'Execution marked complete';
  if (meta.build_action === 'failed') return fa ? 'اجرای تغییر ناموفق بود' : 'Change failed';
  if (meta.build_action === 'rejected') return fa ? 'پیشنهاد رد شد' : 'Proposal rejected';
  if (meta.build_action) return fa ? 'بررسی تمام شد' : 'Review complete';
  return meta.status === 'succeeded' ? (fa ? 'انجام شد' : 'Completed') : (fa ? 'بررسی نتیجه' : 'Check result');
}

const faStages: Record<string, string> = {
  'meta-builder': 'آماده‌سازی پیش‌نویس متا', 'meta-manager': 'بازبینی مدیر تبلیغات متا', 'meta-optimiser': 'بررسی تبلیغات متا',
  'gads-builder': 'آماده‌سازی پیش‌نویس گوگل', 'gads-manager': 'بازبینی مدیر تبلیغات گوگل', 'gads-optimiser': 'بررسی تبلیغات گوگل',
  'asset-producer': 'بررسی فایل‌های تبلیغاتی','meta-creative':'بررسی فایل‌های تبلیغاتی',
  'meta-investigate':'تحلیل عمیق متا','gads-investigate':'تحلیل عمیق گوگل',
  'meta-review':'تحلیل عملکرد متا','gads-review':'تحلیل عملکرد گوگل','meta-pulse':'پایش متا','gads-pulse':'پایش گوگل',
  'meta-edit':'آماده‌سازی تغییر متا','gads-edit':'آماده‌سازی تغییر گوگل',
  'growth-plan':'برنامهٔ رشد',
  'competitor-ads':'تحقیق تبلیغات رقبا','gads-keywords':'بررسی کلمات کلیدی','seo-manager':'بازبینی نهایی سئو',
  'seo-onpage-auditor':'بررسی سئو','seo-content':'تهیه و بررسی مقاله',
};

function WorkStrip({ work, fa, error, reload }: { work: DirectorWork[]; fa: boolean; error: boolean; reload: () => Promise<void> }) {
  const offline = useOffline();
  const stale = error || offline;
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (stale) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [stale]);
  // Recover from missed stage events without tying network requests to the clock.
  useEffect(() => {
    const timer = window.setInterval(() => { if (!document.hidden && !offline) void reload(); }, 15000);
    return () => window.clearInterval(timer);
  }, [reload, offline]);
  const t = (en: string, f: string) => fa ? f : en;
  return <section className="dh-work" dir={fa ? 'rtl' : 'ltr'} aria-label={t('Background tasks', 'کارهای پس‌زمینه')}>
    {stale ? <div className="dh-job" role="status">{t('Live status unavailable', 'وضعیت زنده در دسترس نیست')}
      <button className="linkish" type="button" onClick={reload}>{t('Retry', 'تلاش دوباره')}</button></div>
      : work.map(job => {
        const displayStep = Math.min(job.step, (job.completed_steps ?? (job.step - 1)) + 1);
        const displayTotal = job.total - job.step + displayStep;
        const seconds = Math.max(0, Math.floor((now - Date.parse(job.stage_started_at || job.started_at)) / 1000));
        const duration = [Math.floor(seconds / 60), seconds % 60].map(n => n.toLocaleString(fa ? 'fa-IR' : 'en', { minimumIntegerDigits: 2, useGrouping: false })).join(':');
        const label = job.status === 'queued' ? t('Queued', 'در صف اجرا') : job.status === 'preparing' ? t('Preparing', 'در حال آماده‌سازی')
          : job.revision ? job.step === job.total ? t('Rechecking', 'بازبینی مجدد') : t('Revising', 'در حال اصلاح')
          : job.total>1 && job.step===job.total ? t('Final review','بازبینی نهایی') : t('In progress', 'در حال اجرا');
        const stage = fa && job.agent_id ? (job.step===1 && job.pipeline_id ? faStages[job.pipeline_id] : undefined) ?? faStages[job.agent_id] ?? job.agent : job.agent;
        return <div key={job.id} className={'dh-job ' + job.status}>
          <div className="dh-job-body" role="status">
            <div className="dh-job-title"><strong>{label}</strong><bdi>{job.name}</bdi><bdi>{tx(job.title)}</bdi></div>
            <div className="dh-job-detail">
              {job.total > 1 && <span>{job.revision
                ? job.step === job.total ? t('Final review','بازبینی نهایی') : t('Next: final review','بعد از اصلاح، بازبینی نهایی')
                : t(`Step ${displayStep} of ${displayTotal}`, `مرحلهٔ ${displayStep.toLocaleString('fa-IR')} از ${displayTotal.toLocaleString('fa-IR')}`)}</span>}
              {stage && <bdi>{stage}</bdi>}
            </div>
          </div>
          <div className="col"><small>{job.stage_started_at ? t('This step','این مرحله') : t('Total','کل زمان')}</small>
            <time dir="ltr" role="timer" aria-label={t('Elapsed time', 'زمان سپری‌شده')} dateTime={`PT${seconds}S`}>{duration}</time></div>
        </div>;
      })}
  </section>;
}

export default function DirectorHome({ business }: { business: boolean }) {
  const { boot, toast, ws, route, go } = useApp();
  const fa = isPersian();
  const t = (en: string, f: string) => fa ? f : en;
  const dir = fa ? 'rtl' : 'ltr';
  const room = route[1] === 'chat' ? route[2] ?? '' : '';
  const current = useRef(room);
  const turn = useRef(0);
  const { data: feed, reload, error } = useData<DirectorFeed>(room ? base + '/' + room : null, ['desk', 'run', 'pipeline', 'action', 'connection', 'meta_access', 'workspace']);
  const refresh = useRef(reload);
  refresh.current = reload;
  const { data: chats, reload: list, error: listError } = useData<Conversation[]>(base, ['workspace']);
  const { data: businesses } = useContext(BusinessList);
  const [picked, setPicked] = useState<string[] | null>(null);
  const [access, setAccess] = useState<string | null>(null);
  const [overview, setOverview] = useState(false);
  const [menu, setMenu] = useState(false);
  const [drawer, setDrawer] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const [search, setSearch] = useState('');
  const [issue, setIssue] = useState('');
  const [draft, setDraft] = useState('');
  const [queued, setQueued] = useState<{ text: string; target: string[] } | null>(null);
  const [ideas, setIdeas] = useState(false);
  const ideaKeys = useRef<((e: React.KeyboardEvent) => boolean) | null>(null);
  const [editing, setEditing] = useState<{ id: string; title: string } | null>(null);
  const [options, setOptions] = useState('');
  const [removing, setRemoving] = useState('');
  const [photo,setPhoto]=useState('');
  const [loadingPhoto,setLoadingPhoto]=useState(false);
  const file=useRef<HTMLInputElement>(null);
  const photoTicket=useRef(0);
  const attach=(files:FileList)=>{
    if(!files.length || sending)return;
    const item=files[0];
    if(files.length!==1||!['image/png','image/jpeg','image/webp'].includes(item.type)||item.size>2500000){
      toast(t('Choose one PNG, JPEG or WebP up to 2.5 MB.','یک عکس PNG، JPEG یا WebP تا ۲٫۵ مگابایت انتخاب کن.'),true);return;
    }
    const ticket=++photoTicket.current;
    const reader=new FileReader();
    setLoadingPhoto(true);
    reader.onloadend=async()=>{
      const picture=new Image();
      try{
        if(typeof reader.result!=='string')throw Error();
        picture.src=reader.result;
        await picture.decode();
        if(ticket===photoTicket.current){setPhoto(reader.result);box.current?.focus();}
      }catch{if(ticket===photoTicket.current)toast(t('Cannot open this image.','عکس باز نشد.'),true);}
      finally{if(ticket===photoTicket.current)setLoadingPhoto(false);}
    };
    reader.readAsDataURL(item);
  };
  const [sending, setSending] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [pending, setPending] = useState<{ text: string; after: number } | null>(null);
  const [clarify, setClarify] = useState<{ id: string; name: string }[] | null>(null);
  const [report, setReport] = useState<string | null>(null);
  const [older, setOlder] = useState<FeedRow[]>([]);
  const previousFeed = useRef<{ room: string; feed: FeedRow[] } | null>(null);
  const [hasOlder, setHasOlder] = useState<boolean | null>(null);
  const [paging, setPaging] = useState(false);
  const [away, setAway] = useState(false);
  const scroll = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  const beforeHeight = useRef(0);
  const submitVoice = useRef<(text: string) => void>(() => {});
  const scope = picked ?? feed?.scope ?? (business ? [ws.id] : []);
  const recent = feed?.recent ?? [];
  const rows = [...older.filter(m => m.id < (recent[0]?.id ?? Infinity)), ...recent];
  const busy = feed?.busy ?? [];
  const work = feed?.work ?? [];
  const workFa = fa || persian(rows.findLast(row => row.role === 'user')?.text ?? '');
  const active = sending || !!busy.length || stopping;
  const ready = !room || !!feed;
  const showPending = pending && !recent.some(m => m.role === 'user' && m.id > pending.after);
  const voice = useDeskVoice(room, fa, text => {
    const finished = /\s+(?:ارسال پیام|send this message)[.!؟]?$/i;
    if (finished.test(text)) { submitVoice.current([draft.trim(), text.replace(finished, '').trim()].filter(Boolean).join(' ')); return; }
    setDraft(current => [current.trim(), text].filter(Boolean).join(' ').slice(0, 20000)); box.current?.focus();
  }, draft.trim() || rows.filter(m => m.role === 'user').at(-1)?.text);
  const nameOf = (id: string) => id === '*' ? t('All businesses', 'همهٔ کسب‌وکارها') : boot.workspaces.find(w => w.id === id)?.name ?? t('Unavailable', 'ناموجود');
  const groupName = (ids: string[]) => !ids.length ? nameOf('*') : ids.map(nameOf).join(fa ? '، ' : ', ');
  const scopeName = groupName(scope);
  const activeSetup = new Map<string, number>();
  const latest = latestDecisions(rows);
  const lastMeta = new Map<string, number>();
  for (const row of rows) if (isMetaTurn(row)) lastMeta.set(row.thread_id, row.id);
  for (const row of rows) {
    if (row.role === 'user') activeSetup.delete(row.thread_id);
    else if ((row.meta.setup || row.meta.googleBrowser) && Date.now() - Date.parse(row.ts) < 6 * 3600_000) activeSetup.set(row.thread_id, row.id);
  }
  const lastRow = rows.at(-1);
  // A chat that went quiet greets the owner with what to do now, unless something in it still waits for an answer.
  const focus = scope.length === 1 ? scope[0] : boot.workspaces.length === 1 ? boot.workspaces[0].id : null;
  const { data: advice } = useData<{ step: { text: string; choice: string } | null }>(focus ? `/ws/${focus}/next-step?lang=${fa ? 'fa' : 'en'}` : null, ['workspace', 'pipeline', 'action', 'schedule', 'connection']);
  const quiet = !!lastRow && !active && !pending && !lastRow.meta.choices?.length && !activeSetup.size && Date.now() - Date.parse(lastRow.ts) > 3600_000;
  const nextStrip = advice?.step && focus ? <section className="dh-next" dir={dir}><div><b>{t('Recommended next', 'قدم بعدی پیشنهادی')}</b>{advice.step.text}</div>
    <button type="button" className="btn primary" disabled={active} onClick={() => void send(advice.step!.choice, [focus], true)}><bdi>{advice.step.choice}</bdi></button></section> : null;
  const openReview = lastRow?.meta.setup === 'approvals' && activeSetup.get(lastRow.thread_id) === lastRow.id ? lastRow : null;

  const listTimer=useRef<number|undefined>(undefined);
  useEffect(()=>()=>window.clearTimeout(listTimer.current),[]);
  useLive(e => {
    if (e.type !== 'desk' || !['done','thread','message','stopped','replying','started','progress','finished'].includes(String(e.kind))) return;
    if(listTimer.current===undefined) listTimer.current=window.setTimeout(()=>{
      listTimer.current=undefined;
      void list();
    },65);
  });
  const reset = (id: string) => {
    photoTicket.current++; setPhoto('');setLoadingPhoto(false);
    turn.current++;
    current.current = id;
    setPicked(null); setMenu(false); setDraft(sessionStorage.getItem(unsent(id || (business ? ws.id : ''))) ?? ''); setPending(null); setClarify(null); setQueued(null); setIdeas(false);
    setOlder([]); setHasOlder(null); setPaging(false); setAway(false); pinned.current = true; beforeHeight.current = 0;
    setStopping(false); setSending(false); setAccess(null); setReport(null); setDrawer(false); voice.cancel();
  };
  useLayoutEffect(() => {
    if (current.current !== room || !room) reset(room);
    if (route[1] === 'review' && route[2] === ws.id && ['meta','google'].includes(route[3])) {
      const platform = route[3] === 'meta' ? 'Meta Ads' : 'Google Ads';
      const target = /^\d+$/.test(route[4] ?? '') ? ' ' + route[4] : '';
      setDraft(t('Review ' + platform + target + ' for the last seven days. Check the account and conversion tracking first. Explain the evidence and propose one next step for approval.',
        'عملکرد ' + platform + target + ' را در هفت روز اخیر بررسی کن. اول حساب و ثبت تبدیل را چک کن. بر اساس شواهد یک اقدام برای تأیید پیشنهاد بده.'));
      box.current?.focus();
    }
    // Another page can hand the Director a question about what is on it.
    const handed = sessionStorage.getItem(HANDOFF);
    if (handed && !room) { sessionStorage.removeItem(HANDOFF); setDraft(handed); box.current?.focus(); }
  }, [room, business, route[1], route[2], route[3], route[4]]);
  useEffect(() => {
    if (current.current !== room) return;
    const key = unsent(room || (business ? ws.id : ''));
    if (draft) sessionStorage.setItem(key, draft); else sessionStorage.removeItem(key);
  }, [draft, room]);
  const start = () => { reset(''); setSearch(''); go(business ? businessChat(ws.id) : '/desk'); box.current?.focus(); };
  useEffect(() => {
    if (!menu) return;
    const outside = (e: PointerEvent) => { if (!picker.current?.contains(e.target as Node)) setMenu(false); };
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, [menu]);
  const bottom = () => { pinned.current = true; setAway(false); if (scroll.current) scroll.current.scrollTop = scroll.current.scrollHeight; };
  useLayoutEffect(() => {
    const el = scroll.current;
    if (el && beforeHeight.current) { el.scrollTop += el.scrollHeight - beforeHeight.current; beforeHeight.current = 0; }
    // An empty chat is a page to read from the top, not a conversation to catch up with.
    else if (pinned.current && (rows.length || pending)) bottom();
  }, [feed, pending, clarify, older]);
  // Keep the older end of an expanded transcript when a new message moves the server's 60-row window.
  useEffect(() => {
    if (!feed) return;
    const prior = previousFeed.current;
    previousFeed.current = { room, feed: feed.recent };
    if (prior?.room !== room || hasOlder == null || !feed.recent.length) return;
    const shifted = prior.feed.filter(row => row.id < feed.recent[0].id);
    if (shifted.length) setOlder(old => [...old, ...shifted]);
  }, [feed, room, hasOlder]);
  const last = recent.at(-1)?.id;
  const unread = chats?.find(c => c.id === room)?.unread;
  useEffect(() => {
    if (room && unread && last && !away) void api(base + '/' + room + '/read', { body: { last } }).then(list).catch(() => {});
  }, [room, unread, last, away, list]);
  const previous = async () => {
    setPaging(true);
    try {
      const earlier = await api<DirectorFeed>(base + '/' + room + '?before=' + rows[0].id);
      if (current.current !== room) return;
      beforeHeight.current = scroll.current?.scrollHeight ?? 0;
      setOlder([...earlier.recent, ...older]); setHasOlder(!!earlier.more);
    } catch (e) { toast((e as Error).message, true); }
    finally { if (current.current === room) setPaging(false); }
  };
  useLayoutEffect(() => { const el = box.current; if (!el) return; el.style.height = 'auto'; el.style.height = Math.min(el.scrollHeight, Math.max(180, window.innerHeight * .4)) + 'px'; }, [draft]);
  const updateScope = (ids: string[]) => { voice.cancel(); setPicked(ids); setClarify(null); };

  const send = async (raw: string, target = scope, withPhoto = false) => {
    if(photo && !withPhoto){toast(t('Send or remove the attached image first.','اول عکس پیوست را بفرست یا حذف کن.'),true);return;}
    const text = raw.trim() || (photo?t('Review the attached image.','این تصویر را بررسی کن.'):'');
    if (!text || !ready || loadingPhoto) return;
    if (active) {
      // Written while a reply is still coming: it goes out as soon as that reply ends.
      if (!photo) { setQueued(q => ({ text: q ? q.text + '\n' + text : text, target })); if (raw === draft) setDraft(''); }
      return;
    }
    setIdeas(false);
    voice.cancel(); setSending(true); setMenu(false); setClarify(null); setPending({ text, after: last ?? 0 }); setDraft(''); bottom();
    const ticket = ++turn.current;
    let id = room;
    try {
      if (!id) {
        const created = await api<{ id: string }>(base, { method: 'POST' });
        if (ticket !== turn.current || current.current !== room) return;
        id = created.id; current.current = id; setPicked(target); go(path(id));
      }
      const answer = await api('/desk/dispatch', { body: { text, ...(photo?{image:photo}:{}),conversation_id: id, ...(target.length ? { business_ids: target } : {}) } });
      if (ticket !== turn.current || current.current !== id) return;
      if (answer.kind === 'clarify') { setDraft(text); setIssue(answer.issue); setClarify(answer.choices); }
      else { setPhoto(''); if (answer.focus) setPicked([answer.focus]); if (answer.appearance) window.dispatchEvent(new CustomEvent('agency:appearance', { detail: answer.appearance })); }
      await refresh.current();
    } catch (e) { if (ticket === turn.current && current.current === id) { setDraft(text); toast((e as Error).message, true); } }
    finally { if (ticket === turn.current && current.current === id) { setSending(false); setPending(null); box.current?.focus(); } }
  };
  const sendQueued = useRef<() => void>(() => {});
  sendQueued.current = () => { if (!queued) return; setQueued(null); void send(queued.text, queued.target, true); };
  useEffect(() => {
    if (!queued || active || !ready) return;
    // A moment for the server to close the turn it has just answered.
    const timer = window.setTimeout(() => sendQueued.current(), 400);
    return () => window.clearTimeout(timer);
  }, [queued, active, ready]);
  const write = (text: string) => {
    setIdeas(false); setClarify(null); setDraft(text);
    const gap = text.indexOf('…');
    window.setTimeout(() => { const el = box.current; if (!el) return; el.focus(); el.setSelectionRange(gap < 0 ? text.length : gap, gap < 0 ? text.length : gap + 1); });
  };
  const rename = async () => {
    if (!editing) return;
    const { id, title } = editing;
    setEditing(null);
    try { await api(base + '/' + id, { method: 'PUT', body: { title } }); await list(); } catch (e) { toast((e as Error).message, true); }
  };
  const remove = async (id: string) => {
    setOptions(''); setRemoving('');
    try { await api(base + '/' + id, { method: 'DELETE' }); sessionStorage.removeItem(unsent(id)); if (room === id) start(); await list(); toast(t('Chat deleted', 'گفتگو حذف شد')); }
    catch (e) { toast((e as Error).message, true); }
  };
  submitVoice.current = text => { void send(text,scope,true); };
  const stop = async () => {
    if (!room || stopping) return;
    setStopping(true);
    try { await api(base + '/' + room + '/stop', { method: 'POST' }); if (current.current === room) await reload(); }
    catch (e) { toast((e as Error).message, true); }
    finally { if (current.current === room) setStopping(false); }
  };
  const copy = async (text: string) => {
    try { await navigator.clipboard.writeText(text); toast(t('Reply copied', 'پاسخ کپی شد')); }
    catch { toast(t('Could not copy the reply', 'کپی نشد'), true); }
  };
  const starters = [
    { Icon: ChartNoAxesColumn, label: t('Review my work', 'وضعیت کارها'), detail: t('Active tasks and approvals', 'کارهای فعال و تأییدها'), prompt: t('Status', 'وضعیت'), direct: true },
    { Icon: CalendarClock, label: t('Campaign status', 'وضعیت کمپین‌ها'), detail: t('Latest checks and next steps', 'آخرین بررسی و اقدام بعدی'), prompt: t('Show my campaigns', 'وضعیت کمپین‌ها'), direct: true },
    { Icon: FileText, label: t('Update the report', 'به‌روزرسانی ریپورت'), detail: t('Fresh figures from the accounts', 'آمار تازه از حساب‌ها'), prompt: t('Update the report', 'ریپورت را به‌روزرسانی کن'), direct: true },
    { Icon: Search, label: t('Find SEO opportunities', 'فرصت‌های سئو'), detail: t('Choose a page to improve', 'انتخاب صفحه برای بهبود'), prompt: t('Find my best SEO opportunity', 'بهترین فرصت سئو را پیدا کن') },
  ];
  const monitors = businesses?.reduce((n, b) => n + b.monitoring.length, 0);
  const micLabel = voice.phase === 'idle' ? t('Dictate a message', 'گفتن پیام') : t('Finish dictation', 'پایان گفتار');
  const filtered = (chats ?? []).filter(c => (!business || c.scope.includes(ws.id)) && (c.title + ' ' + groupName(c.scope)).toLowerCase().includes(search.trim().toLowerCase()));
  const day = (ts: string) => {
    const date = new Date(ts), today = new Date();
    if (date.toDateString() === today.toDateString()) return t('Today', 'امروز');
    today.setDate(today.getDate() - 1);
    if (date.toDateString() === today.toDateString()) return t('Yesterday', 'دیروز');
    return date.toLocaleDateString(fa ? 'fa-IR' : 'en-GB', { day: 'numeric', month: 'long', year: 'numeric' });
  };
  const historyTitle = t('Chat history', 'تاریخچهٔ گفتگوها');
  const history = <div className="dh-history" dir={dir}>
    <button className="dh-new" onClick={start}><SquarePen />{t('New chat', 'گفتگوی جدید')}</button>
    <div className="dh-search"><Search /><input type="search" dir="auto" aria-label={t('Search chats', 'جست‌وجوی گفتگوها')}
      placeholder={t('Search chats', 'جست‌وجوی گفتگوها')} value={search} onChange={e => setSearch(e.target.value)} /></div>
    <div className="dh-items">
      {listError ? <button className="linkish" onClick={list}>{t('Reload history', 'بارگیری دوبارهٔ تاریخچه')}</button>
        : chats && !filtered.length && <div className="dh-none"><MessageSquare /><b>{search ? t('No results', 'گفتگویی پیدا نشد') : t('No chats yet', 'هنوز گفتگویی نداری')}</b>
          {!search && <span>{t('Your first message starts a chat here.', 'با ارسال اولین پیام، گفتگو اینجا ذخیره می‌شود.')}</span>}</div>}
      {filtered.map((chat, i) => <div key={chat.id}>
        {(!i || day(chat.updated_at) !== day(filtered[i-1].updated_at)) && <h3>{day(chat.updated_at)}</h3>}
        {editing?.id === chat.id ? <form className="dh-rename" onSubmit={e => { e.preventDefault(); void rename(); }}>
          <input autoFocus dir="auto" maxLength={100} aria-label={t('Chat name', 'نام گفتگو')} value={editing.title} onFocus={e => e.target.select()}
            onChange={e => setEditing({ ...editing, title: e.target.value })} onBlur={() => void rename()} onKeyDown={e => { if (e.key === 'Escape') { e.stopPropagation(); setEditing(null); } }} /></form>
        : <div className="dh-item" onBlur={e => { if (options === chat.id && !e.currentTarget.contains(e.relatedTarget)) { setOptions(''); setRemoving(''); } }}
          onKeyDown={e => { if (e.key === 'Escape' && options === chat.id) { e.stopPropagation(); setOptions(''); setRemoving(''); } }}>
        <a href={'#' + (chat.workspace_id === '*' ? path(chat.id) : businessChat(chat.workspace_id, chat.id))}
          aria-current={room === chat.id ? 'page' : undefined} onClick={() => setDrawer(false)} title={chat.title}>
          <div className="dh-subject">{chat.unread ? <i aria-label={t('New result', 'نتیجهٔ جدید')} /> : <MessageSquare />}
            <bdi>{chat.title || t('Conversation', 'گفتگو')}</bdi></div>
          <div className="dh-sub"><bdi>{groupName(chat.scope)}</bdi><time>{stamp(chat.updated_at, fa)}</time></div>
        </a>
        <button type="button" className="icon-btn dh-more" aria-expanded={options === chat.id} aria-label={t('Chat options', 'گزینه‌های گفتگو')} title={t('Chat options', 'گزینه‌های گفتگو')}
          onClick={() => { setRemoving(''); setOptions(options === chat.id ? '' : chat.id); }}><MoreHorizontal /></button>
        {options === chat.id && <div className="dh-options">
          {removing === chat.id ? <><p>{t('Delete this chat? Reports and proposals made in it stay.', 'این گفتگو حذف شود؟ گزارش‌ها و پیشنهادهای ساخته‌شده در آن می‌مانند.')}</p>
            <button type="button" autoFocus className="danger" onClick={() => void remove(chat.id)}><Trash2 />{t('Delete chat', 'حذف گفتگو')}</button>
            <button type="button" onClick={() => { setOptions(''); setRemoving(''); }}><X />{t('Keep it', 'بماند')}</button></>
          : <><button type="button" onClick={() => { setOptions(''); setEditing({ id: chat.id, title: chat.title }); }}><Pencil />{t('Rename', 'تغییر نام')}</button>
            <button type="button" className="danger" onClick={() => setRemoving(chat.id)}><Trash2 />{t('Delete', 'حذف')}</button></>}
        </div>}
        </div>}
      </div>)}
    </div>
  </div>;
  const message = (row: FeedRow) => {
    const rtl = row.meta.lang ? row.meta.lang === 'fa' : persian(row.text || row.meta.stopped || '');
    const where = <span className="dh-where">{row.workspace_id === '*' ? <bdi>{row.meta.scope ? groupName(JSON.parse(row.meta.scope)) : nameOf('*')}</bdi>
      : <a href={'#' + businessChat(row.workspace_id, row.thread_id)} title={t('Open this business chat', 'باز کردن گفت‌وگوی این کسب‌وکار')}>
        <bdi>{row.name || nameOf(row.workspace_id)}</bdi><ArrowUpRight aria-hidden /></a>}</span>;
    if (row.role === 'user') return <div key={row.id} className="dh-turn me"><div className="dk-me" dir="auto" title={stamp(row.ts, fa)}>{'image_attached' in row.meta && <small style={{display:'block'}}><Paperclip size={14}/> {t('Image attached','تصویر پیوست شد')}</small>}{row.text}</div>
      <div className="dh-actions mine"><button className="icon-btn" title={t('Copy', 'کپی')} aria-label={t('Copy message', 'کپی پیام')} onClick={() => copy(row.text)}><Copy /></button>
        <button className="icon-btn" title={t('Edit and send again', 'ویرایش و ارسال دوباره')} aria-label={t('Edit and send again', 'ویرایش و ارسال دوباره')} onClick={() => write(row.text)}><Pencil /></button></div></div>;
    if (row.role === 'error') {
      const asked = row === lastRow ? rows.findLast(m => m.role === 'user')?.text : '';
      return <div key={row.id} className="dh-turn">{where}<div className="dk-err" role="alert" dir="auto">{tx(row.text)}</div>
        {asked && <button type="button" className="btn dh-retry" disabled={active} onClick={() => void send(asked, row.workspace_id === '*' ? scope : [row.workspace_id], true)}><RotateCcw />{t('Try again', 'تلاش دوباره')}</button>}</div>;
    }
    return <div key={row.id} className="dh-turn them" dir={rtl ? 'rtl' : 'ltr'}>
      <div className="dh-meta"><DirectorMark />{where}<time>{stamp(row.ts, fa)}</time>{row.meta.kind === 'finished' && <span className="dh-pill" data-result={row.meta.build_action ?? row.meta.status}>{resultLabel(row.meta, fa || rtl)}</span>}
      </div>
      <div className="dk-them" dir={rtl ? 'rtl' : 'ltr'}>
        {row.meta.stopped && <span className="small muted" role="status">{tx(row.meta.stopped)}</span>}{row.text && <Markdown text={row.text} />}
        {row.meta.delegated?.length ? <ul className="dh-handoffs" dir={rtl ? 'rtl' : 'ltr'}>{row.meta.delegated.map(d => <li key={d.business_id}>
          {d.thread_id ? <a href={'#' + businessChat(d.business_id, d.thread_id)}><bdi>{d.name}</bdi><ArrowUpRight aria-hidden /></a> : <bdi>{d.name}</bdi>}
          <span className="small muted">{d.error ? d.error : t('Sent to this Director', 'به مدیر این کسب‌وکار سپرده شد')}</span></li>)}</ul> : null}
        {row.meta.access?.length ? <div className="dh-connect">
          {row.meta.access.map(id => <button key={id} className="btn" onClick={() => setAccess(id)}><Plug />
            {rtl ? 'اتصال‌های' : 'Connections ·'} <bdi>{nameOf(id)}</bdi></button>)}</div> : null}
        {row.meta.panel_control && row.workspace_id !== '*' && <PanelChangeCard control={row.meta.panel_control} id={row.id}
          path={`/ws/${row.workspace_id}/desk/threads/${row.thread_id}`} fa={fa || rtl} reload={reload} />}
        {row.meta.report_id && <button className="linkish" onClick={() => setReport(row.meta.report_id!)}>{t('Read the report', 'خواندن گزارش')}</button>}
        {row.meta.stage_parent && <div><button type="button" className="btn" disabled={sending || active} onClick={async () => {
          setSending(true);
          try {
            await api(`/ws/${row.workspace_id}/desk/threads/${row.thread_id}/prepare-parent`, {body:{run_id:row.meta.pipeline_run_id}});
            await reload();
          } catch(e) {toast((e as Error).message,true);}
          finally {setSending(false);}
        }}>{fa || rtl ? 'آماده‌سازی پیشنهاد فقط کمپین، بدون ادست و آگهی' : 'Prepare a campaign-only proposal without ad sets or ads'}</button></div>}
        {row.meta.decision_groups && <ChatDecisions groups={row.meta.decision_groups} latest={latest} messageId={row.id}
          openReview={openReview} showBusiness={row.workspace_id === '*' && (!row.meta.scope || JSON.parse(row.meta.scope).length !== 1)} fa={fa || rtl} />}
        {row.workspace_id !== '*' && <DeskMessageSetup message={row} workspaceId={row.workspace_id} threadId={row.thread_id}
          showMeta={lastMeta.get(row.thread_id) === row.id} active={row.meta.setup === 'approvals' ? row === openReview : activeSetup.get(row.thread_id) === row.id} fa={fa || rtl} />}
      </div>
      <div className="dh-actions">
        {row.text && <button className="icon-btn" title={t('Copy', 'کپی')} aria-label={t('Copy reply', 'کپی پاسخ')} onClick={() => copy(row.text)}><Copy /></button>}
        {row.text && voice.canSpeak && <button className="icon-btn" title={t('Read aloud', 'خواندن پاسخ')} aria-label={t('Read reply aloud', 'خواندن پاسخ')} onClick={() => voice.speak(row.text)}><Volume2 /></button>}
      {row.meta.model && <small className="muted" title={row.meta.tokens && t(`Tokens: ${row.meta.tokens.input.toLocaleString()} in, ${row.meta.tokens.output.toLocaleString()} out`,
        `توکن: ${row.meta.tokens.input.toLocaleString('fa-IR')} ورودی، ${row.meta.tokens.output.toLocaleString('fa-IR')} خروجی`)}><bdi>{row.meta.model}</bdi></small>}
      {row.meta.local && !row.meta.choices?.length && <small className="muted" title={t('The panel wrote this from your live accounts and records. No AI model was needed, so it is instant and uses no quota.', 'این پاسخ را خود پنل از روی حساب‌ها و اطلاعات ثبت‌شده نوشته است. به هوش مصنوعی نیاز نبود، پس فوری است و سهمیه مصرف نمی‌کند.')}>{t('Instant answer from the panel', 'پاسخ فوری خود پنل')}</small>}
      </div>
      {row.meta.choices?.length && row.workspace_id !== '*' && !rows.some(next => next.thread_id === row.thread_id && next.id > row.id && next.role === 'user')
        ? <div className="dk-choices">{row.meta.choices.map((choice, index) => <button key={index} disabled={active} onClick={() => {
          if (!row.meta.copy_choices) updateScope([row.workspace_id]);
          void send(choice, [row.workspace_id], true);
        }} dir="auto" title={choice}>{row.meta.copy_choices
          ? /بدون آگهی دارای|without the ad with/.test(choice)
            ? fa || rtl ? 'پیشنهاد بدون آگهی متناقض' : 'Omit the conflicting ad'
            : fa || rtl ? 'پیشنهاد فقط کمپین و ادست' : 'Campaign and ad set only'
          : choice}</button>)}</div> : null}
    </div>;
  };

  return <div className={'dk dh-home' + (collapsed ? ' is-collapsed' : '')}>
    <div className="dk-main">
      <header className="dh-head">
        <div className="dh-title" dir={dir}>
          <div className="dh-avatar"><DirectorMark /></div>
          <div><h1>{t('Agency Director', 'مدیر آژانس')}</h1>
            <span>{active ? t('Working…', 'در حال کار…') : business ? <bdi>{ws.name}</bdi> : t(boot.workspaces.length === 1 ? 'One business' : boot.workspaces.length + ' businesses', boot.workspaces.length.toLocaleString('fa-IR') + ' کسب‌وکار')}</span></div>
        </div>
        <div className="dh-glance">
          <DirectorAccess key={JSON.stringify([ws.id,room,scope])} fa={fa} scope={scope}/>
          <button type="button" className="dh-overview" onClick={() => setOverview(true)} aria-label={t('Monitoring and reports', 'پایش و گزارش‌ها')}><CalendarClock />
            <span>{monitors ? t(monitors + (monitors === 1 ? ' check on' : ' checks on'), monitors + ' پایش فعال') : t('Monitoring', 'پایش')}</span></button>
          <button className="icon-btn dh-mobile" aria-label={t('New chat', 'گفتگوی جدید')} onClick={start}><SquarePen /></button>
          <button className="icon-btn dh-mobile dh-history-toggle" onClick={() => setDrawer(true)} aria-label={historyTitle}><History /></button>
          {collapsed && <button className="icon-btn dh-desktop" aria-label={historyTitle} onClick={() => setCollapsed(false)}><PanelRight /></button>}
        </div>
      </header>
      <div className="dk-scroll" ref={scroll} onScroll={e => {
        const el = e.currentTarget;
        pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 72;
        setAway(!pinned.current);
      }}>
        <div className="dk-col dh-talk" aria-live="polite">
          {error && <div role="alert">{error} <button className="btn" onClick={reload}>{t('Retry', 'تلاش دوباره')}</button></div>}
          {!ready && !error && !pending && <p className="muted">{t('Loading chat…', 'در حال دریافت گفتگو…')}</p>}
          {(hasOlder ?? feed?.more) && !!rows.length && <button className="btn dh-previous" disabled={paging} onClick={previous}>{t('Load earlier messages', 'پیام‌های قبلی')}</button>}
          {ready && !rows.length && !pending && !busy.length ? <div className="dh-empty" dir={dir}>
            <div className="dh-orbit"><DirectorMark /></div>
            <h2>{t('What should we work on?', 'امروز از کجا شروع کنیم؟')}</h2>
            <p>{t('Ask about your campaigns, review results or assign a task.', 'از کمپین‌ها بپرس، نتایج را بررسی کن یا کاری به تیم بسپار.')}</p>
            {!!businesses?.length && <Businesses fa={fa} list={business ? businesses.filter(b => b.id === ws.id) : businesses} />}
            {nextStrip}
            <div className="dh-starters">{starters.map(({ Icon, label, detail, prompt, direct }) =>
              <button type="button" key={label} disabled={sending || voice.phase !== 'idle' || !!draft} onClick={() => {
                if (direct) void send(prompt);
                else { setDraft(prompt); box.current?.focus(); }
              }}><span className="dh-tile"><Icon /></span><span><b>{label}</b><small>{detail}</small></span><ArrowUpRight /></button>)}</div>
          </div> : rows.map(message)}
          {quiet && nextStrip}
          {showPending && <div className="dh-turn me"><div className="dk-me" dir="auto">{pending.text}</div></div>}
          {(busy.length ? busy : sending ? [{ id: 'pending', name: scopeName, partial: '' }] : []).map(row => <div key={row.id} className="dh-turn them">
            {row.partial ? <div className="dk-them" dir="auto"><Markdown text={row.partial} /></div>
              : <div className="dk-doing" role="status"><i /><span>{row.name && busy.length > 1 && <><bdi>{row.name}</bdi>: </>}{'step' in row && row.step ? doing(row.step) : t('Thinking', 'در حال بررسی')}</span></div>}
          </div>)}
          {clarify && <div className="dk-scope-question" role="status" dir={fa ? 'rtl' : 'ltr'}>
            <p>{issue === 'no_control' ? t('No change is waiting for confirmation.', 'تغییری در انتظار تأیید نیست.')
              : issue === 'outside_scope' ? t('Your message names a business outside the selection. Change the selection or edit the message before sending.', 'در پیام نام کسب‌وکاری خارج از انتخاب شما آمده است. پیش از ارسال، انتخاب یا متن پیام را تغییر دهید.')
              : issue === 'choose_one' ? t('Which business should I set up?', 'این اتصال یا تنظیم برای کدام کسب‌وکار است؟')
              : t('Which business did you mean?', 'منظورت کدام کسب‌وکار است؟')}</p>
            <div className="row wrap">{clarify.map(b => <button key={b.id} className="btn" onClick={() => {
              updateScope([b.id]);
              const request = draft.replace(/^@[^:\r\n]{1,120}:\s*/, '');
              if (request.trim()) void send(request, [b.id],true); else setDraft('');
            }}><bdi>{b.name}</bdi></button>)}</div>
          </div>}
        </div>
      </div>

      <div className="dk-foot"><div className="dk-col">
        {away && <button className="dh-bottom" aria-label={t('Latest message', 'آخرین پیام')} onClick={bottom}><ArrowDown /></button>}
        {!!work.length && <WorkStrip work={work} fa={workFa} error={!!error} reload={reload} />}
        <form className="dk-composer" onSubmit={e => { e.preventDefault(); void send(draft,scope,true); }}
          onDragOver={e=>{if(e.dataTransfer.types.includes('Files'))e.preventDefault();}}
          onDrop={e=>{if(e.dataTransfer.files.length){e.preventDefault();attach(e.dataTransfer.files);}}}
          onPaste={e=>{if(e.clipboardData.files.length){e.preventDefault();attach(e.clipboardData.files);}}}
          onKeyDown={e => { if (e.key === 'Escape') { setMenu(false); setIdeas(false); voice.cancel(); } }}
          onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget)) setIdeas(false); }}>
          {ideas && <ChatIdeas query={draft.startsWith('/') ? draft.slice(1) : ''} keys={ideaKeys} onPick={write} onClose={() => setIdeas(false)} />}
          {queued && <div className="dh-queued" role="status"><span>{t('Sends when this reply ends:', 'بعد از این پاسخ فرستاده می‌شود:')} <bdi>{queued.text}</bdi></span>
            <button type="button" className="icon-btn" aria-label={t('Take it back', 'برگرداندن به کادر پیام')} title={t('Take it back', 'برگرداندن به کادر پیام')} onClick={() => { write([queued.text, draft].filter(Boolean).join('\n')); setQueued(null); }}><X /></button></div>}
          {photo&&<div className="row"><img alt={t('Attached image','تصویر پیوست')} src={photo} style={{width:96,height:64,objectFit:'contain',borderRadius:8}}/>
            <button type="button" className="icon-btn" disabled={sending} aria-label={t('Remove image','حذف عکس')} onClick={()=>setPhoto('')}><X/></button></div>}
          <textarea ref={box} rows={1} maxLength={20000} dir="auto" value={draft} aria-label={t('Your message', 'پیام شما')}
            placeholder={t('Ask for anything, or type / for ideas', 'هر کاری داری بنویس، یا / بزن تا پیشنهادها را ببینی')}
            aria-expanded={ideas} aria-controls={ideas ? 'chat-ideas' : undefined} onFocus={() => { setMenu(false); if (draft === '/') setIdeas(true); }}
            onChange={e => { const text = e.target.value; setDraft(text); setClarify(null); if (text === '/') setIdeas(true); else if (ideas && !text.startsWith('/')) setIdeas(false); }}
            onKeyDown={e => { if (ideas && ideaKeys.current?.(e)) return; if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void send(draft,scope,true); } }} />
          <div className="dh-tools">
            <div className="dh-picker" ref={picker} dir={dir}>
              <button className="dh-scope-toggle" type="button" title={scopeName} aria-expanded={menu} disabled={!ready || active} onClick={() => setMenu(!menu)}>
                <Building2 /><bdi>{boot.workspaces.length === 1 ? boot.workspaces[0].name : scopeName}</bdi><ChevronDown /></button>
              {menu && <div className="dh-scope" role="group" aria-label={t('Message goes to', 'پیام برای')}>
                <strong>{t('Select businesses', 'انتخاب کسب‌وکارها')}</strong>
                {boot.workspaces.length > 1 && <button type="button" aria-pressed={!scope.length} onClick={() => updateScope([])}><bdi>{nameOf('*')}</bdi>{!scope.length && <Check />}</button>}
                {boot.workspaces.map(w => {
                  const on = scope.includes(w.id) || boot.workspaces.length === 1;
                  return <button key={w.id} type="button" aria-pressed={on}
                    onClick={() => updateScope(on ? scope.filter(id => id !== w.id) : [...scope, w.id])}>
                    <bdi>{w.name}</bdi>{on && <Check />}</button>;
                })}
                <button type="button" className="dh-done" onClick={() => { setMenu(false); box.current?.focus(); }}>{t('Done', 'تأیید')}</button>
              </div>}
            </div>
            <input ref={file} type="file" hidden accept="image/png,image/jpeg,image/webp" onChange={e=>{if(e.target.files)attach(e.target.files);e.target.value='';}}/>
            <button type="button" className="dk-voice" disabled={sending||loadingPhoto} title={t('Attach image or paste','پیوست یا چسباندن عکس')} aria-label={t('Attach image','پیوست عکس')} onClick={()=>file.current?.click()}><Paperclip/></button>
            <button type="button" className="dk-voice dh-idea" aria-expanded={ideas} title={t('What can I ask?', 'چه کارهایی می‌شود خواست؟')} aria-label={t('What can I ask?', 'چه کارهایی می‌شود خواست؟')}
              onClick={() => { setMenu(false); setIdeas(!ideas); box.current?.focus(); }}><Lightbulb/></button>
            <button className={'dk-voice' + (voice.phase === 'listening' ? ' recording' : '')} type="button" title={micLabel} aria-label={micLabel}
              aria-pressed={voice.phase !== 'idle'} disabled={active || voice.phase === 'finishing'} onClick={voice.toggle}>
              {voice.phase === 'idle' ? <Mic /> : <Square fill="currentColor" />}</button>
            {active && <button type="button" className="dh-stop" title={t('Stop reply', 'توقف پاسخ')} aria-label={t('Stop reply', 'توقف پاسخ')}
              disabled={!room || stopping} onClick={stop}><Square fill="currentColor" /></button>}
            {(!active || !!draft.trim()) && <button className="dk-send" type="submit" disabled={!ready || loadingPhoto || voice.phase !== 'idle' || (active && !!photo) || (!draft.trim()&&!photo)}
              aria-label={active ? t('Send after this reply', 'ارسال بعد از این پاسخ') : t('Send', 'ارسال')} title={active ? t('Send after this reply', 'ارسال بعد از این پاسخ') : undefined}><ArrowUp /></button>}
          </div>
        </form>
        <div className="dk-voice-state" role="status" dir="auto">{voice.message}</div>
      </div></div>
    </div>
    {!collapsed && <aside className="dh-rail dh-desktop" aria-label={historyTitle}>
      <div className="dh-rail-head" dir={dir}><History /><h2>{historyTitle}</h2><button className="icon-btn" aria-label={t('Hide history', 'بستن تاریخچه')} onClick={() => setCollapsed(true)}><PanelRight /></button></div>
      {history}
    </aside>}
    {drawer && <Drawer title={historyTitle} dir={dir} onClose={() => setDrawer(false)}>{history}</Drawer>}
    {access && <Drawer wide dir={dir} title={nameOf(access)} onClose={() => setAccess(null)}>
      <BusinessScope workspaceId={access}><ConnectionActionPanel target="directory" fa={fa} /></BusinessScope>
    </Drawer>}
    {overview && <Drawer wide dir={fa ? 'rtl' : 'ltr'} title={t('Monitoring and reports', 'پایش و گزارش‌ها')}
      sub={t('Schedules run while the panel server is on.', 'زمان‌بندی‌ها هنگام روشن بودن سرور پنل اجرا می‌شوند.')}
      onClose={() => setOverview(false)}><BusinessDesk fa={fa} onReport={setReport} /></Drawer>}
    {report && <ReportDrawer id={report} onClose={() => setReport(null)} />}
  </div>;
}
