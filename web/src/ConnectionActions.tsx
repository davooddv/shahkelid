import { tx } from './i18n';
import { lazy, Suspense, useEffect, useState } from 'react';
import { BarChart3, CalendarClock, ClipboardList, PanelsTopLeft, ExternalLink, Globe, Link2, Megaphone, MousePointerClick, RefreshCw, Sparkles } from 'lucide-react';
import { api, useApp, useData } from './api';
import { agentName, Button, Callout, ConfirmButton, Field, Input, Loading, Select, USES_PLAN } from './ui';
import { ReportDrawer, ReportList, RunDrawer } from './shared';
import { MetaConnection } from './pages/MetaConnection';
import { CrmSetup } from './CrmSetup';
import { BusinessQuestions } from './BusinessQuestions';
import { BusinessDecisionList } from './pages/BusinessDesk';

const AgencyModels = lazy(() => import('./pages/ModelConnections').then(module => ({ default: module.AgencyModelsCard })));
const GoogleSetup = lazy(() => import('./pages/Connections').then(module => ({ default: module.GoogleConnectionInline })));
const Diagnostics = lazy(() => import('./pages/Setup').then(module => ({ default: module.ConnectionDiagnostics })));

export const connectionActions = {
  'google-ads': { title: 'Google Ads', get description() { return tx('Campaigns, spend and conversions'); }, Icon: MousePointerClick },
  'meta-ads': { title: 'Meta Ads', get description() { return tx('Facebook and Instagram ad accounts'); }, Icon: Megaphone },
  ga4: { title: 'Google Analytics 4', get description() { return tx('Website activity and key events'); }, Icon: BarChart3 },
  gsc: { title: 'Search Console', get description() { return tx('Search performance and pages'); }, Icon: Globe },
  crm: { title: 'CRM', description:'GoHighLevel, HubSpot, Salesforce', Icon: Link2 },
  composio: { title: 'Composio', get description() { return tx('Sign in to your Google accounts'); }, Icon: Link2 },
  tracking: { get title() { return tx('Browser event tracking'); }, get description() { return tx('Review tags and test how events fire'); }, Icon: PanelsTopLeft },
  chatgpt: { title: 'ChatGPT', get description() { return tx('Connect your account through Codex'); }, Icon: Sparkles },
  claude: { title: 'Claude', get description() { return tx('Connect your account through Claude Code'); }, Icon: Sparkles },
  openai: { title: 'OpenAI API', get description() { return tx('Connect an API key'); }, Icon: Sparkles },
  gemini: { title: 'Gemini', get description() { return tx('Sign in or connect an API key'); }, Icon: Sparkles },
  openrouter: { title: 'OpenRouter', get description() { return tx('Connect a gateway key'); }, Icon: Sparkles },
  custom: { get title() { return tx('Custom API'); }, get description() { return tx('Connect an OpenAI-compatible provider'); }, Icon: Sparkles },
  models: { get title() { return tx('Model accounts'); }, get description() { return tx('Sign in or connect a model API key'); }, Icon: Sparkles },
  schedule: { get title() { return tx('Schedule work'); }, get description() { return tx('Set up recurring checks and drafts'); }, Icon: CalendarClock },
  workspace: { get title() { return tx('Project website'); }, get description() { return tx('Set the website the team works on'); }, Icon: Globe },
  profile: { get title() { return tx('Starting questions'); }, get description() { return tx('What every specialist should know about the business'); }, Icon: ClipboardList },
  check: { get title() { return tx('Check connections'); }, get description() { return tx('Read a sample from each account'); }, Icon: RefreshCw },
  directory: { get title() { return tx('Workspace connections'); }, get description() { return tx('Find the services your work needs'); }, Icon: Link2 },
  approvals: { get title() { return tx('Advertising decisions'); }, get description() { return tx('Review and apply approved decisions'); }, Icon: Megaphone },
  reports: { get title() { return tx('Reports'); }, get description() { return tx('Read recent results'); }, Icon: BarChart3 },
  activity: { get title() { return tx('Activity'); }, get description() { return tx('Follow or stop a run'); }, Icon: RefreshCw },
  phone: { get title() { return tx('Phone notifications'); }, get description() { return tx('Connect Telegram notifications'); }, Icon: Link2 },
  other: { get title() { return tx('Additional connectors'); }, get description() { return tx('Configure an MCP data source'); }, Icon: Link2 },
};
export type ConnectionAction = keyof typeof connectionActions;
export const isConnectionAction = (value: unknown): value is ConnectionAction =>
  typeof value === 'string' && Object.hasOwn(connectionActions, value);

export type MetaConnectionState = {
  status: 'connected' | 'unchecked' | 'not_configured' | 'needs-auth' | 'failed';
  account_selected: boolean;
  account_visible?: boolean;
  read_enabled?: boolean;
  checked_at: string | null;
  accounts: { id: string; name: string }[] | null;
};

const metaConnectionLabels: Record<MetaConnectionState['status'], string> = {
  get connected() { return tx('Connected'); },
  get unchecked() { return tx('Connection check needed'); },
  get not_configured() { return tx('Connector setup needed'); },
  get 'needs-auth'() { return tx('Authorization needed'); },
  get failed() { return tx('Connection check failed'); },
};

export function metaConnectionLabel(connection: MetaConnectionState, fa = false) {
  if (connection.read_enabled === false) return fa ? 'خواندن خاموش است' : 'Reading disabled';
  if (connection.status === 'connected') {
    if (!connection.account_selected) return fa ? 'متصل · انتخاب حساب' : 'Connected · Choose an ad account';
    if (!connection.account_visible) return fa ? 'متصل · بررسی حساب لازم است' : 'Connected · Check account access';
    return fa ? 'خواندن حساب تأیید شد' : 'Account read access verified';
  }
  if (fa) return { unchecked: 'نیاز به بررسی', not_configured: 'اتصال تنظیم نشده', 'needs-auth': 'نیاز به مجوز متا', failed: 'بررسی ناموفق' }[connection.status];
  return metaConnectionLabels[connection.status];
}

export function ModelSignIn({ provider, onChange }: { provider: 'chatgpt' | 'claude'; onChange?: () => void }) {
  const { toast } = useApp();
  const claude = provider === 'claude';
  const label = claude ? 'Claude' : 'ChatGPT';
  const path = claude ? '/claude/oauth-status' : '/chatgpt/status';
  const { data, loading, reload } = useData<{ status?: string; known?: boolean; logged_in?: boolean; method?: string; plan?: string }>(path, ['model_login']);
  const [phase, setPhase] = useState<'idle' | 'opening' | 'consent' | 'disconnecting'>('idle');
  const [loginUrl, setLoginUrl] = useState('');
  const [expired, setExpired] = useState(false);
  const [returned, setReturned] = useState('');
  const [problem, setProblem] = useState('');
  const [sending, setSending] = useState(false);
  const connected = claude ? !!data?.logged_in && data.method === 'claude.ai' : data?.status === 'connected';
  useEffect(() => { onChange?.(); }, [connected, onChange]);
  const unavailable = claude ? data?.known === false : data?.status === 'missing' || data?.status === 'unavailable';
  useEffect(() => {
    if (phase !== 'consent' || connected) return;
    let active = true;
    let poll: ReturnType<typeof setTimeout>;
    const stop = () => { setPhase('idle'); setLoginUrl(''); setReturned(''); setExpired(true); };
    const check = async () => {
      // Claude reports when its sign-in process has ended, so a dead link is never shown as still waiting.
      const status = claude ? await api(path).catch(() => null) : null;
      if (!active) return;
      if (status && !status.signing_in && !status.logged_in) { if (status.problem) setProblem(status.problem); return stop(); }
      await reload();
      if (active) poll = setTimeout(check, 2500);
    };
    poll = setTimeout(check, 2000);
    const expiry = setTimeout(stop, 15 * 60_000);
    return () => { active = false; clearTimeout(poll); clearTimeout(expiry); };
  }, [phase, connected, reload, claude, path]);
  return <div className="col connection-controls">
    <div role="status">{connected ? tx`Signed in to ${label}${data?.plan ? ` · ${data.plan}` : ''}` : phase === 'consent' ? tx`Complete ${label} sign-in in your browser.` :
      loading ? tx`Checking ${label}…` : unavailable ? tx`Check the local ${claude ? 'Claude Code' : 'Codex'} installation.` : tx`Connect your ${label} account.`}</div>
    <div className="row wrap">
      {connected && <Button busy={phase === 'disconnecting'} onClick={async () => {
        setPhase('disconnecting');
        try { await api(`/${provider}/logout`, { method: 'POST' }); setLoginUrl(''); await reload(); }
        catch (e) { toast((e as Error).message, true); }
        finally { setPhase('idle'); }
      }}>{tx('Disconnect ')}{label}</Button>}
      {!connected && !unavailable && <Button variant="primary" icon={<ExternalLink />} busy={phase === 'opening'} disabled={phase === 'consent'} onClick={async () => {
        setPhase('opening'); setLoginUrl(''); setExpired(false); setProblem('');
        try {
          const result = await api(`/${provider}/login`, { method: 'POST' });
          if (result.connected) { setPhase('idle'); await reload(); }
          else { setLoginUrl(result.url ?? ''); setPhase('consent'); }
        } catch (e) { setPhase('idle'); toast((e as Error).message, true); }
      }}>{tx('Connect ')}{label}</Button>}
      {!connected && phase === 'consent' && loginUrl && <a className="btn" href={loginUrl} target="_blank" rel="noreferrer"><ExternalLink />{tx('Open sign-in link')}</a>}
      {unavailable && <Button icon={<RefreshCw />} busy={loading} onClick={reload}>{tx('Check again')}</Button>}
    </div>
    {!connected && phase === 'consent' && <small className="muted">{tx('The link works for 15 minutes. Use only the newest one.')}</small>}
    {!connected && problem && <small role="alert">{tx(problem)}</small>}
    {!connected && phase === 'idle' && expired && !problem && <small role="alert">{tx('Sign-in did not finish and the link has expired. Connect again and use the new link.')}</small>}
    {!connected && phase === 'consent' && <form className="row wrap" style={{ alignItems: 'flex-end' }} onSubmit={async e => {
      e.preventDefault(); setSending(true); setProblem('');
      try { await api(`/${provider}/login/callback`, { body: { value: returned } }); setReturned(''); await reload(); }
      catch (error) { setProblem((error as Error).message); }
      finally { setSending(false); }
    }}>
      <Field label={claude ? tx('Paste the code Claude shows, or the localhost address') : tx('Browser stopped on a localhost page? Paste its address')}><Input dir="ltr" autoComplete="off" spellCheck={false} required value={returned} onChange={e => setReturned(e.target.value)} /></Field>
      <Button type="submit" variant="primary" busy={sending} disabled={!returned.trim()}>{tx('Finish sign-in')}</Button>
    </form>}
    {connected && <small className="muted">{tx('Uses the local ')}{claude ? 'Claude Code' : 'Codex'}{tx(' sign-in shared by all projects.')}</small>}
  </div>;
}

export const ChatGptSetup = () => <ModelSignIn provider="chatgpt" />;

function ProjectWebsite({ onSaved, fa }: { onSaved?: () => void; fa?: boolean }) {
  const { ws, toast, reloadBoot } = useApp();
  const [site, setSite] = useState(ws.site_url ?? '');
  const [saving, setSaving] = useState(false);
  return <form className="row wrap" style={{ alignItems: 'flex-end' }} onSubmit={async e => {
    e.preventDefault();
    const raw = site.trim();
    const url = URL.parse(raw.includes('://') ? raw : `https://${raw}`);
    if (!url || !['https:', 'http:'].includes(url.protocol) || url.username || url.password) return toast(fa ? 'نشانی سایت را به شکل example.com وارد کنید.' : 'Enter a website address such as example.com.', true);
    setSaving(true);
    try { await api(`/workspaces/${ws.id}`, { method: 'PUT', body: { site_url: url.href } }); await reloadBoot(); toast(fa ? 'نشانی سایت ذخیره شد.' : 'Website saved.'); onSaved?.(); }
    catch (e) { toast((e as Error).message, true); }
    finally { setSaving(false); }
  }}>
    <Field label={fa ? 'وب‌سایت' : 'Website'}><Input dir="ltr" inputMode="url" required value={site} onChange={e => setSite(e.target.value)} placeholder="example.com" /></Field>
    <Button type="submit" variant="primary" busy={saving}>{onSaved ? fa ? 'ذخیره و بررسی سئو' : 'Save and check SEO' : fa ? 'ذخیرهٔ وب‌سایت' : 'Save website'}</Button>
  </form>;
}

type Schedule = { id: string; pipeline_id: string; every_days: number; at_time: string; enabled: number };

function ScheduleSetup({ threadId }: { threadId: string }) {
  const { ws, boot, toast } = useApp();
  const { data, error, reload } = useData<Schedule[]>(`/ws/${ws.id}/schedules`, ['schedule']);
  const [selected, setSelected] = useState('');
  const [busy, setBusy] = useState(false);
  const row = data?.find(item => item.id === selected);
  const [days, setDays] = useState('7');
  const [time, setTime] = useState('09:00');
  const pipelines = new Map(boot.pipelines.map(p => [p.id, p.dept === 'google' ? 'Google Ads · ' + p.name
    : p.dept === 'meta' ? 'Meta Ads · ' + p.name : p.name]));
  const save = async (enabled: boolean) => {
    setBusy(true);
    try { await api(`/ws/${ws.id}/desk/threads/${threadId}/schedules/${selected}`, { method: 'PUT', body: { every_days: Number(days), at_time: time, enabled } }); await reload(); }
    catch (e) { toast((e as Error).message, true); }
    finally { setBusy(false); }
  };
  return <form className="col connection-controls" onSubmit={e => { e.preventDefault(); void save(true); }}>
    {error && <Callout tone="warn">{error}</Callout>}
    <div className="form-grid">
      <Field label={tx('Job')}><Select value={selected} onChange={e => {
        const job = data?.find(item => item.id === e.target.value);
        setSelected(e.target.value);
        if (job) { setDays(String(job.every_days)); setTime(job.at_time); }
      }} options={[{ value: '', label: tx('Choose a job') }, ...(data ?? []).filter(item => pipelines.has(item.pipeline_id)).map(item => ({ value: item.id, label: pipelines.get(item.pipeline_id) }))]} /></Field>
      {row && <><Field label={tx('Repeat every (days)')}><Input type="number" min="1" max="90" required value={days} onChange={e => setDays(e.target.value)} /></Field>
        <Field label={tx('Time on this computer')}><Input type="time" required value={time} onChange={e => setTime(e.target.value)} /></Field></>}
    </div>
    <div className="row wrap"><Button type="submit" variant="primary" disabled={!row} busy={busy}>{row?.enabled ? tx('Update schedule') : tx('Start schedule')}</Button>
      {!!row?.enabled && <Button type="button" disabled={busy} onClick={() => save(false)}>{tx('Turn off')}</Button>}</div>
  </form>;
}

const googleServices = {
  googledrive: 'Google Drive',
  googlesheets: 'Google Sheets',
  googleads: 'Google Ads',
  google_search_console: 'Search Console',
  google_analytics: 'Google Analytics 4',
};
type GoogleService = keyof typeof googleServices;
const isGoogleService = (value: unknown): value is GoogleService =>
  typeof value === 'string' && Object.hasOwn(googleServices, value);
type ComposioAccounts = { needsSignIn: boolean; oauthConnected: boolean; legacy: boolean; connected: GoogleService[]; sharedFrom?: string | null; available?: { id: string; name: string }[] };
type ComposioConnection = ComposioAccounts & { configured: boolean };
type AdsAccount = { id: string; name: string };
type ComposioLink = { connected: true } | { connected: false; accounts: AdsAccount[]; url?: undefined } | { connected: false; accounts?: undefined; url: string };

export function ComposioSetup({ toolkit, fa = false }: { toolkit?: GoogleService; fa?: boolean }) {
  const { ws, toast } = useApp();
  const base = `/ws/${ws.id}/connections`;
  const path = `${base}/composio`;
  const { data, error: loadError, reload } = useData<{ composio: ComposioConnection }>(base, ['connection']);
  const [busy, setBusy] = useState(false);
  const [link, setLink] = useState<{ toolkit: GoogleService; url: string } | null>(null);
  const [waiting, setWaiting] = useState(false);
  const [accounts, setAccounts] = useState<AdsAccount[]>([]);
  const [problem, setProblem] = useState('');
  const configured = data?.composio;
  const services = toolkit ? [toolkit] : Object.keys(googleServices).filter(isGoogleService);
  const msg = (persian: string, english: string) => fa ? persian : english;
  const signIn = <a className="btn primary" href={`/api${path}/authorize`} target="_blank" rel="noreferrer"><ExternalLink />{msg('ورود به Composio', tx('Sign in to Composio'))}</a>;

  useEffect(() => {
    if (!link || !waiting) return;
    let stopped = false;
    let timer: number;
    const until = Date.now() + 10 * 60_000;
    const check = async () => {
      if (Date.now() >= until) {
        setWaiting(false);
        setLink(null);
        return;
      }
      try {
        const status = await api<ComposioAccounts>(`${path}/accounts`, { method: 'POST' });
        if (stopped) return;
        if (status.connected.includes(link.toolkit)) {
          setWaiting(false);
          setLink(null);
          await reload();
          return;
        }
      } catch {
        if (stopped) return;
      }
      timer = window.setTimeout(check, 4_000);
    };
    timer = window.setTimeout(check, 2_000);
    return () => { stopped = true; window.clearTimeout(timer); };
  }, [link, waiting, path, reload]);

  async function share(from: string) {
    setBusy(true);
    setProblem('');
    try { await api(`${path}/share`, { body: { from } }); await reload(); }
    catch (e) { setProblem((e as Error).message); }
    finally { setBusy(false); }
  }

  async function connect(service: GoogleService) {
    setBusy(true);
    setLink(null);
    setAccounts([]);
    setWaiting(false);
    setProblem('');
    try {
      const result = await api<ComposioLink>(`${path}/link`, { body: { toolkit: service } });
      if (result.connected) await reload();
      else if (result.accounts) setAccounts(result.accounts);
      else setLink({ toolkit: service, url: result.url });
    } catch (e) { setProblem((e as Error).message); }
    finally { setBusy(false); }
  }

  async function choose(id: string) {
    setBusy(true);
    setProblem('');
    try { await api(`${path}/ads-account`, { body: { id } }); setAccounts([]); await reload(); }
    catch (e) { setProblem((e as Error).message); }
    finally { setBusy(false); }
  }

  return <div className="col connection-controls" dir={fa ? 'rtl' : 'ltr'}>
    {(problem || loadError) && <Callout tone="warn">{tx(problem || loadError || '')}</Callout>}
    {configured?.legacy ? <>
      <div role="status">{msg('این پروژه از اتصال قبلی Composio استفاده می‌کند.', tx('This project uses an existing Composio session.'))}</div>
      <div className="row wrap">
        <Button busy={busy} onClick={async () => {
          setBusy(true);
          try {
            await api(`${path}/check`, { method: 'POST' });
            toast(msg('اتصال بررسی شد.', tx('Connection checked.')));
          } catch (e) { setProblem((e as Error).message); }
          finally { setBusy(false); }
        }}>{msg('بررسی اتصال', tx('Check connection'))}</Button>
        {signIn}
      </div>
    </> : configured?.needsSignIn ? <>
      {toolkit !== 'googledrive' && toolkit !== 'googlesheets' && !!configured.available?.length && <>
        <p>{msg('قبلاً برای یک کسب‌وکار دیگر وارد شده‌ای. اگر همان ورود به حساب انتخاب‌شدهٔ این کسب‌وکار دسترسی داشته باشد، ورود دوباره لازم نیست.', tx('You already signed in for another business. If that sign-in reaches the account chosen for this one, you do not need to sign in again.'))}</p>
        <div className="row wrap">{configured.available.map(owner => <Button key={owner.id} variant="primary" busy={busy} onClick={() => share(owner.id)}>{msg(`استفاده از ورود «${owner.name}»`, tx`Use the sign-in of ${owner.name}`)}</Button>)}</div>
      </>}
      <p className="small muted">{msg('پنل اجازهٔ جدای خودش را از Composio می‌خواهد، حتی اگر آن را قبلاً به Claude یا Codex وصل کرده باشی. یک بار وارد شو؛ حساب‌هایی که در Composio وصل‌اند خودشان پیدا می‌شوند.', tx('The panel needs its own permission from Composio, even if you already connected it to Claude or Codex. Sign in once. Accounts already connected in Composio are found automatically.'))}</p>
      <div>{signIn}</div>
    </> : configured && <>
      {configured.sharedFrom != null && <p className="small muted">{msg(`از ورود «${configured.sharedFrom}» استفاده می‌کند و فقط به حساب انتخاب‌شدهٔ همین کسب‌وکار دسترسی دارد.`, tx`Uses the sign-in of ${configured.sharedFrom}, only for the accounts chosen for this business.`)}</p>}
      <div className="row wrap">{services.map(service => configured.connected.includes(service)
        ? <span className="tag" role="status" key={service}>{googleServices[service]} · {msg('متصل است', tx('Connected'))}</span>
        : <Button key={service} busy={busy} onClick={() => connect(service)}>{msg('اتصال', tx('Connect'))} {googleServices[service]}</Button>)}</div>
      {accounts.length > 0 && <>
        <p>{msg('گوگل ادز وصل است. کدام حساب مال این کسب‌وکار است؟', tx('Google Ads is signed in. Which account belongs to this business?'))}</p>
        <div className="row wrap">{accounts.map(a => <Button key={a.id} busy={busy} onClick={() => choose(a.id)}><bdi>{a.name} ({a.id})</bdi></Button>)}</div>
      </>}
      {link && <div className="row wrap">
        <a className="btn primary" href={link.url} target="_blank" rel="noreferrer" onClick={() => setWaiting(true)}><ExternalLink />
          {msg('ورود و تأیید', tx('Sign in and authorize'))} {googleServices[link.toolkit]}</a>
        {waiting && <span role="status">{msg('منتظر تأیید حساب…', tx('Waiting for account approval…'))}</span>}
      </div>}
      {configured.configured && <div className="row wrap"><Button icon={<RefreshCw />} busy={busy} onClick={async () => {
        setBusy(true);
        setProblem('');
        try { await api(`${path}/accounts`, { method: 'POST' }); await reload(); }
        catch (e) { setProblem((e as Error).message); }
        finally { setBusy(false); }
      }}>{msg('بررسی وضعیت حساب‌ها', tx('Refresh account status'))}</Button>{configured.oauthConnected && <a className="btn" href={`/api${path}/authorize`} target="_blank" rel="noreferrer">{msg('ورود دوباره', tx('Sign in again'))}</a>}</div>}
    </>}
  </div>;
}

export function TrackingSetup({ threadId }: { threadId?: string } = {}) {
  const { ws, toast } = useApp();
  const [event, setEvent] = useState('');
  const [busy, setBusy] = useState(false);
  return <div className="col connection-controls">
    <p>{tx('Connect your site in Tag Assistant to test a form, checkout or click in Chrome. Use GA4 DebugView or Meta Test Events to verify what arrived.')}</p>
    <div className="row wrap"><a className="btn" href="https://tagassistant.google.com/" target="_blank" rel="noreferrer"><ExternalLink />{tx('Open Tag Assistant')}</a><a className="btn" href="https://developer.chrome.com/docs/devtools/network/" target="_blank" rel="noreferrer"><ExternalLink />{tx('Chrome Network guide')}</a></div>
    <form className="col connection-controls" onSubmit={async (e) => {
      e.preventDefault();
      setBusy(true);
      try {
        if (threadId) await api(`/ws/${ws.id}/desk/threads/${threadId}/run-check`, { body: { type: 'tracking', event } });
        else await api(`/ws/${ws.id}/pipelines/tracking-review/run`, { body: { params: { site_url: ws.site_url, event } } });
        toast(threadId ? tx('Browser event review started in this conversation.') : tx('Browser event review started. Find the result in Reports.'));
      }
      catch (e) { toast((e as Error).message, true); }
      finally { setBusy(false); }
    }}>
      <Field label={tx('Event or journey to review')} hint={tx('An attached Chrome DevTools session lets the agent inspect page-load events. This review uses the specialist model.')}><Input aria-label={tx('Event or journey')} placeholder={tx('e.g. generate_lead on the quote form')} required maxLength={150} value={event} onChange={(e) => setEvent(e.target.value)} /></Field>
      <div><Button busy={busy} type="submit" variant="primary" disabled={!ws.site_url || !event.trim()}>{tx('Start browser review')}</Button></div>
      {!ws.site_url && <Callout tone="warn">{tx('Set a website URL for this workspace before starting a browser review.')}</Callout>}
    </form>
  </div>;
}

function ActivityPanel({ fa }: { fa: boolean }) {
  const { ws, boot } = useApp();
  const { data, error } = useData<{ id: string; agent_id: string; status: string }[]>(`/ws/${ws.id}/runs?limit=8`, ['run']);
  const [selected, setSelected] = useState<string | null>(null);
  return <div className="col">
    {error ? <Callout tone="warn">{error}</Callout> : !data ? <Loading rows={2} /> : !data.length
      ? <p>{fa ? 'هنوز کاری اجرا نشده است.' : 'There are no recorded runs yet.'}</p>
      : data.map(row => <button key={row.id} className="btn" onClick={() => setSelected(row.id)}>{agentName(boot, row.agent_id)} · {row.status}</button>)}
    {selected && <RunDrawer id={selected} onClose={() => setSelected(null)} />}
  </div>;
}

function SetupDirectory({ threadId, fa }: { threadId?: string; fa: boolean }) {
  const {ws}=useApp();
  const {data:access}=useData<any>('/ws/'+ws.id+'/connections',['connection','workspace','meta_access']);
  const meta = access?.meta_connection;
  const {data:crm}=useData<any>('/ws/'+ws.id+'/connections/crm',['connection']);
  const t=(en:string,f:string)=>fa?f:en;
  const options = ['models', 'meta-ads', 'google-ads', 'gsc', 'ga4', 'crm', 'composio', 'workspace', 'tracking', 'check', 'phone', 'other', ...(threadId?['schedule' as const]:[])] as const;
  const [selected, setSelected] = useState<ConnectionAction | ''>('');
  return <div className="col connection-controls">
    <strong>{ws.name} · {t('Setup checklist','چک‌لیست راه‌اندازی')}</strong>
    <div className="small muted">{t('Connect only what this business uses. Configured accounts still need a live check.','فقط سرویس‌های مورد نیاز این کسب‌وکار را انتخاب کن. حساب تنظیم‌شده هنوز به بررسی زنده نیاز دارد.')}</div>
    {([
      ['models',t('Agency model','مدل آژانس'),!!ws.settings.agency_model],
      ['meta-ads','Meta Ads',meta?.status === 'connected' && meta.read_enabled && meta.account_visible],
      ['google-ads','Google Ads',!!ws.settings.google_ads_customer_id&&access?.composio?.connected?.includes('googleads')],
      ['gsc','Search Console',!!ws.settings.gsc_site],
      ['ga4','Analytics',!!ws.settings.ga4_property],
      ['crm','CRM',!!crm?.binding],
    ] as const).map(([id,label,ready])=><button type="button" className="btn" key={id} onClick={()=>setSelected(id)} style={{justifyContent:'space-between',whiteSpace:'normal'}}><b>{label}</b><span>{ready?t('Review setup','بازبینی تنظیمات'):t('Check and connect','بررسی و اتصال')}</span></button>)}
    <a className="btn" href={'#/reports/business/'+ws.id}>{ws.settings.report_profile?t('Review targets','بررسی هدف‌ها'):t('Set goals and import results','ثبت هدف و ورود آمار')}</a>
    {threadId&&<button type="button" className="btn" onClick={()=>setSelected('schedule')}>{t('Schedule monitoring','زمان‌بندی پایش')}</button>}
    <Field label={fa ? 'سرویس' : 'Service'}><Select value={selected} onChange={event => setSelected(event.target.value as ConnectionAction)}
      options={[{ value: '', label: fa ? 'یک سرویس انتخاب کن' : 'Choose a service' }, ...options.map(value => ({ value, label: connectionActions[value].title }))]} /></Field>
    {selected && <ConnectionActionPanel key={selected} target={selected} threadId={threadId} fa={fa} />}
  </div>;
}

export function ConnectionActionPanel({ target, threadId, toolkit, itemId, fa = false, onWebsiteSaved }: { target: ConnectionAction; threadId?: string; toolkit?: unknown; itemId?: string; fa?: boolean; onWebsiteSaved?: () => void }) {
  const { ws, toast } = useApp();
  const [showOther, setShowOther] = useState(false);
  const [showReport, setShowReport] = useState(false);
  const withLoading = (control: React.ReactNode) => <Suspense fallback={<Loading rows={2} />}>{control}</Suspense>;
  if (target === 'chatgpt') return withLoading(<AgencyModels initialProvider="openai" initialAuth="oauth" inline />);
  if (target === 'models') return withLoading(<AgencyModels inline />);
  if (target === 'claude' || target === 'gemini' || target === 'openai' || target === 'openrouter' || target === 'custom') {
    return withLoading(<AgencyModels initialProvider={target} initialAuth={target === 'openai' ? 'api' : undefined} inline />);
  }
  if (target === 'schedule') return threadId ? <ScheduleSetup threadId={threadId} /> : null;
  if (target === 'workspace') return <ProjectWebsite onSaved={onWebsiteSaved} fa={fa} />;
  if (target === 'profile') return <BusinessQuestions key={ws.id} fa={fa} threadId={threadId} />;
  if (target === 'directory') return <SetupDirectory threadId={threadId} fa={fa} />;
  if (target === 'crm') return <><CrmSetup key={ws.id} initial={toolkit} fa={fa} /><a className="btn" href={'#/reports/business/'+ws.id+'/import'}>{fa?'ورود آمار لیدها و فروش':'Import leads and sales'}</a></>;
  if (target === 'composio') {
    if (toolkit === 'googledrive' || toolkit === 'googlesheets') return withLoading(<GoogleSetup target={toolkit === 'googledrive' ? 'drive' : 'sheets'} fa={fa} threadId={threadId} />);
    return <ComposioSetup key={ws.id} toolkit={isGoogleService(toolkit) ? toolkit : undefined} fa={fa} />;
  }
  if (target === 'tracking') return <TrackingSetup key={ws.id} threadId={threadId} />;
  if (target === 'check') return <ConfirmButton text={tx('Run live checks')} label={tx`The team makes a small read from connected services. ${USES_PLAN}`} confirmLabel={tx('Run checks')}
    onConfirm={() => (threadId ? api(`/ws/${ws.id}/desk/threads/${threadId}/run-check`, { body: { type: 'connections' } })
      : api(`/ws/${ws.id}/pipelines/connections-check/run`, { body: {} })).then(() => toast(tx('Connection health check started.'))).catch((e) => toast(e.message, true))} />;
  if (target === 'meta-ads') return withLoading(<><MetaConnection fa={fa} inline onOther={() => setShowOther(open => !open)} />{showOther && <Diagnostics target="other" />}</>);
  if (target === 'approvals') return <BusinessDecisionList workspaceId={ws.id} fa={fa} itemId={itemId} />;
  if (target === 'reports') return itemId ? <><Button onClick={() => setShowReport(true)}>{fa ? 'باز کردن گزارش' : 'Open report'}</Button>
    {showReport && <ReportDrawer id={itemId} onClose={() => setShowReport(false)} />}</> : <><a className="btn" href={'#/reports/business/'+ws.id}>{fa?'گزارش عملکرد و ایجنت‌ها':'Performance and agent reports'}</a><ReportList path={`/ws/${ws.id}/reports?limit=8`} /></>;
  if (target === 'activity') return <ActivityPanel fa={fa} />;
  if (target === 'phone' || target === 'other') return withLoading(<Diagnostics target={target} />);
  return withLoading(<GoogleSetup target={target} fa={fa} threadId={threadId} />);
}
