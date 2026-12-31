import { isPersian, tx } from './i18n';
import { useEffect, useRef, useState } from 'react';
import { CalendarClock, ChevronRight, MessageSquareText, MessagesSquare, Play, RotateCcw, ShieldAlert, Square, Trash2, Wrench, X } from 'lucide-react';
import { VisualAudit } from './VisualAudit';
import { api, fmt, useApp, useData, useLive } from './api';
import { elapsedLabel, useElapsedClock } from './elapsed';
import { Avatar, Brief, Button, Callout, ConfirmButton, DeptChip, verdictLabel, Drawer, Empty, Field, Input, Loading, Markdown, Select, Status, Textarea, Toggle, USES_PLAN, agentName } from './ui';

const count = (n: number, one: string, many: string) => `${n} ${tx(n === 1 ? one : many)}`;
/** What the agent was given at the start of a run besides its brief, in one line. Runs from before this was recorded have none. */
function knewLine(k: any): string {
  const parts = [k.prior?.length ? k.prior.length+tx(' prior reports') : '', k.managerReport ? tx('team review') : '', k.notes?.length ? count(k.notes.length, tx('working note'), tx('working notes')) : '', k.lessons?.length ? count(k.lessons.length, 'lesson', 'lessons') : '', k.feedback ? tx('manager feedback') : '',
    k.track?.length ? tx`how ${count(k.track.length, tx('earlier change'), tx('earlier changes'))} turned out` : '', k.due?.length ? tx`${count(k.due.length, 'result', 'results')} due for checking` : ''].filter(Boolean);
  return parts.length ? tx`Knew: ${parts.join(', ')}` : tx('Knew: no working notes, lessons or manager feedback yet.');
}

/** How a piece of work was started, in the owner's words. Stored values are short codes. */
export const triggerLabel = (t: string): string => ({ manual: tx('started by you'), desk: tx('asked in Ask the team'), schedule: tx('on schedule'), 'catch-up': tx('on schedule, ran late after the computer was off'), approval: tx('after your approval'), consult: tx('answered a colleague'), test: 'a test' } as Record<string, string>)[t] ?? t;

// What each step of a job was, in the owner's words. The tool's own id stays beside it, small, for anyone who needs it.
const PANEL_STEP: Record<string, string> = {
  get get_context() { return tx('Read the task and the client details'); }, get list_reports() { return tx('Looked through the team\'s reports'); }, get read_report() { return tx('Read a report'); }, get save_report() { return tx('Saved its report'); }, get record_metrics() { return tx('Recorded the daily figures'); },
  get propose_action() { return tx('Proposed a change'); }, get list_cycle_actions() { return tx('Checked what is already waiting for you'); }, get withdraw_action() { return tx('Took back a change it had proposed'); },
  get gsc_sites() { return tx('Read Search Console'); }, get gsc_query() { return tx('Read Search Console'); }, get gsc_inspect_url() { return tx('Checked a page in Search Console'); }, get gsc_sitemaps() { return tx('Read the sitemaps in Search Console'); }, get ga4_report() { return tx('Read Google Analytics'); },
  get sheet_rows() { return tx('Read the Google Sheet'); }, get drive_list() { return tx('Listed the Google Drive folder'); }, get drive_download() { return tx('Downloaded a file from Google Drive'); }, get register_asset() { return tx('Registered an ad asset'); }, get list_assets() { return tx('Looked at the ad assets'); },
  get save_content() { return tx('Saved a brief or an article'); }, get list_content() { return tx('Looked through the content library'); }, get read_content() { return tx('Read a brief or an article'); }, get list_keywords() { return tx('Read the keyword plan'); }, get save_keywords() { return tx('Saved the keyword plan'); }, get save_blueprint() { return tx('Saved the build plan'); },
  get save_swipes() { return tx('Saved competitor ads'); }, get list_swipes() { return tx('Read the competitor ads'); }, get rate_swipes() { return tx('Scored the competitor ads'); }, get save_concept() { return tx('Saved an ad concept'); }, get list_concepts() { return tx('Looked through the ad concepts'); }, get read_concept() { return tx('Read an ad concept'); },
  get save_lesson() { return tx('Suggested a lesson'); }, get list_lessons() { return tx('Read the team\'s lessons'); }, get record_outcome() { return tx('Recorded a result check'); }, get verify_figures() { return tx('Recorded the figures it read again'); }, get save_working_note() { return tx('Saved a working note'); },
  get ask_colleague() { return tx('Asked a colleague'); }, get submit_review() { return tx('Gave its verdict'); }, get set_connection() { return tx('Recorded the state of a connection'); }, get report_execution() { return tx('Reported how applying the change went'); },
};
const BUILT_IN_STEP: Record<string, string> = { get Read() { return tx('Read a file'); }, get Glob() { return tx('Searched the files'); }, get Grep() { return tx('Searched the files'); }, get Write() { return tx('Wrote a file'); }, get Edit() { return tx('Edited a file'); }, get Bash() { return tx('Ran a script'); }, get PowerShell() { return tx('Ran a script'); },
  get WebFetch() { return tx('Opened a web page'); }, get WebSearch() { return tx('Searched the web'); }, get Skill() { return tx('Loaded a skill'); }, get ToolSearch() { return tx('Looked for a tool'); }, get Task() { return tx('Gave part of the job to a helper'); }, get Agent() { return tx('Gave part of the job to a helper'); }, get TodoWrite() { return tx('Updated its to-do list'); } };
const SERVER_STEP: Record<string, string> = { 'meta-ads': 'Meta Ads', 'google-ads': 'Google Ads', get 'chrome-devtools'() { return tx('the browser'); }, get rem() { return tx('the competitor teardown tool'); }, get markitdown() { return tx('the document reader'); } };
export function toolLabel(raw: unknown): string {
  const name = String(raw ?? '');
  if (!name.startsWith('mcp__')) return BUILT_IN_STEP[name] ?? tx`Used ${name}`;
  const [, server, ...rest] = name.split('__'); const tool = rest.join('__');
  if (server === 'agency') return PANEL_STEP[tool] ?? tx('Used one of the panel\'s tools');
  if (server === 'chrome-devtools') return /screenshot|snapshot/.test(tool) ? tx('Looked at a page in the browser') : /lighthouse|performance/.test(tool) ? tx('Measured a page in the browser') : tx('Opened a page in the browser');
  const what = SERVER_STEP[server] ?? server.replace(/[_-]+/g, ' ');
  return /(^|_)(create|update|upload|pause|activate|duplicate|delete|edit|set)(_|$)/.test(tool) ? tx`Changed something in ${what}` : tx`Read ${what}`;
}
/** The tool's id as it is, shortened, shown small after the plain label. */
export const toolId = (raw: unknown) => String(raw ?? '').replace(/^mcp__/, '').replace(/__/g, ' › ');

/** A question this run asked a colleague (ask_colleague): the question in the activity, the answer behind a toggle. */
function ConsultRow({ e, onOpen }: { e: any; onOpen: (runId: string) => void }) {
  const { boot } = useApp();
  const [show, setShow] = useState(false);
  const d = e.data;
  return <div className="body"><b>{tx('Asked the ')}{agentName(boot, d.agent_id)}:</b> {d.question}
    <div className="row wrap tiny" style={{ gap: 12, marginTop: 4 }}>
      {d.ok ? <button className="linkish" aria-expanded={show} onClick={() => setShow(!show)}>{show ? tx('Hide the answer') : tx('Show the answer')}</button> : <span className="muted">{tx('No answer: ')}{d.error ?? tx('the colleague could not answer')}</span>}
      {d.run_id && <button className="linkish" onClick={() => onOpen(d.run_id)}>{tx('See how it was answered')}</button>}
      {d.why && <span className="muted">{tx('Needed for: ')}{d.why}</span>}
    </div>
    {show && d.answer && <div className="answer">{d.answer}</div>}
  </div>;
}

// ───────────────────────── run log (live)
export function RunDrawer({ id, onClose }: { id: string; onClose: () => void }) {
  const { boot, toast } = useApp();
  const { data, reload } = useData<any>(`/runs/${id}`);
  const [report, setReport] = useState<string | null>(null);
  const [other, setOther] = useState<string | null>(null);
  const end = useRef<HTMLDivElement>(null);
  const time = useElapsedClock(data?.status === 'running');
  useLive((e) => { if ((e.type === 'run_event' && e.runId === id) || (e.type === 'run' && e.id === id)) reload(); });
  useEffect(() => { if (data?.status === 'running') end.current?.scrollIntoView({ block: 'end' }); }, [data?.events?.length]);
  if (!data) return <Drawer title={tx('Job')} onClose={onClose}><Loading /></Drawer>;
  const a = { name: agentName(boot, data.agent_id) };
  const live = data.status === 'running' || data.status === 'queued';
  const q = data.trigger === 'consult' ? data.brief?.consult : null; // this run is itself an answer to a colleague
  const icon = (k: string) => k === 'consult' ? <MessagesSquare /> : k === 'tool' ? <Wrench /> : k === 'blocked' ? <ShieldAlert /> : k === 'tool_error' ? <X /> : k === 'text' ? <MessageSquareText /> : <ChevronRight />;
  return <Drawer wide onClose={onClose} title={<span className="row"><Avatar agentId={data.agent_id} />{a?.name}</span>}
    intro={data.trigger === 'test' ? tx('One test: a practice situation with a known right answer. Everything the agent read and did is listed in order. Nothing was sent, saved or changed.') : tx('One job by one agent: everything it read and did, in order, newest at the bottom.')}
    sub={<span className="row wrap" style={{ gap: 12 }}><Status value={data.status} />{q && <span>{tx('Answered a colleague')}</span>}<span>{fmt.dateTime(data.started_at ?? data.created_at)}</span><span>{elapsedLabel(data.started_at, data.finished_at, time)}</span>{data.model && <span className="mono">{data.model}</span>}{data.turns != null && <span>{data.turns}{tx(' steps')}</span>}
      {data.input_tokens != null && <span>{fmt.n(data.input_tokens)}{tx(' input tokens')}</span>}{data.output_tokens != null && <span>{fmt.n(data.output_tokens)}{tx(' output tokens')}</span>}
      {data.cost_usd != null && <span>US${data.cost_usd.toFixed(2)}{tx(' of usage')}</span>}</span>}
    foot={<>{data.report && <Button onClick={() => setReport(data.report.id)}>{tx('Open report')}</Button>}{live && <ConfirmButton size="md" variant="danger" icon={<Square />} text={tx('Stop')} label={tx('Stop this job now. What it has done so far is kept.')} confirmLabel={tx('Yes, stop it')} onConfirm={() => api(`/runs/${id}/cancel`, { method: 'POST' }).then(() => toast(tx('Stopping this job.'))).catch((e) => toast(e.message, true))} />}</>}>
    {q && <Callout action={data.asked_by ? <Button size="sm" onClick={() => setOther(data.asked_by.run_id)}>{tx('Open that job')}</Button> : undefined}><b>{tx('The ')}{agentName(boot, q.asker_agent_id)}{tx(' asked, in the middle of ')}{q.cycle ? tx`the ${q.cycle} cycle` : 'a job'}:</b> {q.question}{q.why ? <div className="muted" style={{ marginTop: 4 }}>{tx('Needed for: ')}{q.why}</div> : null}
      <div className="muted" style={{ marginTop: 4 }}>{tx('A short, read-only answer. It proposes nothing and saves nothing.')}</div></Callout>}
    {data.error && <Callout tone="bad">{tx(data.error)}</Callout>}
    {data.summary && <Callout tone="good">{q ? <><b>{tx('The answer:')}</b> <span style={{ whiteSpace: 'pre-wrap' }}>{data.summary}</span></> : data.summary}</Callout>}
    {data.knew && <div className="small muted">{knewLine(data.knew)}</div>}
    <div className="log">
      {data.events.length === 0 && <div className="muted small">{live ? tx('Starting the session…') : tx('No activity was recorded.')}</div>}
      {data.events.map((e: any) => <div key={e.id} className={`log-row ${e.kind}`}>
        <span className="t">{fmt.time(e.ts)}</span>{icon(e.kind)}
        {e.kind === 'consult' ? <ConsultRow e={e} onOpen={setOther} /> : <div className="body">{e.kind === 'tool' ? <><span>{toolLabel(e.data.name)}</span> <span className="muted mono tiny">{toolId(e.data.name)} {e.data.input}</span></>
          : e.kind === 'blocked' ? <><b>{tx('Not allowed:')}</b> {toolLabel(e.data.tool).toLowerCase()}. {e.data.reason} <span className="muted mono tiny">{toolId(e.data.tool)}</span></>
          : e.kind === 'progress' ? <>{e.data.text}{e.data.detail && <small className="creative-progress-detail" dir="auto">{e.data.detail}</small>}</>
          : e.data.text}</div>}
      </div>)}
      <div ref={end} />
    </div>
    {report && <ReportDrawer id={report} onClose={() => setReport(null)} />}
    {other && <RunDrawer id={other} onClose={() => setOther(null)} />}
  </Drawer>;
}

// ───────────────────────── reports
export function ReportDrawer({ id, onClose, expectedWorkspace, auditNotice }: { id: string; onClose: () => void; expectedWorkspace?:string; auditNotice?:React.ReactNode }) {
  const { boot, toast } = useApp();
  const { data,error,reload } = useData<any>(`/reports/${id}`);
  if(error||data&&expectedWorkspace&&(data.workspace_id!==expectedWorkspace||data.agent_id!=='report-analyst'))return <Drawer title={tx('Report')} onClose={onClose}><p role="alert">{tx('This report is unavailable for the selected business.')}</p></Drawer>;
  if (!data) return <Drawer title={tx('Report')} onClose={onClose}><Loading /></Drawer>;
  const hl = data.data?.highlights ?? [];
  // Figures a manager read again from the source: one line, with the table behind it.
  const checks: any[] = data.checks?.items ?? []; const differ = checks.filter((c) => !c.match).length;
  const thing = data.checks?.facts ? [tx('fact checked'), tx('facts checked')] : [tx('figure re-checked'), tx('figures re-checked')];
  const persianAudit=data.agent_id==='report-analyst'&&/[\u0600-\u06ff]/.test(data.brief||data.title);
  if(data.agent_id==='report-analyst'&&data.visual)return <VisualAudit key={id} report={data} fa={persianAudit} onClose={onClose} refresh={reload}/>;
  return <Drawer wide dir={persianAudit?'rtl':undefined} onClose={onClose} title={data.title} intro={persianAudit?'خلاصهٔ تصمیم و گزارش کامل همراه با شواهد':tx('The short version first. The full report, with the evidence, is underneath.')}
    sub={<span className="row wrap" style={{ gap: 12 }}><DeptChip dept={data.department} /><span>{agentName(boot, data.agent_id)}</span><span>{fmt.dateTime(data.created_at)}</span>{data.score != null && <span className="score"><b>{Math.round(data.score)}</b>/100</span>}</span>}
    foot={<Button onClick={() => navigator.clipboard.writeText(data.markdown).then(() => toast(tx('The full report was copied.'))).catch(() => toast(tx('The report could not be copied. Open "Full report" and select the text instead.'), true))}>{tx('Copy the full report')}</Button>}>
    {checks.length > 0 && <details><summary><span className={`badge ${differ ? 'warn' : 'good'}`}>{count(checks.length, thing[0], thing[1])}{tx(' by the ')}{agentName(boot, data.checks.by)}: {differ === 0 ? (checks.length === 1 ? tx('it matches') : tx('all match')) : tx`${checks.length - differ} match, ${differ} ${differ === 1 ? 'differs' : 'differ'}`}</span></summary>
      <div className="table-wrap" style={{ marginTop: 8 }}><table className="table"><thead><tr><th>{tx('Claim')}</th><th>{tx('In the report')}</th><th>{tx('Read again')}</th><th>{tx('Period')}</th><th>{tx('Source')}</th></tr></thead>
        <tbody>{checks.map((c, i) => <tr key={i}><td className="small">{c.claim}{c.note && <div className="tiny muted">{c.note}</div>}</td><td className="small num">{c.reported_value}</td>
          <td className="small num">{c.match ? c.reread_value : <span className="badge warn">{c.reread_value}</span>}</td><td className="small dim">{c.date_range}</td><td className="small dim">{c.source}</td></tr>)}</tbody></table></div></details>}
    {verdictLabel(data) && <div className="row"><span className={`badge ${data.data.review.verdict === 'approved' ? 'good' : 'warn'}`}>{verdictLabel(data)}</span></div>}
    <Brief report={data} lead />
    {data.agent_id==='report-analyst'&&auditNotice}
    {hl.length > 0 && <div className="card"><div className="stat-strip" style={{ gridTemplateColumns: `repeat(${Math.min(4, hl.length)}, minmax(0, 1fr))` }}>{hl.slice(0, 8).map((h: any, i: number) => <div key={i} className="stat" style={i >= 4 ? { borderTop: '1px solid var(--line)' } : undefined}>
      <div className="label">{h.label}</div><div className="value" style={{ fontSize: 19, letterSpacing: '-0.025em', lineHeight: 1.2 }}>{h.value}</div>
      {h.tone && h.tone !== 'neutral' && <div className="foot"><span className={`badge ${h.tone}`}>{h.tone === 'good' ? tx('Good') : h.tone === 'warn' ? tx('Watch') : tx('Problem')}</span></div>}</div>)}</div></div>}
    <details className="report-full"><summary>{persianAudit?'گزارش کامل':tx('Full report')}</summary><div className="col" style={{ gap: 14, paddingBlockStart: 12, paddingInlineStart: 15 }}>
      {data.summary && <p className="dim" style={{ maxWidth: '72ch' }}>{data.summary}</p>}
      <Markdown text={data.markdown} /></div></details>
  </Drawer>;
}
export function ReportList({ path, empty }: { path: string; empty?: string }) {
  const { boot } = useApp();
  const { data } = useData<any[]>(path, ['report']);
  const [open, setOpen] = useState<string | null>(null);
  if (!data) return <Loading />;
  if (!data.length) return <Empty title={tx('No reports yet')} action={<a className="btn primary" href="#/desk">{tx('Ask the team')}</a>}>{empty ?? tx('Ask the team for something, and what they write for you is listed here.')}</Empty>;
  return <>
    <div className="rows">{data.map((r) => <div key={r.id} className="lrow click" data-dept={r.department} onClick={() => setOpen(r.id)} role="button" tabIndex={0} onKeyDown={(e) => e.key === 'Enter' && setOpen(r.id)}>
      <Avatar agentId={r.agent_id} />
      <div className="grow"><div className="title truncate">{r.title}</div><div style={{ marginTop: 4 }}><Brief report={r} size="sm" /></div>
        <div className="tiny muted" style={{ marginTop: 5 }}>{agentName(boot, r.agent_id)}{r.kind === 'review' ? tx(', manager review') : ''}, {fmt.ago(r.created_at)}</div></div>
      {r.score != null && <span className="score"><b>{Math.round(r.score)}</b>/100</span>}
      <ChevronRight style={{ width: 15, height: 15, color: 'var(--ink-3)' }} />
    </div>)}</div>
    {open && <ReportDrawer id={open} onClose={() => setOpen(null)} />}
  </>;
}

// ───────────────────────── "waiting on you" strip for a department
export function WaitingBar({ dept }: { dept: string }) {
  const { ws, go } = useApp();
  const { data } = useData<any>(`/ws/${ws.id}/actions?status=proposed&dept=${dept}`, ['action']);
  const n = data?.items.length ?? 0;
  if (!n) return null;
  return <div className="callout warn" style={{ alignItems: 'center' }}><div className="grow"><b>{n === 1 ? tx`${n} decision from this team is waiting on you.` : tx`${n} decisions from this team are waiting on you.`}</b> <span className="dim">{data.items.slice(0, 2).map((a: any) => a.title).join(', ')}{n > 2 ? tx`, and ${n - 2} more` : ''}</span></div>
    <Button size="sm" variant="primary" onClick={() => go(`/approvals/proposed/${dept}`)}>{tx('Review')}</Button></div>;
}

/** Saves one schedule and says what happened. Shared by the schedules table and the cycle cards. */
/** 0 is Sunday, as in the schedule itself. */
export const weekdayName = (day: number, fa = isPersian()) => new Date(Date.UTC(2026, 0, 4 + day)).toLocaleDateString(fa ? 'fa-IR' : 'en-US', { weekday: 'long', timeZone: 'UTC' });
export const saveSchedule = (s: any, patch: any, toast: (msg: string, bad?: boolean) => void) => api(`/schedules/${s.id}`, { method: 'PUT', body: patch })
  .then((r: any) => { toast(patch.enabled === true ? tx`Schedule on. Next: ${fmt.until(r.next_run_at)}.` : patch.enabled === false ? tx('Schedule off. It no longer starts by itself.') : tx`Schedule saved: ${everyDays(r.every_days)} at ${r.at_time}.`); })
  .catch((e) => toast(e.message, true));
/** The engine lists its own default as "Default (recommended)", which reads like a second "Follow the model plan": name it for what it is. */
export const modelName = (m: { value: string; name: string }) => (m.value === 'default' ? tx('Claude Code\'s own default') : m.name);
/** "every day", "every 3 days"; with `cap`, starting with a capital. */
export const everyDays = (n: number, cap = false) => { const s = Number(n) === 1 ? tx('every day') : tx`every ${n} days`; return cap ? s[0].toUpperCase() + s.slice(1) : s; };

// ───────────────────────── cycles (handoff chains) and their schedule
export function Cycles({ dept }: { dept: string }) {
  const { boot, ws, toast } = useApp();
  const { data: schedules, reload } = useData<any[]>(`/ws/${ws.id}/schedules`);
  const { data: prs } = useData<any[]>(`/ws/${ws.id}/pipeline-runs?limit=40`, ['pipeline', 'run']);
  const [busy, setBusy] = useState(''); const [edit, setEdit] = useState('');
  const pipes = boot.pipelines.filter((p) => p.dept === dept && !p.needs);
  const run = (p: any) => { setBusy(p.id); api(`/ws/${ws.id}/pipelines/${p.id}/run`, { body: {} }).then(() => toast(tx`${p.name} started.`)).catch((e) => toast(e.message, true)).finally(() => setBusy('')); };
  const save = (s: any, patch: any) => saveSchedule(s, patch, toast).then(reload);
  return <div className="card cycles" data-dept={dept}><div className="rows">{pipes.map((p) => {
    const s = schedules?.find((x) => x.pipeline_id === p.id);
    const active = prs?.find((r) => r.pipeline_id === p.id && r.status === 'running');
    const last = prs?.find((r) => r.pipeline_id === p.id && r.status !== 'running');
    const shown = active ?? last;
    return <div key={p.id} className="lrow" style={{ alignItems: 'flex-start' }}>
      <div className="grow col" style={{ gap: 6 }}>
        <div className="row wrap" style={{ gap: 10 }}><span className="title">{p.name}</span>{active && <span className="badge info live">{tx('Team working')}</span>}</div>
        {p.description && <div className="small dim">{p.description}</div>}
        <div className="steps">{p.steps.map((id: string, i: number) => { const r = shown?.runs?.find((x: any) => x.agent_id === id); return <span key={id} className="row" style={{ gap: 6 }}>{i > 0 && <span className="step-arrow">→</span>}<span className={`step ${r?.status ?? ''}`}>{agentName(boot, id)}</span></span>; })}</div>
        {s && (edit === p.id ? <div className="sched-edit">
          <span>{tx('Every')}</span><Input type="number" min={1} max={90} defaultValue={s.every_days} style={{ width: 58 }} onBlur={(e) => Number(e.target.value) !== s.every_days && save(s, { every_days: Number(e.target.value) })} aria-label={tx('Every N days')} />
          <span>{tx('days at')}</span><Input type="time" defaultValue={s.at_time} style={{ width: 128 }} onBlur={(e) => e.target.value !== s.at_time && save(s, { at_time: e.target.value })} aria-label={tx('Time of day')} />
          <Toggle on={!!s.enabled} onChange={(v) => save(s, { enabled: v })} label={tx`Schedule ${p.name}`} /><span>{s.enabled ? tx('On') : tx('Off')}</span>
          <button className="linkish" onClick={() => setEdit('')}>{tx('Done')}</button></div>
          : <button className={`sched ${s.enabled ? 'on' : ''}`} onClick={() => setEdit(p.id)} title={tx('Change the schedule')}><CalendarClock />{s.enabled ? tx`${everyDays(s.every_days, true)} at ${s.at_time}, next ${fmt.until(s.next_run_at)}` : tx`Schedule off (${everyDays(s.every_days)} at ${s.at_time})`}{last ? tx`, last ran ${fmt.ago(last.finished_at ?? last.started_at)}` : ''}</button>)}
        {last?.note && !active && <div className="tiny muted">{last.note}</div>}
      </div>
      <ConfirmButton size="md" calm variant={active ? undefined : 'primary'} icon={<Play />} busy={busy === p.id} disabled={!!active} text={active ? tx('Running') : tx('Run now')} label={tx`Start the ${p.name} cycle now. ${USES_PLAN}`} confirmLabel={tx('Yes, start it')} onConfirm={() => run(p)} />
    </div>;
  })}</div></div>;
}

// ───────────────────────── manager's latest word
export function ManagerReview({ dept }: { dept: string }) {
  const { boot, ws } = useApp();
  const mgr = boot.departments.find((d) => d.id === dept)?.manager;
  const { data } = useData<any[]>(`/ws/${ws.id}/reports?agent=${mgr}&limit=1`, ['report']);
  const [open, setOpen] = useState(false);
  const r = data?.[0];
  if (!r) return null;
  return <div className="row top mgr-says" data-dept={dept} style={{ gap: 16 }}>
    <Avatar agentId={mgr} lg />
    <div className="grow"><div className="eyebrow row wrap mgr-eyebrow" style={{ gap: '2px 10px' }}><span>{agentName(boot, mgr)}</span><span>{fmt.ago(r.created_at)}</span>{verdictLabel(r) && <span>{verdictLabel(r)}</span>}{r.score != null && <><span>{Math.round(r.score)}/100</span></>}</div>
      <div style={{ marginTop: 8 }}><Brief report={r} /></div>
      <button className="linkish" style={{ marginTop: 8, color: 'var(--accent-ink)' }} onClick={() => setOpen(true)}>{tx('Read the full review')}</button></div>
    {open && <ReportDrawer id={r.id} onClose={() => setOpen(false)} />}
  </div>;
}

// ───────────────────────── scorecard: the parts, in words. There is no single made-up total.
export const scoreText = (c: any): string | null => (c?.score?.avg == null ? null : tx`${Math.round(c.score.avg)} out of 100 over the last ${c.score.n === 1 ? 'review' : tx`${c.score.n} reviews`}`);
export const approvalText = (c: any): string | null => { const n = (c?.approvals?.approved ?? 0) + (c?.approvals?.rejected ?? 0); return n ? tx`${c.approvals.approved} of ${count(n, 'decision', 'decisions')} approved` : null; };
/** An agent's tests in one line, from its row in the Tests list: "5 of 6 passed (14 Nov)", or that none has been run. */
export const testsText = (t: any): string | null => (!t || !t.tests ? null : t.ran === 0 ? tx('not run yet') : tx`${t.passed} of ${t.tests} passed (${fmt.day(t.last_at)})${t.tests > t.ran ? tx`, ${count(t.tests - t.ran, 'test', 'tests')} not run yet` : ''}`);
export const resultsText = (c: any): string | null => { const o = c?.outcomes ?? {};
  const parts = ([[o.kept, 'kept'], [o.not_kept, tx('not kept')], [o.too_early, tx('too early to tell')], [o.cannot_tell, tx('cannot be told')]] as [number, string][]).filter(([n]) => n > 0).map(([n, l]) => `${n} ${l}`);
  return parts.length ? parts.join(', ') : null; };
const verdictDot = (v: string) => (v === 'kept' ? 'low' : v === 'not_kept' ? 'high' : v === 'cannot_tell' ? 'medium' : '');

/** In the agent drawer: the manager's score and last note, the owner's approvals, results, failed jobs and tests. Each part says what will fill it while it is empty. */
function HowDoing({ a, card, tests, testsKnown, onTests }: { a: any; card?: any; tests?: any; testsKnown: boolean; onTests: () => void }) {
  const score = scoreText(card), approvals = approvalText(card), results = resultsText(card);
  const r = card?.runs30; const s = card?.score; const waiting = card?.approvals?.waiting ?? 0;
  const noScore = a.role === 'cmo' ? tx('The CMO is not scored by a manager.') : a.role === 'operator' ? tx('This role works outside the team\'s cycles, so no manager scores it.') : tx('No review yet. It appears after a manager reviews this agent\'s work.');
  const testLine = <><dt>{tx('Tests')}</dt><dd>{!testsKnown ? <span className="muted">{tx('Shown after the panel is restarted.')}</span> : testsText(tests)
    ? <>{testsText(tests)!.replace(/^n/, 'N')}{tests.changed ? <span className="muted">{tx('. Its method changed since a test last passed.')}</span> : null} <button className="linkish" onClick={onTests}>{tx('Open its tests')}</button></>
    : <span className="muted">{tx('No test has been written for this agent yet.')}</span>}</dd></>;
  return <div><h3 style={{ marginBottom: 8 }}>{tx('How this agent is doing')}</h3>
    {!score && !approvals && !results && !r?.total && !waiting ? <><div className="small muted" style={{ marginBottom: 10 }}>{tx('Nothing from real work yet. A manager score appears after its work is reviewed, your approvals after you decide on what it proposes, and results once an applied change reaches its review date.')}</div><dl className="kv">{testLine}</dl></>
      : <dl className="kv">
        <dt>{tx('Manager score')}</dt><dd>{score ? <>{score}{s.trend ? <>, <b>{s.trend}</b>{tx(' against the 5 before')}</> : <span className="muted">{tx('. Too few reviews yet to show a trend.')}</span>}</> : <span className="muted">{noScore}</span>}</dd>
        {s?.last_note && <><dt>{tx('Last manager note')}</dt><dd>{s.last_note}<div className="tiny muted" style={{ marginTop: 3 }}>{s.last_by}, {fmt.date(s.last_at)}{s.last_score != null ? tx`, ${Math.round(s.last_score)} out of 100` : ''}</div></dd></>}
        <dt>{tx('Your approvals')}</dt><dd>{approvals ? <>{approvals}{card.approvals.edited ? tx`, ${card.approvals.edited} after your edits` : ''}{waiting ? tx`; ${waiting} waiting for you` : ''}</>
          : <span className="muted">{waiting ? tx`None decided yet; ${waiting} waiting for you.` : tx('No decisions yet. It fills in as you approve or reject what this agent proposes.')}</span>}</dd>
        <dt>{tx('Results')}</dt><dd>{results ?? <span className="muted">{tx('None checked yet. An applied change is checked on its review date.')}</span>}</dd>
        <dt>{tx('Jobs, last 30 days')}</dt><dd>{r?.total ? tx`${r.finished} finished, ${r.failed} failed` : <span className="muted">{tx('No jobs in the last 30 days.')}</span>}</dd>
        {testLine}
      </dl>}
  </div>;
}

/** What the agent is given at the start of every job besides its instructions: its own working notes (the owner can edit or delete them), its manager's last notes and how its changes turned out. */
export function Learned({ agentId }: { agentId: string }) {
  const { ws, toast } = useApp();
  const { data, error, reload } = useData<any>(`/ws/${ws.id}/agents/${agentId}/memory`, ['note', 'action','report','run']);
  const [edit, setEdit] = useState<{ id: string; note: string } | null>(null);
  const [all, setAll] = useState(false);
  const call = (id: string, method: string, ok: string, body?: unknown) => api(`/ws/${ws.id}/notes/${id}`, { method, body }).then(() => { toast(ok); setEdit(null); reload(); }).catch((e) => toast(e.message, true));
  const notes: any[] = data?.notes ?? []; const feedback: any[] = data?.feedback ?? []; const track: any[] = data?.track ?? [];
  const row = { padding: '9px 20px', alignItems: 'flex-start' } as const;
  return <div><h3 style={{ marginBottom: 6 }}>{tx('What this agent has learned')}</h3>
    <p className="small muted" style={{ marginBottom: 12 }}>{tx('Regular jobs use recent completed work, working notes and feedback from this business. Daily checks use a shorter brief. Accepted lessons are managed in Settings.')}</p>
    {!data && !error ? <Loading rows={2} /> : <div className="col" style={{ gap: 14 }}>
      <div><div className="eyebrow">{tx('Working notes')}</div>
        {notes.length === 0 ? <div className="small muted" style={{ marginTop: 6 }}>{tx('No working notes yet. After a job, this agent may save a practical tip for next time, such as which report filter works for this account.')}</div>
          : <div className="rows" style={{ margin: '4px -20px 0' }}>{(all ? notes : notes.slice(0, 4)).map((n) => <div key={n.id} className="lrow" style={row}>
            {edit?.id === n.id ? <div className="grow col"><Textarea autoFocus maxLength={300} value={edit!.note} onChange={(e) => setEdit({ id: n.id, note: e.target.value })} aria-label={tx('Working note')} />
              <div className="row"><Button size="sm" variant="primary" onClick={() => call(n.id, 'PUT', tx('Note updated. The agent uses it from its next job.'), { note: edit!.note })}>{tx('Save')}</Button><Button size="sm" variant="ghost" onClick={() => setEdit(null)}>{tx('Cancel')}</Button></div></div>
              : <><div className="grow"><div className="small">{n.note}</div><div className="tiny muted" style={{ marginTop: 3 }}>{n.when_it_applies ? tx`For: ${n.when_it_applies}. ` : ''}{tx('Saved ')}{fmt.date(n.created_at)}{n.updated_at ? tx(', edited by you') : ''}</div></div>
                <Button size="sm" variant="ghost" onClick={() => setEdit({ id: n.id, note: n.note })}>{tx('Edit')}</Button>
                <ConfirmButton label={tx('Delete this note')} confirmLabel={tx('Delete')} icon={<Trash2 />} onConfirm={() => call(n.id, 'DELETE', tx('Note deleted.'))} /></>}
          </div>)}</div>}
        {notes.length > 4 && <button className="linkish" onClick={() => setAll(!all)}>{all ? tx('Show fewer') : tx`Show all ${notes.length} notes`}</button>}
      </div>
      <div><div className="eyebrow">{tx('What its manager said')}</div>
        {feedback.length === 0 ? <div className="small muted" style={{ marginTop: 6 }}>{tx('No manager feedback yet. The notes from its last three reviews appear here.')}</div>
          : <div className="rows" style={{ margin: '4px -20px 0' }}>{feedback.map((f, i) => <div key={i} className="lrow" style={row}><div className="grow"><div className="small">{f.note || tx('No note was given with this score.')}</div>
            <div className="tiny muted" style={{ marginTop: 3 }}>{f.by}, {fmt.date(f.at)}, {Math.round(f.score)}{tx(' out of 100')}</div></div></div>)}</div>}
      </div>
      <div><div className="eyebrow">{tx('How its changes turned out')}</div>
        {track.length === 0 ? <div className="small muted" style={{ marginTop: 6 }}>{tx('No results yet. They appear when a change this agent proposed has been applied and then checked on its review date.')}</div>
          : <div className="rows" style={{ margin: '4px -20px 0' }}>{track.map((t) => <div key={t.action_id} className="lrow" style={row}><div className="grow"><div className="small">{t.title}</div>
            <div className="tiny muted" style={{ marginTop: 3 }}><span className={`risk-dot ${verdictDot(t.verdict)}`} style={{ marginInlineEnd: 7, verticalAlign: 'middle' }} />{t.line}. {t.note ? `${t.note} ` : ''}{tx('Checked ')}{fmt.date(t.at)}.</div></div></div>)}</div>}
      </div>
    </div>}
  </div>;
}

// ───────────────────────── team
const ACCESS = ['treg (ad libraries, TikTok, Google results, social and SEO data)', 'Google Ads (read only)', 'Meta Ads (read only)', 'the browser', 'the competitor teardown tool', 'the connectors you added', 'web search', 'writing files', 'running scripts', 'write files', 'run scripts', 'search the web'];
/** The server describes a role's tools in one English line; in Persian it is rebuilt from the parts it names. */
function accessText(line: string) {
  if (!isPersian() || tx(line) !== line) return tx(line);
  const parts = (text = '') => ACCESS.map((name) => ({ name, at: text.toLowerCase().indexOf(name.toLowerCase()) })).filter((x) => x.at >= 0).sort((a, b) => a.at - b.at).map((x) => tx(x.name)).join('، ');
  const [can, cannot] = line.split('; cannot ');
  const have = parts(can) || tx(can);
  return cannot ? `${have}${tx('; no access to: ')}${parts(cannot)}` : have;
}
export function AgentDrawer({ id, onClose }: { id: string; onClose: () => void }) {
  const { boot, ws, toast, go } = useApp();
  const a = boot.agents.find((x) => x.id === id);
  const { data: team, reload } = useData<any>(`/ws/${ws.id}/team`, ['run', 'agent_model', 'model_login', 'meta_access']);
  const { data: runs } = useData<any[]>(`/ws/${ws.id}/runs?limit=200`, ['run']);
  const { data: tests } = useData<any>(`/ws/${ws.id}/tests`, ['test']); // answers "not found" until the panel is restarted after this was added
  const row = team?.agents.find((x: any) => x.id === id);
  const [cfg, setCfg] = useState<any>(null);
  const [instruction, setInstruction] = useState('');
  const [open, setOpen] = useState<string | null>(null);
  const [savingMeta, setSavingMeta] = useState(false);
  const saveMeta = async (key: 'read' | 'write', value: boolean) => {
    if (savingMeta) return;
    setSavingMeta(true);
    try { await api(`/ws/${ws.id}/agents/${id}/meta-access`, { method: 'PUT', body: { [key]: value } }); await reload(); }
    catch (e) { toast((e as Error).message, true); }
    finally { setSavingMeta(false); }
  };
  useEffect(() => { if (row && !cfg) setCfg({ enabled: !!row.config.enabled, model: row.config.model ?? '', effort: row.config.effort ?? '', extra_instructions: row.config.extra_instructions ?? '' }); }, [row]);
  const save = (patch: any, said = tx('Saved. It applies from this agent\'s next job.')) => { const next = { ...cfg, ...patch }; setCfg(next); return api(`/ws/${ws.id}/agents/${id}`, { method: 'PUT', body: next }).then(() => { toast(said); reload(); }).catch((e) => toast(e.message, true)); };
  const [savedText, setSavedText] = useState<string | null>(null); // the extra instructions as last saved, so leaving the box unchanged saves nothing
  const mine = (runs ?? []).filter((r) => r.agent_id === id).slice(0, 8);
  const later = <span className="muted">{tx('Loading…')}</span>;
  if (!a) { // a role that was merged into another one: its history is kept, but there is nothing to configure or run
    const now = boot.retired_agents?.[id]?.now;
    return <Drawer onClose={onClose} title={<span className="row"><Avatar agentId={id} lg />{agentName(boot, id)}</span>}>
      <p className="small dim">{tx('This role is no longer on the team')}{now ? tx`; its work is now done by the ${agentName(boot, now)}` : ''}{tx('. Its past jobs and reports are kept.')}</p>
    </Drawer>;
  }
  return <Drawer onClose={onClose} title={<span className="row"><Avatar agentId={id} lg />{a.name}</span>} sub={<span className="row wrap" style={{ gap: 10 }}><DeptChip dept={a.dept} /><span>{a.title}</span></span>}
    foot={a.id !== 'executor' && <><Input placeholder={tx('Optional instruction for this job')} aria-label={tx('Optional instruction for this job')} value={instruction} onChange={(e) => setInstruction(e.target.value)} />
      <ConfirmButton size="md" calm variant="primary" icon={<Play />} text={tx('Run report')} label={tx`This agent will prepare a report only. Use the Director for a change with independent review. ${USES_PLAN}`} confirmLabel={tx('Run report')} onConfirm={() => api(`/ws/${ws.id}/agents/${id}/run`, { body: { instruction } }).then((r) => { toast(tx`${a.name} is on it.`); setOpen(r.id); }).catch((e) => toast(e.message, true))} /></>}>
    <p style={{ fontSize: 16, lineHeight: 1.5, letterSpacing: '-0.012em' }}>{tx(a.mission)}</p>
    <HowDoing a={a} card={row?.scorecard} tests={tests?.agents?.find((x: any) => x.agent_id === id)} testsKnown={!!tests} onTests={() => { onClose(); go(`/team/tests/${id}`); }} />
    <dl className="kv">
      <dt>{tx('Can use')}</dt><dd>{row?.can_use ? <>{accessText(row.can_use)}.{a.id !== 'executor' && <span className="muted">{tx(' Everyone can read the client\'s files and the team\'s reports, and ask a colleague.')}</span>}</> : later}</dd>
      <dt>{tx('Next job')}</dt><dd>{tx(row?.runs_on ?? later)}</dd>
      {row?.last_run?.model && <><dt>{tx('Last job')}</dt><dd>{row.last_run.model}</dd></>}
    </dl>
    {row?.meta_access && <section aria-label={tx('Meta Ads permissions')}>
      <h3>{tx('Meta Ads permissions')}</h3>
      <div className="form-grid" style={{ marginTop: 10 }}>
        <Field label={tx('Read')} hint={tx('Read the connected account for this project.')}><div className="row">
          <Toggle on={row.meta_access.read} disabled={savingMeta} label={tx('Read Meta Ads')} onChange={value => { void saveMeta('read', value); }} />
          <span>{row.meta_access.read ? tx('On') : tx('Off')}</span>
        </div></Field>
        <Field label={a.id === 'executor' ? tx('Write after approval') : tx('Write proposals')}
          hint={a.id === 'executor' ? tx('Apply one approved change and verify it.') : tx('Send proposed changes to Approvals.')}><div className="row">
          <Toggle on={row.meta_access.write} disabled={savingMeta} label={a.id === 'executor' ? tx('Write Meta Ads after approval') : tx('Write Meta Ads proposals')} onChange={value => { void saveMeta('write', value); }} />
          <span>{row.meta_access.write ? tx('On') : tx('Off')}</span>
        </div></Field>
      </div>
      {team?.meta_read === false && <p className="small muted">{tx('Project-wide reading is off. ')}<a href="#/meta/connection" onClick={onClose}>{tx('Manage project permissions')}</a></p>}
    </section>}
    {cfg && <div className="form-grid">
      <Field label={tx('Active')}><div className="row"><Toggle on={cfg.enabled} onChange={(v) => save({ enabled: v }, v ? tx`${a.name} is on. It takes part in cycles again.` : tx`${a.name} is off. Cycles skip its step.`)} label={tx('Agent active')} /><span className="small"><b>{cfg.enabled ? tx('On.') : tx('Off.')}</b> <span className="muted">{cfg.enabled ? tx('Takes part in cycles.') : tx('Skipped in every cycle.')}</span></span></div></Field>
      {row?.model && <AgentModelField key={`${ws.id}/${id}/${row.model.provider}/${row.model.override}`} settings={row.model}
        onSave={async (model) => { await api(`/ws/${ws.id}/agents/${id}/model`, { method: 'PUT', body: { provider: row.model.provider, model } }); await reload(); }} />}
      {row?.model?.provider === 'claude' && <>
        <Field label={tx('Thinking effort')} hint={tx('How long it thinks before it answers. Higher is slower and uses more of your plan; Default suits most roles.')}><Select value={cfg.effort} onChange={(e) => save({ effort: e.target.value })} options={[{ value: '', label: tx('Default') }, { value: 'low', label: tx('Low') }, { value: 'medium', label: tx('Medium') }, { value: 'high', label: tx('High') }, { value: 'xhigh', label: tx('Highest') }]} /></Field>
      </>}
      <Field label={tx('Extra instructions from you')} full hint={tx('Added to this agent\'s instructions for every job. Saved when you leave the box.')}><Textarea value={cfg.extra_instructions} onChange={(e) => setCfg({ ...cfg, extra_instructions: e.target.value })}
        onBlur={() => { if (cfg.extra_instructions !== (savedText ?? row?.config.extra_instructions ?? '')) { setSavedText(cfg.extra_instructions); save({}, tx('Instructions saved. This agent follows them from its next job.')); } }} placeholder={tx('e.g. Always report each location separately.')} /></Field>
    </div>}
    <div><h3>{tx('Reports · ')}{ws.name}</h3>
      <button className="linkish" onClick={()=>{onClose();go('/reports/agents/'+a.id);}}>{tx('View reports and manager feedback')}</button>
      <ReportList path={'/ws/'+ws.id+'/reports?agent='+a.id+'&limit=3'} />
    </div>
    <Learned agentId={a.id} />
    <details><summary>{tx('Shared agency skills')}</summary><div style={{ paddingBlockStart: 8, paddingInlineStart: 15 }}>
      {a.skills.length === 0 ? <div className="small muted">{tx('This role follows its own method.')}</div> :
        <div className="row wrap" style={{ gap: 6 }}>{a.skills.map((skill: string) => <span key={skill} className="tag">{skill}</span>)}</div>}
    </div></details>
    <div><h3 style={{ marginBottom: 6 }}>{tx('What it hands over')}</h3><p className="small dim">{tx(a.deliverable)}</p></div>
    <details><summary>{tx('Method this agent follows')}</summary><div className="small dim" style={{ whiteSpace: 'pre-wrap', paddingBlockStart: 8, paddingInlineStart: 15, maxWidth: '72ch' }}>{a.playbook}</div></details>
    <div><h3 style={{ marginBottom: 6 }}>{tx('Recent jobs')}</h3>
      {mine.length === 0 ? <div className="small muted">{tx('No jobs yet. Each job this agent does is listed here; click one to see what it read and did.')}</div> : <div className="rows" style={{ margin: '0 -20px' }}>{mine.map((r) => <div key={r.id} className="lrow click" style={{ padding: '9px 20px' }} onClick={() => setOpen(r.id)} role="button" tabIndex={0} onKeyDown={(e) => e.key === 'Enter' && setOpen(r.id)}><Status value={r.status} /><span className="small">{fmt.dateTime(r.created_at)}</span><span className="small muted truncate grow">{r.trigger === 'consult' ? tx('Answered a colleague. ') : r.trigger === 'test' ? tx('Test. ') : ''}{r.summary ?? r.error ?? ''}</span><span className="mono muted">{r.cost_usd != null ? `US$${r.cost_usd.toFixed(2)}` : ''}</span></div>)}</div>}
    </div>
    {open && <RunDrawer id={open} onClose={() => setOpen(null)} />}
  </Drawer>;
}
function AgentModelField({ settings, onSave }: {
  settings: { provider: string; label: string; override: string; model: string | null; reason: string; models: { value: string; label: string }[] };
  onSave: (model: string | null) => Promise<void>;
}) {
  const { toast } = useApp();
  const [value, setValue] = useState(settings.override);
  const [busy, setBusy] = useState(false);
  const choices = settings.models.some(m => m.value === settings.override) || !settings.override ? settings.models
    : [...settings.models, { value: settings.override, label: settings.override }];
  const change = async (value: string) => {
    setBusy(true);
    try { await onSave(value.trim() || null); toast(tx('Model saved for the next job.')); }
    catch (e) { toast((e as Error).message, true); }
    finally { setBusy(false); }
  };
  return <Field label={tx`${settings.label} model`} hint={settings.reason && tx(settings.reason)}>
    {choices.length > 0 || settings.provider === 'chatgpt' || settings.provider === 'claude'
      ? <Select disabled={busy || !choices.length} value={settings.override} options={[{ value: '', label: tx('Automatic') }, ...choices]} onChange={e => { void change(e.target.value); }} />
      : <div className="row wrap"><Input aria-label={tx`${settings.label} model ID`} placeholder={tx('Automatic')} value={value} onChange={e => setValue(e.target.value)} />
        <Button busy={busy} disabled={value.trim() === settings.override} onClick={() => change(value)}>{tx('Save model')}</Button></div>}
  </Field>;
}
export function AgentCard({ a, row, running, onOpen }: { a: any; row?: any; running: boolean; onOpen: () => void }) {
  const off = row && !row.config.enabled;
  return <button className={`agent ${off ? 'off' : ''} ${running ? 'running' : ''}`} data-dept={a.dept} onClick={onOpen}>
    <div className="agent-identity"><Avatar agentId={a.id} lg />{running && <span className="agent-activity pulse live" aria-hidden />}</div>
    <span className="agent-copy"><strong>{a.name}</strong><span>{a.title}</span>
      {(off || running || row?.runs_on) && <small>{off ? tx('Switched off') : running ? tx('Working now') : tx(row.runs_on)}</small>}</span>
    <ChevronRight className="agent-chevron" aria-hidden />
  </button>;
}
export function TeamGrid({ dept }: { dept: string }) {
  const { boot, ws } = useApp();
  const { data } = useData<any>(`/ws/${ws.id}/team`, ['run', 'agent_model', 'model_login', 'meta_access']);
  const { data: runs } = useData<any[]>(`/ws/${ws.id}/runs?limit=30`, ['run']);
  const [open, setOpen] = useState<string | null>(null);
  const running = new Set((runs ?? []).filter((r) => r.status === 'running').map((r) => r.agent_id));
  const list = boot.agents.filter((a) => a.dept === dept);
  return <><div className="agent-grid">{list.map((a) => <AgentCard key={a.id} a={a} row={data?.agents.find((x: any) => x.id === a.id)} running={running.has(a.id)} onOpen={() => setOpen(a.id)} />)}</div>
    {open && <AgentDrawer id={open} onClose={() => setOpen(null)} />}</>;
}

// ───────────────────────── cycle history
/** Start a cycle again exactly as it was asked for: the stored parameters carry its campaign or concept and the owner's request. */
export const rerunCycle = (wsId: string, c: { pipeline_id: string; params?: Record<string, any> }) => api(`/ws/${wsId}/pipelines/${c.pipeline_id}/run`, { body: { params: c.params ?? {} } });
export function CycleRuns({ dept, limit = 12 }: { dept?: string; limit?: number }) {
  const { boot, ws, toast } = useApp();
  const { data, error } = useData<any[]>(`/ws/${ws.id}/pipeline-runs?limit=60`, ['pipeline', 'run']);
  const [open, setOpen] = useState<string | null>(null);
  const [report, setReport] = useState<string | null>(null);
  if (!data && error) return <Callout tone="bad">{error}</Callout>;
  if (!data) return <Loading />;
  // Only the newest run of a cycle can be run again, and only while that cycle is not already running.
  const newest = (p: any) => data.find((x) => x.pipeline_id === p.pipeline_id)?.id === p.id;
  const rows = data.filter((p) => !dept || boot.pipelines.find((x) => x.id === p.pipeline_id)?.dept === dept).slice(0, limit);
  if (!rows.length) return <Empty title={tx('No cycle has run yet')} action={<a className="btn primary" href="#/desk">{tx('Ask the team')}</a>}>{tx('Ask the team for something, or switch on a schedule, and each cycle is listed here with the agents who worked on it.')}</Empty>;
  return <><div className="rows">{rows.map((p) => { const def = boot.pipelines.find((x) => x.id === p.pipeline_id); const cost = p.runs.reduce((s: number, r: any) => s + (r.cost_usd ?? 0), 0) + (p.consult_usd ?? 0);
    return <div key={p.id} className="lrow cycle" data-dept={def?.dept} style={{ flexDirection: 'column', alignItems: 'stretch', gap: 8 }}>
      <div className="row"><div className="grow"><div className="title">{def?.name ?? p.pipeline_id}</div><div className="tiny muted">{fmt.dateTime(p.started_at)}, {triggerLabel(p.trigger)}{cost ? `, US$${cost.toFixed(2)}` : ''}</div>{p.status === 'failed' && p.note && <div className="tiny muted">{tx(p.note)}</div>}</div>
        {p.status === 'failed' && def && newest(p) && <ConfirmButton calm text={tx('Run again')} icon={<RotateCcw />} label={tx`Run this cycle again with the same settings. ${USES_PLAN}`} confirmLabel={tx('Yes, run it again')}
          onConfirm={() => rerunCycle(ws.id, p).then(() => toast(tx`${def.name} started again.`)).catch((e) => toast(e.message, true))} />}<Status value={p.status} /></div>
      {<div className="steps">{p.runs.map((r: any, i: number) => <span key={r.id} className="row" style={{ gap: 6 }}>{i > 0 && <span className="step-arrow">→</span>}<button className={`step ${r.status}`} onClick={() => setOpen(r.id)}>{agentName(boot, r.agent_id)}</button></span>)}</div>}
    </div>; })}</div>
    {open && <RunDrawer id={open} onClose={() => setOpen(null)} />}
    {report && <ReportDrawer id={report} onClose={() => setReport(null)} />}</>;
}
