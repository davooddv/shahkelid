import { isPersian, tx } from '../i18n';
import { useState } from 'react';
import { Play, Square } from 'lucide-react';
import { api, fmt, useApp, useData } from '../api';
import { Avatar, Card, ConfirmButton, DeptChip, Empty, Input, Loading, Seg, Status, Toggle, USES_PLAN, agentName } from '../ui';
import { AgentCard, AgentDrawer, CycleRuns, ReportList, RunDrawer, saveSchedule, triggerLabel, weekdayName } from '../shared';
import { Checklist } from '../Checklist';
import { Digest } from '../Digest';
import { Reporting } from './Reporting';
import { Tests } from './Tests';

/** What was done, what is stuck and what is running now, then the full record. */
function Activity() {
  const { boot, ws, toast } = useApp();
  const { data: runs } = useData<any[]>(`/ws/${ws.id}/runs?limit=120`, ['run']);
  const [view, setView] = useState<'cycles' | 'runs'>('cycles');
  const [open, setOpen] = useState<string | null>(null);
  const [focusAsk, setFocusAsk] = useState(0);
  const busy = (runs ?? []).filter((r) => r.status === 'running' || r.status === 'queued').length;
  const stop = () => api(`/ws/${ws.id}/hq/stop-all`, { method: 'POST' }).then(() => toast(tx('Stopping every running job.'))).catch((e) => toast(e.message, true));
  return <>
    <Checklist onFocus={() => setFocusAsk((x) => x + 1)} />
    <Digest editFocus={focusAsk} />
    <div className="row wrap"><div className="grow"><h2>{tx('Everything the team has done')}</h2><p className="small dim" style={{ margin: '4px 0 0' }}>{tx('A cycle is several agents passing one piece of work along; a job is one agent\'s part. Click one to see, step by step, what was read and done.')}</p></div>
      {busy > 0 && <ConfirmButton variant="danger" icon={<Square />} text={tx('Stop all')} label={tx('Stop every job that is running or waiting to start. What each has done so far is kept.')} confirmLabel={tx('Yes, stop every job')} onConfirm={stop} />}
      <Seg value={view} onChange={setView} options={[{ value: 'cycles', label: tx('By cycle') }, { value: 'runs', label: tx('Every single job') }]} /></div>
    {view === 'cycles' ? <Card pad={false}><CycleRuns limit={50} /></Card> :
      <Card pad={false}>{!runs ? <Loading /> : runs.length === 0 ? <Empty title={tx('No job has run yet')} action={<a className="btn primary" href="#/desk">{tx('Ask the team')}</a>}>{tx('Ask the team for something, and every job each agent does is recorded here.')}</Empty> : <div className="table-wrap"><table className="table">
        <thead><tr><th>{tx('Agent')}</th><th>{tx('Status')}</th><th>{tx('Started')}</th><th className="r">{tx('Took')}</th><th className="r">{tx('Steps')}</th><th className="r">{tx('Usage')}</th><th>{tx('What came of it')}</th></tr></thead>
        <tbody>{runs.map((r) => <tr key={r.id} className="click" onClick={() => setOpen(r.id)} tabIndex={0} onKeyDown={(e) => e.key === 'Enter' && setOpen(r.id)}>
          <td><div className="row" style={{ gap: 8 }}><Avatar agentId={r.agent_id} /><div><div style={{ fontWeight: 600 }}>{agentName(boot, r.agent_id)}</div><div className="tiny muted">{triggerLabel(r.trigger)}{r.mode === 'execute' ? tx(', applying a change') : ''}</div></div></div></td>
          <td><Status value={r.status} /></td><td className="small">{fmt.dateTime(r.started_at ?? r.created_at)}</td><td className="r small num">{fmt.dur(r.started_at, r.finished_at)}</td><td className="r small num">{r.turns ?? '–'}</td>
          <td className="r small num">{r.cost_usd != null ? `US$${r.cost_usd.toFixed(2)}` : '–'}</td><td className="small dim truncate" style={{ maxWidth: 340 }}>{r.error ?? r.summary ?? ''}</td></tr>)}</tbody></table></div>}</Card>}
    {open && <RunDrawer id={open} onClose={() => setOpen(null)} />}
  </>;
}

type View = 'team' | 'activity' | 'schedules' | 'scores' | 'tests';
export function Team() {
  const { boot, ws, toast, route, go } = useApp();
  const fa = isPersian();
  const { data } = useData<any>(`/ws/${ws.id}/team`, ['run', 'agent_model', 'model_login', 'connection']);
  const { data: runs } = useData<any[]>(`/ws/${ws.id}/runs?limit=30`, ['run']);
  const { data: schedules, reload } = useData<any[]>(`/ws/${ws.id}/schedules`, ['schedule']);
  const [open, setOpen] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  // The view is part of the address (#/team/scores, #/team/tests/<agent>), so a link can open it.
  const view: View = route[1] === 'scores' || route[1] === 'tests' || route[1] === 'schedules' || route[1] === 'activity' ? route[1] : 'team';
  const running = new Set((runs ?? []).filter((r) => r.status === 'running').map((r) => r.agent_id));
  const card = (id: string) => { const a = boot.agents.find((x) => x.id === id); if (!a) return null; return <AgentCard key={id} a={a} row={data?.agents.find((x: any) => x.id === id)} running={running.has(id)} onOpen={() => setOpen(id)} />; };
  const save = (s: any, patch: any) => saveSchedule(s, patch, toast).then(reload);
  const term = search.trim().toLowerCase();
  const matches = term ? boot.agents.filter((a) => `${a.name} ${a.title} ${boot.departments.find((d) => d.id === a.dept)?.name ?? ''}`.toLowerCase().includes(term)) : [];
  const tab = view === 'tests' ? 'scores' : view;
  const about: Record<View, [string, string]> = {
    team: [`Your ${boot.agents.length} agents. Pick one to see its role, recent jobs and tools.`, `${boot.agents.length} ایجنت تو. روی هرکدام بزن تا نقش، کارهای اخیر و ابزارش را ببینی.`],
    activity: ['What was done, what is stuck and what needs you.', 'چه کاری انجام شد، چه چیزی گیر کرده و چه چیزی به تو نیاز دارد.'],
    schedules: ['Work that repeats by itself, and when.', 'کارهایی که خودکار تکرار می‌شوند و زمان هرکدام.'],
    scores: ['Manager scores, approvals and results of each agent.', 'امتیاز مدیر، تأییدها و نتیجهٔ کار هر ایجنت.'],
    tests: ['Practice cases that show whether each agent still does the right thing.', 'سناریوهای تمرینی که نشان می‌دهد هر ایجنت هنوز درست کار می‌کند یا نه.'],
  };
  return <div className="page">
    <div className="page-head"><div className="grow"><h1>{fa ? 'تیم و فعالیت' : 'Team and activity'}</h1><div className="sub">{about[view][fa ? 1 : 0]}</div></div>
      <Seg value={tab} onChange={(v) => go(v === 'team' ? '/team' : `/team/${v}`)} options={[{ value: 'team', label: fa ? 'ایجنت‌ها' : 'Agents' }, { value: 'activity', label: fa ? 'فعالیت‌ها' : 'Activity' }, { value: 'schedules', label: fa ? 'زمان‌بندی' : 'Schedules' }, { value: 'scores', label: fa ? 'کیفیت کار' : 'Quality' }]} /></div>
    {tab === 'scores' && <Seg value={view} onChange={(v) => go(`/team/${v}`)} options={[{ value: 'scores', label: fa ? 'کارنامه' : 'Scorecards' }, { value: 'tests', label: fa ? 'آزمون‌ها' : 'Practice tests' }]} />}
    {view === 'activity' ? <Activity /> : view === 'scores' ? <Scorecards onOpen={setOpen} /> : view === 'tests' ? <Tests openAgent={route[2]} onOpenAgent={(id) => go(id ? `/team/tests/${id}` : '/team/tests')} /> : view === 'schedules' ?
    <Card pad={false} title={tx('Schedules')} sub={tx('Cycles that repeat. Every schedule starts off. A schedule runs while this computer is on.')}>
      {!schedules ? <Loading /> : <div className="table-wrap"><table className="table schedules"><thead><tr><th>{tx('Cycle')}</th><th className="hide-sm">{tx('Team')}</th><th className="hide-sm">{tx('Who does it, in order')}</th><th>{tx('Every')}</th><th>{tx('At')}</th><th>{tx('Next run')}</th><th>{tx('On')}</th><th></th></tr></thead>
        <tbody>{schedules.map((s) => { const p = boot.pipelines.find((x) => x.id === s.pipeline_id); if (!p) return null; return <tr key={s.id}>
          <td><b>{p.name}</b><span className="tiny muted show-sm">{boot.departments.find((d) => d.id === p.dept)?.name ?? ''}</span></td><td className="hide-sm"><DeptChip dept={p.dept} /></td><td className="small dim hide-sm">{p.steps.map((x: string) => agentName(boot, x)).join(' → ')}</td>
          <td data-label={tx('Every')}><div className="row" style={{ gap: 6 }}><Input type="number" min={1} max={90} defaultValue={s.every_days} key={`d${s.every_days}`} style={{ width: 60 }} onBlur={(e) => Number(e.target.value) !== s.every_days && save(s, { every_days: Number(e.target.value) })} aria-label={tx`${p.name}: every how many days`} /><span className="small muted">{tx('days')}</span>
            {s.every_days % 7 === 0 && <select className="select" style={{ width: 112 }} aria-label={tx`${p.name}: day of the week`} value={s.weekday ?? ''} onChange={(e) => save(s, { weekday: e.target.value === '' ? null : Number(e.target.value) })}>
              <option value="">{tx('any day')}</option>{(fa ? [6, 0, 1, 2, 3, 4, 5] : [1, 2, 3, 4, 5, 6, 0]).map(day => <option key={day} value={day}>{weekdayName(day, fa)}</option>)}</select>}</div></td>
          <td data-label={tx('At')}><Input type="time" defaultValue={s.at_time} key={`t${s.at_time}`} style={{ width: 128 }} onBlur={(e) => e.target.value !== s.at_time && save(s, { at_time: e.target.value })} aria-label={tx`${p.name}: time of day`} /></td>
          <td className="small" data-label={tx('Next run')}>{s.enabled ? fmt.until(s.next_run_at) : <span className="muted">{tx('off')}</span>}</td>
          <td data-label={tx('On')}><Toggle on={!!s.enabled} onChange={(v) => save(s, { enabled: v })} label={tx`Schedule ${p.name}`} /></td>
          <td className="r"><ConfirmButton calm icon={<Play />} text={tx('Run now')} label={tx`Start the ${p.name} cycle now. ${USES_PLAN}`} confirmLabel={tx('Yes, start it')} onConfirm={() => api(`/ws/${ws.id}/pipelines/${p.id}/run`, { body: {} }).then(() => toast(tx`${p.name} started. Follow it in Activity.`)).catch((e) => toast(e.message, true))} /></td></tr>; })}</tbody></table></div>}
    </Card> : <>
    <Input type="search" aria-label={tx('Find an agent')} placeholder={tx('Find an agent by name, role or team')} value={search} onChange={(e) => setSearch(e.target.value)} style={{ maxWidth: 380 }} />
    {term ? matches.length ? <div className="agent-grid">{matches.map((a) => card(a.id))}</div> : <Empty title={tx('No agents match your search')} /> : <>
    <div className="col org-top" data-dept="exec" style={{ alignItems: 'center', gap: 8 }}>
      <div style={{ width: 'min(360px, 100%)' }}>{card('cmo')}</div>
      <div className="muted tiny">{tx('Reviews work across the departments')}</div>
    </div>
    <div className="grid org-teams">{boot.departments.filter((d) => d.id !== 'exec').map((d) => <div key={d.id} className="org-col" data-dept={d.id}>
      <div className="row"><DeptChip dept={d.id} /><span className="right tiny muted">{boot.agents.filter((a) => a.dept === d.id).length}{tx(' agents')}</span></div>
      {card(d.manager)}
      <div className="col org-staff" style={{ gap: 8, paddingInlineStart: 14 }}>{boot.agents.filter((a) => a.dept === d.id && a.role === 'specialist').map((a) => card(a.id))}</div>
    </div>)}</div>
    <Card title={fa?'عملیات':'Operations'} sub={fa?'ریپورت، تحلیل عملکرد، بررسی اتصال‌ها و اجرای تغییرهای تأییدشده.':'Keep reports current, audit performance, verify connections and apply approved changes.'}><div className="grid g2">{card('reporter')}{card('report-analyst')}{card('ops-integrations')}{card('executor')}</div></Card>
    </>}
    </>}
    {open && <AgentDrawer id={open} onClose={() => setOpen(null)} />}
  </div>;
}

/** Every agent's record, part by part, weakest first. No single total is worked out: a manager's score, the owner's approvals, checked results, failed jobs and tests are shown as they are. */
function Scorecards({ onOpen }: { onOpen: (id: string) => void }) {
  const { boot, ws } = useApp();
  const { data, error } = useData<any>(`/ws/${ws.id}/scorecards`, ['run', 'action']);
  const { data: tests } = useData<any>(`/ws/${ws.id}/tests`, ['test']); // not there until the panel is restarted after tests were added
  const all: any[] = data?.agents ?? [];
  const testsOf = (id: string) => tests?.agents?.find((x: any) => x.agent_id === id);
  const decided = (c: any) => c.approvals.approved + c.approvals.rejected;
  const checked = (c: any) => c.outcomes.kept + c.outcomes.not_kept + c.outcomes.cannot_tell;
  const rows = all.filter((c) => c.score.avg != null || decided(c) || c.approvals.waiting || checked(c) || c.outcomes.too_early || c.runs30.total || testsOf(c.id)?.ran)
    .sort((x, y) => (x.score.avg == null ? 1 : 0) - (y.score.avg == null ? 1 : 0) || (x.score.avg ?? 0) - (y.score.avg ?? 0) || y.runs30.failed - x.runs30.failed || agentName(boot, x.id).localeCompare(agentName(boot, y.id)));
  return <Card pad={false} title={tx('Scorecards')} sub={tx('How each agent is doing, part by part; no single total is worked out. The lowest manager score is first; agents with no review yet follow, most failed jobs first. Click a row for the detail.')}>
    {!data && !error ? <Loading /> : rows.length === 0 ? <Empty title={tx('No scorecards yet')}>{tx('After the team\'s first cycle, each agent is listed here with its manager\'s score, how many of its decisions you approved, the results of its changes, its failed jobs and its tests.')}</Empty>
      : <><div className="table-wrap"><table className="table">
        <thead><tr><th>{tx('Agent')}</th><th>{tx('Team')}</th><th>{tx('Manager score (last 5)')}</th><th>{tx('Your approvals')}</th><th>{tx('Results kept')}</th><th>{tx('Tests')}</th><th className="r">{tx('Failed jobs (30 days)')}</th></tr></thead>
        <tbody>{rows.map((c) => { const t = testsOf(c.id); return <tr key={c.id} className="click" onClick={() => onOpen(c.id)} tabIndex={0} onKeyDown={(e) => e.key === 'Enter' && onOpen(c.id)}>
          <td><div className="row" style={{ gap: 8 }}><Avatar agentId={c.id} /><span style={{ fontWeight: 600 }}>{agentName(boot, c.id)}</span></div></td>
          <td><DeptChip dept={c.dept} /></td>
          <td className="small">{c.score.avg == null ? <span className="muted">{tx('No review yet')}</span> : <><span className="num"><b>{Math.round(c.score.avg)}</b>{tx(' out of 100')}</span><div className="tiny muted">{c.score.n === 1 ? '1 review' : tx`${c.score.n} reviews`}{c.score.trend ? `, ${c.score.trend}` : ''}</div></>}</td>
          <td className="small">{decided(c) ? <span className="num">{c.approvals.approved}{tx(' of ')}{decided(c)}</span> : c.approvals.waiting ? <span className="muted">{c.approvals.waiting}{tx(' waiting for you')}</span> : <span className="muted">{tx('No decisions yet')}</span>}</td>
          <td className="small">{checked(c) ? <span className="num">{c.outcomes.kept}{tx(' of ')}{checked(c)}</span> : <span className="muted">{c.outcomes.too_early ? tx('Too early to tell') : tx('None checked yet')}</span>}</td>
          <td className="small">{!tests ? <span className="muted">–</span> : !t ? <span className="muted">{tx('None written')}</span> : t.ran ? <span className="num">{t.passed}{tx(' of ')}{t.tests}{tx(' passed')}{t.changed ? <div className="tiny muted">{tx('method changed since')}</div> : null}</span> : <span className="muted">{tx('Not run yet')}</span>}</td>
          <td className="r small num">{c.runs30.total ? tx`${c.runs30.failed} of ${c.runs30.total}` : <span className="muted">{tx('No jobs')}</span>}</td></tr>; })}</tbody></table></div>
        {all.length > rows.length && <p className="tiny muted" style={{ margin: 0, padding: '10px 20px 12px', borderTop: '1px solid var(--line)' }}>{all.length - rows.length === 1 ? tx('1 more agent has') : tx`${all.length - rows.length} more agents have`}{tx(' nothing to show yet.')}</p>}</>}
  </Card>;
}

export function Reports() {
  return <Reporting library={<Library />} />;
}
function Library() {
  const { boot, ws } = useApp();
  const [dept, setDept] = useState('');
  return <div className="col">
    <div className="page-head"><div className="grow"><h2>{tx('Reports')}</h2><div className="sub">{tx('Everything the team has written for you, newest first. Click one to read its short version and the full report.')}</div></div>
      <Seg value={dept} onChange={setDept} options={[{ value: '', label: tx('All') }, ...boot.departments.map((d) => ({ value: d.id, label: d.name }))]} /></div>
    <Card pad={false}><ReportList path={`/ws/${ws.id}/reports${dept ? `?dept=${dept}` : ''}`} /></Card>
  </div>;
}
