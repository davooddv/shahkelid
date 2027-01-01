import { tx } from './i18n';
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CalendarClock, ChartNoAxesCombined, MessagesSquare, Moon, Plug, SlidersHorizontal, Sun, Users } from 'lucide-react';
import { AppCtx, api, inPersian, useData, useLive, useOffline, type Boot } from './api';
import { chooseLanguage, setPersian, wantsPersian, type PanelLanguage } from './i18n';

function OfflineBar() {
  const off = useOffline();
  if (!off) return null;
  return <div className="offline-bar" role="alert"><b>{tx('Connection to Shahkelid was lost.')}</b>{tx(' The panel will reconnect automatically.')}</div>;
}
import { DeptMark, Loading } from './ui';
import { WorkspaceMenu } from './Workspaces';
import { PageGuard } from './PageGuard';
import Approvals from './pages/Approvals';
import Desk from './pages/Desk';
import { BusinessList, type Business } from './pages/BusinessDesk';

const Seo = lazy(() => import('./pages/Seo'));
const Paid = lazy(() => import('./pages/Paid'));
const Reports = lazy(() => import('./pages/Agency').then(module => ({ default: module.Reports })));
const Team = lazy(() => import('./pages/Agency').then(module => ({ default: module.Team })));
const Automations = lazy(() => import('./pages/Automations'));
const Connections = lazy(() => import('./pages/Connections'));
const Settings = lazy(() => import('./pages/Setup').then(module => ({ default: module.Settings })));

const parse = () => {
  const route = (location.hash.replace(/^#\/?/, '') || 'desk').split('/').filter(Boolean);
  if (route[0] === 'approvals' && route[1] === 'all') {
    history.replaceState(null, '', '#/desk');
    return ['desk'];
  }
  // Old addresses keep working: the office and the activity log are now one view on the Team page.
  if (['hq', 'overview', 'activity'].includes(route[0])) {
    history.replaceState(null, '', '#/team/activity');
    return ['team', 'activity'];
  }
  if (route[0] === 'schedules' || (route[0] === 'team' && route[1] === 'schedules')) {
    history.replaceState(null, '', '#/automations');
    return ['automations'];
  }
  return route;
};

/** Language and light or dark, one tap each. On a phone the same two controls sit beside the business menu. */
function Appearance({ fa, dark, onLanguage, onDark }: { fa: boolean; dark: boolean; onLanguage: (language: PanelLanguage) => void; onDark: (dark: boolean) => void }) {
  const themeLabel = dark ? (fa ? 'حالت روشن' : 'Light mode') : (fa ? 'حالت تیره' : 'Dark mode');
  return <div className="appearance">
    <div className="lang-switch" role="group" aria-label={fa ? 'زبان پنل' : 'Panel language'} dir="ltr">
      <button type="button" lang="fa" aria-pressed={fa} aria-label="فارسی" title="فارسی" onClick={() => onLanguage('fa')}>فا</button>
      <button type="button" lang="en" aria-pressed={!fa} aria-label="English" title="English" onClick={() => onLanguage('en')}>EN</button>
    </div>
    <button type="button" className="icon-btn theme-btn" aria-label={themeLabel} title={themeLabel} onClick={() => onDark(!dark)}>{dark ? <Sun aria-hidden /> : <Moon aria-hidden />}</button>
  </div>;
}

export default function App() {
  const [rawBoot, setBoot] = useState<Boot | null>(null);
  const [bootError, setBootError] = useState('');
  const [wsId, setWsId] = useState(() => localStorage.getItem('agency.ws') ?? '');
  const [route, setRoute] = useState(parse);
  const [toasts, setToasts] = useState<{ id: number; msg: string; bad?: boolean }[]>([]);
  const [theme, setTheme] = useState<string>(() => localStorage.getItem('agency.theme') ?? 'system');
  const [dark, setDark] = useState(() => document.documentElement.dataset.theme === 'dark');
  const [, setLanguage] = useState<PanelLanguage | null>(null);
  const [live, setLive] = useState(0);

  const activeRuns = useRef(new Set<string>());
  const bootRequest = useRef(0);
  const duringBoot = useRef<Map<string,boolean> | null>(null);
  const reloadBoot = useCallback(async () => {
    const request=++bootRequest.current;
    const changes=new Map<string,boolean>();
    duringBoot.current=changes;
    try {
      const b=await api<Boot>('/bootstrap');
      if(request!==bootRequest.current)return;
      const ids=new Set<string>([...b.engine.running,...b.engine.queued]);
      changes.forEach((working,id)=>working?ids.add(id):ids.delete(id));
      activeRuns.current=ids;
      setLive(ids.size); setBootError(''); setBoot(b);
    } catch(e) {
      if(request===bootRequest.current)setBootError((e as Error).message);
    } finally {
      if(request===bootRequest.current)duringBoot.current=null;
    }
  }, []);
  useEffect(() => { reloadBoot(); const f = () => setRoute(parse()); window.addEventListener('hashchange', f); return () => window.removeEventListener('hashchange', f); }, [reloadBoot]);
  useEffect(() => {
    const mq = matchMedia('(prefers-color-scheme: dark)');
    const apply = () => { const next = theme === 'system' ? (mq.matches ? 'dark' : 'light') : theme; document.documentElement.dataset.theme = next; setDark(next === 'dark'); };
    apply(); localStorage.setItem('agency.theme', theme); mq.addEventListener('change', apply); return () => mq.removeEventListener('change', apply);
  }, [theme]);
  const speak = (next: PanelLanguage) => { chooseLanguage(next); setLanguage(next); };
  // “Dark mode” or “switch the panel to English” written in the chat changes this browser only.
  useEffect(() => {
    const apply = (e: Event) => { const look = (e as CustomEvent<{ language?: PanelLanguage; theme?: string }>).detail; if (look.language) speak(look.language); if (look.theme) setTheme(look.theme); };
    window.addEventListener('agency:appearance', apply); return () => window.removeEventListener('agency:appearance', apply);
  }, []);
  const more = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const mobile = matchMedia('(max-width: 720px)');
    const sync = () => { if (more.current) more.current.open = !mobile.matches; };
    sync();
    mobile.addEventListener('change', sync);
    return () => mobile.removeEventListener('change', sync);
  }, [rawBoot != null]);
  useLive((e) => {
    if (e.type === 'run' && typeof e.id==='string' && typeof e.status==='string') {
      const working=e.status==='queued'||e.status==='running';
      duringBoot.current?.set(e.id,working);
      if(working)activeRuns.current.add(e.id);
      else activeRuns.current.delete(e.id);
      setLive(activeRuns.current.size);
    }
    if (e.type === 'workspace' || e.type === '__online') void reloadBoot();
  });

  const toast = useCallback((msg: string, bad?: boolean) => { const id = Date.now() + Math.random(); setToasts((t) => [...t, { id, msg: tx(msg), bad }]); setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), bad ? 7000 : 3800); }, []);
  const go = useCallback((path: string) => { location.hash = path; }, []);
  const setWs = useCallback((id: string, path?: string) => {
    localStorage.setItem('agency.ws', id);
    setWsId(id);
    const [page,sub,linked] = parse();
    const next = path ?? (page === 'reports' && sub === 'live' && linked?.startsWith('ws_') ? '/reports/live/'+id : page === 'reports' && sub === 'business' ? '/reports' : page === 'desk' ? '/desk' :
      (['meta','google'].includes(page) && sub === 'campaigns' && linked ? '/'+page+'/campaigns' : ''));
    if (next) { location.hash = next; setRoute(parse()); }
  }, []);

  const deskBusiness = route[0] === 'desk' && (route[1] === 'business' || route[1] === 'review');
  const paidBusiness = (['meta','google'].includes(route[0]) && route[1] === 'campaigns' ||
    route[0]==='reports' && ['business','live'].includes(route[1])) && route[2]?.startsWith('ws_');
  const linkedWorkspace = deskBusiness || paidBusiness ? rawBoot?.workspaces.find(w => w.id === route[2]) : undefined;
  const linkedId = linkedWorkspace?.id;
  useEffect(() => {
    if (!linkedId) return;
    localStorage.setItem('agency.ws', linkedId);
    setWsId(linkedId);
  }, [linkedId]);
  const ws = linkedWorkspace ?? rawBoot?.workspaces.find((w) => w.id === wsId) ?? rawBoot?.workspaces[0];
  const fa = wantsPersian(ws?.settings?.locale);
  setPersian(fa);
  useEffect(() => { document.documentElement.lang = fa ? 'fa' : 'en'; }, [fa]);
  const boot = useMemo(() => fa && rawBoot ? inPersian(rawBoot) : rawBoot, [fa, rawBoot]);
  const portfolio = route[0] === 'desk' && (!route[1] || route[1] === 'chat');
  const businesses = useData<Business[]>(portfolio || deskBusiness || (route[0]==='desk' && route[1]==='new')
    ? '/desk/businesses' : null, ['pipeline','run','action','report','workspace','schedule','paid','metrics']);

  if (bootError) return <div className="empty" style={{ margin: '18vh auto' }}><div className="t">{tx('The panel cannot reach its server')}</div><p>{bootError}</p><button className="btn" onClick={reloadBoot}>{tx('Retry')}</button></div>;
  if (!boot || !ws) return <div style={{ maxWidth: 520, margin: '20vh auto' }}><Loading rows={5} /></div>;
  const page = route[0];
  const tr = (en: string, f: string) => fa ? f : en;
  const item = (path: string, label: string, Icon: any, count?: number) => <a className={`nav-item ${page === path ? 'on' : ''}`} href={`#/${path}`} aria-current={page === path ? 'page' : undefined}><Icon />{label}{count ? <span className="nav-count" aria-label={tx`${count} waiting`}>{count}</span> : null}</a>;
  const dept = (path: string, label: string) => <a className={`nav-item dept ${page === path ? 'on' : ''}`} data-dept={path} href={`#/${path}`} aria-current={page === path ? 'page' : undefined}><DeptMark dept={path} size="sm" />{label}</a>;
  const appearance = <Appearance fa={fa} dark={dark} onLanguage={speak} onDark={next => setTheme(next ? 'dark' : 'light')} />;
  const known = ['desk', 'seo', 'meta', 'google', 'approvals', 'team', 'reports', 'automations', 'connections', 'settings'].includes(page);

  return <AppCtx.Provider value={{ boot, ws, setWs, reloadBoot, toast, go, route }}><BusinessList.Provider value={businesses}>
    <div className="shell" dir={fa ? 'rtl' : 'ltr'}>
      <nav className="side" aria-label={tr('Main', 'ناوبری اصلی')}>
        <div className="side-workspace"><div className="brand"><img className="brand-mark" src="/favicon.svg" alt="" /><div className="brand-name">Shahkelid</div></div><WorkspaceMenu /></div>
        <div className="side-primary">
          <div className="nav-jobs">
            <a className={`nav-job job-desk ${page === 'desk' ? 'on' : ''}`} href="#/desk" aria-current={page === 'desk' ? 'page' : undefined}>
              <span className="ic" aria-hidden><MessagesSquare /></span><span className="tx"><b>{tr('Agency Director', 'مدیر آژانس')}</b>
                <span>{tr('Chat and delegate work', 'گفت‌وگو و واگذاری کار')}</span></span></a>
          </div>
          {item('reports', tr('Report', 'ریپورت'), ChartNoAxesCombined)}
          {item('automations', tr('Automations', 'کارهای خودکار'), CalendarClock)}
          {item('connections', tr('Connections', 'اتصال‌ها'), Plug)}
        </div>
        <details className="nav-more" ref={more} onKeyDown={e => { if (e.key === 'Escape' && e.currentTarget.open) { e.currentTarget.open = false; e.currentTarget.querySelector('summary')?.focus(); } }}>
          <summary>{tr('More', 'بیشتر')}</summary>
          <div className="nav-more-links" onClick={e => { if ((e.target as HTMLElement).closest('a') && matchMedia('(max-width: 720px)').matches && more.current) more.current.open = false; }}>
            {dept('meta', 'Meta Ads')}
            {dept('google', 'Google Ads')}
            {dept('seo', 'SEO')}
            {item('team', tr('Team and activity', 'تیم و فعالیت'), Users)}
            {item('settings', tr('Settings', 'تنظیمات'), SlidersHorizontal)}
          </div>
        </details>
        <div className="side-foot">
          {appearance}
        </div>
      </nav>
      <div className="topbar"><a className="working-now" href="#/team/activity"><span className={`pulse ${live ? 'live' : ''}`} />{live ? tr(`${live} ${live === 1 ? 'agent' : 'agents'} working`, `${live} ایجنت مشغول کار`) : tr('All agents idle', 'کاری در حال اجرا نیست')}</a>{appearance}</div>
      <main className="main" key={ws.id} dir={fa ? 'rtl' : undefined}><OfflineBar />
        <PageGuard key={page}><Suspense fallback={<div className="page"><Loading rows={2} /></div>}>
        {page === 'desk' && (deskBusiness && !linkedWorkspace
          ? <div className="page"><div className="empty"><div className="t">{tr('Business not found', 'کسب‌وکار پیدا نشد')}</div>
            <a className="btn primary" href="#/desk">{tr('All businesses', 'همهٔ کسب‌وکارها')}</a></div></div>
          : <Desk />)}
        {page === 'seo' && <Seo />}
        {paidBusiness && !linkedWorkspace && <div className="page">{tr('Business not found', 'کسب‌وکار پیدا نشد')}</div>}
        {page === 'meta' && (!paidBusiness || linkedWorkspace) && <Paid platform="meta" key="meta" />}
        {page === 'google' && (!paidBusiness || linkedWorkspace) && <Paid platform="google_ads" key="google" />}
        {page === 'approvals' && <Approvals />}
        {page === 'team' && <Team />}
        {page === 'reports' && (!paidBusiness || linkedWorkspace) && <Reports />}
        {page === 'automations' && <Automations />}
        {page === 'connections' && <Connections />}
        {page === 'settings' && <Settings />}
        {!known && <div className="page"><div className="empty"><div className="t">{tx('That page does not exist')}</div><p>{tx('The address may be mistyped.')}</p><a className="btn primary" href="#/desk">{tx('Back to Agency Director')}</a></div></div>}
        </Suspense></PageGuard>
      </main>
    </div>
    <div className="toasts" role="status" aria-live="polite">{toasts.map((t) => <div key={t.id} className={`toast ${t.bad ? 'bad' : ''}`}>{t.msg}</div>)}</div>
  </BusinessList.Provider></AppCtx.Provider>;
}
