import { tx } from './i18n';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { RotateCcw } from 'lucide-react';
import { api, fmt, useApp, useData } from './api';
import { Button, ConfirmButton, Input, Loading, USES_PLAN } from './ui';
import { ReportDrawer, RunDrawer, rerunCycle } from './shared';

const DAY = 86_400_000;
const plural = (n: number, one: string, many: string) => `${n} ${tx(n === 1 ? one : many)}`;
/** Said on a Done or Stuck line when a scheduled cycle was started late by the scheduler's catch-up. */
const LATE = { toString: () => tx('ran late, after the computer was off') };

/** One line of the digest: a short title, an optional second line, and the thing it opens. */
function Item({ title, sub, dot, onOpen, after }: { title: ReactNode; sub?: ReactNode; dot?: string; onOpen: () => void; after?: ReactNode }) {
  return <div className="digest-row"><button className="digest-item" onClick={onOpen}>
    <span className="t">{dot && <span className={`risk-dot ${dot}`} style={{ marginInlineEnd: 8, verticalAlign: 'middle' }} />}{title}</span>
    {sub && <span className="tiny muted clamp2">{sub}</span>}</button>{after}</div>;
}

/** The owner's first screen: what was done, what is stuck, what needs them, and the focus the team is working to. */
export function Digest({ editFocus = 0 }: { /** Raised by the set-up checklist to open the focus line for editing. */ editFocus?: number }) {
  const { ws, go, toast, reloadBoot } = useApp();
  const top = useRef<HTMLElement>(null);
  const { data, reload } = useData<any>(`/ws/${ws.id}/digest`, ['run', 'pipeline', 'action', 'report', 'connection', 'lesson']);
  const [report, setReport] = useState<string | null>(null);
  const [run, setRun] = useState<string | null>(null);
  const [draft, setDraft] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const focus: string = ws.settings.focus ?? '';
  const age = focus && ws.settings.focus_set_at ? Math.floor((Date.now() - new Date(ws.settings.focus_set_at).getTime()) / DAY) : 0;
  const saveFocus = () => { setSaving(true); api(`/workspaces/${ws.id}`, { method: 'PUT', body: { settings: { focus: draft ?? '' } } })
    .then(() => { toast((draft ?? '').trim() ? tx('Focus saved. The team plans around it from the next job.') : tx('Focus cleared.')); setDraft(null); return reloadBoot(); })
    .catch((e) => toast(e.message, true)).finally(() => setSaving(false)); };
  const again = (c: any) => rerunCycle(ws.id, c).then(() => { toast(tx`${tx(c.name)} started again.`); reload(); }).catch((e) => toast(e.message, true));
  const openStuck = (s: any) => s.run_id ? setRun(s.run_id) : go(s.kind === 'schedules' ? '/automations' : '/connections/accounts');
  useEffect(() => { if (editFocus > 0) { setDraft(focus); top.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }); } }, [editFocus]);
  const n = data?.needs_you;
  const outcomes: any[] = data?.done.outcomes ?? []; // results of applied changes checked in the last day

  return <section ref={top} className="card digest" aria-label={tx('Where things stand')}>
    <div className="digest-focus">
      {draft !== null ? <>
        <b>{tx('This week:')}</b>
        <Input autoFocus className="grow" maxLength={400} value={draft} placeholder={tx('What matters most this week, in a sentence')} aria-label={tx('This week\'s focus')}
          onChange={(e) => setDraft(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') saveFocus(); if (e.key === 'Escape') setDraft(null); }} />
        <Button size="sm" variant="primary" busy={saving} onClick={saveFocus}>{tx('Save')}</Button><Button size="sm" variant="ghost" onClick={() => setDraft(null)}>{tx('Cancel')}</Button>
      </> : <>
        <p className="grow"><b>{tx('This week:')}</b> {focus || <span className="muted">{tx('no focus set. Say what matters most and every agent plans around it.')}</span>}
          {age > 10 && <span className="muted small">{tx(' Set ')}{age}{tx(' days ago; still right?')}</span>}</p>
        <Button size="sm" onClick={() => setDraft(focus)}>{focus ? tx('Edit') : tx('Set a focus')}</Button>
      </>}
    </div>
    {!data ? <div className="card-body"><Loading rows={3} /></div> : <>
      <div className="digest-cols">
        <div className="digest-col"><h3>{tx('Done ')}<span className="muted num">{data.done.count || ''}</span></h3>
          {data.done.items.length === 0 && outcomes.length === 0 ? <p className="small muted">{tx('No one finished a job in the last day. Finished reports and checked results are listed here.')}</p>
            : data.done.items.map((r: any) => <Item key={r.id} title={r.title} sub={<>{r.agent}, {fmt.ago(r.created_at)}{r.late ? `, ${LATE}` : ''}{r.brief ? `. ${r.brief}` : ''}</>} onOpen={() => setReport(r.id)} />)}
          {outcomes.map((o: any) => <Item key={o.id} dot={o.verdict === 'kept' ? 'low' : o.verdict === 'not_kept' ? 'high' : undefined} title={tx`Result checked: ${o.title}`}
            sub={<>{o.line}{o.note ? `. ${o.note}` : ''} ({fmt.ago(o.created_at)})</>} onOpen={() => go('/approvals/done')} />)}
          {data.done.count > data.done.items.length && <a className="tiny muted" href="#/reports">{tx('And ')}{data.done.count - data.done.items.length}{tx(' more in Reports')}</a>}
          {data.done.applied > 0 && <p className="tiny muted">{plural(data.done.applied, tx('approved change was'), tx('approved changes were'))}{tx(' applied.')}</p>}
        </div>
        <div className="digest-col"><h3>{tx('Stuck ')}<span className="muted num">{data.stuck.length || ''}</span></h3>
          {data.stuck.length === 0 ? <p className="small muted">{tx('Nothing failed in the last two days. A cycle that stops, or a connection that breaks, is listed here with what to do.')}</p>
            : data.stuck.map((s: any) => <Item key={`${s.kind}${s.id}`} dot={s.status === 'degraded' || s.kind === 'schedules' ? 'medium' : 'high'} title={tx(s.name)}
              sub={<>{tx(s.reason)}{s.late ? tx` It ${LATE}.` : ''}{s.kind === 'connection' ? tx(' Open Connections for the fix.') : s.kind === 'schedules' ? tx(' Switch one on under Automations.') : s.fix ? tx` Fix: ${s.fix}` : ''}{s.at ? ` (${fmt.ago(s.at)})` : ''}</>} onOpen={() => openStuck(s)}
              after={s.kind === 'cycle' && s.pipeline_id ? <ConfirmButton calm text={tx('Run again')} icon={<RotateCcw />} label={tx`Run this cycle again with the same settings. ${USES_PLAN}`} confirmLabel={tx('Yes, run it again')} onConfirm={() => again(s)} /> : undefined} />)}
        </div>
        <div className="digest-col"><h3>{tx('Needs you ')}<span className="muted num">{n.total || ''}</span></h3>
          {n.total === 0 && <p className="small muted">{tx('Nothing is waiting on you. Decisions, changes to apply and lessons to accept are listed here.')}</p>}
          {n.actions.count > 0 && <>{n.actions.items.map((a: any) => <Item key={a.id} dot={a.risk} title={a.title} sub={`${tx('Decision to make')}${tx(',')} ${tx(`${a.risk} risk`)}`} onOpen={() => go('/approvals')} />)}
            {n.actions.count > n.actions.items.length && <a className="tiny muted" href="#/approvals">{tx('And ')}{n.actions.count - n.actions.items.length}{tx(' more decisions')}</a>}</>}
          {n.to_apply.count > 0 && <Item title={plural(n.to_apply.count, tx('approved change to apply'), tx('approved changes to apply'))} sub={n.to_apply.items.map((a: any) => a.title).join(', ')} onOpen={() => go('/approvals/approved')} />}
          {n.lessons > 0 && <Item title={plural(n.lessons, tx('lesson the team wants to keep'), tx('lessons the team wants to keep'))} sub={tx('Accept or discard each one in Settings.')} onOpen={() => go('/settings/lessons')} />}
        </div>
      </div>
      <p className="tiny muted digest-foot">{tx('Usage: US$')}{data.cost.today_usd.toFixed(2)}{tx(' today, US$')}{data.cost.d30_usd.toFixed(2)}{tx(' over the last 30 days.')}</p>
    </>}
    {report && <ReportDrawer id={report} onClose={() => setReport(null)} />}
    {run && <RunDrawer id={run} onClose={() => setRun(null)} />}
  </section>;
}

/** The same digest as one line, for the top of the Desk. */
export function DigestLine() {
  const { ws } = useApp();
  const { data } = useData<any>(`/ws/${ws.id}/digest`, ['pipeline', 'action', 'report']);
  if (!data) return null;
  const need = data.needs_you.total;
  return <div className="dk-digest"><div className="dk-col"><a href="#/team/activity" title={tx('Open Activity for the detail')}>{data.done.count}{tx(' done · ')}{data.stuck.length}{tx(' stuck · ')}{need} {tx(need === 1 ? 'needs' : 'need')}{tx(' you')}</a></div></div>;
}
