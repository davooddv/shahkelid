// Control room: one live snapshot of every agent (working, waiting on the owner, failed, resting),
// what each is doing right now, and what it has used today.
import { J, all, one } from './db.ts';
import { AGENTS, DEPARTMENTS, PIPELINES, RETIRED_AGENTS } from './registry.ts';
import { cancelRun, claudePath, engineState } from './engine.ts';
import { claudeAccount } from './account.ts';
import { proposedLessons } from './tools-extra.ts';
import { outcomeLine } from './trust.ts';
import { metaConnectionStatus } from './meta-connection.ts';

// Asking Claude Code who is signed in starts a process, so the answer is kept for ten minutes. A first answer that
// takes longer than a moment is left out of that digest and is there for the next one.
let account: { at: number; value: Record<string, any> } | null = null; let asking: Promise<void> | null = null;
async function engineAccount(): Promise<Record<string, any> | null> {
  if (account && Date.now() - account.at < 600_000) return account.value;
  asking ??= claudeAccount(claudePath()).then((value) => { account = { at: Date.now(), value }; }).catch(() => {}).finally(() => { asking = null; });
  await Promise.race([asking, new Promise((r) => setTimeout(r, 1500))]);
  return account?.value ?? null;
}

/** Said on a Done or Stuck line when the work was a scheduled cycle started late (scheduler.ts, trigger "catch-up"). */
export const LATE_NOTE = 'ran late, after the computer was off';

/**
 * The morning digest of one workspace: what was done, what is stuck and what waits for the owner. Read from the database
 * only; no model call. The Activity view, the Desk line and the Telegram digest all read this one function.
 */
export async function digestFor(w: any) {
  const ago = (hours: number) => new Date(Date.now() - hours * 3600_000).toISOString();
  const d1 = ago(24), d2 = ago(48);
  const who = (id: string) => AGENTS.find((a) => a.id === id)?.name ?? RETIRED_AGENTS[id]?.name ?? id;
  const line = (s: unknown, max = 170) => { const t = String(s ?? '').split(/\r?\n/).map((x) => x.trim()).filter(Boolean)[0] ?? ''; return t.length > max ? `${t.slice(0, max - 1).trimEnd()}…` : t; };

  const reports = all('SELECT p.id, p.agent_id, p.department, p.title, p.brief, p.created_at, r.trigger FROM reports p LEFT JOIN runs r ON r.id = p.run_id WHERE p.workspace_id = ? AND p.created_at >= ? ORDER BY p.created_at DESC', w.id, d1);
  // An action has no "applied at" of its own: the operator's run gives the time, and one applied by hand is counted by when it was decided.
  const applied = one("SELECT COUNT(*) AS n FROM actions a LEFT JOIN runs r ON r.id = a.exec_run_id WHERE a.workspace_id = ? AND a.status = 'done' AND COALESCE(a.applied_at, r.finished_at, a.decided_at) >= ?", w.id, d1).n;
  // Results of applied changes that were checked in the last day. They are finished work, so they sit under Done and never under Needs you.
  const outcomes = all('SELECT o.id, o.verdict, o.observed_value, o.date_range, o.note, o.created_at, a.title, a.expectation FROM action_outcomes o JOIN actions a ON a.id = o.action_id WHERE o.workspace_id = ? AND o.created_at >= ? ORDER BY o.created_at DESC LIMIT 8', w.id, d1)
    .map((o) => ({ id: o.id, title: o.title, verdict: o.verdict, line: outcomeLine(o, o), note: line(o.note, 140) || null, created_at: o.created_at }));

  const stuck: any[] = [];
  const failedCycles = all("SELECT * FROM pipeline_runs p WHERE workspace_id = ? AND status = 'failed' AND started_at >= ? AND NOT EXISTS (SELECT 1 FROM pipeline_runs q WHERE q.workspace_id = p.workspace_id AND q.pipeline_id = p.pipeline_id AND q.started_at > p.started_at) ORDER BY started_at DESC", w.id, d2);
  for (const p of failedCycles) {
    const def = PIPELINES.find((x) => x.id === p.pipeline_id);
    const last = one("SELECT id, error FROM runs WHERE pipeline_run_id = ? AND status = 'failed' ORDER BY created_at DESC LIMIT 1", p.id);
    stuck.push({ kind: 'cycle', id: p.id, name: def?.name ?? p.pipeline_id, dept: def?.dept ?? null, reason: line(p.note) || line(last?.error) || 'It stopped before finishing.', late: p.trigger === 'catch-up', at: p.finished_at ?? p.started_at,
      run_id: last?.id ?? null, pipeline_id: def ? p.pipeline_id : null, params: J<Record<string, any>>(p.params, {}) });
  }
  // Failed runs that are not already covered by a failed cycle above, and whose agent has not succeeded since.
  // A test is not a job: a failed test is never stuck work, and a passed test does not clear a job that failed.
  const covered = new Set(failedCycles.map((p) => p.id));
  const failedRuns = all("SELECT id, agent_id, pipeline_run_id, error, finished_at, created_at FROM runs r WHERE workspace_id = ? AND status = 'failed' AND trigger NOT IN ('consult', 'test') AND created_at >= ? AND NOT EXISTS (SELECT 1 FROM runs q WHERE q.workspace_id = r.workspace_id AND q.agent_id = r.agent_id AND q.created_at > r.created_at AND q.trigger != 'test' AND q.status IN ('succeeded', 'running', 'queued')) ORDER BY created_at DESC", w.id, d2);
  const seen = new Set<string>();
  for (const r of failedRuns) {
    if (covered.has(r.pipeline_run_id) || seen.has(r.agent_id)) continue;
    seen.add(r.agent_id);
    stuck.push({ kind: 'run', id: r.id, run_id: r.id, name: who(r.agent_id), reason: line(r.error) || 'The job failed without saying why.', at: r.finished_at ?? r.created_at });
  }
  const CONN: Record<string, string> = { search_console: 'Search Console', google_drive: 'Google Drive', google_ads: 'Google Ads', ga4: 'Google Analytics' };
  for (const c of all("SELECT key, status, detail, checked_at FROM connections WHERE workspace_id = ? AND key <> 'meta_ads' AND status IN ('failed', 'degraded')", w.id)) {
    const d = J<Record<string, any>>(c.detail, {});
    stuck.push({ kind: 'connection', id: c.key, name: CONN[c.key] ?? c.key, status: c.status, reason: c.status === 'failed' ? 'The last check could not read it.' : 'It works, but the last check found a problem.', fix: line(d.fix, 220) || null, at: c.checked_at });
  }
  const meta = metaConnectionStatus(w);
  if (meta.status === 'failed' || meta.status === 'needs-auth')
    stuck.push({ kind: 'connection', id: 'meta_ads', name: 'Meta Ads', status: meta.status,
      reason: meta.status === 'needs-auth' ? 'The project connector requires authorization.' : 'The last connection check failed.',
      fix: 'Open Meta Ads → Connection.', at: meta.checked_at });
  const acc = await engineAccount();
  if (acc && (!acc.known || !acc.logged_in)) stuck.push({ kind: 'account', id: 'claude', name: 'Claude account', reason: acc.known ? 'The account the team runs on is signed out, so no work can start.' : line(acc.reason) || 'The account the team runs on could not be checked.', at: null });
  const sch = one('SELECT COUNT(*) AS n, COALESCE(SUM(enabled), 0) AS on_n FROM schedules WHERE workspace_id = ?', w.id);
  if (sch.n > 0 && sch.on_n === 0) stuck.push({ kind: 'schedules', id: 'schedules', name: 'Schedules', reason: `${sch.n} cycles are scheduled and all ${sch.n} are switched off, so nothing runs by itself.`, at: null });

  const waiting = all("SELECT id, title, risk, priority FROM actions WHERE workspace_id = ? AND status = 'proposed' ORDER BY CASE priority WHEN 'urgent' THEN 0 WHEN 'important' THEN 1 ELSE 2 END, created_at DESC", w.id);
  const toApply = all("SELECT id, title FROM actions WHERE workspace_id = ? AND status = 'approved' ORDER BY decided_at DESC", w.id);
  const lessons = proposedLessons(w.id);
  const midnight = new Date(); midnight.setHours(0, 0, 0, 0);
  const usd = (since: string) => one('SELECT COALESCE(SUM(cost_usd), 0) AS usd FROM runs WHERE workspace_id = ? AND created_at >= ?', w.id, since).usd;
  return {
    focus: w.settings.focus ?? '', focus_set_at: w.settings.focus_set_at ?? null,
    done: { count: reports.length, applied, outcomes, items: reports.slice(0, 12).map((r) => ({ id: r.id, title: r.title, agent: who(r.agent_id), department: r.department, brief: line(r.brief), late: r.trigger === 'catch-up', created_at: r.created_at })) },
    stuck,
    needs_you: {
      total: waiting.length + toApply.length + lessons,
      actions: { count: waiting.length, items: waiting.slice(0, 5).map((a) => ({ id: a.id, title: a.title, risk: a.risk })) },
      to_apply: { count: toApply.length, items: toApply.slice(0, 5).map((a) => ({ id: a.id, title: a.title })) },
      lessons,
    },
    cost: { today_usd: usd(midnight.toISOString()), d30_usd: usd(ago(24 * 30)) },
  };
}

export function mountHq(app: any, h: (fn: (req: any, res: any) => any) => any, wsOr404: (id: string) => any) {
  app.get('/api/ws/:ws/hq', h((req: any) => {
    const w = wsOr404(req.params.ws);
    const start = new Date(); start.setHours(0, 0, 0, 0);
    const since = start.toISOString();
    const today = all('SELECT id, agent_id, status, mode, trigger, started_at, finished_at, created_at, cost_usd, input_tokens, output_tokens, model, summary, error, pipeline_run_id FROM runs WHERE workspace_id = ? AND created_at >= ? ORDER BY created_at', w.id, since);
    const live = all("SELECT id, agent_id, status, started_at, created_at, model, pipeline_run_id FROM runs WHERE workspace_id = ? AND status IN ('running','queued')", w.id);
    // Proposals queued by a role that has since been merged away wait at the desk of the agent that does that work now.
    const waiting: Record<string, number> = {};
    for (const r of all("SELECT agent_id, COUNT(*) AS n FROM actions WHERE workspace_id = ? AND status = 'proposed' GROUP BY agent_id", w.id)) {
      const id = RETIRED_AGENTS[r.agent_id]?.now ?? r.agent_id;
      waiting[id] = (waiting[id] ?? 0) + r.n;
    }
    const cfg = Object.fromEntries(all('SELECT agent_id, enabled, model FROM agent_config WHERE workspace_id = ?', w.id).map((c) => [c.agent_id, c]));
    const lastModel = Object.fromEntries(all('SELECT agent_id, model FROM runs WHERE workspace_id = ? AND model IS NOT NULL GROUP BY agent_id HAVING MAX(created_at)', w.id).map((r) => [r.agent_id, r.model]));

    const everLast = Object.fromEntries(all("SELECT agent_id, id, MAX(COALESCE(finished_at, created_at)) AS at FROM runs WHERE workspace_id = ? AND status NOT IN ('running','queued') AND trigger != 'test' GROUP BY agent_id", w.id).map((r) => [r.agent_id, r]));
    const agents = AGENTS.map((a) => {
      const mine = today.filter((r) => r.agent_id === a.id);
      const run = live.find((r) => r.agent_id === a.id);
      // Usage counts every run; what the agent last did, and whether that failed, is about its jobs, so tests are left out.
      const last = mine.filter((r) => !['running', 'queued'].includes(r.status) && r.trigger !== 'test').at(-1);
      let activity: string | null = null; let steps = 0;
      if (run) {
        const ev = one("SELECT kind, data FROM run_events WHERE run_id = ? AND kind IN ('text','tool') ORDER BY id DESC LIMIT 1", run.id);
        steps = one("SELECT COUNT(*) AS n FROM run_events WHERE run_id = ? AND kind = 'tool'", run.id).n;
        if (ev) { const d = J<any>(ev.data, {}); activity = ev.kind === 'tool' ? `Using ${String(d.name ?? '').replace(/^mcp__/, '').replace(/__/g, ' › ')}` : String(d.text ?? '').split('\n')[0].slice(0, 160); }
        else activity = run.status === 'queued' ? 'Waiting for an agent ahead of it to finish' : 'Starting';
      }
      const off = cfg[a.id] && !cfg[a.id].enabled;
      const status = run ? (run.status === 'queued' ? 'queued' : 'working') : off ? 'off' : waiting[a.id] ? 'waiting' : last?.status === 'failed' ? 'error' : 'resting';
      return {
        id: a.id, dept: a.dept, role: a.role, status, run_id: run?.id ?? null, started_at: run?.started_at ?? run?.created_at ?? null,
        activity: activity ?? (status === 'waiting' ? `${waiting[a.id]} ${waiting[a.id] === 1 ? 'decision waits' : 'decisions wait'} for you` : status === 'error' ? (last?.error ?? 'Its last job failed') : last?.summary ?? null),
        steps, waiting: waiting[a.id] ?? 0, last_run_id: last?.id ?? everLast[a.id]?.id ?? null, last_at: last?.finished_at ?? everLast[a.id]?.at ?? null,
        model: run?.model ?? cfg[a.id]?.model ?? lastModel[a.id] ?? null,
        tokens_today: mine.reduce((s, r) => s + (r.input_tokens ?? 0) + (r.output_tokens ?? 0), 0),
        usd_today: mine.reduce((s, r) => s + (r.cost_usd ?? 0), 0), runs_today: mine.length,
      };
    });
    const cycles = all("SELECT id, pipeline_id, started_at FROM pipeline_runs WHERE workspace_id = ? AND status = 'running'", w.id).map((p) => {
      const def = PIPELINES.find((x) => x.id === p.pipeline_id);
      const runs = all('SELECT agent_id, status FROM runs WHERE pipeline_run_id = ? ORDER BY created_at', p.id);
      return { id: p.id, name: def?.name ?? p.pipeline_id, dept: def?.dept, steps: (def?.steps ?? []).map((s) => ({ agent_id: s, status: runs.filter((r) => r.agent_id === s).at(-1)?.status ?? 'pending' })) };
    });
    const count = (s: string) => agents.filter((a) => a.status === s).length;
    return {
      counts: { working: count('working') + count('queued'), waiting: count('waiting'), errors: count('error'), resting: count('resting'), off: count('off') },
      floors: DEPARTMENTS.map((d) => ({ id: d.id, name: d.name, manager: d.manager })),
      agents, cycles,
      finished: today.filter((r) => r.status === 'succeeded' && r.trigger !== 'test').reverse().slice(0, 12).map((r) => ({ id: r.id, agent_id: r.agent_id, at: r.finished_at, summary: r.summary })),
      usage: { tokens: agents.reduce((s, a) => s + a.tokens_today, 0), usd: agents.reduce((s, a) => s + a.usd_today, 0), max_concurrent: engineState().settings.max_concurrent },
    };
  }));
  app.get('/api/ws/:ws/digest', h((req: any) => digestFor(wsOr404(req.params.ws))));
  app.post('/api/ws/:ws/hq/stop-all', h((req: any) => {
    const w = wsOr404(req.params.ws);
    const live = all("SELECT id FROM runs WHERE workspace_id = ? AND status IN ('running','queued')", w.id);
    let n = 0; for (const r of live) if (cancelRun(r.id)) n++;
    return { stopped: n };
  }));
}
