import { weekdayName } from '../shared';
import { createContext, useContext, useState } from 'react';
import { Building2, FileText, Inbox, MessagesSquare } from 'lucide-react';
import { api, fmt, useApp, useData } from '../api';
import { businessChat } from '../desk-target';
import { Drawer, Loading } from '../ui';
import { Decision } from './Approvals';
import { MetaConnection } from './MetaConnection';
import { BusinessScope } from '../BusinessScope';
import { adsSetup } from '../ads-setup';

import type { Glance } from '../../../shared/report';
export type Business = { id: string; name: string; site: string | null; active: number; pending: number; approved: number; applying: number; failed: number;
  monitoring: { pipeline_id: string; name: string; every_days: number; at_time: string; weekday?: number | null; next_run_at: string | null }[];
  active_work: { id: string; name: string; thread_id: string | null }[];
  latest_report: { id: string; title: string; created_at: string } | null; figures: Glance | null };

export const BusinessList = createContext<ReturnType<typeof useData<Business[]>>>(null!);

export function BusinessDecisions({ business, fa, onClose }: { business: Business; fa: boolean; onClose: () => void }) {
  return <Drawer wide dir={fa ? 'rtl' : 'ltr'} closeLabel={fa ? 'بستن' : 'Close'} title={fa ? 'تصمیم‌های تبلیغاتی' : 'Advertising decisions'}
    sub={<bdi>{business.name}</bdi>} onClose={onClose}><BusinessDecisionList workspaceId={business.id} fa={fa} /></Drawer>;
}

export type DecisionGroup = { workspace_id: string; ids: string[] };

// The same proposal can be mentioned in a task result and a later status reply.
export function latestDecisions(rows: { id: number; meta?: { decision_groups?: DecisionGroup[] } }[]) {
  const latest = new Map<string, number>();
  for (const row of rows) for (const group of row.meta?.decision_groups ?? [])
    for (const id of group.ids) latest.set(id, Math.max(row.id, latest.get(id) ?? 0));
  return latest;
}

export function ChatDecisions({ groups, latest, messageId, fa, openReview, showBusiness }: {
  groups: DecisionGroup[]; latest: Map<string, number>; messageId: number; fa: boolean;
  openReview?: { workspace_id: string; meta: { item_id?: string } } | null; showBusiness?: boolean;
}) {
  const { boot } = useApp();
  return <>{groups.map(group => {
    const business = boot.workspaces.find(w => w.id === group.workspace_id);
    const ids = group.ids.filter(id => latest.get(id) === messageId &&
      (openReview?.workspace_id !== group.workspace_id || (openReview.meta.item_id && openReview.meta.item_id !== id)));
    return business && ids.length ? <BusinessDecisionList key={business.id} workspaceId={business.id}
      fa={fa} itemIds={ids} name={showBusiness || groups.length > 1 ? business.name : undefined} /> : null;
  })}</>;
}

export function BusinessDecisionList({ workspaceId, fa, itemId, itemIds, name }: {
  workspaceId: string; fa: boolean; itemId?: string; itemIds?: string[]; name?: string;
}) {
  const { toast } = useApp();
  const filter = itemIds ? '&ids=' + encodeURIComponent(JSON.stringify(itemIds)) : '';
  const { data, error, reload } = useData<{ items?: any[]; action?: any; locks: any }>(`/ws/${workspaceId}/actions${itemId
    ? '/' + encodeURIComponent(itemId) : '?status=attention' + filter}`, ['action', 'meta_access', 'connection', 'workspace', 'pipeline', 'run']);
  const [busy, setBusy] = useState<{ id: string; decision: string } | null>(null);
  const [settings, setSettings] = useState(false);
  const items = (data?.items ?? (data?.action ? [data.action] : [])).filter(action =>
    !itemIds || (itemIds.includes(action.id) && !action.approval_hold && !action.plan_only));
  if (itemIds && data && !error && !items.length) return null;
  return <BusinessScope workspaceId={workspaceId}>
    {name && <strong className="dk-decision-name" dir={fa ? 'rtl' : 'ltr'}><bdi>{name}</bdi></strong>}
    {settings && <MetaConnection inline fa={fa} />}
    {error ? <p role="alert">{error}</p> : !data ? <Loading rows={2} /> : !items.length ?
      <p>{fa ? 'تصمیمی برای بررسی یا اجرا وجود ندارد.' : 'No decisions to review or apply.'}</p> :
      <div className="col">{items.map(action => <Decision key={action.id} a={action} locks={data.locks} chatFa={fa}
        focused={false} onFocus={() => {}} busy={busy?.id === action.id ? busy?.decision : undefined} onReload={reload}
        onMetaSettings={workspaceId === action.workspace_id ? () => setSettings(current => !current) : undefined}
        onDecide={async (item, decision, note) => {
          setBusy({ id: item.id, decision });
          try {
            await api(`/actions/${item.id}/decide`, { body: { decision, note, hash: item.hash } });
            toast(decision === 'reject' ? (fa ? 'پیشنهاد رد شد.' : 'Proposal rejected.')
              : fa ? 'تأیید شد. چیزی اجرا نشد.' : 'Approved. No changes applied.');
            await reload();
          }
          catch (e) { toast((e as Error).message, true); }
          finally { setBusy(null); }
        }} />)}</div>}
  </BusinessScope>;
}

export function BusinessDesk({ fa, onReport }: { fa: boolean; onReport: (id: string) => void }) {
  const { boot, setWs } = useApp();
  const profiles = new Map(boot.workspaces.map(w => [w.id, adsSetup(w.settings)]));
  const alertSetup = (business: Business) => {
    const ads = profiles.get(business.id);
    if (!ads || (!ads.account && !business.monitoring.some(m => /^(meta|gads)-(review|pulse)$/.test(m.pipeline_id)))) return null;
    const missing = [
      !ads.conversion && (fa ? 'رویداد تبدیل' : 'conversion event'),
      !ads.alerts && (fa ? 'قانون هشدار' : 'alert rule'),
      ads.needsBudget && (fa ? 'بودجهٔ مصوب' : 'approved budget'),
      ads.needsTarget && (fa ? 'هزینهٔ هدف' : 'target cost'),
    ].filter(Boolean);
    if (!missing.length) return null;
    return <button className="linkish dk-alert-setup" onClick={() => setWs(business.id, '/settings/ads')}>
      {fa ? 'تنظیم ' + missing.join(' و ') : 'Set ' + missing.join(' and ')}
    </button>;
  };
  const { data, error, reload } = useContext(BusinessList);
  const labels: Record<string, string> = { 'gads-pulse': 'Google Ads', 'meta-pulse': 'Meta Ads', 'seo-pulse': 'Search Console',
    'gads-review': 'Google Ads · ' + (fa ? 'بهینه‌سازی' : 'Optimisation'), 'meta-review': 'Meta Ads · ' + (fa ? 'بهینه‌سازی' : 'Optimisation'),
    'growth-plan': fa ? 'برنامهٔ رشد' : 'Growth plan',
    'cmo-review': fa ? 'بازبینی مدیر بازاریابی' : 'CMO review' };
  const [decisions, setDecisions] = useState<Business | null>(null);
  const num = (n: number) => n.toLocaleString(fa ? 'fa-IR' : 'en');
  return <section className="dk-businesses" aria-labelledby="desk-businesses-heading" dir={fa ? 'rtl' : 'ltr'}>
    <h2 id="desk-businesses-heading">{fa ? 'همهٔ کسب‌وکارها' : 'All businesses'}</h2>
    {error ? <div role="alert"><p>{error}</p><button className="btn" onClick={reload}>{fa ? 'تلاش دوباره' : 'Retry'}</button></div>
      : !data ? <Loading rows={2} /> : <div className="dk-business-grid">{data.map(business => (
        <article className="dk-business-card" key={business.id}>
          <div className="dk-business-heading"><Building2 aria-hidden /><div>
            <h3 dir="auto">{business.name}</h3>
            {business.site && <span className="small muted" dir="ltr">{business.site}</span>}
          </div></div>
          <dl className="dk-business-metrics">
            <div><dt>{fa ? 'کار فعال' : 'Active work'}</dt><dd>{num(business.active)}</dd></div>
            <div><dt>{fa ? 'در انتظار تأیید' : 'Awaiting approval'}</dt><dd>{num(business.pending)}</dd></div>
            <div><dt>{fa ? 'آمادهٔ اجرا' : 'Ready to apply'}</dt><dd>{num(business.approved)}</dd></div>
          </dl>
          {!business.monitoring.length ? <span className="small muted">{fa ? 'پایش دوره‌ای فعال نیست.' : 'No recurring checks enabled.'}</span>
            : <ul className="dk-business-jobs">{business.monitoring.map(m => <li key={m.pipeline_id}>
              <bdi>{labels[m.pipeline_id] ?? m.name}</bdi> · {m.weekday != null && m.every_days === 7 ? (fa ? 'هر ' : 'Every ') + weekdayName(m.weekday, fa) : fa ? `هر ${num(m.every_days)} روز` : `Every ${m.every_days}d`} · <bdi>{m.at_time}</bdi>
              {m.next_run_at && <div className="small muted">{fa ? 'اجرای بعدی' : 'Next run'} · {new Date(m.next_run_at).toLocaleString(fa ? 'fa-IR' : 'en', { dateStyle: 'medium', timeStyle: 'short' })}</div>}
            </li>)}</ul>}
          {alertSetup(business)}
          {business.active_work.length > 0 && <ul className="dk-business-jobs">
            {business.active_work.map(work => <li key={work.id} dir="auto">{work.thread_id
              ? <a href={'#' + businessChat(business.id, work.thread_id)}>{work.name}</a> : <span>{work.name}</span>}</li>)}
          </ul>}
          {business.latest_report && <button className="linkish dk-business-report" onClick={() => onReport(business.latest_report!.id)}
            title={fmt.dateTime(business.latest_report.created_at)}><FileText aria-hidden /><span dir="auto">{business.latest_report.title}</span></button>}
          <div className="row wrap dk-business-actions">
            <a className="btn" href={'#' + businessChat(business.id)}><MessagesSquare aria-hidden />{fa ? 'باز کردن گفت‌وگو' : 'Open chat'}</a>
            {business.pending + business.approved + business.applying + business.failed > 0 &&
              <button className="btn" onClick={() => setDecisions(business)}><Inbox aria-hidden />{fa ? 'بررسی تصمیم‌ها' : 'Review decisions'}</button>}
            <button className="linkish" onClick={() => setWs(business.id, '/team/activity')}>{fa ? 'فعالیت‌ها' : 'Activity'}</button>
            <button className="linkish" onClick={() => setWs(business.id, '/automations')}>{fa ? 'کارهای خودکار' : 'Automations'}</button>
            <button className="linkish" onClick={() => setWs(business.id, '/connections')}>{fa ? 'اتصال‌ها' : 'Connections'}</button>
          </div>
        </article>
      ))}</div>}
    {decisions && <BusinessDecisions key={decisions.id} business={decisions} fa={fa} onClose={() => setDecisions(null)} />}
  </section>;
}
