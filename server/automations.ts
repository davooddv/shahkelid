// Everything that runs by itself, in one answer for the Automations page: the ready-made cycles, the owner's own tasks and the
// panel's own reading jobs, each with its next time, its last result and its recent history. Nothing here starts a model.
import { all, kvGet, one, workspace } from './db.ts';
import { PIPELINES, pipelineById } from './registry.ts';
import { businessMap } from './business-intake.ts';
import { deleteJob, job, jobThread, saveJob, startJob } from './custom-jobs.ts';
import { startPipeline } from './engine.ts';
import { refreshStatus } from './report-refresh.ts';
import { schedulerState } from './scheduler.ts';
import { telegramStatus } from './telegram.ts';
import { autostartOn } from './uptime.ts';
import type { Automation, AutomationRun, Automations, PanelJob } from '../shared/automations.ts';

// "Run now" on this page belongs to the schedule too. Work asked for anywhere else is on the Activity page.
const AUTOMATIC = "(p.schedule_id IS NOT NULL OR p.trigger IN ('schedule','catch-up'))";
const DAY = 86_400_000;
const brief = (text: unknown, n = 280) => { const t = String(text ?? '').replace(/\s+/g, ' ').trim(); return t.length > n ? t.slice(0, n) + ' …' : t || null; };

const RUN = `SELECT p.id, p.workspace_id, p.pipeline_id, p.trigger, p.status, p.started_at, p.finished_at, p.note, p.desk_thread_id,
  r.id AS report_id, COALESCE(NULLIF(r.brief,''), r.summary) AS said,
  (SELECT COUNT(*) FROM actions a JOIN runs x ON x.id = a.run_id WHERE x.pipeline_run_id = p.id AND a.status = 'proposed') AS waiting
  FROM pipeline_runs p LEFT JOIN reports r ON r.id = (SELECT id FROM reports WHERE pipeline_run_id = p.id ORDER BY created_at DESC, rowid DESC LIMIT 1)`;
const cycleRun = (row: any): AutomationRun => ({ id: row.id, at: row.started_at, finished_at: row.finished_at, trigger: row.trigger, status: row.status,
  summary: brief(row.status === 'succeeded' || row.status === 'partial' ? row.said || row.note : row.note || row.said), report_id: row.report_id ?? null, pipeline_run_id: row.id,
  thread_id: null, waiting: row.waiting ?? 0 });
/** A task of the owner's may have handed the work to a cycle. Then that cycle says how it ended. */
function jobRun(row: any): AutomationRun {
  const cycle = row.pipeline_run_id ? one(RUN + ' WHERE p.id = ?', row.pipeline_run_id) : null;
  const own = { id: row.id, at: row.started_at, finished_at: row.finished_at, trigger: row.trigger, status: row.status, summary: brief(row.summary), report_id: null,
    pipeline_run_id: row.pipeline_run_id ?? null, thread_id: jobThread(row.job_id), waiting: 0 };
  return cycle && row.status === 'succeeded' ? { ...cycleRun(cycle), id: row.id, at: row.started_at, trigger: row.trigger, thread_id: jobThread(row.job_id) } : own;
}

/** What stops a cycle from doing its work here, so a switch is never turned on for nothing. */
function missing(dept: string, channels: ReturnType<typeof businessMap>['channels']) {
  const needs = dept === 'meta' ? ['meta_ads', '/connections/meta-ads', 'Meta Ads'] : dept === 'google' ? ['google_ads', '/connections/google-ads', 'Google Ads']
    : dept === 'seo' ? ['search_console', '/connections/gsc', 'Search Console'] : null;
  return needs && channels[needs[0] as keyof typeof channels] !== 'ready' ? { service: needs[2], path: needs[1] } : null;
}

function panelJobs(ws: { id: string; name: string; settings: any }): PanelJob[] {
  const jobs: PanelJob[] = [], base = { workspace_id: ws.id, business: ws.name };
  const status = refreshStatus(ws.id);
  for (const s of status.sources) {
    if (!s.selected) continue;
    if (s.source === 'gsc') {
      const ok = kvGet<string>(`gsc_sync_${ws.id}`, ''), failed = kvGet<string>(`gsc_failed_${ws.id}`, '');
      const bad = !!failed && failed > ok;
      jobs.push({ ...base, id: `gsc:${ws.id}`, kind: 'search', service: 'Search Console', enabled: s.connected, last_at: ok || null, problem: !s.connected ? 'signed-out' : bad ? 'failed' : null,
        next_at: s.connected ? new Date(Math.max(Date.now(), ok && !bad ? Date.parse(ok) + 20 * 3600_000 : bad ? Date.parse(failed) + 3600_000 : 0)).toISOString() : null });
    } else jobs.push({ ...base, id: `${s.source}:${ws.id}`, kind: 'figures', service: s.source === 'meta' ? 'Meta Ads' : 'Google Ads', enabled: status.auto && s.connected, last_at: s.ok_at,
      problem: !s.connected ? 'signed-out' : s.problem ? s.problem === 'access' ? 'access' : s.problem === 'unsupported' ? 'unsupported' : 'failed' : null,
      next_at: status.auto && s.connected && s.ok_at ? new Date(Math.max(Date.now(), Date.parse(s.ok_at) + DAY)).toISOString() : null });
  }
  for (const w of all('SELECT * FROM paid_watches WHERE workspace_id = ?', ws.id)) jobs.push({ ...base, id: `watch:${w.platform}:${ws.id}`, kind: 'watch', service: w.platform === 'meta' ? 'Meta Ads' : 'Google Ads',
    enabled: true, last_at: null, next_at: w.next_at, problem: w.last_error ? 'failed' : null });
  return jobs;
}

export function automations(now = Date.now()): Automations {
  const businesses = all('SELECT id FROM workspaces ORDER BY created_at, id').map(w => workspace(w.id)!);
  const items: Automation[] = [], panel: PanelJob[] = [];
  const order = new Map(PIPELINES.map((p, i) => [p.id, i]));
  for (const ws of businesses) {
    const { channels } = businessMap(ws);
    for (const s of all('SELECT * FROM schedules WHERE workspace_id = ?', ws.id).sort((a, b) => (order.get(a.pipeline_id) ?? 99) - (order.get(b.pipeline_id) ?? 99))) {
      const p = pipelineById(s.pipeline_id);
      if (!p?.defaultEveryDays) continue;
      const recent = all(`${RUN} WHERE p.workspace_id = ? AND p.pipeline_id = ? AND ${AUTOMATIC} ORDER BY p.started_at DESC, p.rowid DESC LIMIT 7`, ws.id, p.id).map(cycleRun);
      items.push({ id: s.id, kind: 'cycle', workspace_id: ws.id, business: ws.name, title: p.name, dept: p.dept, pipeline_id: p.id, description: p.description, instruction: null,
        every_days: s.every_days, at_time: s.at_time, weekday: s.weekday ?? null, enabled: !!s.enabled, next_run_at: s.enabled ? s.next_run_at : null,
        running: !!one("SELECT 1 FROM pipeline_runs WHERE workspace_id = ? AND pipeline_id = ? AND status = 'running'", ws.id, p.id), recent, missing: missing(p.dept, channels) });
    }
    for (const j of all('SELECT * FROM custom_jobs WHERE workspace_id = ? ORDER BY created_at', ws.id)) {
      const recent = all('SELECT * FROM custom_job_runs WHERE job_id = ? ORDER BY started_at DESC, rowid DESC LIMIT 7', j.id).map(jobRun);
      items.push({ id: j.id, kind: 'custom', workspace_id: ws.id, business: ws.name, title: j.title, dept: 'exec', pipeline_id: null, description: null, instruction: j.instruction,
        every_days: j.every_days, at_time: j.at_time, weekday: j.weekday ?? null, enabled: !!j.enabled, next_run_at: j.enabled ? j.next_run_at : null,
        running: recent[0]?.status === 'running', recent, missing: null });
    }
    panel.push(...panelJobs(ws));
  }
  const phone = telegramStatus(), health = kvGet<{ at?: string; items?: { ws: string }[] } | null>('platform_health', null);
  if (phone.state === 'linked') panel.push({ id: 'telegram', kind: 'telegram', workspace_id: null, business: null, service: 'Telegram', enabled: phone.digest_on && !phone.paused,
    last_at: phone.last_sent?.kind === 'digest' ? phone.last_sent.at : null, next_at: phone.digest_on && !phone.paused ? nextClock(phone.digest_time, now) : null,
    problem: phone.last_error && phone.last_error.at > (phone.last_sent?.at ?? '') ? 'failed' : null });
  panel.push({ id: 'health', kind: 'health', workspace_id: null, business: null, service: '', enabled: true, last_at: health?.at ?? null,
    next_at: health?.at ? new Date(Math.max(now, Date.parse(health.at) + 6 * 3600_000)).toISOString() : null, problem: null });
  const since = new Date(now - 14 * DAY).toISOString(), title = new Map(items.map(i => [i.id, i.title]));
  const runs = [
    ...all(`${RUN} WHERE ${AUTOMATIC} AND p.started_at > ? ORDER BY p.started_at DESC LIMIT 60`, since)
      .map(r => ({ ...cycleRun(r), workspace_id: r.workspace_id, title: pipelineById(r.pipeline_id)?.name ?? r.pipeline_id, dept: pipelineById(r.pipeline_id)?.dept ?? 'exec', kind: 'cycle' as const, pipeline_id: r.pipeline_id })),
    ...all('SELECT * FROM custom_job_runs WHERE started_at > ? ORDER BY started_at DESC LIMIT 60', since)
      .map(r => ({ ...jobRun(r), workspace_id: r.workspace_id, title: title.get(r.job_id) ?? '', dept: 'exec', kind: 'custom' as const, pipeline_id: null })),
  ].sort((a, b) => b.at.localeCompare(a.at)).slice(0, 60);
  const st = schedulerState();
  return { now: new Date(now).toISOString(), items, panel, runs, left: (st?.left ?? []).filter(x => x.why !== 'it is already running')
      .map(x => ({ workspace_id: x.workspace_id, title: pipelineById(x.pipeline_id)?.name ?? x.pipeline_id, planned_for: x.planned_for })),
    started_at: st?.started_at ?? null, woke_at: st?.woke_at ?? null, autostart: autostartOn(), windows: process.platform === 'win32' };
}
function nextClock(at: string, nowMs: number) {
  const d = new Date(nowMs), [h, m] = at.split(':').map(Number);
  d.setHours(h, m, 0, 0);
  if (d.getTime() <= nowMs) d.setDate(d.getDate() + 1);
  return d.toISOString();
}

/** A few lines for the Director: what repeats in this business and how it went last time. */
export function automationLines(wsId: string) {
  return automations().items.filter(i => i.workspace_id === wsId && (i.enabled || i.kind === 'custom')).map(i => ({ id: i.id, type: i.kind, title: i.title, on: i.enabled, every_days: i.every_days,
    weekday: i.weekday, at: i.at_time, next_run_at: i.next_run_at, ...(i.instruction ? { instruction: i.instruction } : {}),
    last: i.recent[0] ? { at: i.recent[0].at, status: i.recent[0].status, result: i.recent[0].summary } : null }));
}

/** One run outside the timetable. It counts as asked by the owner, and the next planned time stays as it was. */
export function runAutomation(id: string): { kind: 'cycle' | 'custom'; id: string } {
  if (job(id)) return { kind: 'custom', id: startJob(id, 'manual') };
  const s = one('SELECT * FROM schedules WHERE id = ?', id);
  const p = s && pipelineById(s.pipeline_id);
  if (!p) throw new Error('Automation not found.');
  if (one("SELECT 1 FROM pipeline_runs WHERE workspace_id = ? AND pipeline_id = ? AND status = 'running'", s.workspace_id, p.id)) throw new Error('This automation is already running.');
  return { kind: 'cycle', id: startPipeline({ wsId: s.workspace_id, pipelineId: p.id, trigger: 'manual', params: JSON.parse(s.params || '{}'), scheduleId: s.id, deskThreadId: s.desk_thread_id ?? undefined }) };
}

export function mountAutomations(app: any, h: (fn: (req: any, res: any) => any) => any, err: (status: number, message: string) => Error, wsOr404: (id: string) => any) {
  const own = (id: string) => { const j = job(id); if (!j) throw err(404, 'Automation not found.'); return j; };
  app.get('/api/automations', h(() => automations()));
  app.post('/api/automations/:id/run', h((req: any) => runAutomation(req.params.id)));
  app.post('/api/ws/:ws/automations', h((req: any) => saveJob(wsOr404(req.params.ws).id, req.body ?? {})));
  app.put('/api/automations/:id', h((req: any) => { const j = own(req.params.id); return saveJob(j.workspace_id, req.body ?? {}, j.id); }));
  app.delete('/api/automations/:id', h((req: any) => { const j = own(req.params.id); deleteJob(j.workspace_id, j.id); return { ok: true }; }));
}
