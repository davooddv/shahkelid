import { isPersian, tx } from '../i18n';
import { EditAccess } from '../EditAccess';
import { useEffect, useRef, useState } from 'react';
import { ArrowDownRight, ChevronRight, Database, ExternalLink, Globe, Link2, MessageSquare, RefreshCw, ShieldCheck } from 'lucide-react';
import { api, fmt, useApp, useData } from '../api';
import { ChatGptSetup, ComposioSetup, ConnectionActionPanel, ModelSignIn, TrackingSetup, connectionActions } from '../ConnectionActions';
import { Button, Callout, Card, ConfirmButton, Field, Input, Loading, Select, USES_PLAN } from '../ui';
import { AgencyModelsCard, ModelRankingCard, ModelSourcesCard } from './ModelConnections';
import { MetaConnection } from './MetaConnection';
import { ConnectionDiagnostics } from './Setup';
import './connections.css';

const services = {
  models: ['Agency model', 'مدل هوش مصنوعی', 'Powers the Director and specialists.', 'مدیر آژانس و متخصص‌ها را فعال می‌کند.', connectionActions.models.Icon],
  website: ['Business website', 'وب‌سایت کسب‌وکار', 'Give the team the site it should work on.', 'وب‌سایتی که تیم روی آن کار می‌کند.', Globe],
  gsc: ['Search Console', 'سرچ کنسول', 'Find queries and pages with growth potential.', 'عبارت‌ها و صفحه‌های مناسب رشد را پیدا کنید.', connectionActions.gsc.Icon],
  ga4: ['Google Analytics 4', 'گوگل آنالیتیکس ۴', 'See what visitors do and which visits convert.', 'رفتار کاربران و تبدیل‌های سایت را ببینید.', connectionActions.ga4.Icon],
  'meta-ads': ['Meta Ads', 'تبلیغات متا', 'Review Facebook and Instagram ads and prepare changes.', 'تبلیغات فیسبوک و اینستاگرام را بررسی و تغییرات را آماده کنید.', connectionActions['meta-ads'].Icon],
  'google-ads': ['Google Ads', 'گوگل ادز', 'Prepare paused Search, Performance Max, Display, Demand Gen and Shopping builds or Editor imports.', 'ساخت متوقف کمپین‌های Search، Performance Max، Display، Demand Gen و Shopping یا فایل Editor را آماده کنید.', connectionActions['google-ads'].Icon],
  drive: ['Google Drive', 'گوگل درایو', 'Use artwork and campaign assets from a Drive folder.', 'از طرح‌ها و فایل‌های کمپین در درایو استفاده کنید.', Link2],
  sheets: ['Google Sheets', 'گوگل شیت', 'Read briefs and asset lists from spreadsheets.', 'بریف‌ها و فهرست فایل‌ها را از شیت بخوانید.', Link2],
  tracking: ['Browser & tracking', 'مرورگر و رهگیری', 'Read public pages and review how website events fire.', 'صفحه‌های عمومی و ثبت رویدادهای سایت را بررسی کنید.', connectionActions.tracking.Icon],
} as const;
type Service = keyof typeof services;
const journeys: { id: string; label: string; fa: string; required: Service[]; optional: Service[] }[] = [
  { id: 'start', get label() { return tx('Get started'); }, fa: 'شروع کار', required: ['models'], optional: ['website'] },
  { id: 'seo', get label() { return tx('Website & SEO'); }, fa: 'وب‌سایت و سئو', required: ['models', 'website', 'gsc'], optional: ['ga4', 'tracking'] },
  { id: 'meta', label: 'Meta Ads', fa: 'تبلیغات متا', required: ['models', 'meta-ads'], optional: ['tracking'] },
  { id: 'google', label: 'Google Ads', fa: 'گوگل ادز', required: ['models', 'google-ads'], optional: ['ga4', 'tracking'] },
];
type Tone = 'ready' | 'pending' | 'missing' | 'issue';
type Readiness = { tone: Tone; text: string; next: string };
type Verification = { key: string; status: string; checked_at: string; detail: { summary?: string; fix?: string } };
type ConnectionData = {
  google: { connected: boolean; client: unknown; email?: string };
  composio: { connected: string[]; check?: Record<string, unknown> };
  meta_connection: { status: string; checked_at: string | null; account_selected: boolean; account_visible: boolean; read_enabled: boolean };
  browser: { installed: boolean; interactive: boolean };
  health_check: { status: string; finished_at: string | null } | null;
  items: Verification[];
  gsc_last_sync: string;
  gsc_failed_at: string;
};
type ModelReadiness = { state: 'available'; scope: 'workspace' | 'shared' } | { state: 'missing' | 'unknown' };
const google = {
  gsc: { toolkit: 'google_search_console', check: 'gsc', key: 'search_console', setting: 'gsc_site', get label() { return tx('Search Console property'); }, fa: 'پراپرتی سرچ کنسول', example: 'sc-domain:example.com' },
  ga4: { toolkit: 'google_analytics', check: 'ga4', key: 'ga4', setting: 'ga4_property', get label() { return tx('GA4 property ID'); }, fa: 'شناسهٔ پراپرتی GA4', example: '123456789' },
  'google-ads': { toolkit: 'googleads', check: 'google_ads', key: 'google_ads', setting: 'google_ads_customer_id', get label() { return tx('Customer ID'); }, fa: 'شناسهٔ حساب تبلیغات', example: '123-456-7890' },
  drive: { toolkit: 'googledrive', check: 'drive', key: 'google_drive', setting: 'drive_folder', get label() { return tx('Default Drive folder (optional)'); }, fa: 'پوشهٔ پیش‌فرض درایو (اختیاری)', example: 'https://drive.google.com/drive/folders/…' },
  sheets: { toolkit: 'googlesheets', check: 'sheets', key: '', setting: '', label: '', fa: '', example: '' },
} as const;
type GoogleTarget = keyof typeof google;
const isService = (value: string): value is Service => Object.hasOwn(services, value);
const isGoogle = (value: string): value is GoogleTarget => Object.hasOwn(google, value);
const hasGoogle = (data: ConnectionData, target: GoogleTarget) => data.composio.connected.includes(google[target].toolkit) || data.composio.check?.[google[target].check] === true || (target !== 'google-ads' && data.google.connected);

export default function Connections() {
  const { ws, route, toast } = useApp();
  const fa = isPersian();
  const tr = (en: string, f: string) => fa ? f : en;
  const target = route[1] === 'accounts' ? 'gsc' : route[1] ?? '';
  const service = isService(target) ? services[target] : null;
  const special = { crm: "CRM", chatgpt: 'ChatGPT', claude: 'Claude', composio: 'Composio', phone: tr('Phone notifications', 'اعلان‌های تلفن'), other: tr('Advanced settings', 'تنظیمات پیشرفته') };
  const detailTitle = service ? tr(service[0], service[1]) : Object.hasOwn(special, target) ? special[target as keyof typeof special] : '';
  const overview = !detailTitle;
  const root = `/ws/${ws.id}/connections`;
  const { data, error, reload } = useData<ConnectionData>(root, ['connection', 'meta_access', 'pipeline']);
  const model = useData<ModelReadiness>(overview || target === 'models' ? `${root}/model` : null, ['connection', 'model_login']);
  const [selected, setSelected] = useState('start');
  const [startingCheck, setStartingCheck] = useState(false);
  const checking = startingCheck || data?.health_check?.status === 'running';
  const checkDone = data?.health_check?.status === 'succeeded';
  const checkMessage = checking ? tr('Checking account access…', 'در حال آزمایش دسترسی حساب‌ها…') : data?.health_check
    ? checkDone ? tr('The latest check is in Reports.', 'نتیجهٔ آخرین آزمایش در گزارش‌هاست.') : tr('The latest check ended early. See Activity.', 'آخرین آزمایش کامل نشد. فعالیت‌ها را ببینید.') : '';
  const journey = journeys.find(item => item.id === selected)!;
  const heading = useRef<HTMLHeadingElement>(null);
  const visited = useRef(false);
  useEffect(() => { if (visited.current) heading.current?.focus(); visited.current = true; }, [target]);

  function readiness(key: Service): Readiness {
    const fix = (tone: Tone, en: string, f: string, nextEn: string, nextFa: string) => ({ tone, text: tr(en, f), next: tr(nextEn, nextFa) });
    if (key === 'models') {
      if (model.data?.state === 'available') return fix('ready', model.data.scope === 'shared' ? tx('Shared account') : tx('Workspace account'), model.data.scope === 'shared' ? 'حساب مشترک پنل' : 'حساب فضای کاری', tx('Manage model'), 'مدیریت مدل');
      if (model.loading) return fix('pending', tx('Checking sign-in'), 'در حال بررسی ورود', tx('Open model settings'), 'تنظیمات مدل');
      if (model.error || model.data?.state === 'unknown') return fix('issue', tx('Connection check needed'), 'نیاز به بررسی اتصال', tx('Open model settings'), 'تنظیمات مدل');
      return fix('missing', tx('Model connection needed'), 'مدل هنوز متصل نیست', tx('Connect model'), 'اتصال مدل');
    }
    if (key === 'website') return ws.site_url ? fix('ready', tx('Website saved'), 'وب‌سایت ثبت شده', tx('Edit website'), 'ویرایش وب‌سایت') : fix('missing', tx('Website needed'), 'وب‌سایت لازم است', tx('Add website'), 'افزودن وب‌سایت');
    if (!data) return fix('pending', tx('Status unavailable'), 'وضعیت در دسترس نیست', tx('Open setup'), 'باز کردن تنظیمات');
    if (key === 'tracking') return data.browser.installed ? fix('ready', tx('Browser installed'), 'مرورگر نصب شده', tx('Open browser tools'), 'ابزارهای مرورگر') : fix('issue', tx('Browser setup needed'), 'مرورگر نیاز به نصب دارد', tx('See browser setup'), 'راهنمای مرورگر');
    if (key === 'meta-ads') {
      const m = data.meta_connection;
      if (m.status === 'not_configured') return fix('missing', tx('Connector needed'), 'اتصال لازم است', tx('Set up Meta Ads'), 'راه‌اندازی متا');
      if (!m.read_enabled) return fix('issue', tx('Team access is off'), 'دسترسی خواندن تیم خاموش است', tx('Manage access'), 'مدیریت دسترسی');
      if (m.status === 'needs-auth') return fix('issue', 'Authorization needed', 'نیاز به ورود و تأیید', tx('Authorize Meta Ads'), 'تأیید دسترسی متا');
      if (m.status !== 'connected') return fix(m.status === 'failed' ? 'issue' : 'pending', m.status === 'failed' ? tx('Last check failed') : tx('Check needed'), m.status === 'failed' ? 'آزمون قبلی ناموفق بود' : 'نیاز به بررسی', tx('Check connection'), 'بررسی اتصال');
      if (!m.account_selected || !m.account_visible) return fix('pending', tx('Choose an accessible account'), 'یک حساب قابل دسترس انتخاب کنید', tx('Choose account'), 'انتخاب حساب');
      return fix('ready', tx('Account read access verified'), 'خواندن حساب تأیید شد', tx('Manage connection'), 'مدیریت اتصال');
    }
    if (!hasGoogle(data, key)) return fix('missing', tx('Account needed'), 'نیاز به اتصال حساب', tx('Connect account'), 'اتصال حساب');
    const source = google[key];
    if (key !== 'drive' && source.setting && !ws.settings[source.setting]) return fix('pending', tx('Select account or property'), 'حساب یا پراپرتی را انتخاب کنید', tx('Choose account or property'), 'انتخاب حساب یا پراپرتی');
    const last = data.items.find(row => row.key === source.key);
    if (key === 'gsc' && data.gsc_failed_at) return fix('issue', tx('Last sync failed'), 'همگام‌سازی ناموفق بود', tx('Retry sync'), 'تلاش دوباره');
    if (last?.status === 'connected') return fix('ready', tx('Live read verified'), 'خواندن داده تأیید شده', tx('Manage connection'), 'مدیریت اتصال');
    if (last && last.status !== 'not_configured') return fix('issue', tx('Check needs attention'), 'اتصال نیاز به بررسی دارد', tx('Review the result'), 'دیدن نتیجهٔ بررسی');
    if (key === 'sheets') return fix('ready', tx('Access configured'), 'دسترسی تنظیم شده', tx('Manage connection'), 'مدیریت اتصال');
    return fix('pending', tx('Live read pending'), 'خواندن داده هنوز بررسی نشده', tx('Verify access'), 'بررسی دسترسی');
  }

  async function verify() {
    setStartingCheck(true);
    try { await api(`/ws/${ws.id}/pipelines/connections-check/run`, { body: {} }); await reload(); }
    catch (e) { toast((e as Error).message, true); }
    finally { setStartingCheck(false); }
  }

  const checkStatus = <span className="small" role="status">{checkMessage} {data?.health_check?.finished_at && !checking && <a href={checkDone ? '#/reports' : '#/team/activity'}>{checkDone ? tr('Open Reports', 'باز کردن گزارش‌ها') : tr('Open Activity', 'باز کردن فعالیت‌ها')}</a>}</span>;

  function rows(keys: Service[]) {
    return <ul className="connections-list">{keys.map(key => {
      const [en, f, description, descriptionFa, Icon] = services[key];
      const info = readiness(key);
      return <li key={key}><a className="connections-row" href={`#/connections/${key}`}>
        <span className="connection-icon"><Icon aria-hidden="true" /></span>
        <span className="connections-row-copy"><strong>{tr(en, f)}</strong><small>{tr(description, descriptionFa)}</small></span>
        <span className="connections-row-state"><span className={`connection-state ${info.tone}`}>{info.text}</span><span className="connections-next">{info.next}<ChevronRight aria-hidden="true" /></span></span>
      </a></li>;
    })}</ul>;
  }

  return <div className="page connection-center" dir={fa ? 'rtl' : 'ltr'} lang={fa ? 'fa' : 'en'}>
    {overview ? <>
      <header className="page-head"><div className="grow"><h1 ref={heading} tabIndex={-1}>{tr('Connections', 'اتصال‌ها')}</h1>
        <div className="sub"><b><bdi>{ws.name}</bdi></b></div></div>
        <a className="btn" href="#/desk/new/connections"><MessageSquare aria-hidden="true" />{tr('Set up in chat', 'راه‌اندازی از چت')}</a>
      </header>
      {error && <div role="alert"><Callout tone="warn" action={<Button onClick={reload}>{tr('Retry', 'تلاش دوباره')}</Button>}>{tr('Connection status could not be loaded.', 'وضعیت اتصال‌ها بارگذاری نشد.')} {error}</Callout></div>}
      <section className="connections-work" aria-labelledby="connection-goal">
        <div className="connections-goal"><h2 id="connection-goal">{tr('What do you want to do?', 'چه کاری می‌خواهید انجام دهید؟')}</h2>
          <div className="connections-options" role="group" aria-label={tr('Work to set up', 'کار مورد نظر')}>
            {journeys.map(item => <button type="button" className="btn" key={item.id} aria-pressed={selected === item.id} onClick={() => setSelected(item.id)}>{fa ? item.fa : item.label}</button>)}
          </div>
        </div>
        <div className="connections-path">
          <h3>{tr('Start here', 'مراحل اصلی')}</h3>
          {rows(journey.required)}
          {journey.optional.length > 0 && <><h3>{tr('Add when needed', 'اتصال‌های اختیاری')}</h3>{rows(journey.optional)}</>}
        </div>
      </section>
      <section className="connections-work"><div className="connections-path"><h3>{tr('Leads and sales', 'لید و فروش')}</h3><ul className="connections-list"><li><a className="connections-row" href="#/connections/crm"><span className="connection-icon"><Database /></span>
        <span><strong>CRM</strong><small>{tr('GoHighLevel, HubSpot or Salesforce. Shows real sales in the report.', 'گوهای‌لول، هاب‌اسپات یا سیلزفورس. فروش واقعی را در ریپورت نشان می‌دهد.')}</small></span><span className="connections-next">{tr('Connect CRM', 'اتصال CRM')}<ChevronRight /></span></a></li></ul></div></section>
      <details className="connections-catalog"><summary>{tr('All services and advanced settings', 'همهٔ سرویس‌ها و تنظیمات پیشرفته')}</summary>
        <div className="connections-links">
          {(Object.keys(services) as Service[]).filter(key => key !== 'drive' && key !== 'sheets').map(key => <a href={`#/connections/${key}`} key={key}>{tr(services[key][0], services[key][1])}</a>)}
          {Object.entries(special).map(([key, title]) => <a href={`#/connections/${key}`} key={key}>{title}</a>)}
        </div>
      </details>
      <details className="connections-catalog"><summary>{tr('Optional file sources', 'منابع اختیاری فایل')}</summary>
        <div className="connections-links"><a href="#/connections/drive">{tr('Google Drive', 'گوگل درایو')}</a><a href="#/connections/sheets">{tr('Google Sheets', 'گوگل شیت')}</a></div>
      </details>
      <div className="connections-check row wrap"><span className="small muted">{tr('Already connected accounts? Verify the team can read them.', 'حساب‌ها وصل شده‌اند؟ دسترسی خواندن تیم را آزمایش کنید.')}</span>
        <ConfirmButton calm busy={checking} icon={<ShieldCheck />} text={tr('Verify account access', 'آزمایش دسترسی حساب‌ها')} label={tr(`The Integrations Engineer reads a sample from the connected accounts. ${USES_PLAN}`, 'ایجنت اتصال‌ها نمونه‌ای از دادهٔ حساب‌ها را می‌خواند. این آزمایش از سهمیهٔ مدل استفاده می‌کند.')} confirmLabel={tr('Run live check', 'اجرای آزمایش')} onConfirm={verify} />
        {checkStatus}
      </div>
    </> : <>
      <a className="connections-back" href="#/connections"><ArrowDownRight aria-hidden="true" />{tr('All connections', 'همهٔ اتصال‌ها')}</a>
      <header className="page-head"><div className="grow"><h1 ref={heading} tabIndex={-1}>{detailTitle}</h1><div className="sub"><bdi>{ws.name}</bdi></div></div>
        {isService(target) && <span className={`connection-state ${readiness(target).tone}`} role="status">{readiness(target).text}</span>}
      </header>
      {!data && error ? <div role="alert"><Callout tone="warn" action={<Button onClick={reload}>{tr('Retry', 'تلاش دوباره')}</Button>}>{error}</Callout></div> : null}
      {target === 'models' && <><ModelSourcesCard key={`sources-${ws.id}`} /><AgencyModelsCard key={ws.id} /><ModelRankingCard key={`rank-${ws.id}`} /></>}
      {target === 'chatgpt' && <Card><ChatGptSetup /></Card>}
      {target === 'claude' && <Card><ModelSignIn provider="claude" /></Card>}
      {target === 'crm' && <Card><ConnectionActionPanel target="crm" fa={fa} /></Card>}
      {target === 'composio' && <Card sub={tr('Sign in to add the Google services this workspace uses.', 'سرویس‌های گوگل مورد نیاز این فضای کاری را اضافه کنید.')}><ComposioSetup fa={fa} /></Card>}
      {target === 'website' && <Card><ConnectionActionPanel target="workspace" fa={fa} /></Card>}
      {target === 'meta-ads' && <MetaConnection fa={fa} />}
      {isGoogle(target) && (data ? <GoogleConnection key={target} target={target} data={data} fa={fa} reload={reload} verify={verify} checking={checking} /> : !error && <Loading />)}
      {target === 'tracking' && <>
        {data && !data.browser.installed && <Callout tone="warn">{tr('Install Chromium on the server or set AGENCY_BROWSER_PATH to the installed browser. The browser check here looks for the executable.', 'روی سرور Chromium نصب کنید یا مسیر مرورگر نصب‌شده را در AGENCY_BROWSER_PATH قرار دهید. این وضعیت وجود فایل اجرایی مرورگر را نشان می‌دهد.')}</Callout>}
        <Card sub={tr('Paste a public link in chat to read the page. Use this form when you need an event review.', 'برای خواندن صفحهٔ عمومی، لینک آن را در چت بفرستید. برای بررسی رویداد سایت از این فرم استفاده کنید.')}><TrackingSetup /></Card>
      </>}
      {(target === 'phone' || target === 'other') && <ConnectionDiagnostics target={target} />}
      {isGoogle(target) && checkStatus}
    </>}
  </div>;
}

export function GoogleConnectionInline({ target, fa = false, threadId }: { target: GoogleTarget; fa?: boolean; threadId?: string }) {
  const { ws, toast } = useApp();
  const { data, error, reload } = useData<ConnectionData>(`/ws/${ws.id}/connections`, ['connection', 'pipeline']);
  const [busy, setBusy] = useState(false);
  if (!data) return error ? <Callout tone="warn" action={<Button onClick={reload}>{tx('Retry')}</Button>}>{error}</Callout> : <Loading rows={2} />;
  const root = `/ws/${ws.id}`;
  return <GoogleConnection target={target} data={data} fa={fa} reload={reload} checking={busy} inline verify={async () => {
    setBusy(true);
    try {
      if (threadId) await api(`${root}/desk/threads/${threadId}/run-check`, { body: { type: 'connections' } });
      else await api(`${root}/pipelines/connections-check/run`, { body: {} });
      await reload();
    } catch (error) { toast((error as Error).message, true); }
    finally { setBusy(false); }
  }} />;
}

function GoogleConnection({ target, data, fa, reload, verify, checking, inline = false }: { target: GoogleTarget; data: ConnectionData; fa: boolean; reload: () => Promise<void>; verify: () => Promise<void>; checking: boolean; inline?: boolean }) {
  const { ws, reloadBoot, toast } = useApp();
  const tr = (en: string, f: string) => fa ? f : en;
  const source = google[target];
  const project = `/ws/${ws.id}`;
  const configured = hasGoogle(data, target);
  const saved = ws.settings[source.setting] ?? '';
  const [value, setValue] = useState(saved);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [direct, setDirect] = useState({ client_id: '', client_secret: '' });
  const properties = useData<{ siteUrl: string; permissionLevel: string }[]>(target === 'gsc' && configured ? `${project}/gsc/sites` : null, ['connection']);
  const result = data.items.find(row => row.key === source.key);
  const [en, f, description, descriptionFa] = services[target];

  async function run(key: string, action: () => Promise<unknown>, success: string) {
    setBusy(key); setError(''); setMessage('');
    try { await action(); await reload(); setMessage(success); }
    catch (e) { setError((e as Error).message); }
    finally { setBusy(''); }
  }

  return <>
    <Card title={tr('Sign in', 'ورود به حساب')} sub={tr(description, descriptionFa)}>
      <ComposioSetup toolkit={source.toolkit} fa={fa} />
      {target !== 'google-ads' && <details className="connections-disclosure"><summary>{tr('Direct Google OAuth', 'اتصال مستقیم گوگل با OAuth')}{data.google.connected ? ` · ${tr('Signed in', 'وارد شده')}` : ''}</summary>
        {data.google.connected ? <div className="row wrap"><span>{data.google.email}</span><ConfirmButton text={tr('Disconnect direct sign-in', 'قطع اتصال مستقیم')} label={tr('Remove this workspace’s direct Google sign-in?', 'اتصال مستقیم گوگل برای این فضای کاری قطع شود؟')} confirmLabel={tr('Disconnect', 'قطع اتصال')} onConfirm={() => run('disconnect', () => api(`${project}/google/disconnect`, { method: 'POST' }), tr('Direct Google sign-in removed.', 'اتصال مستقیم گوگل قطع شد.'))} /></div>
          : data.google.client ? <div className="row wrap"><a className="btn" href={`/api${project}/google/authorize`} target="_blank" rel="noreferrer"><ExternalLink />{tr('Sign in to Google', 'ورود به گوگل')}</a><Button onClick={reload}>{tr('Refresh status', 'به‌روزرسانی وضعیت')}</Button></div>
          : <form className="col connection-controls" onSubmit={e => { e.preventDefault(); void run('client', async () => { await api('/google/client', { body: direct }); setDirect({ client_id: '', client_secret: '' }); }, tr('OAuth client saved. Sign in to Google.', 'OAuth ذخیره شد. حالا وارد حساب گوگل شوید.')); }}>
            <p className="small muted">{tr('Create a Desktop OAuth client in Google Cloud and enable the APIs you use.', 'در Google Cloud یک OAuth Client از نوع Desktop بسازید و APIهای مورد نیاز را فعال کنید.')}</p>
            <div className="form-grid"><Field label="OAuth client ID"><Input dir="ltr" required value={direct.client_id} onChange={e => setDirect({ ...direct, client_id: e.target.value })} /></Field><Field label="OAuth client secret"><Input dir="ltr" type="password" autoComplete="off" required value={direct.client_secret} onChange={e => setDirect({ ...direct, client_secret: e.target.value })} /></Field></div>
            <div><Button type="submit" busy={busy === 'client'}>{tr('Save OAuth client', 'ذخیرهٔ OAuth')}</Button></div>
          </form>}
      </details>}
      {(target === 'drive' || target === 'sheets') && data.browser.interactive && <p className="small muted">{tr('For a shared link, paste it in chat. The Director can offer to open this workspace’s Google browser when sign-in is needed.', 'لینک مشترک را در چت بفرستید. اگر ورود لازم باشد، مدیر آژانس می‌تواند مرورگر گوگل همین فضای کاری را باز کند.')}</p>}
    </Card>
    {source.setting && <Card title={tr(source.label, source.fa)}>
      <form className="col connection-controls" onSubmit={e => {
        e.preventDefault();
        void run('save', async () => { const updated = await api(`/workspaces/${ws.id}`, { method: 'PUT', body: { settings: { [source.setting]: value.trim() } } }); setValue(updated.settings[source.setting] ?? ''); await reloadBoot(); }, tr('Saved for this workspace.', 'برای این فضای کاری ذخیره شد.'));
      }}>
        {target === 'gsc' && !!properties.data?.length && <Field label={tr('Properties your account can access', 'پراپرتی‌های قابل دسترس')}><Select dir="ltr" value={properties.data.some(item => item.siteUrl === value) ? value : ''} onChange={e => setValue(e.target.value)} options={[{ value: '', label: tr('Choose a property', 'یک پراپرتی انتخاب کنید') }, ...properties.data.map(item => ({ value: item.siteUrl, label: item.siteUrl }))]} /></Field>}
        {target === 'gsc' && properties.error && <p className="small muted">{tr('The property list could not be loaded. Enter the exact property below, then check access.', 'فهرست پراپرتی‌ها بار نشد. مقدار دقیق را وارد کنید و دسترسی را آزمایش کنید.')}</p>}
        <Field label={tr(source.label, source.fa)} hint={target === 'ga4' ? tr('Find it in GA4 under Admin → Property details.', 'شناسه را در بخش Admin و Property details در GA4 پیدا کنید.') : undefined}><Input dir="ltr" value={value} inputMode={target === 'ga4' ? 'numeric' : undefined} onChange={e => setValue(e.target.value)} placeholder={source.example} /></Field>
        <div><Button type="submit" disabled={value.trim() === saved} busy={busy === 'save'}>{tr('Save selection', 'ذخیرهٔ انتخاب')}</Button></div>
      </form>
    </Card>}
    <Card title={tr('Check access', 'آزمایش دسترسی')}>
      <div className="col connection-controls">
        {target === 'gsc' && data.gsc_failed_at
          ? <Callout tone="warn">{tr('The latest sync failed. Check access and retry before using the figures.', 'آخرین همگام‌سازی ناموفق بود. پیش از استفاده از آمار، دسترسی را بررسی و دوباره تلاش کنید.')} {fmt.ago(data.gsc_failed_at)}</Callout>
          : configured && result && <div><b>{result.status === 'connected' ? tr('Last live read passed', 'آخرین خواندن داده موفق بود') : tr('Last live read needs attention', 'آخرین خواندن داده نیاز به بررسی دارد')}</b><p className="small muted">{fmt.ago(result.checked_at)} {result.detail.summary}</p>{result.detail.fix && <p className="small">{result.detail.fix}</p>}</div>}
        {target==='google-ads'&&<EditAccess platform="google_ads" fa={fa}/>}
        {target === 'sheets' ? (inline ? <p>{tr('Paste a Sheets link in this chat to test access.', 'برای آزمایش، لینک شیت را در همین گفت‌وگو بفرست.')}</p>
          : <a href="#/desk">{tr('Test by pasting a Sheets link in chat', 'برای آزمایش، لینک شیت را در چت بفرستید')}</a>)
          : target === 'gsc' ? <div className="row wrap"><Button icon={<RefreshCw />} disabled={!saved || !configured} busy={busy === 'sync'} onClick={() => run('sync', () => api(`${project}/gsc/sync`, { method: 'POST' }), tr('Search Console figures updated.', 'داده‌های سرچ کنسول به‌روز شد.'))}>{tr('Verify and sync figures', 'آزمایش و همگام‌سازی داده‌ها')}</Button>{data.gsc_last_sync && <span className="small muted">{tr('Last synced', 'آخرین همگام‌سازی')} {fmt.ago(data.gsc_last_sync)}</span>}</div>
            : <div><ConfirmButton busy={checking} calm text={tr('Run live checks', 'اجرای آزمایش زنده')} label={tr(`This checks the workspace accounts. ${USES_PLAN}`, 'ایجنت دسترسی حساب‌های این فضای کاری را با مصرف سهمیهٔ مدل آزمایش می‌کند.')} confirmLabel={tr('Run check', 'اجرای آزمایش')} onConfirm={verify} /></div>}
      </div>
    </Card>
    {error && <div role="alert"><Callout tone="warn">{error}</Callout></div>}
    <span role="status" className="small">{message && `${tr(en, f)} · ${message}`}</span>
  </>;
}
