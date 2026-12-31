// When a schedule runs, worked out from the clock alone (no database, no timers), so it can be tested with fixed times.
// scheduler.ts reads the rows, calls planTick and carries out the plan.

export const DAY = 86_400_000;
/** A schedule this far past its time was missed while the computer was off or asleep; closer than this, its time has simply arrived. */
export const LATE_MS = 5 * 60_000;
/** Missed cycles started after one start-up (or one wake from sleep); the rest wait for their normal time. */
export const CATCH_UP_MAX = 2;
export const CATCH_UP_GAP_MS = 10 * 60_000;
/** A gap this long between two ticks (they are 30 seconds apart) means the computer slept: it counts as a new start-up. */
export const WAKE_GAP_MS = 3 * 60_000;
/**
 * A missed cycle is not started when the same cycle last started less than its interval ago, with half a day of slack.
 * Without the slack a daily cycle caught up at 09:00 would be refused at 08:50 the next morning and run every second day.
 */
const INTERVAL_SLACK_MS = DAY / 2;

/** The next time "every N days at HH:MM" (local time) falls after `nowMs`: N days after the last run's day, or the next HH:MM when it has never run.
 * With a weekday (0 is Sunday) it lands on that day, so a Monday job that was caught up on Tuesday goes back to Monday. */
export function nextRun(everyDays: number, at: string, last?: string | null, nowMs: number = Date.now(), weekday?: number | null): string {
  const [h, m] = at.split(':').map(Number);
  const d = new Date(last ? new Date(last).getTime() : nowMs);
  d.setHours(h || 0, m || 0, 0, 0);
  if (last) d.setDate(d.getDate() + Math.max(1, everyDays - (weekday == null ? 0 : 6)));
  while (d.getTime() <= nowMs) d.setDate(d.getDate() + 1);
  if (weekday != null) while (d.getDay() !== weekday) d.setDate(d.getDate() + 1);
  return d.toISOString();
}

export type SchedRow = {
  id: string; enabled: number | boolean; every_days: number; at_time: string; next_run_at: string | null;
  last_ran_at: string | null; // the last time this cycle started for this client, whoever started it
  busy: boolean;              // this cycle is running now
};
export type CatchUpState = { started: number; lastAt: number | null };
/**
 * run: its time has arrived. catch-up: its time passed while the computer was off, start it now, once.
 * hold: a missed cycle waiting for the 10-minute gap after the previous catch-up; nothing changes yet.
 * replan: do not start it; move it to its next normal time.
 */
export type Plan = { id: string; do: 'run' | 'catch-up' | 'hold' | 'replan'; why: string };

/** What to do with every schedule whose time has passed. Switched-off schedules, and those not yet due, are not in the result. */
export function planTick(nowMs: number, rows: SchedRow[], st: CatchUpState): Plan[] {
  let started = st.started; let lastAt = st.lastAt;
  const due = rows.filter((s) => !!s.enabled && !!s.next_run_at && new Date(s.next_run_at).getTime() <= nowMs)
    .sort((x, y) => new Date(x.next_run_at!).getTime() - new Date(y.next_run_at!).getTime());
  return due.map((s): Plan => {
    if (s.busy) return { id: s.id, do: 'replan', why: 'it is already running' };
    if (nowMs - new Date(s.next_run_at!).getTime() <= LATE_MS) return { id: s.id, do: 'run', why: 'its time has arrived' };
    const ranAgo = s.last_ran_at ? nowMs - new Date(s.last_ran_at).getTime() : Infinity;
    if (ranAgo < Math.max(1, s.every_days) * DAY - INTERVAL_SLACK_MS) return { id: s.id, do: 'replan', why: 'it ran within its interval' };
    if (started >= CATCH_UP_MAX) return { id: s.id, do: 'replan', why: `${CATCH_UP_MAX} missed cycles were already started after this start-up` };
    if (lastAt != null && nowMs - lastAt < CATCH_UP_GAP_MS) return { id: s.id, do: 'hold', why: 'waiting 10 minutes after the previous catch-up' };
    started++; lastAt = nowMs;
    return { id: s.id, do: 'catch-up', why: 'its time passed while the computer was off' };
  });
}
