// Analytics (which pages turn visits into enquiries) and the team's own lessons, kept between cycles.
import { tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import { createHash } from 'node:crypto';
import { kvGet, kvSet, now, uid, workspace } from './db.ts';
import { DEPARTMENTS, taskAgent } from './registry.ts';
import { ga4Report } from './google.ts';
import { mayWatchVideo } from './capabilities.ts';
import { watchVideo } from './video.ts';
import type { RunCtx } from './tools.ts';

const ok = (data: unknown) => ({ content: [{ type: 'text' as const, text: typeof data === 'string' ? data : JSON.stringify(data, null, 1) }] });
const safe = <A>(fn: (a: A) => unknown) => async (a: A) => { try { return ok(await fn(a)); } catch (e) { return { content: [{ type: 'text' as const, text: `ERROR: ${e instanceof Error ? e.message : String(e)}` }], isError: true }; } };

// A lesson is "active" (handed to every run in its department) or "proposed" (saved by an agent; waits for the owner in Settings).
// Rows saved before statuses existed carry neither status nor id: they count as active, and their id is derived so it stays stable.
type Lesson = { id?: string; text: string; by: string; at: string; status?: 'active' | 'proposed' };
const key = (wsId: string, dept: string) => `lessons_${wsId}_${dept}`;
const lid = (x: Lesson) => x.id ?? `les_${createHash('sha1').update(`${x.at}|${x.text}`).digest('hex').slice(0, 12)}`;
const lessons = (wsId: string, dept: string): Required<Lesson>[] => kvGet<Lesson[]>(key(wsId, dept), []).map((x) => ({ ...x, id: lid(x), status: x.status ?? 'active' }));
/** Keeps the newest thirty active lessons and the newest ten proposals, so agents' proposals never push out what the owner has accepted. */
const store = (wsId: string, dept: string, list: Required<Lesson>[]) =>
  kvSet(key(wsId, dept), [...list.filter((x) => x.status === 'active').slice(-30), ...list.filter((x) => x.status === 'proposed').slice(-10)].sort((x, y) => x.at.localeCompare(y.at)));
/** The owner's own verdicts are the strongest lessons: every rejection, and every approval given with a note, is kept and handed to that team in every later job. */
export function ownerLesson(wsId: string, dept: string, text: string, max = 400) {
  const list = lessons(wsId, dept);
  const value = text.trim().slice(0, max);
  if (!value) return;
  const duplicate = list.findIndex(x=>x.status==='active' && x.by==='the owner' && x.text===value);
  const id = duplicate < 0 ? uid('les') : list.splice(duplicate,1)[0].id;
  list.push({ id, text: value, by: 'the owner', at: now(), status: 'active' });
  store(wsId, dept, list);
}
/** Standing lessons the owner gave or accepted; added to every brief in that department. Proposals an agent saved are left out until accepted. */
export function lessonsFor(wsId: string, dept: string): string {
  const l = lessons(wsId, dept).filter((x) => x.status === 'active');
  return l.length ? `# Lessons this team has already learned (apply them; do not repeat these mistakes)\n${l.map((x) => `- ${x.text}`).join('\n')}\n\n` : '';
}
/** The ids of the lessons lessonsFor hands to a run, so the run can record what it was given. */
export const lessonIdsFor = (wsId: string, dept: string) => lessons(wsId, dept).filter((x) => x.status === 'active').map((x) => x.id);
/** A lesson the owner discards leaves no row behind, so discards are counted here, by the name of the agent that suggested it. */
const discardKey = (wsId: string) => `lessons_discarded_${wsId}`;
/** For the scorecards: each agent's suggested lessons that are in use, still waiting, and discarded (counted from the day this counter was added), by agent name. */
export function lessonCounts(wsId: string): Record<string, { kept: number; waiting: number; discarded: number }> {
  const out: Record<string, { kept: number; waiting: number; discarded: number }> = {};
  const row = (name: string) => (out[name] ??= { kept: 0, waiting: 0, discarded: 0 });
  for (const d of DEPARTMENTS) for (const x of lessons(wsId, d.id)) if (x.by !== 'the owner') row(x.by)[x.status === 'active' ? 'kept' : 'waiting']++;
  for (const [name, n] of Object.entries(kvGet<Record<string, number>>(discardKey(wsId), {}))) row(name).discarded = n;
  return out;
}
/** Every lesson of a workspace for the owner's Settings page: proposals first, then newest first. */
export function listLessons(wsId: string) {
  return DEPARTMENTS.flatMap((d) => lessons(wsId, d.id).map((x) => ({ ...x, department: d.id })))
    .sort((x, y) => (x.status === y.status ? y.at.localeCompare(x.at) : x.status === 'proposed' ? -1 : 1));
}
export const proposedLessons = (wsId: string) => DEPARTMENTS.reduce((n, d) => n + lessons(wsId, d.id).filter((x) => x.status === 'proposed').length, 0);
/** Accept, reword or delete one lesson. Returns false when the id is not in this workspace. */
export function changeLesson(wsId: string, id: string, change: { accept?: boolean; text?: string; remove?: boolean }): boolean {
  for (const d of DEPARTMENTS) {
    const list = lessons(wsId, d.id); const i = list.findIndex((x) => x.id === id);
    if (i < 0) continue;
    if (change.remove) {
      const by = list[i].by;
      if (by !== 'the owner') { const n = kvGet<Record<string, number>>(discardKey(wsId), {}); kvSet(discardKey(wsId), { ...n, [by]: (n[by] ?? 0) + 1 }); }
      list.splice(i, 1);
    } else list[i] = { ...list[i], ...(change.text ? { text: change.text.trim().slice(0, 400) } : {}), ...(change.accept ? { status: 'active' as const } : {}) };
    store(wsId, d.id, list);
    return true;
  }
  return false;
}

export function extraTools(ctx: RunCtx) {
  const agent = taskAgent(ctx.agentId,ctx.taskPipeline)!;
  return [
    tool('ga4_report', 'Google Analytics 4 report for the workspace property (host-side, read-only). Use it to learn which pages and channels produce enquiries, not just visits. Common dimensions: landingPagePlusQueryString, pagePath, sessionDefaultChannelGroup, sessionSourceMedium, eventName, date, deviceCategory, city. Common metrics: sessions, engagedSessions, engagementRate, averageSessionDuration, keyEvents, sessionKeyEventRate, eventCount, totalUsers.', {
      start_date: z.string().describe('YYYY-MM-DD, or a relative value such as 28daysAgo'), end_date: z.string().describe('YYYY-MM-DD, or yesterday / today'),
      dimensions: z.array(z.string()).max(4), metrics: z.array(z.string()).min(1).max(8),
      organic_only: z.boolean().optional().describe('Restrict to the Organic Search channel.'),
      event_name: z.string().optional().describe('Restrict to one event, e.g. generate_lead.'),
      order_by_metric: z.string().optional(), limit: z.number().int().min(1).max(1000).optional(),
    }, safe(async (a) => {
      const property = String(workspace(ctx.wsId)?.settings?.ga4_property ?? '').replace(/^properties\//, '');
      if (!property) throw new Error('No Google Analytics property is set for this workspace (Connections → Google).');
      const filters: any[] = [];
      if (a.organic_only) filters.push({ filter: { fieldName: 'sessionDefaultChannelGroup', stringFilter: { value: 'Organic Search' } } });
      if (a.event_name) filters.push({ filter: { fieldName: 'eventName', stringFilter: { value: a.event_name } } });
      const r = await ga4Report(ctx.wsId, property, {
        dateRanges: [{ startDate: a.start_date, endDate: a.end_date }],
        dimensions: a.dimensions.map((name) => ({ name })), metrics: a.metrics.map((name) => ({ name })),
        ...(filters.length ? { dimensionFilter: filters.length === 1 ? filters[0] : { andGroup: { expressions: filters } } } : {}),
        ...(a.order_by_metric ? { orderBys: [{ metric: { metricName: a.order_by_metric }, desc: true }] } : {}),
        limit: a.limit ?? 100,
      });
      const head = [...a.dimensions, ...a.metrics].join(',');
      const rows = (r.rows ?? []).map((row: any) => [...(row.dimensionValues ?? []).map((v: any) => `"${String(v.value).replace(/"/g, '""')}"`), ...(row.metricValues ?? []).map((v: any) => v.value)].join(','));
      return `property=${property} rows=${rows.length}${r.rowCount > rows.length ? ` of ${r.rowCount}` : ''}\n${head}\n${rows.join('\n')}`;
    })),
    tool('save_lesson', 'Propose one durable lesson from this cycle so the team does not repeat a mistake, or the measured result of a change applied earlier (the change, the before and after figures, the dates). It waits for the owner: only after the owner accepts it is it added to future briefs in your department. One specific sentence; no praise, no summaries.', {
      lesson: z.string().min(20).max(260),
    }, safe(async (a) => {
      const list = lessons(ctx.wsId, agent.dept);
      if (list.some((x) => x.text.toLowerCase() === a.lesson.trim().toLowerCase())) return { recorded: false, note: 'This lesson is already recorded.' };
      list.push({ id: uid('les'), text: a.lesson.trim(), by: agent.name, at: now(), status: 'proposed' });
      store(ctx.wsId, agent.dept, list);
      ctx.emit('lesson', {});
      return { recorded: true, status: 'proposed', note: 'Saved as a proposal. It is waiting for the owner to accept it in Settings and is not given to any run until then. Do not rely on it in this cycle.' };
    })),
    tool('list_lessons', 'The lessons recorded for your department. "active" ones are in force; "proposed" ones still wait for the owner and are not in force.', {}, safe(async () => lessons(ctx.wsId, agent.dept).map((x) => ({ text: x.text, by: x.by, at: x.at, status: x.status })))),
    ...(mayWatchVideo(agent.id, ctx.mode) && agent.tools.connectors.includes('treg') ? [videoTool(ctx)] : []),
  ];
}

/** Watching a video ad: frames, one contact sheet, length, sound and (where installed) the spoken words. See video.ts. */
function videoTool(ctx: RunCtx) {
  return tool('watch_video', `Watch a video so you can describe it from what you saw, not from a thumbnail. Call it for every video ad you assess (competitor or client), before you describe or score it.
Give it a direct video file address (a Meta Ad Library video is a https://video.*.fbcdn.net/....mp4 address; also .mp4, .webm, .mov), a file path inside the client's folder, or a YouTube, TikTok, Instagram or Facebook page link.
It returns: duration_s, width, height, orientation, has_audio, frames (one per second for the first 3 seconds, then about every 3 seconds and one near the end; each with its time and an absolute path), contact_sheet (one image of all frames in time order, labelled with their times), transcript with transcript_source, and limits.
Then: Read the contact_sheet image to see the whole ad, and Read the individual frames for 0, 1 and 2 seconds to tear down the hook. Record the form as "video, <length> s, <orientation>", the hook in the first 3 seconds, the scenes in order, the on-screen text you can read, and the spoken words from the transcript.
If transcript is null, say so and give transcript_reason (for example, speech-to-text not installed): never invent what is said. If status is "needs_fallback", follow next_steps (the browser tools) and say in the report how the video was seen. Never describe a video you did not watch, and never record a video ad as an image.
Links from Meta and TikTok are signed and expire within hours; if one is refused, open the ad again for a fresh link. The same address is not downloaded twice.`, {
    url: z.string().min(4).describe('A direct video file address, a page link (YouTube, TikTok, Instagram, Facebook), or a file path inside the client folder.'),
    every_seconds: z.number().min(0.5).max(60).optional().describe('Take a frame every N seconds instead of the default rhythm. Leave it out for ads.'),
    max_frames: z.number().int().min(4).max(40).optional().describe('At most this many frames (default 16).'),
  }, safe((a) => watchVideo({ url: a.url, wsId: ctx.wsId, everySeconds: a.every_seconds, maxFrames: a.max_frames })));
}
