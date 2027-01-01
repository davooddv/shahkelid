import { useState } from 'react';
import { ArrowUpRight, Square, Volume2 } from 'lucide-react';
import { api, useApp } from '../api';
import { businessChat } from '../desk-target';
import { Button, Markdown } from '../ui';
import { weekdayName } from '../shared';
import { DeskMessageSetup, isMetaTurn } from '../DeskMessageSetup';
import { ChatDecisions, latestDecisions, type DecisionGroup } from './BusinessDesk';

type Control = { status: 'pending' | 'applied' | 'dismissed' | 'expired'; title: string; fields: { field: string; before: unknown; after: unknown }[] };
type FeedRow = { id: number; thread_id: string; workspace_id: string; name: string; role: string; text: string; ts: string;
  meta: { panel_control?: Control; decision_groups?: DecisionGroup[]; scope?: string; status?: string; model?: string; tokens?: { input: number; output: number };
    lang?: 'fa' | 'en'; access?: string[]; stopped?: string; local?: boolean; choices?: string[]; setup?: string; toolkit?: string; item_id?: string; retry_model_for?: number;
    googleBrowser?: string; kind?: string; pipeline_id?: string; pipeline_run_id?: string; report_id?: string; build_action?: string; meta_status?: string; copy_choices?: boolean; stage_parent?: boolean;
    delegated?: { business_id: string; name: string; thread_id?: string; error?: string }[] } };
export type { FeedRow };
export type DirectorWork = { id: string; thread_id: string; name: string; title: string; started_at: string;
  stage_started_at?: string; completed_steps?: number; pipeline_id?: string;
  step: number; total: number; revision: boolean; agent_id?: string; agent?: string; status: 'running' | 'queued' | 'preparing' };
export type DirectorFeed = { more?: boolean; scope?: string[]; recent: FeedRow[]; work?: DirectorWork[]; busy: { id: string; workspace_id: string; name: string; partial?: string; step?: string }[] };

type Target = { metric: string; target: number | null; days: number };
const metrics: Record<string, [string, string]> = { results: ['ad results', 'نتیجهٔ تبلیغات'], leads: ['leads', 'لید'], sales: ['sales', 'فروش'], revenue: ['revenue', 'درآمد'],
  roas: ['paid ROAS', 'بازده تبلیغات'], organic: ['organic clicks', 'کلیک ارگانیک'], cpl: ['cost per lead', 'هزینهٔ هر لید'] };
const targetText = (t: Target, fa: boolean) => [t.target?.toLocaleString(fa ? 'fa-IR' : 'en-US'), metrics[t.metric]?.[fa ? 1 : 0] ?? t.metric,
  fa ? `در ${t.days.toLocaleString('fa-IR')} روز` : `in ${t.days} days`].filter(Boolean).join(' ');

export function PanelChangeCard({ control, id, path, fa, reload }: {
  control: Control; id: number; path: string; fa: boolean; reload: () => void | Promise<void>;
}) {
  const { toast, reloadBoot } = useApp();
  const [busy, setBusy] = useState('');
  const value = (raw: unknown) => Array.isArray(raw) ? raw.join('، ') : typeof raw === 'boolean'
    ? raw ? (fa ? 'فعال' : 'On') : (fa ? 'غیرفعال' : 'Off') : raw == null || raw === '' ? '—'
    : typeof raw === 'object' ? targetText(raw as Target, fa) : typeof raw === 'number' ? raw.toLocaleString(fa ? 'fa-IR' : 'en-US') : String(raw);
  const shown = (field: string, raw: unknown) => field === 'weekday' && typeof raw === 'number' ? weekdayName(raw, fa) : value(raw);
  const fields: Record<string, [string, string]> = {
    name: ['Name', 'نام'], goal: ['Goal', 'هدف'], focus: ['Focus', 'تمرکز'], notes: ['Notes', 'یادداشت'],
    aliases: ['Spoken names', 'نام‌های جایگزین'], enabled: ['Enabled', 'فعال'], every_days: ['Repeat every (days)', 'فاصلهٔ تکرار (روز)'],
    at_time: ['Time', 'ساعت'], weekday: ['Day of the week', 'روز هفته'], agency_model: ['Connection mode', 'روش اتصال'], model_plan: ['Model plan', 'طرح مدل'], status: ['Status', 'وضعیت'],
    site_url: ['Website', 'سایت'], market: ['Market', 'بازار'], currency: ['Currency', 'واحد پول'], locale: ['Language and region', 'زبان و منطقه'],
    target_cpl: ['Target cost per lead', 'هزینهٔ هدف هر سرنخ'], max_daily_budget: ['Daily budget cap per campaign', 'سقف بودجهٔ روزانهٔ هر کمپین'],
    max_budget_change_pct: ['Largest budget change per step (%)', 'حداکثر درصد تغییر بودجه در هر مرحله'],
    alert_spend_pct: ['Spend alert (%)', 'هشدار هزینه (٪)'], alert_cost_pct: ['Cost alert (%)', 'هشدار هزینهٔ هر نتیجه (٪)'],
    alert_min_results: ['Results needed before judging', 'حداقل نتیجه برای قضاوت'], ads_spend_plan: ['Spend plan', 'برنامهٔ هزینه'],
    ads_conversion_event: ['Conversion event', 'رویداد تبدیل'], ads_lead_quality: ['Lead quality', 'کیفیت سرنخ'],
    target_postcodes: ['Target postcodes', 'کدپستی‌های هدف'], report_target: ['Report target', 'هدف ریپورت'],
    title: ['Name', 'نام کار'], instruction: ['Task', 'کار'],
    skill_name: ['Skill', 'مهارت'], description: ['When to use it', 'کاربرد'], instructions: ['Instructions', 'دستورالعمل'],
  };
  const submit = async (decision: 'confirm' | 'dismiss') => {
    setBusy(decision);
    try { await api(`${path}/controls/${id}`, { body: { decision } }); await reload(); await reloadBoot(); }
    catch (error) { toast((error as Error).message, true); await reload(); }
    finally { setBusy(''); }
  };
  return <section className="dk-panel-change" dir={fa ? 'rtl' : 'ltr'}>
    <strong dir="auto">{fa ? ({ 'Business profile': 'مشخصات کسب‌وکار', 'Business settings': 'تنظیمات کسب‌وکار', 'Model routing': 'انتخاب مدل' } as Record<string, string>)[control.title] ?? control.title.replace(/^New automation(?=$|:)/, 'کار خودکار جدید').replace(/^Automation(?=:)/, 'کار خودکار').replace(/^Delete automation(?=:)/, 'حذف کار خودکار') : control.title}</strong>
    <dl>{control.fields.filter(field => JSON.stringify(field.before) !== JSON.stringify(field.after)).map(field => <div key={field.field}>
      <dt>{fields[field.field]?.[fa ? 1 : 0] ?? field.field}</dt><dd><del dir="auto">{shown(field.field, field.before)}</del><span aria-hidden>{fa ? ' ← ' : ' → '}</span><bdi>{shown(field.field, field.after)}</bdi></dd>
    </div>)}</dl>
    {control.status === 'pending' ? <>
      <div className="row wrap"><Button variant="primary" busy={busy === 'confirm'} disabled={!!busy} onClick={() => submit('confirm')}>{fa ? 'تأیید تغییر' : 'Confirm change'}</Button>
        <Button busy={busy === 'dismiss'} disabled={!!busy} onClick={() => submit('dismiss')}>{fa ? 'کنار گذاشتن' : 'Dismiss'}</Button></div>
      <span className="small muted">{fa ? 'برای تأیید صوتی بگو «تأیید تغییر».' : 'To confirm by voice, say “confirm change”.'}</span>
    </> : <span className="small muted">{control.status === 'applied' ? (fa ? 'ثبت شد' : 'Saved')
      : control.status === 'expired' ? (fa ? 'منقضی شد' : 'Expired') : (fa ? 'کنار گذاشته شد' : 'Dismissed')}</span>}
  </section>;
}

export function PortfolioFeed({ data, reply, fa, reload, speak, onReport }: { data: DirectorFeed | null; reply: string; fa: boolean;
  reload: () => Promise<void>; speak?: (text: string) => void; onReport: (id: string) => void }) {
  const { toast } = useApp();
  if (!reply && !data?.busy.length && !data?.recent.length) return null;
  const header = (name: string, id: string, thread: string) =>
    <a className="dk-feed-business" href={'#' + businessChat(id, thread)}><bdi>{name}</bdi><ArrowUpRight aria-hidden /></a>;
  const latest = new Map<string, number>();
  const decisions = latestDecisions(data?.recent ?? []);
  const lastMeta = new Map<string, number>();
  const seenOwner = new Set<string>();
  for (const row of data?.recent ?? []) {
    if (isMetaTurn(row) && !lastMeta.has(row.thread_id)) lastMeta.set(row.thread_id, row.id);
    if (row.role === 'user') seenOwner.add(row.thread_id);
    if (!seenOwner.has(row.thread_id) && !latest.has(row.thread_id) && (row.meta.setup || row.meta.googleBrowser)) latest.set(row.thread_id, row.id);
  }
  return <section className="dk-feed" aria-label={fa ? 'گفت‌وگوها و پاسخ‌های مدیر' : 'Director replies'} aria-live="polite">
    {reply && <div className="dk-feed-row"><strong>{fa ? 'خلاصهٔ همهٔ کسب‌وکارها' : 'All businesses briefing'}</strong>
      {reply.split('\n').map(line => <p key={line} dir="auto">{line}</p>)}
      {speak && <button className="icon-btn" aria-label={fa ? 'خواندن خلاصه' : 'Read briefing'} onClick={() => speak(reply)}><Volume2 /></button>}</div>}
    {data?.busy.map(row => <div key={row.id} className="dk-feed-row">
      {header(row.name, row.workspace_id, row.id)}
      {row.partial ? <Markdown text={row.partial} /> : <p>{fa ? 'مدیر آژانس در حال آماده‌کردن پاسخ است…' : 'The Director is replying…'}</p>}
      <button className="linkish dk-feed-stop" onClick={async () => {
        try { await api(`/ws/${row.workspace_id}/desk/threads/${row.id}/stop`, { method: 'POST' }); await reload(); }
        catch (error) { toast((error as Error).message, true); }
      }}><Square />{fa ? 'توقف پاسخ' : 'Stop reply'}</button>
    </div>)}
    {data?.recent.map(row => <article className={`dk-feed-row ${row.role === 'user' ? 'dk-feed-owner' : ''}`} key={row.id}>
      <header>{header(row.name, row.workspace_id, row.thread_id)}<span className="small muted">{row.role === 'user' ? (fa ? 'شما' : 'You') : (fa ? 'مدیر آژانس' : 'Agency Director')}</span>
        {row.role === 'assistant' && row.text && speak && <button className="icon-btn" aria-label={fa ? 'خواندن پاسخ' : 'Read reply'} onClick={() => speak(row.text)}><Volume2 /></button>}</header>
      <div dir="auto">{row.role === 'assistant' ? <Markdown text={row.text} /> : <p>{row.text}</p>}</div>
      {row.meta.panel_control && <PanelChangeCard control={row.meta.panel_control} id={row.id}
        path={`/ws/${row.workspace_id}/desk/threads/${row.thread_id}`} fa={fa || /[\u0600-\u06ff]/.test(row.text)} reload={reload} />}
      {row.meta.report_id && <button className="linkish" onClick={() => onReport(row.meta.report_id!)}>{fa ? 'خواندن گزارش' : 'Read report'}</button>}
      {row.meta.decision_groups && <ChatDecisions groups={row.meta.decision_groups} latest={decisions} messageId={row.id} fa={fa} />}
      <DeskMessageSetup message={row} workspaceId={row.workspace_id} threadId={row.thread_id} active={latest.get(row.thread_id) === row.id}
        showMeta={lastMeta.get(row.thread_id) === row.id}
        fa={fa || /[\u0600-\u06ff]/.test(row.text)} />
    </article>)}
  </section>;
}
