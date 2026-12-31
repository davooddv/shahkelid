// Recurring cycles ("cron jobs") edited in the panel: every N days at HH:MM local time.
// A cycle whose time passed while the computer was off or asleep is caught up, a few at a time (schedule-due.ts has the rules).
import { all, exec, kvGet, kvSet, now, one, workspace } from './db.ts';
import { bus, startPipeline } from './engine.ts';
import { googleReadStatus } from './google.ts';
import { refreshSearchConsole, searchRefreshing } from './search-refresh.ts';
import { WAKE_GAP_MS, nextRun, planTick, type CatchUpState, type SchedRow } from './schedule-due.ts';
import { z } from 'zod';
import { pipelineById } from './registry.ts';

export { nextRun, refreshSearchConsole };

export const scheduleSettings = z.object({ every_days: z.number().int().min(1).max(90), at_time: z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/), enabled: z.boolean(),
  weekday: z.number().int().min(0).max(6).nullable().optional() }); // 0 is Sunday; only for whole weeks
export function updateSchedule(row: any, changes: unknown) {
  const parsed = scheduleSettings.safeParse(changes);
  if (!parsed.success) throw new Error('Choose an interval of 1–90 days and a valid time.');
  const next = parsed.data;
  // A day of the week is kept while the job still repeats in whole weeks.
  const weekday = next.every_days % 7 ? null : next.weekday === undefined ? row.weekday ?? null : next.weekday;
  const unchanged = row.every_days === next.every_days && row.at_time === next.at_time && !!row.enabled === next.enabled && (row.weekday ?? null) === weekday;
  if (unchanged) return row;
  const pipeline = pipelineById(row.pipeline_id);
  if (!pipeline?.defaultEveryDays || pipeline.needs === 'campaign' || pipeline.needs === 'concept') throw new Error('This job needs its own brief each time.');
  exec('UPDATE schedules SET every_days = ?, at_time = ?, enabled = ?, weekday = ?, next_run_at = ? WHERE id = ?',
    next.every_days, next.at_time, Number(next.enabled), weekday, next.enabled ? nextRun(next.every_days, next.at_time, null, Date.now(), weekday) : null, row.id);
  bus.emit('event', { type: 'schedule', wsId: row.workspace_id, ts: now() });
  return one('SELECT * FROM schedules WHERE id = ?', row.id);
}

/** What happened to the schedules since the panel last started, for the "Keeps running" card. Kept in kv under scheduler_state. */
export type SchedulerState = { started_at: string; woke_at: string | null;
  caught_up: { workspace_id: string; pipeline_id: string; planned_for: string; started_at: string }[];
  left: { workspace_id: string; pipeline_id: string; planned_for: string; why: string }[] };
export const schedulerState = () => kvGet<SchedulerState | null>('scheduler_state', null);

const catchUp: CatchUpState = { started: 0, lastAt: null };
let lastTick = 0;

function tick() {
  const t = Date.now();
  // The process survives sleep, so a long gap between ticks is treated like a new start-up: missed cycles may be caught up again.
  if (lastTick && t - lastTick > WAKE_GAP_MS) {
    catchUp.started = 0; catchUp.lastAt = null;
    const st = schedulerState(); if (st) kvSet('scheduler_state', { ...st, woke_at: now(), caught_up: [], left: [] });
  }
  lastTick = t;
  const rows = all('SELECT * FROM schedules WHERE enabled = 1 AND next_run_at IS NOT NULL AND next_run_at <= ?', now()).map((s) => ({ ...s,
    busy: !!one("SELECT id FROM pipeline_runs WHERE workspace_id = ? AND pipeline_id = ? AND status = 'running'", s.workspace_id, s.pipeline_id),
    last_ran_at: [s.last_run_at, one('SELECT MAX(started_at) AS at FROM pipeline_runs WHERE workspace_id = ? AND pipeline_id = ?', s.workspace_id, s.pipeline_id)?.at].filter(Boolean).sort().at(-1) ?? null }));
  for (const plan of planTick(t, rows as SchedRow[], catchUp)) {
    const s = rows.find((r) => r.id === plan.id)!;
    if (plan.do === 'hold') continue;
    const stamp = now();
    if (plan.do === 'replan') {
      // Already running: skip this turn as before (a full interval on). Missed and not caught up: its next normal time.
      exec('UPDATE schedules SET next_run_at = ? WHERE id = ?', nextRun(s.every_days, s.at_time, s.busy ? stamp : null, t, s.weekday), s.id);
      // A cycle that is simply still running needs no note; one that was missed and not caught up does.
      if (!s.busy) { const st = schedulerState(); if (st) kvSet('scheduler_state', { ...st, left: [...st.left, { workspace_id: s.workspace_id, pipeline_id: s.pipeline_id, planned_for: s.next_run_at, why: plan.why }].slice(-40) }); }
      continue;
    }
    const late = plan.do === 'catch-up';
    try { startPipeline({ wsId: s.workspace_id, pipelineId: s.pipeline_id, trigger: late ? 'catch-up' : 'schedule',
      params: JSON.parse(s.params || '{}'), scheduleId: s.id, deskThreadId: s.desk_thread_id ?? undefined }); }
    catch (e) { console.error('[scheduler]', s.pipeline_id, e); }
    exec('UPDATE schedules SET last_run_at = ?, next_run_at = ? WHERE id = ?', stamp, nextRun(s.every_days, s.at_time, stamp, t, s.weekday), s.id);
    if (late) {
      catchUp.started++; catchUp.lastAt = t;
      const st = schedulerState(); if (st) kvSet('scheduler_state', { ...st, caught_up: [...st.caught_up, { workspace_id: s.workspace_id, pipeline_id: s.pipeline_id, planned_for: s.next_run_at, started_at: stamp }].slice(-40) });
    }
  }
  // Search Console numbers refresh once a day without spending any model usage.
  for (const w of all("SELECT id FROM workspaces WHERE COALESCE(json_extract(settings, '$.gsc_site'), '') <> ''")) {
    const last = kvGet<string>(`gsc_sync_${w.id}`, '');
    const failed = kvGet<string>(`gsc_failed_${w.id}`, '');
    if (searchRefreshing(w.id) || (last && t - Date.parse(last) < 20 * 3600_000) || (failed && t - Date.parse(failed) < 3600_000)) continue;
    if (!googleReadStatus(w.id).connected) continue;
    refreshSearchConsole(w.id).catch(() => console.error('[gsc sync]', w.id, 'Refresh failed. Check Search Console access.'));
  }
}

export function startScheduler() {
  const fresh: SchedulerState = { started_at: now(), woke_at: null, caught_up: [], left: [] };
  kvSet('scheduler_state', fresh);
  for (const s of all('SELECT * FROM schedules WHERE enabled = 1 AND next_run_at IS NULL')) exec('UPDATE schedules SET next_run_at = ? WHERE id = ?', nextRun(s.every_days, s.at_time, s.last_run_at, Date.now(), s.weekday), s.id);
  setInterval(tick, 30_000).unref?.();
  setTimeout(tick, 5_000);
}
