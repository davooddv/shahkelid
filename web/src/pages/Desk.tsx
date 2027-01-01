import { isPersian, tx } from '../i18n';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowUp, Binoculars, Building2, Check, PanelsTopLeft, FileText, Inbox, Megaphone, Mic, MousePointerClick, PenLine, Plug, Plus, Search, Square, Trash2, TrendingUp, Volume2, X } from 'lucide-react';
import { api, fmt, useApp, useData, useLive } from '../api';
import { Bot, Card, ConfirmButton, Markdown } from '../ui';
import { ReportDrawer } from '../shared';
import { DigestLine } from '../Digest';
import { ComposioSetup } from '../ConnectionActions';
import { DeskMessageSetup, isMetaTurn } from '../DeskMessageSetup';
import { useDeskVoice } from '../desk-voice';
import { businessChat, deskTarget } from '../desk-target';
import { BusinessDesk, BusinessDecisionList, ChatDecisions, latestDecisions } from './BusinessDesk';
import { PanelChangeCard, PortfolioFeed, type DirectorFeed } from './PortfolioFeed';
import DirectorHome from './DirectorHome';
import { doing } from '../desk-steps';
import '../desk.css';

// What the owner can ask for in one press. The key is also the address: #/desk/new/<key>.
// `dept` and `Icon` only colour the card: each starter wears the colour of the team that will do the work.
const STARTERS: { key: string; label: string; sub: string; text: string; shown?: boolean; dept?: string; Icon?: any }[] = [
  { key: 'connections', get label() { return tx('Connect an account'); }, get sub() { return tx('Find what this business needs'); }, get text() { return tx('Which accounts should I connect?'); }, shown: true, dept: 'exec', Icon: Plug },
  { key: 'tracking', get label() { return tx('Set up event tracking'); }, get sub() { return tx('Test what fires in Chrome'); }, get text() { return tx('Help me set up or check browser event tracking for this workspace.'); }, shown: true, dept: 'exec', Icon: PanelsTopLeft },
  { key: 'meta', get label() { return tx('New Meta campaign'); }, get sub() { return tx('Facebook and Instagram'); }, get text() { return tx('I want a new Meta (Facebook and Instagram) campaign.'); }, shown: true, dept: 'meta', Icon: Megaphone },
  { key: 'google', get label() { return tx('New Google Ads campaign'); }, get sub() { return tx('Search, Performance Max, Display'); }, get text() { return tx('I want a new Google Ads campaign.'); }, shown: true, dept: 'google', Icon: MousePointerClick },
  { key: 'optimise', get label() { return tx('Optimise my campaigns'); }, get sub() { return tx('What to change in the ads that are live'); }, get text() { return tx('Review my live campaigns and tell me what to improve.'); }, shown: true, dept: 'exec', Icon: TrendingUp },
  { key: 'seo', get label() { return tx('Find my best SEO opportunity'); }, get sub() { return tx('One page to improve and how to measure it'); }, get text() { return tx('Find my best SEO opportunity.'); }, shown: true, dept: 'seo', Icon: Search },
  { key: 'article', get label() { return tx('Write an article'); }, get sub() { return tx('Researched, written and fact-checked'); }, get text() { return tx('Write a new article for my website.'); }, shown: true, dept: 'seo', Icon: PenLine },
  { key: 'competitors', get label() { return tx('See what competitors run'); }, get sub() { return tx('Their live ads, and what works in them'); }, get text() { return tx('Show me what ads my competitors are running.'); }, shown: true, dept: 'meta', Icon: Binoculars },
  { key: 'copy-meta', get label() { return tx('Copy a Meta campaign'); }, sub: '', get text() { return tx('I want a copy of one of my existing Meta campaigns, with a few changes.'); } },
  { key: 'copy-google', get label() { return tx('Copy a Google Ads campaign'); }, sub: '', get text() { return tx('I want a copy of one of my existing Google Ads campaigns, with a few changes.'); } },
  { key: 'schedule', get label() { return tx('Schedule work'); }, sub: '', get text() { return tx('Set up a schedule for recurring work.'); } },
  { key: 'review-meta', get label() { return tx('Review Meta Ads'); }, sub: '', get text() { return tx('Review my Meta Ads performance and tell me what to improve.'); } },
  { key: 'review-google', get label() { return tx('Review Google Ads'); }, sub: '', get text() { return tx('Review my Google Ads performance and tell me what to improve.'); } },
];

const ENDED: Record<string, string> = {
  get succeeded() { return tx('The team has finished.'); }, get partial() { return tx('Some steps did not complete.'); },
  get failed() { return tx('The team could not finish this.'); }, get cancelled() { return tx('This work was stopped.'); },
};

/** The handoff chain of one piece of work: who has it now, and what came out. */
function ChatDecision({ id }: { id: string }) {
  const { ws } = useApp();
  return <BusinessDecisionList workspaceId={ws.id} itemId={id} fa={isPersian()} />;
}

function Slip({ summary, work, onReport, fa }: { summary: string; work: any | null; onReport: (id: string) => void; fa: boolean }) {
  const [decision, setDecision] = useState('');
  if (!work) return <div className="dk-slip"><p className="dk-slip-say" dir="auto">{summary}</p></div>;
  const n = work.actions_pending as number;
  const stats = work.stats;
  const num = (value: number) => value.toLocaleString(fa ? 'fa-IR' : 'en-AU');
  return <section className={`dk-slip ${work.finished ? 'ended' : 'live'}`} aria-label={tx`${work.name}: progress`}>
    <p className="dk-slip-say" dir="auto">{summary}</p>
    <div className="dk-slip-head"><span className="dk-slip-name">{work.name}</span>
      <span className="dk-slip-time" aria-live="off">{fa ? 'زمان سپری‌شده' : 'Elapsed'} · {fmt.dur(work.started_at, work.finished_at)}</span></div>
    {!work.finished ? <p className="dk-slip-foot" dir={fa ? 'rtl' : 'ltr'}>{work.current_step ?
      <><bdi>{work.current_step}</bdi> · {work.current_status === 'queued' ? (fa ? 'در صف اجرا' : 'Queued') : (fa ? 'در حال اجرا' : 'Working')}
        {work.current_model && <> · <bdi>{work.current_model}</bdi></>}</> : fa ? 'در صف اجرا' : 'Waiting for an agent.'}</p>
      : <div className={`dk-result ${n ? 'needs-you' : ''}`}>
        {work.status === 'partial' && <strong>{fa ? 'خروجی جزئی' : 'Partial result'}</strong>}
        <div className="dk-result-say" dir="auto">{work.result_summary ?? ENDED[work.status] ?? tx('The work has ended.')}</div>
        {work.note && <p className="small muted" dir="auto">{work.note}</p>}
        {n > 0 && <p className="small" dir={fa ? 'rtl' : 'ltr'}>{fa ? `${n} تصمیم منتظر بررسی شماست.` : `${n} ${n === 1 ? 'decision waits' : 'decisions wait'} for you.`}</p>}
        <div className="dk-result-go">
          {work.report_id && <button className="btn" onClick={() => onReport(work.report_id)}><FileText />{fa ? 'خواندن گزارش' : 'Read the report'}</button>}
        </div>
      </div>}
    {stats && <dl className="dk-metrics" dir={fa ? 'rtl' : 'ltr'}>
      <div><dt>{fa ? 'مراحل کامل' : 'Steps complete'}</dt><dd>{num(stats.complete)} / {num(stats.total)}</dd></div>
      <div><dt>{fa ? 'گزارش‌ها' : 'Reports'}</dt><dd>{num(stats.reports)}</dd></div>
      {stats.tool_calls > 0 && <div><dt>{fa ? 'فراخوانی ابزار' : 'Tool calls'}</dt><dd>{num(stats.tool_calls)}</dd></div>}
      {stats.failed > 0 && <div><dt>{fa ? 'مراحل ناموفق' : 'Unsuccessful steps'}</dt><dd>{num(stats.failed)}</dd></div>}
      {n > 0 && <div><dt>{fa ? 'در انتظار تأیید' : 'Awaiting approval'}</dt><dd>{num(n)}</dd></div>}
      {stats.input_tokens != null && <div><dt>{fa ? 'توکن ورودی ثبت‌شده' : 'Reported input tokens'}</dt><dd>{num(stats.input_tokens)}</dd></div>}
      {stats.output_tokens != null && <div><dt>{fa ? 'توکن خروجی ثبت‌شده' : 'Reported output tokens'}</dt><dd>{num(stats.output_tokens)}</dd></div>}
      {stats.cost_usd != null && <div><dt>{fa ? 'هزینهٔ ثبت‌شده' : 'Reported cost'}</dt><dd>{fmt.money(stats.cost_usd, 'USD', 4)}</dd></div>}
    </dl>}
    {work.finished && work.actions?.filter((a: any) => ['proposed', 'approved', 'executing', 'failed'].includes(a.status) || a.id === decision).map((a: any) =>
      <div key={a.id} className="dk-decision"><button className="btn" aria-expanded={decision === a.id} onClick={() => setDecision(decision === a.id ? '' : a.id)}><Inbox />{a.title}</button>
        {decision === a.id && <ChatDecision id={a.id} />}</div>)}
    {work.steps.length > 1 && <details><summary>{fa ? 'پیشرفت تیم' : 'Team progress'}</summary><ol className="dk-chain">{work.steps.map((s: any) => <li key={s.agent_id} className={s.status}>
      <span className="dk-dot" aria-hidden="true">{s.status === 'succeeded' ? <Check /> : ['failed', 'cancelled'].includes(s.status) ? <X /> : '·'}</span><span className="dk-who">{s.name}<span className="sr-only"> · {s.status}</span></span></li>)}</ol></details>}
  </section>;
}

/** #/desk is the Director for every business; #/desk/business/... and #/desk/<thread> are one business's chats. */
export default function Desk() {
  const { route } = useApp();
  const fresh = route[1] === 'review' || (route[1] === 'business' && !route[3]) || (route[1] === 'new' && !route[2]);
  return !route[1] || route[1] === 'chat' || fresh ? <DirectorHome business={fresh} /> : <BusinessChat />;
}

function BusinessChat() {
  const { boot, ws, route, go, toast } = useApp();
  const portfolio = !route[1];
  const businessRoute = route[1] === 'business';
  const composioOpen = route[1] === 'composio';
  const starterRoute = route[1] === 'new' && !!route[2];
  const tid = businessRoute ? route[3] ?? null : route[1] && route[1] !== 'new' && !composioOpen ? route[1] : null;
  const { data: director } = useData<{ id: string } | null>(businessRoute && !tid ? `/ws/${ws.id}/desk/director` : null);
  const routeKey = route.join('/');
  const threadPath = `/ws/${ws.id}/desk/threads/${tid}`;
  const [threads, setThreads] = useState<any[]>([]);
  const [data, setData] = useState<any | null>(null);
  const [draft, setDraft] = useState(''); const [stream, setStream] = useState(''); const [working, setWorking] = useState('');
  const [recipient, setRecipient] = useState<string>(portfolio ? '' : ws.id);
  const [briefing, setBriefing] = useState('');
  const [clarification, setClarification] = useState<{ issue: string; choices: { id: string; name: string }[] } | null>(null);
  const submitVoice = useRef<(text: string) => void>(() => {});
  const { data: feed, reload: reloadFeed } = useData<DirectorFeed>(portfolio ? '/desk/director-feed' : null,
    ['desk', 'run', 'pipeline', 'workspace', 'action']);
  const [busy, setBusy] = useState(false); const [sent, setSent] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [report, setReport] = useState<string | null>(null);
  const configured = ws.settings.agency_model?.provider;
  const providers: Record<string, string> = { claude: 'Claude', chatgpt: 'ChatGPT', openai: 'OpenAI API',
    gemini: 'Gemini', openrouter: 'OpenRouter', custom: tx('Custom API'), mixed: 'Claude' };
  const providerName = providers[configured] ?? tx('Automatic');
  const scroll = useRef<HTMLDivElement>(null); const box = useRef<HTMLTextAreaElement>(null);
  const timer = useRef<number | undefined>(undefined); const started = useRef('');
  const loadVersion = useRef(0);
  const activeThreadPath = useRef(threadPath);
  const fa = isPersian();
  const businesses = boot.workspaces.map(business => ({ id: business.id, name: business.name,
    site: URL.parse(business.site_url ?? '')?.hostname, aliases: Array.isArray(business.settings?.desk_aliases) ? business.settings.desk_aliases : [] }));
  const target = deskTarget(draft, recipient, businesses);
  const targetLabel = fa ? 'محدودهٔ پیام' : 'Message scope';
  const targetError = (issue: string) => issue === 'no_control' ? (fa ? 'تغییری در انتظار تأیید نیست.' : 'No change is waiting for confirmation.')
    : issue === 'ambiguous'
    ? (fa ? 'مقصد مشخص نیست. کسب‌وکار موردنظر را انتخاب کن.' : 'The destination is ambiguous. Choose the business you mean.')
    : issue === 'unknown' ? (fa ? 'این نام را پیدا نکردم. کسب‌وکار را از فهرست انتخاب کن.' : 'I could not find that name. Choose a business from the list.')
      : (fa ? 'این درخواست برای کدام کسب‌وکار است؟' : 'Which business is this request for?');
  const voice = useDeskVoice(threadPath, fa, text => {
    const finished = /\s+(?:ارسال پیام|send this message)[.!؟]?$/i;
    if (finished.test(text)) {
      submitVoice.current([draft.trim(), text.replace(finished, '').trim()].filter(Boolean).join(' ').slice(0, 20000));
      return;
    }
    setDraft(current => [current.trim(), text].filter(Boolean).join(' ').slice(0, 20000)); setClarification(null);
    box.current?.focus();
  }, draft.trim() || data?.messages?.filter((m: any) => m.role === 'user').at(-1)?.text);

  const loadThreads = useCallback(() => portfolio ? Promise.resolve() :
    api<any[]>(`/ws/${ws.id}/desk/threads`).then(setThreads).catch(() => {}), [ws.id, portfolio]);
  const load = useCallback(() => {
    const version = ++loadVersion.current;
    if (!tid) { setData(null); setBusy(false); return Promise.resolve(); }
    return api(threadPath).then((d) => {
      if (version !== loadVersion.current) return;
      setData(d); setBusy(d.busy); setSent(null);
      if (!d.busy) { setStream(''); setWorking(''); }
    }).catch((e) => { if (version === loadVersion.current) { toast(e.message, true); go('/desk'); } });
  }, [tid, threadPath]);
  useEffect(() => { loadThreads(); }, [loadThreads]);
  useEffect(() => {
    if (businessRoute && !tid && director?.id) go(businessChat(ws.id, director.id));
  }, [businessRoute, tid, director?.id, ws.id, go]);
  useEffect(() => { setRecipient(portfolio ? '' : ws.id); setClarification(null); }, [ws.id, routeKey, portfolio]);
  useEffect(() => {
    activeThreadPath.current = threadPath;
    setData(null); setDraft(''); setBusy(false); setStream(''); setWorking(''); setSent(null); load();
    if (!portfolio) box.current?.focus();
    return () => { activeThreadPath.current = ''; loadVersion.current++; window.clearTimeout(timer.current); };
  }, [load]);

  const hasLiveWork = !!data?.work?.some((w: any) => !w.finished);
  useEffect(() => {
    if (!hasLiveWork) return;
    const timer = window.setInterval(() => { if (!document.hidden) load(); }, 12_000);
    return () => window.clearInterval(timer);
  }, [hasLiveWork, load]);
  useLive((e) => {
    if (e.type === '__online') { void loadThreads(); void load(); return; }
    if (e.wsId !== ws.id) return;
    if (e.type === 'desk') {
      if (['thread', 'done', 'started', 'finished', 'replying', 'stopped', 'closed'].includes(e.kind)) loadThreads();
      if (e.threadId !== tid) return;
      if (e.kind === 'delta') { setStream((s) => s + e.text); setWorking(''); setBusy(true); }
      else if (e.kind === 'working') { setWorking(doing(e.tool)); setBusy(true); }
      else if (e.kind === 'message') { setStream(''); load(); }
      else if (e.kind === 'stopped' || e.kind === 'finished' || e.kind === 'replying') load();
      else if (e.kind === 'done' || e.kind === 'error' || e.kind === 'closed') { setStream(''); setWorking(''); load(); }
      else if (e.kind === 'started' || e.kind === 'progress' || e.kind === 'brief') load();
    } else if (e.type === 'concept' || e.type === 'action' || (hasLiveWork && (e.type === 'run' || e.type === 'pipeline'))) {
      window.clearTimeout(timer.current); timer.current = window.setTimeout(load, 400);
    }
  });
  const lastUpdate = data?.id === tid ? (data?.messages ?? []).findLast((m: any) => m.meta?.kind === 'finished')?.id : null;
  useEffect(() => {
    if (!lastUpdate) return;
    const markRead = () => {
      if (document.visibilityState === 'visible')
        void api(`${threadPath}/read`, { body: { message_id: lastUpdate } }).then(() => loadThreads()).catch(() => {});
    };
    markRead();
    document.addEventListener('visibilitychange', markRead);
    return () => document.removeEventListener('visibilitychange', markRead);
  }, [threadPath, lastUpdate, loadThreads]);
  useEffect(() => { scroll.current?.scrollTo({ top: scroll.current.scrollHeight, behavior: 'smooth' }); }, [data?.messages?.length, stream, working, sent]);
  useEffect(() => { const el = box.current; if (!el) return; el.style.height = 'auto'; el.style.height = `${Math.min(el.scrollHeight, 180)}px`; }, [draft, tid]);

  const send = async (raw: string, selected = recipient, byVoice = false) => {
    if (!raw.trim() || busy || sending || stopping || (!byVoice && voice.phase !== 'idle')) return;
    if (portfolio) {
      voice.cancel();
      setSending(true); setClarification(null); setBriefing('');
      try {
        const answer = await api('/desk/dispatch', { body: { text: raw, ...(selected ? { business_id: selected } : {}) } });
        if (answer.kind === 'clarify') {
          setDraft(raw); setClarification({ issue: answer.issue, choices: answer.choices });
        } else {
          setDraft(''); setRecipient('');
          if (answer.kind === 'overview') setBriefing(answer.message);
          await reloadFeed();
        }
      } catch (error) { setDraft(raw); toast((error as Error).message, true); }
      finally { setSending(false); }
      return;
    }
    const destination = deskTarget(raw, starterRoute ? ws.id : selected, businesses);
    if (destination.issue) { toast(targetError(destination.issue), true); return; }
    if (!destination.business || !destination.text) return;
    const { text } = destination;
    const destinationId = destination.business.id;
    const currentThread = !!tid && destinationId === ws.id;
    const directorChat = (portfolio || (tid ? destinationId !== ws.id : businessRoute));
    const startingHash = location.hash;
    voice.cancel();
    loadVersion.current++;
    setSending(true);
    setDraft(''); setBusy(true); setSent(text);
    try {
      if (currentThread) await api(`${threadPath}/messages`, { body: { text } });
      else if (directorChat) {
        const t = await api(`/ws/${destinationId}/desk/director/messages`, { body: { text } });
        if (location.hash === startingHash) go(businessChat(destinationId, t.id));
      } else {
        const t = await api(`/ws/${destinationId}/desk/threads`, { body: { text } });
        if (location.hash === startingHash) go(businessChat(destinationId, t.id));
      }
    } catch (e: any) {
      toast(e.message, true);
      if (location.hash === startingHash) { setBusy(false); setSent(null); setDraft(raw); }
    }
    finally { setSending(false); }
    box.current?.focus();
  };
  submitVoice.current = raw => { void send(raw, recipient, true); };
  const stop = async () => {
    if (!tid || !busy || stopping) return;
    setStopping(true);
    try {
      await api(`${threadPath}/stop`, { method: 'POST' });
      if (activeThreadPath.current === threadPath) await load();
    }
    catch (e) { toast((e as Error).message, true); }
    finally { setStopping(false); }
  };
  // #/desk/new/<starter> (used by the buttons on the team pages) asks straight away, once.
  useEffect(() => {
    if (route[1] !== 'new' || !route[2]) return;
    const s = STARTERS.find((x) => x.key === route[2]);
    const stamp = `${route[2]}`;
    if (!s || started.current === stamp) { if (!s) go('/desk'); return; }
    const persian = isPersian();
    const text = persian && s.key === 'connections' ? 'چه حساب‌هایی رو وصل کنم؟' : s.text;
    started.current = stamp; send(text);
  }, [route[1], route[2]]);
  useEffect(() => { if (route[1] !== 'new') started.current = ''; }, [route[1]]);

  const msgs: any[] = data?.messages ?? [];
  const last = msgs.findLast(m => !['finished', 'progress', 'early'].includes(m.meta?.kind));
  const lastOwnerIndex = msgs.findLastIndex(m => m.role === 'user');
  const lastMeta = msgs.findLast(isMetaTurn);
  const activeSetup = msgs.slice(lastOwnerIndex + 1).findLast(m => m.meta?.setup || m.meta?.googleBrowser);
  const latest = latestDecisions(msgs);
  const choices: string[] = recipient === ws.id && !busy && !sent && last?.role === 'assistant' && Array.isArray(last.meta?.choices) ? last.meta.choices : [];
  const workOf = (id: string) => data?.work?.find((w: any) => w.id === id) ?? null;
  const fresh = !tid && !sent;
  const suggestions = fa ? [
    { label: 'تحقیق در وب', prompt: 'در وب تحقیق کن دربارهٔ ' },
    { label: 'بهبود تبلیغات', prompt: 'تبلیغات فعلی را بررسی کن و بگو چه چیزی را می‌شود بهتر کرد.' },
    { label: 'ساخت کریتیو', prompt: 'برای این پروژه کریتیو تبلیغاتی می‌خواهم.' },
    { label: 'رشد سئو', prompt: 'بهترین فرصت سئو برای این سایت را پیدا کن.' },
    { label: 'گزارش خودکار', prompt: 'تبلیغات متا را هر روز ساعت ۰۸:۰۰ بررسی کن.' },
    { label: 'رفع مشکل', prompt: 'برای حل این مشکل راهنمایی‌ام کن. ' },
  ] : [
    { label: 'Research the web', prompt: 'Research online and cite sources for ' },
    { label: 'Improve my ads', prompt: 'Review my current campaigns and tell me what to improve.' },
    { label: 'New Meta campaign', prompt: 'I want a new Meta (Facebook and Instagram) campaign.' },
    { label: 'Find an SEO opportunity', prompt: 'Find my best SEO opportunity.' },
    { label: 'Automate a report', prompt: 'Check Meta Ads every day at 08:00.' },
    { label: 'Troubleshoot', prompt: 'Help me diagnose this problem. ' },
  ];
  const campaignAction = data?.campaign?.flow?.action;
  const showCampaignDecision = campaignAction && ['proposed', 'approved', 'executing', 'failed'].includes(campaignAction.status)
    && !data.work.some((work: any) => work.actions?.some((action: any) => action.id === campaignAction.id));
  const latestReply = msgs.findLast(m => (m.role === 'assistant' || m.meta?.kind === 'finished') && m.text?.trim());
  const speakable = latestReply ? workOf(latestReply.meta?.pipeline_run_id)?.result_summary || latestReply.text : '';
  const micLabel = voice.phase === 'idle' ? (fa ? 'گفتن پیام' : 'Dictate a message') : (fa ? 'پایان گفتار' : 'Finish dictation');

  const composer = <div className="dk-compose-wrap">
    <div className="dk-recipient" dir={fa ? 'rtl' : 'ltr'}>
      {portfolio || boot.workspaces.length > 1 ? <label><Building2 aria-hidden /><span>{targetLabel}</span>
        <select value={recipient} disabled={busy || sending} onChange={e => { setRecipient(e.target.value); setClarification(null); }}>
          {portfolio && <option value="">{fa ? 'همهٔ کسب‌وکارها' : 'All businesses'}</option>}
          {boot.workspaces.map(business => <option key={business.id} value={business.id}>{business.name}</option>)}
        </select></label> : <span>{targetLabel} · <bdi>{ws.name}</bdi></span>}
      {target.business && (target.business.id !== recipient || tid && target.business.id !== ws.id) &&
        <span className="dk-target-preview">{fa ? 'مقصد' : 'To'} <bdi>{target.business.name}</bdi></span>}
      {!portfolio && target.issue && <span className="dk-err" role="status">{targetError(target.issue)}</span>}
    </div>
    <form className={`dk-composer ${fresh ? 'big' : ''}`} onSubmit={(e) => { e.preventDefault(); send(draft); }}
    onKeyDown={e => { if (e.key === 'Escape' && (voice.phase !== 'idle' || voice.speaking)) voice.cancel(); }}>
    <textarea ref={box} rows={fresh ? 2 : 1} maxLength={20000} dir="auto" value={draft} onChange={(e) => { setDraft(e.target.value); setClarification(null); }} aria-label={fa ? 'پیام شما' : 'Your message'}
      placeholder={portfolio && !recipient ? (fa ? 'نام بیزینس و کاری که می‌خواهی را بگو یا بنویس' : 'Say or type the business name and what you need')
        : fa ? (busy ? 'در حال پاسخ…' : 'کار یا سؤالت را بگو یا بنویس') : busy ? 'Replying…' : 'Say or type what you need'}
      onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); send(draft); } }} />
    <button className={`dk-voice ${voice.phase === 'listening' ? 'recording' : ''}`} type="button" title={micLabel} aria-label={micLabel} aria-pressed={voice.phase !== 'idle'}
      disabled={busy || sending || voice.phase === 'finishing'} onClick={voice.toggle}>{voice.phase === 'idle' ? <Mic /> : <Square fill="currentColor" />}</button>
    {(busy || stopping) && <button className="dh-stop" type="button" disabled={!tid || stopping} onClick={stop} aria-label={fa ? 'توقف پاسخ' : 'Stop reply'}><Square fill="currentColor" /></button>}
    <button className="dk-send" type="submit" disabled={busy || stopping || sending || voice.phase !== 'idle' || (portfolio ? !draft.trim() : !target.business || !target.text)} aria-label={fa ? 'ارسال پیام' : 'Send'}><ArrowUp /></button>
  </form>
  {clarification && <div className="dk-scope-question" role="status" dir={fa ? 'rtl' : 'ltr'}>
    <p>{targetError(clarification.issue)}</p><div className="row wrap">{clarification.choices.map(business =>
      <button key={business.id} className="btn" onClick={() => send(deskTarget(draft, '', businesses).text, business.id)}
        aria-label={fa ? `ارسال به ${business.name}` : `Send to ${business.name}`}><bdi>{business.name}</bdi></button>)}</div>
  </div>}
  <div className="dk-voice-state" role="status" dir="auto">{voice.message}</div></div>;

  return <div className="dk">
    <div className="dk-main">
      {!portfolio && <DigestLine />}
      {fresh ? <div className="dk-scroll"><div className={`dk-col dk-open${portfolio ? ' dk-portfolio' : ''}`}>
        <div className="dk-hello" aria-hidden><Bot status="idle" lead /></div>
        <h1 className="dk-ask" dir="auto">{fa ? 'مدیر آژانس' : 'Agency Director'}</h1>
        <p className="dk-lede" dir="auto">{portfolio
          ? (fa ? 'نام هر کسب‌وکار را در پیام یا صدا بگو. مدیر کار را به همان بیزینس می‌سپارد.' : 'Name a business in your message or by voice. The Director routes the request to that business.')
          : (fa ? `دربارهٔ ${ws.name} بپرس یا کاری را به تیم بسپار.` : `Ask about ${ws.name} or give the team work.`)}</p>
        {composer}
        {portfolio && <div className="row wrap dk-portfolio-quick">
          <button className="btn" disabled={sending || voice.phase !== 'idle'} onClick={() => send(fa ? 'وضعیت همهٔ کسب‌وکارها' : 'Status for all businesses', '')}>
            {fa ? 'وضعیت همهٔ کسب‌وکارها' : 'Status for all businesses'}</button>
          <button className="btn" disabled={sending || voice.phase !== 'idle'} onClick={() => send(fa ? 'اتصال‌ها رو باز کن' : 'Open connections')}>
            {fa ? 'اتصال حساب‌ها' : 'Connect an account'}</button>
          <button className="btn" disabled={sending || voice.phase !== 'idle'} onClick={() => send(fa ? 'تصمیم‌های تبلیغاتی را نشان بده' : 'Pending approvals')}>
            {fa ? 'تصمیم‌های تبلیغاتی' : 'Review decisions'}</button>
          <a className="linkish" href="#/desk" onClick={e => { e.preventDefault(); document.getElementById('desk-businesses-heading')?.scrollIntoView(); }}>
            {fa ? 'دیدن کسب‌وکارها' : 'View businesses'}</a>
        </div>}
        {portfolio && <PortfolioFeed data={feed} reply={briefing} fa={fa} reload={reloadFeed} speak={voice.canSpeak ? voice.speak : undefined} onReport={setReport} />}
        {portfolio && <BusinessDesk fa={fa} onReport={setReport} />}
        {!portfolio && <>
        <div className="dk-choices dk-suggestions" dir={fa ? 'rtl' : 'ltr'}>
          {suggestions.map(item => <button key={item.label} type="button" onClick={() => { voice.cancel(); setDraft(item.prompt); box.current?.focus(); }}>{item.label}</button>)}
        </div>
        {providerName && <a className="dk-provider" href="#/connections/models">{tx('Model · ')}{providerName}</a>}
        <details className="dk-onboarding" open={composioOpen || undefined}><summary>{fa ? 'تنظیمات پروژه' : 'Project setup'}</summary>
          <div className="row wrap"><a href="#/connections">{fa ? 'اتصال‌ها' : 'Connections'}</a><a href="#/desk/new/schedule">{fa ? 'زمان‌بندی کار' : 'Schedule work'}</a></div>
        </details>
        {composioOpen && <Card title="Composio" sub={tx('Manage the Google connections for this workspace.')}><ComposioSetup key={ws.id} /></Card>}
        </>}
      </div></div> : <>
        <header className="dk-head"><div className="dk-col"><span className="dk-title truncate" dir="auto"><bdi>{ws.name}</bdi> · {data?.title || sent || (fa ? 'گفت‌وگو' : 'Conversation')}</span>
          {providerName && <span className="dk-provider-label">{providerName}</span>}
          {voice.canSpeak && speakable && <button className="icon-btn" type="button" disabled={voice.phase !== 'idle'} aria-pressed={voice.speaking}
            aria-label={voice.speaking ? (fa ? 'توقف خواندن پاسخ' : 'Stop reading') : (fa ? 'خواندن آخرین پاسخ' : 'Read the latest reply')}
            title={fa ? 'خواندن پاسخ با صدای دستگاه' : 'Read the reply aloud'} onClick={() => voice.speak(speakable)}>{voice.speaking ? <Square /> : <Volume2 />}</button>}
          {tid && <ConfirmButton label={tx('Delete this conversation')} confirmLabel={tx('Delete')} icon={<Trash2 />} onConfirm={() => api(threadPath, { method: 'DELETE' }).then(() => { go('/desk'); loadThreads(); }).catch((e) => toast(e.message, true))} />}</div></header>
        <div className="dk-scroll" ref={scroll}><div className="dk-col dk-talk" aria-live="polite">
          {showCampaignDecision && <details className="dk-setup"><summary>{tx('Review this campaign’s decision')}</summary><ChatDecision id={campaignAction.id} /></details>}
          {msgs.map((m) => m.meta?.kind === 'progress' ? <div key={m.id} className="dk-progress-note" dir="auto">
            <time dateTime={m.ts}>{fmt.time(m.ts)}</time><span>{m.text}</span></div>
            : m.role === 'system' ? <div key={m.id}><Slip summary={m.text} work={workOf(m.meta?.pipeline_run_id)} onReport={setReport} fa={fa} />
              {tid && m === lastMeta && <DeskMessageSetup message={m} workspaceId={ws.id} threadId={tid} active showMeta fa={fa || /[آ-ی]/.test(m.text)} />}</div>
            : m.role === 'user' && m.meta?.automation ? <div key={m.id} className="dk-progress-note" dir="auto"><time dateTime={m.ts}>{fmt.dateTime(m.ts)}</time><span>{m.meta.automation.trigger === 'manual' ? (fa ? 'اجرا با درخواست تو: ' : 'Run on request: ') : (fa ? 'اجرای خودکار: ' : 'Automatic run: ')}{m.text}</span></div>
            : m.role === 'user' ? <div key={m.id} className="dk-me" dir="auto">{m.text}</div>
            : m.role === 'error' ? <div key={m.id} className="dk-err">{m.text}</div>
            : <div key={m.id} className="dk-them" dir="auto">{m.text && <Markdown text={m.text} />}
              {m.meta?.decision_groups && <ChatDecisions groups={m.meta.decision_groups} latest={latest} messageId={m.id} fa={fa || /[\u0600-\u06ff]/.test(m.text)} />}
              {m.meta?.panel_control && <PanelChangeCard control={m.meta.panel_control} id={m.id} path={threadPath} fa={fa || /[\u0600-\u06ff]/.test(m.text)} reload={load} />}
              {m.meta?.stopped && <div className="small muted" dir="auto" role="status">{m.meta.stopped}</div>}
              {tid && <DeskMessageSetup message={m} workspaceId={ws.id} threadId={tid} showMeta={m === lastMeta} active={m.id === activeSetup?.id}
                fa={fa || /[\u0600-\u06ff]/.test(m.text)}
                onWebsiteSaved={m.id === activeSetup?.id && m.meta?.resume_seo ? () => { void send(tx('Find my best SEO opportunity.')); } : undefined} />}
            </div>)}
          {sent && <div className="dk-me" dir="auto">{sent}</div>}
          {stream && <div className="dk-them" dir="auto"><Markdown text={stream} /></div>}
          {busy && !stream && <div className="dk-doing" role="status"><i /><span>{working || (msgs.length <= 1 ? tx('Reading your business files. The first answer takes a little longer') : tx('Thinking'))}</span></div>}
          {choices.length > 0 && <div className="dk-choices" role="group" aria-label={tx('Quick answers')}>{choices.map((c) => <button key={c} dir="auto" onClick={() => send(c)}>{c}</button>)}</div>}
        </div></div>
        <div className="dk-foot"><div className="dk-col">{composer}</div></div>
      </>}
    </div>
    <aside className="dk-rail" aria-label={tx('Conversations')}>
      <a className={`dk-new ${portfolio ? 'on' : ''}`} href="#/desk"><Building2 />{fa ? 'همهٔ کسب‌وکارها' : 'All businesses'}</a>
      <a className={`dk-new ${route[1] === 'new' && !route[2] ? 'on' : ''}`} href="#/desk/new"><Plus />{fa ? 'گفت‌وگوی تازه' : 'New chat'}</a>
      {boot.workspaces.length > 1 && <div className="dk-threads dk-rail-businesses">{boot.workspaces.map(business =>
        <a key={business.id} href={'#' + businessChat(business.id)} className={business.id === ws.id && !portfolio ? 'on' : ''}><span className="t" dir="auto">{business.name}</span></a>)}</div>}
      {!portfolio && threads.length > 0 && <div className="dk-rail-label">{fa ? 'گفت‌وگوهای' : 'Recent in'} <bdi>{ws.name}</bdi></div>}
      {!portfolio && <div className="dk-threads">{threads.map((t) => <a key={t.id} href={'#' + businessChat(ws.id, t.id)} className={t.id === tid ? 'on' : ''} aria-current={t.id === tid ? 'page' : undefined}>
        <span className="t" dir="auto">{t.title || tx('New request')}</span>
        <span className="m">{t.unread ? <><i />{tx('New update')}</> : t.working ? <><i />{tx('Working')}</> : t.busy ? tx('Replying') : fmt.ago(t.updated_at)}</span></a>)}</div>}
    </aside>
    {report && <ReportDrawer id={report} onClose={() => setReport(null)} />}
  </div>;
}
