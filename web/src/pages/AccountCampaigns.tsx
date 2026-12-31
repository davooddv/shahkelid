import { isPersian } from '../i18n';
import { useState } from 'react';
import { ArrowUpRight, Bell, CalendarClock, ChevronRight, CircleAlert, CircleCheck, FilePenLine, MessagesSquare, Plug, RefreshCw, Search, Target } from 'lucide-react';
import { api, fmt, useApp, useData } from '../api';
import { Button, ConfirmButton, Drawer } from '../ui';
import '../paid.css';

type Platform = 'meta' | 'google_ads';
type Ad = { id: string; name: string; state: string; spend: number | null; results: number | null; impressions: number | null; clicks: number | null; currency: string | null; result_type?: string };
type Board = {
  account: string | null; via: string | null; off: boolean; latest?: string; drafts: number;
  watch: null | { next_at: string; last_error?: string };
  decisions: { id: string; status: string; title: string; rationale?: string; expected_impact?: string }[];
  monitoring: { pipeline_id: string; next_run_at: string }[];
  snapshot: { at: string; via: string; rows: Ad[] } | null;
};
const observed = (r: Ad) => (r.spend ?? 0) > 0 && r.results === 0;
const running = (r: Ad) => ['ACTIVE', 'ENABLED'].includes(r.state);
const age = (value: string) => Date.now() - Date.parse(value);

export function usePaid(platform: Platform) {
  const { ws } = useApp();
  return useData<Board>('/ws/' + ws.id + '/paid/' + platform, ['paid','action','workspace','connection','metrics','campaign','schedule']);
}

export function AccountCampaigns({ board, platform, overview, reload }: {
  board: Board; platform: Platform; overview?: boolean; reload: () => Promise<void>;
}) {
  const { ws, go, toast } = useApp();
  const fa = isPersian();
  const t = (en: string, f: string) => fa ? f : en;
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState('');
  const [term, setTerm] = useState('');
  const [bucket, setBucket] = useState('all');
  const [selected, setSelected] = useState<string>();
  const meta = platform === 'meta';
  const channel = meta ? 'meta' : 'google';
  const base = '/ws/' + ws.id + '/paid/' + platform;
  const snap = board.snapshot;
  const rows = snap?.rows ?? [];
  const selectedRow = rows.find(r => r.id === selected);
  const ready = !!board.account && !!board.via;
  const stale = snap && age(snap.at) >= 86400000;
  const flagged = rows.filter(observed);
  const filtered = rows.filter(r => (bucket === 'all' || (bucket === 'running' ? running(r) : observed(r))) &&
    (r.name + ' ' + r.id).toLowerCase().includes(term.toLowerCase().trim()));
  const currency = String(ws.settings.currency ?? '').trim().toUpperCase();
  const codes = [...new Set(rows.flatMap(r=>r.currency ? [r.currency] : []))];
  const mismatch = !!currency && codes.some(c=>c!==currency);
  const limits = ws.settings.guardrails ?? {};
  const event = String(ws.settings.ads_conversion_event ?? '').trim();
  const reviewItems = [
    {label:t('Conversion event','رویداد تبدیل'),value:event || t('Specify the goal','هدف را مشخص کن'),ok:!!event,path:'ads'},
    {label:t('Currency','واحد پول'),value:mismatch ? currency+' ≠ '+codes.join(', ') : currency || t('Set currency','تعیین واحد پول'),ok:/^[A-Z]{3}$/.test(currency)&&!mismatch,path:'business'},
    {label:t('Daily budget cap','سقف بودجهٔ روزانه'),value:limits.max_daily_budget>0 ? fmt.n(limits.max_daily_budget,2)+' '+currency : t('No limit set','بدون سقف'),ok:limits.max_daily_budget>0,path:'limits'},
    {label:t('Max change per step','حد تغییر در هر مرحله'),value:limits.max_budget_change_pct>0 ? limits.max_budget_change_pct+'%' : t('No limit set','بدون محدودیت'),ok:limits.max_budget_change_pct>0,path:'limits'},
  ];
  const gaps = reviewItems.filter(x=>!x.ok).length;
  const money = (v: number | null, code?: string | null) => v == null ? '—' :
    code ? fmt.money(v, code, 2) : fmt.n(v, 2);
  const costPer = (r: Ad) => money(r.spend != null && r.results ? r.spend/r.results : null, r.currency);
  const results = meta ? t('Results','نتیجه') : t('Conversions','تبدیل');
  const review = (id = '') => go('/desk/review/' + ws.id + '/' + channel + (id ? '/' + id : ''));
  const setup = meta ? '/meta/connection' : '/connections/google-ads';
  const change = async (type: 'sync' | 'watch') => {
    setBusy(true); setFailure('');
    try {
      await api(base + '/' + type, type === 'sync' ? { method:'POST' } : { method:'PUT',body:{ enabled: !board.watch } });
      await reload();
      toast(type === 'sync' ? t('Campaign list refreshed','فهرست کمپین‌ها به‌روز شد') : t('Daily check updated','پایش روزانه به‌روز شد'));
    } catch (e) { setFailure(fa ? (type === 'sync' ? 'دریافت فهرست کامل این حساب ناموفق بود. اطلاعات ذخیره‌شده تغییری نکرد.' : 'پایش تغییر نکرد. ابتدا فهرست کمپین‌ها را به‌روز کن.') : (e as Error).message); }
    finally { setBusy(false); }
  };
  const button = ready
    ? <Button variant="primary" icon={<RefreshCw />} className="pa-refresh" busy={busy} onClick={() => change('sync')}>{t('Refresh campaigns','دریافت کمپین‌ها')}</Button>
    : <Button variant="primary" icon={<Plug />} onClick={() => go(setup)}>{board.off ? t('Review permissions','بررسی مجوزها') : t('Set up account','تنظیم حساب')}</Button>;
  const inspect = overview && ready ? <Button icon={<MessagesSquare />} onClick={() => review()}>{t('Ask for a review','درخواست تحلیل')}</Button> : null;
  const states: Record<string,string> = { ACTIVE:'فعال', ENABLED:'فعال', PAUSED:'متوقف', DELETED:'حذف‌شده', ARCHIVED:'بایگانی', UNKNOWN:'نامشخص', proposed:'منتظر تأیید', approved:'تأیید شده', failed:'ناموفق', executing:'در حال اجرا' };
  const state = (r: Ad) => <span className={'pa-state ' + (running(r) ? 'running' : '')}>{fa && states[r.state] || r.state.replaceAll('_',' ').toLowerCase()}</span>;
  const summary = !ready ? (board.off ? t('Reading is disabled','دسترسی خواندن غیرفعال است') : !board.via ? t('Connect this ad account','حساب تبلیغاتی را متصل کن') : t('Select the ad account','حساب تبلیغاتی را انتخاب کن'))
    : !snap ? t('Get the first campaign report','اولین گزارش کمپین‌ها را دریافت کن')
    : stale ? t('Refresh before deciding','قبل از تصمیم‌گیری داده‌ها را به‌روز کن')
    : flagged.length ? t(flagged.length + (flagged.length === 1 ? ' campaign' : ' campaigns') + ' with spend and no reported results',flagged.length + ' کمپین با هزینه و صفر نتیجهٔ ثبت‌شده')
    : t('Campaign performance','عملکرد کمپین‌ها');
  const description = !ready ? t('Read access is needed to show the campaigns in this account. Local briefs are separate.', 'برای نمایش کمپین‌های حساب، دسترسی خواندن لازم است. پیش‌نویس‌های محلی جدا هستند.')
    : !snap ? t('Fetch seven days of spend and results. This check cannot change ads.', 'هزینه و نتایج هفت روز را دریافت کن. این بررسی فقط خواندنی است.')
    : stale ? t('This snapshot is over a day old.','از دریافت این گزارش بیش از یک روز گذشته است.')
    : flagged.length ? t('Check tracking and the conversion delay before changing budget.', 'پیش از تغییر بودجه، ثبت تبدیل و تأخیر گزارش را بررسی کن.')
    : t('Last 7 days reported by the provider. A dash means no value was returned.', 'هفت روز طبق گزارش سرویس. خط تیره یعنی مقدار گزارش نشده است.');
  const track = board.watch;
  return <section className="pa-board" dir={fa ? 'rtl' : 'ltr'}>
    <div className="pa-callout">
      <span className="pa-emblem">{!ready ? <Plug /> : !snap ? <RefreshCw /> : stale || flagged.length ? <CircleAlert /> : <CircleCheck />}</span>
      <div className="grow">
        <h2>{summary}</h2><p>{description}</p>
        <div className="pa-byline">
          {board.account && <bdi>{t('Account','حساب')} {board.account}</bdi>}
          {snap && <span><bdi>{snap.via}</bdi> · {fa ? new Date(snap.at).toLocaleString('fa-IR',{dateStyle:'medium',timeStyle:'short'}) : fmt.dateTime(snap.at)}</span>}
          {!snap && board.latest && <span>{t('Last account stats','آخرین آمار حساب')} · {fmt.date(board.latest)}</span>}
        </div>
      </div>
      <div className="row wrap">{inspect}{button}</div>
    </div>
    {failure && <div role="alert" className="pa-error">{failure} <a href={'#'+setup}>{t('Check connection','بررسی اتصال')}</a></div>}
    {mismatch && <div role="alert" className="pa-error">{t('Workspace and account currencies differ. Check the currency before any budget decision.','واحد پول حساب با تنظیمات پروژه متفاوت است. پیش از تغییر بودجه آن را بررسی کن.')} <a href="#/settings/business">{t('Review currency','بررسی واحد پول')}</a></div>}
    {snap && rows.some(r=>r.spend!=null&&!r.currency) && <p>{t('The provider omitted currency for some amounts. Confirm the currency in the ad account.','سرویس واحد پول بعضی مبالغ را برنگرداند. واحد پول را در حساب تبلیغاتی بررسی کن.')}</p>}
    {overview && <section className="pa-prep">
      <header><h3>{t('Before changing budget','پیش از تغییر بودجه')}</h3>
        <span>{gaps ? t(gaps+' to review',gaps+' مورد برای بررسی') : t('Settings recorded','تنظیمات ثبت شده')}</span></header>
      <div>{reviewItems.map(item=><a key={item.label} href={'#/settings/'+item.path} className={item.ok?'':'missing'}>
        {item.ok ? <CircleCheck/> : <CircleAlert/>}
        <span>{item.label}<b dir="auto">{item.value}</b></span><ChevronRight/>
      </a>)}</div>
      <p>{t('Confirm the event is recording and check attribution delay in the ad account.', 'ثبت واقعی رویداد و تأخیر گزارش تبدیل را در حساب تبلیغاتی بررسی کن.')}</p>
    </section>}
    {board.decisions.length > 0 && <div className="pa-decisions"><h3>{t('Decisions and follow-up','تصمیم‌ها و پیگیری')} · {board.decisions.length}</h3>
      {board.decisions.map(d => <a key={d.id} href={'#/approvals/' + (d.status === 'executing' ? 'approved' : d.status) + '/' + channel + '/' + d.id}>
        <div className="grow"><b dir="auto">{d.title}</b><p dir="auto">{d.rationale}</p>
          {d.expected_impact && <small>{t('Expected impact','اثر مورد انتظار')} · <bdi>{d.expected_impact}</bdi></small>}</div>
        <span>{fa && states[d.status] || d.status}</span><ArrowUpRight /></a>)}</div>}
    {!overview && snap && <div className="pa-list">
      <div className="pa-toolbar">
        <div className="pa-filters">{[
          ['all',t('All','همه'),rows.length],['running',t('Enabled','فعال'),rows.filter(running).length],
          ['flagged',t('Spend without results','هزینه بدون نتیجه'),flagged.length],
        ].map(([id,label,n]) => <button key={id} aria-pressed={bucket===id} onClick={() => setBucket(String(id))}>{label} <small>{n}</small></button>)}</div>
        <label className="pa-search"><Search /><input type="search" dir="auto" placeholder={t('Find a campaign','جست‌وجوی کمپین')} aria-label={t('Find a campaign','جست‌وجوی کمپین')} value={term} onChange={e => setTerm(e.target.value)} /></label>
      </div>
      <div className="pa-grid pa-labels"><span>{t('Campaign','کمپین')}</span><span>{t('Spend','هزینه')}</span><span>{results}</span><span>{t('Cost / result','هزینهٔ هر نتیجه')}</span><span /></div>
      {filtered.map(r => <button key={r.id} className="pa-grid pa-ad" onClick={() => setSelected(r.id)}>
        <span className="pa-name"><b dir="auto">{r.name}</b><span>{state(r)} <bdi>{r.id}</bdi></span></span>
        <span><small>{t('Spend','هزینه')}</small>{money(r.spend,r.currency)}</span>
        <span className={observed(r) ? 'pa-flag' : ''}><small>{results}</small>{fmt.n(r.results,2)}</span>
        <span><small>{t('Cost / result','هزینهٔ نتیجه')}</small>{costPer(r)}</span>
        <ChevronRight />
      </button>)}
      {!filtered.length && <p className="pa-none">{rows.length ? t('No matching campaigns.','موردی پیدا نشد.') : t('No campaigns returned for this period.','در این بازه کمپینی گزارش نشد.')}</p>}
    </div>}
    <div className="pa-links">
      {overview && snap && <button onClick={() => go('/'+channel+'/campaigns')}><ArrowUpRight />{t('View campaigns','دیدن کمپین‌ها')} · {rows.length}</button>}
      <button onClick={() => go('/'+channel+'/briefs')}><FilePenLine />{t('Local briefs','پیش‌نویس‌های محلی')} · {board.drafts}</button>
      {!overview && <button onClick={() => go('/settings/ads')}><Target />{event || t('Set conversion goal','تعیین هدف تبدیل')}</button>}
      <button onClick={() => go('/team/schedules')}><CalendarClock />{board.monitoring.length ? t('Scheduled reviews','بررسی‌های فعال')+' · '+board.monitoring.length : t('Schedule a review','زمان‌بندی تحلیل')}</button>
    </div>
    {(snap || track) && <div className="pa-watch"><Bell /><div className="grow">
      <b>{track ? t('Daily account check on','پایش روزانه روشن است') : t('Check this account daily','پایش روزانهٔ حساب')}</b>
      <p>{track ? t('Next check','بررسی بعدی')+' · '+fmt.dateTime(track.next_at)
        : t('Refresh every 24 hours and post a summary in chat. No model tokens or ad edits.','هر ۲۴ ساعت فهرست را به‌روز می‌کند و خلاصه را بدون مصرف توکن و تغییر تبلیغ به چت می‌فرستد.')}</p>
      {track?.last_error && <small className="pa-flag">{t('Last refresh failed. Check access.','آخرین بررسی ناموفق بود. دسترسی را بررسی کن.')}</small>}
    </div><ConfirmButton disabled={busy || (!track && (!ready || !!stale))} calm label={track ? t('Stop the daily check?','پایش متوقف شود؟') : t('Read and report every 24 hours?','هر ۲۴ ساعت بررسی شود؟')}
      text={track ? t('Turn off','خاموش') : t('Turn on','روشن')} confirmLabel={t('Confirm','تأیید')} onConfirm={() => change('watch')} /></div>}
    {selectedRow && <Drawer dir={fa ? 'rtl' : 'ltr'} title={selectedRow.name} sub={selectedRow.id} onClose={() => setSelected(undefined)}>
      <div className="pa-detail">{state(selectedRow)}
        <p>{t('Provider snapshot · 7 days','گزارش هفت‌روزهٔ سرویس')} · {fmt.dateTime(snap?.at)}</p>
        {selectedRow.result_type && <p>{t('Reported result','نوع نتیجهٔ گزارش‌شده')} · <bdi style={{overflowWrap:'anywhere'}}>{selectedRow.result_type === 'actions:lead' ? t('Lead','سرنخ') : selectedRow.result_type}</bdi></p>}
        {[[t('Spend','هزینه'),money(selectedRow.spend,selectedRow.currency)],[results,fmt.n(selectedRow.results,2)],
          [t('Cost per result','هزینهٔ هر نتیجه'),costPer(selectedRow)],[t('Impressions','نمایش'),fmt.n(selectedRow.impressions)],
          [meta ? t('Link clicks','کلیک لینک') : t('Clicks','کلیک'),fmt.n(selectedRow.clicks)]].map(([label,v]) => <div key={label}><span>{label}</span><bdi>{v}</bdi></div>)}
        {observed(selectedRow) && <p>{t('Spend was recorded without results. Check the conversion event and attribution window first.', 'هزینه ثبت شده و نتیجه صفر است. ابتدا رویداد تبدیل و بازهٔ انتساب را بررسی کن.')}</p>}
        <Button variant="primary" icon={<MessagesSquare />} onClick={() => review(selectedRow.id)}>{t('Review in chat','بررسی در چت')}</Button>
      </div>
    </Drawer>}
  </section>;
}
