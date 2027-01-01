// The owner's own automations: a task in plain words that repeats at a fixed time ("every Monday at 9, write three post
// ideas"). The ready-made cycles have their own table (scheduler.ts); these are asked of the Agency Director, which answers
// with the same tools and approvals as in chat. Each automation has one conversation, so its results can be read and answered.
import { z } from 'zod';
import { bus } from './bus.ts';
import { all, db, exec, J, now, one, uid, workspace } from './db.ts';
import { nextRun, planTick, WAKE_GAP_MS, type CatchUpState, type SchedRow } from './schedule-due.ts';

db.exec(`
CREATE TABLE IF NOT EXISTS custom_jobs (
  id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, title TEXT NOT NULL, instruction TEXT NOT NULL,
  every_days INTEGER NOT NULL, at_time TEXT NOT NULL, weekday INTEGER, enabled INTEGER NOT NULL DEFAULT 1,
  last_run_at TEXT, next_run_at TEXT, created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS custom_jobs_ws ON custom_jobs (workspace_id);
CREATE TABLE IF NOT EXISTS custom_job_runs (
  id TEXT PRIMARY KEY, job_id TEXT NOT NULL, workspace_id TEXT NOT NULL, trigger TEXT NOT NULL, status TEXT NOT NULL,
  started_at TEXT NOT NULL, finished_at TEXT, message_id INTEGER NOT NULL DEFAULT 0, pipeline_run_id TEXT, summary TEXT
);
CREATE INDEX IF NOT EXISTS custom_job_runs_job ON custom_job_runs (job_id, started_at DESC);
`);

/** Enough for real work, few enough that a slip cannot fill every hour with model calls. */
export const JOBS_PER_BUSINESS = 20;
const AT_ONCE = 2;
/** Longer than any reply may take. A run still open after this was lost, for example in a crash. */
const LOST_MS = 45 * 60_000;
const KEEP_RUNS = 60;

export const jobFields = z.strictObject({
  title: z.string().trim().min(2).max(80), instruction: z.string().trim().min(8).max(1500),
  every_days: z.number().int().min(1).max(90), at_time: z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/),
  weekday: z.number().int().min(0).max(6).nullable().optional(), enabled: z.boolean().optional(),
});
export type CustomJob = { id: string; workspace_id: string; title: string; instruction: string; every_days: number; at_time: string; weekday: number | null;
  enabled: number; last_run_at: string | null; next_run_at: string | null; created_at: string };
export type JobTrigger = 'schedule' | 'catch-up' | 'manual';

/** The chat answers; desk.ts sets this so the two files do not import each other. start returns the message that asks. */
export const jobRunner: { start: (job: CustomJob, trigger: JobTrigger) => number; busy: (threadId: string) => boolean } = {
  start: () => { throw new Error('The Agency Director is not ready yet.'); }, busy: () => false };

export const jobThread = (id: string) => `desk_job_${id}`;
export const job = (id: string) => one('SELECT * FROM custom_jobs WHERE id = ?', id) as CustomJob | undefined;
export const jobsOf = (wsId: string) => all('SELECT * FROM custom_jobs WHERE workspace_id = ? ORDER BY created_at', wsId) as CustomJob[];
const changed = (wsId: string) => bus.emit('event', { type: 'schedule', wsId, ts: now() });

/** What a new or edited automation would be saved as. Checks everything and writes nothing, so a card can show it first. */
export function prepareJob(wsId: string, input: unknown, id?: string) {
  if (!workspace(wsId)) throw new Error('Business not found.');
  const old = id ? job(id) : undefined;
  if (id && old?.workspace_id !== wsId) throw new Error('Automation not found in this business.');
  const base = old ? { title: old.title, instruction: old.instruction, every_days: old.every_days, at_time: old.at_time, weekday: old.weekday, enabled: !!old.enabled } : { enabled: true };
  const parsed = jobFields.safeParse({ ...base, ...(input as object) });
  if (!parsed.success) {
    const where = parsed.error.issues[0]?.path[0];
    throw new Error(where === 'title' ? 'Give this automation a short name.' : where === 'instruction' ? 'Describe the task in one or two sentences.'
      : 'Choose an interval of 1–90 days and a valid time.');
  }
  const next = { ...parsed.data, enabled: parsed.data.enabled ?? true, weekday: parsed.data.every_days % 7 ? null : parsed.data.weekday ?? null };
  const others = jobsOf(wsId).filter(x => x.id !== id);
  if (!old && others.length >= JOBS_PER_BUSINESS) throw new Error(`A business can have up to ${JOBS_PER_BUSINESS} automations of its own. Delete one you no longer need.`);
  if (others.some(x => x.title.toLowerCase() === next.title.toLowerCase())) throw new Error('This business already has an automation with that name.');
  return { old, next };
}

export function saveJob(wsId: string, input: unknown, id?: string): CustomJob {
  const { old, next: n } = prepareJob(wsId, input, id);
  const due = n.enabled ? nextRun(n.every_days, n.at_time, null, Date.now(), n.weekday) : null;
  const key = old?.id ?? uid('job');
  if (old) exec('UPDATE custom_jobs SET title=?, instruction=?, every_days=?, at_time=?, weekday=?, enabled=?, next_run_at=? WHERE id=?',
    n.title, n.instruction, n.every_days, n.at_time, n.weekday, Number(n.enabled), due, key);
  else exec('INSERT INTO custom_jobs (id,workspace_id,title,instruction,every_days,at_time,weekday,enabled,next_run_at,created_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
    key, wsId, n.title, n.instruction, n.every_days, n.at_time, n.weekday, Number(n.enabled), due, now());
  changed(wsId);
  return job(key)!;
}

/** The automation goes; its conversation with past results stays in the chat list. */
export function deleteJob(wsId: string, id: string) {
  if (job(id)?.workspace_id !== wsId) throw new Error('Automation not found in this business.');
  exec('DELETE FROM custom_job_runs WHERE job_id = ?', id);
  exec('DELETE FROM custom_jobs WHERE id = ?', id);
  changed(wsId);
}
export function forgetJobs(wsId: string) {
  exec('DELETE FROM custom_job_runs WHERE workspace_id = ?', wsId);
  exec('DELETE FROM custom_jobs WHERE workspace_id = ?', wsId);
}

const close = (id: string, status: 'succeeded' | 'failed', summary: string, pipelineRun: string | null = null) =>
  exec("UPDATE custom_job_runs SET status=?, finished_at=?, summary=?, pipeline_run_id=? WHERE id=? AND status='running'", status, now(), summary.slice(0, 1200), pipelineRun, id);

export function startJob(id: string, trigger: JobTrigger = 'manual') {
  const j = job(id);
  if (!j || !workspace(j.workspace_id)) throw new Error('Automation not found.');
  if (one("SELECT 1 FROM custom_job_runs WHERE job_id=? AND status='running'", id) || jobRunner.busy(jobThread(id))) throw new Error('This automation is already running.');
  const run = uid('jrn'), at = now();
  exec("INSERT INTO custom_job_runs (id,job_id,workspace_id,trigger,status,started_at) VALUES (?,?,?,?,'running',?)", run, id, j.workspace_id, trigger, at);
  exec('UPDATE custom_jobs SET last_run_at=? WHERE id=?', at, id);
  try { exec('UPDATE custom_job_runs SET message_id=? WHERE id=?', jobRunner.start(j, trigger), run); }
  catch (error) { close(run, 'failed', (error as Error).message); changed(j.workspace_id); throw error; }
  exec(`DELETE FROM custom_job_runs WHERE job_id=? AND id NOT IN (SELECT id FROM custom_job_runs WHERE job_id=? ORDER BY started_at DESC, rowid DESC LIMIT ${KEEP_RUNS})`, id, id);
  changed(j.workspace_id);
  return run;
}

/** Called when the Director stops working in an automation's conversation: reads there how it ended. */
export function settleJob(threadId: string, lost = false) {
  const run = one(`SELECT r.* FROM custom_job_runs r WHERE r.status='running' AND 'desk_job_' || r.job_id = ? ORDER BY r.started_at DESC LIMIT 1`, threadId);
  if (!run || (!lost && jobRunner.busy(threadId))) return;
  const said = all("SELECT id,role,text,meta FROM desk_messages WHERE thread_id=? AND id>? AND role<>'user' ORDER BY id", threadId, run.message_id)
    .map(m => ({ ...m, meta: J<Record<string, any>>(m.meta, {}) }));
  const started = said.find(m => m.meta.kind === 'started')?.meta.pipeline_run_id ?? null;
  const answer = said.filter(m => m.role === 'assistant').at(-1), error = said.find(m => m.role === 'error');
  if (answer?.meta.setup === 'models') close(run.id, 'failed', 'No AI model is connected. Connect one in Connections → AI model.');
  else if (answer?.meta.stopped) close(run.id, 'failed', 'It was stopped before it finished.');
  else if (answer || started) {
    close(run.id, 'succeeded', answer?.text ?? '', started);
    // Marks the result unread in the chat list until the owner opens it.
    if (answer && !started) exec("UPDATE desk_messages SET meta=json_set(meta,'$.automation_result',1) WHERE id=?", answer.id);
  }
  else close(run.id, 'failed', error?.text ?? 'It stopped before it finished. It will run again at its next time.');
  changed(run.workspace_id);
}
bus.on('event', (e: any) => {
  if (e?.type === 'desk' && typeof e.threadId === 'string' && e.threadId.startsWith('desk_job_') && ['done', 'error', 'stopped', 'closed'].includes(e.kind))
    setImmediate(() => { try { settleJob(e.threadId); } catch (error) { console.error('[automations]', (error as Error).message); } });
});

const catchUp: CatchUpState = { started: 0, lastAt: null };
const queue: { id: string; trigger: JobTrigger }[] = [];
let lastTick = 0;
export function tickJobs(t = Date.now()) {
  if (lastTick && t - lastTick > WAKE_GAP_MS) { catchUp.started = 0; catchUp.lastAt = null; }
  lastTick = t;
  for (const r of all("SELECT job_id,started_at FROM custom_job_runs WHERE status='running'")) if (t - Date.parse(r.started_at) > LOST_MS) settleJob(jobThread(r.job_id), true);
  const rows = all('SELECT * FROM custom_jobs WHERE enabled=1 AND next_run_at IS NOT NULL AND next_run_at<=?', new Date(t).toISOString()) as CustomJob[];
  const due: SchedRow[] = rows.map(j => ({ ...j, last_ran_at: j.last_run_at, busy: !!one("SELECT 1 FROM custom_job_runs WHERE job_id=? AND status='running'", j.id) }));
  for (const plan of planTick(t, due, catchUp)) {
    if (plan.do === 'hold') continue;
    const j = rows.find(x => x.id === plan.id)!, runs = plan.do !== 'replan';
    exec('UPDATE custom_jobs SET next_run_at=? WHERE id=?', nextRun(j.every_days, j.at_time, runs || due.find(x => x.id === j.id)!.busy ? new Date(t).toISOString() : null, t, j.weekday), j.id);
    if (plan.do === 'catch-up') { catchUp.started++; catchUp.lastAt = t; }
    if (runs && !queue.some(q => q.id === j.id)) queue.push({ id: j.id, trigger: plan.do === 'catch-up' ? 'catch-up' : 'schedule' });
  }
  // Several can be due at 09:00. They start a few at a time.
  while (queue.length && one("SELECT COUNT(*) AS n FROM custom_job_runs WHERE status='running'").n < AT_ONCE) {
    const next = queue.shift()!;
    if (!job(next.id)?.enabled) continue;
    try { startJob(next.id, next.trigger); } catch (error) { console.error('[automations]', next.id, (error as Error).message); }
  }
}

export function startCustomJobs() {
  // Whatever was open when the panel closed did not finish.
  for (const r of all("SELECT id FROM custom_job_runs WHERE status='running'")) close(r.id, 'failed', 'The panel was closed while this was running.');
  for (const j of all('SELECT * FROM custom_jobs WHERE enabled=1 AND next_run_at IS NULL') as CustomJob[]) exec('UPDATE custom_jobs SET next_run_at=? WHERE id=?', nextRun(j.every_days, j.at_time, j.last_run_at, Date.now(), j.weekday), j.id);
  setInterval(tickJobs, 30_000).unref?.();
  setTimeout(tickJobs, 8_000).unref?.();
}
