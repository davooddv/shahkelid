import { tx } from './i18n';
import { useState, type ReactNode } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { useApp, useData } from './api';
import { adsSetup } from './ads-setup';

type Line = { key: string; text: string; done: boolean | null; optional?: boolean; where: string; go: () => void };

/**
 * "Getting set up" on the Activity view: what a new owner still has to do before the team can work by itself.
 * Every line is read from the panel's real state; nothing is ticked by hand. It is shown only while a line is not done,
 * folds away, and folds itself once only the optional lines are left.
 */
export function Checklist({ onFocus }: { onFocus: () => void }) {
  const { ws, go } = useApp();
  const { data: conn } = useData<any>(`/ws/${ws.id}/connections`, ['connection', 'meta_access']);
  const { data: schedules } = useData<any[]>(`/ws/${ws.id}/schedules`, ['pipeline', 'schedule']);
  const { data: phone, error: noPhone } = useData<any>('/telegram');
  const { data: tests, error: noTests } = useData<any>(`/ws/${ws.id}/tests`, ['test']);
  const { data: account } = useData<{ state: string }>(`/ws/${ws.id}/connections/model`, ['connection', 'model_login']);
  const s = ws.settings ?? {};
  const has = (k: string) => s[k] != null && String(s[k]).trim() !== '';
  const meta = conn?.meta_connection;
  const ads = adsSetup(s);
  const lines: Line[] = [
    { key: 'model', text: tx('A model account is available for this workspace'), done: account ? account.state === 'available' : null, where: tx('Connections'), go: () => go('/connections/models') },
    { key: 'meta', text: tx('Meta Ads connector checked and project ad account selected'), done: meta ? meta.status === 'connected' && meta.account_selected && meta.account_visible && meta.read_enabled : null, optional: true, where: tx('Connections'), go: () => go('/connections/meta-ads') },
    { key: 'ads', text: tx('Google Ads customer selected and access verified'), done: conn ? has('google_ads_customer_id') && conn.items.some((item: any) => item.key === 'google_ads' && item.status === 'connected') : null, optional: true, where: tx('Connections'), go: () => go('/connections/google-ads') },
    { key: 'google', text: tx('Search Console data has been verified'), done: conn ? has('gsc_site') && !conn.gsc_failed_at && conn.items.some((item: any) => item.key === 'search_console' && item.status === 'connected') : null, optional: true, where: tx('Connections'), go: () => go('/connections/gsc') },
    { key: 'result', text: tx('What a good ads result means is written down'), done: ads.conversion, optional: true, where: tx('Settings'), go: () => go('/settings/ads') },
    { key: 'alerts', text: tx('Alert rules and their required targets are set'), done: ads.alerts && !ads.needsBudget && !ads.needsTarget, optional: true, where: tx('Settings'), go: () => go('/settings/ads') },
    { key: 'focus', text: tx('This week\'s focus is set'), done: has('focus'), where: tx('Set it here'), go: onFocus },
    { key: 'daily', text: tx('At least one daily ads check is switched on'), done: schedules ? schedules.some((x) => ['meta-pulse', 'gads-pulse'].includes(x.pipeline_id) && x.enabled && x.every_days === 1) : null, optional: true, where: tx('Team and activity'), go: () => go('/team/schedules') },
    // The two optional lines come from routes an older, not yet restarted panel does not have: they are left out until it answers.
    ...(noPhone && !phone ? [] : [{ key: 'phone', text: tx('Your phone is linked'), done: phone ? phone.state === 'linked' : null, optional: true, where: tx('Connections'), go: () => go('/connections/phone') }]),
    ...(noTests && !tests ? [] : [{ key: 'tests', text: tx('The agents\' tests have been run once'), done: tests ? (tests.agents ?? []).some((a: any) => a.ran > 0) : null, optional: true, where: tx('Team and activity'), go: () => go('/team/tests') }]),
  ];
  const left = lines.filter((l) => l.done === false);
  const required = left.filter((l) => !l.optional).length;
  const storeKey = `agency.setup.${ws.id}`;
  const [fold, setFold] = useState<string | null>(() => localStorage.getItem(storeKey));
  if (left.length === 0) return null; // all done, or still being read: nothing to ask of the owner
  const open = fold ? fold === 'open' : required > 0;
  const flip = () => { const next = open ? 'closed' : 'open'; localStorage.setItem(storeKey, next); setFold(next); };
  const checking = lines.some((l) => l.done == null);
  const count: ReactNode = `${required > 0 ? tx`${required} still to do${left.length > required ? tx`, and ${left.length - required} optional` : ''}` : tx`only ${left.length === 1 ? tx('an optional step is') : tx('optional steps are')} left`}${checking ? tx('; checking the rest') : ''}`;
  return <section className="card checklist" aria-label={tx('Getting set up')}>
    <button className="checklist-head" onClick={flip} aria-expanded={open}>{open ? <ChevronDown /> : <ChevronRight />}<b>{tx('Getting set up')}</b><span className="muted">{count}</span></button>
    {open && <><p className="small dim checklist-say">{tx('What the team needs from you before it can work by itself. Each line updates on its own when it is done.')}</p>
      <ul>{lines.map((l) => <li key={l.key} className={l.done ? 'done' : ''}>
        <span className={`risk-dot ${l.done ? 'low' : ''}`} aria-hidden />
        <span className="grow">{l.text}{l.optional && <span className="muted">{tx(' (optional)')}</span>}<span className="sr-only">{l.done == null ? tx(': checking') : l.done ? tx(': done') : tx(': not done')}</span></span>
        {l.done == null ? <span className="tiny muted">{tx('Checking…')}</span> : l.done ? <span className="tiny muted">{tx('Done')}</span> : <button className="linkish" onClick={l.go}>{l.where}</button>}
      </li>)}</ul></>}
  </section>;
}
