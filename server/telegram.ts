// The digest and approvals on the owner's phone, through a Telegram bot the owner makes and links.
// Off until linked: with no token and no linked chat this module makes no network call at all.
// - The bot token and the linked chat id live in secrets/telegram.json: never in the database, never sent to the browser.
// - Messages go to the linked chat only, and carry titles, teams, risk and one "what this should do" sentence: no tokens,
//   file paths, account ids, internal ids or payloads (see redact).
// - Button presses and commands are read by long polling getUpdates (no webhook, one poller), accepted from the linked chat
//   only. A decision made here goes through decideAction, the same function as the panel's decide route.
// - Approving on the phone does not apply anything: applying stays a separate step in the panel.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { SECRETS_DIR, all, kvGet, kvSet, now, one } from './db.ts';
import { pfetch } from './google.ts';
import { approvalHold } from './approval-hold.ts';
import { DEPARTMENTS, PIPELINES } from './registry.ts';

const FILE = join(SECRETS_DIR, 'telegram.json');
const API = 'https://api.telegram.org';
export const ALERT_GAP_MS = 10 * 60_000;      // at most one alert message in this time
export const ALERT_FIRST_MS = 90_000;         // the first alert waits this long, so one job's proposals arrive together
export const REASON_WAIT_MS = 10 * 60_000;    // how long "Not this one" waits for a reason
const MAX_LINES = 5;
const HELP = 'Commands: /digest (send the digest now), /status (who is working, what is waiting), /pause and /resume (messages from the panel).';
export const NOT_APPLIED = 'Approving does not apply a change. It moves to Approved in the panel, where you apply it or mark it done.';

// ───────────────────────── what the rest of the server lends this module
export type TelegramDeps = {
  /** The same object GET /api/ws/:ws/digest returns. */
  digest: (wsId: string) => Promise<any>;
  /** decideAction, recorded as decided from the phone. Throws an error with a status (409 = already decided). */
  decide: (actionId: string, decision: 'approve' | 'reject', note: string | null) => void;
  /** Who is working and what is waiting, as plain lines. */
  status: () => string;
};
let deps: TelegramDeps | null = null;
type Http = (url: string, opts: { method?: string; headers?: Record<string, string>; body?: string; timeoutMs?: number }) => Promise<{ status: number; body: { toString(): string } }>;
let http: Http = pfetch;
let timers = true;

// ───────────────────────── storage
type Secret = { token: string; bot?: { username: string; name: string }; chat?: { id: number; first_name: string }; linked_at?: string };
type Pending = { action_id: string; asked_at: number; prompt_id: number | null };
type Prefs = { paused: boolean; digest_on: boolean; alerts_on: boolean; digest_time: string; quiet_line: boolean; last_digest_day: string | null;
  last_sent: { at: string; ok: boolean; kind: string; preview: string } | null; last_error: { at: string; text: string } | null;
  offset: number | null; alerted: string[]; pending: Pending[]; last_alert_at: number | null };
const DEFAULTS: Prefs = { paused: false, digest_on: true, alerts_on: true, digest_time: '08:00', quiet_line: true, last_digest_day: null, last_sent: null, last_error: null, offset: null, alerted: [], pending: [], last_alert_at: null };
const prefs = (): Prefs => ({ ...DEFAULTS, ...kvGet<Partial<Prefs>>('telegram', {}) });
const setPrefs = (patch: Partial<Prefs>) => kvSet('telegram', { ...prefs(), ...patch });
const secret = (): Secret | null => { try { const s = JSON.parse(readFileSync(FILE, 'utf8')); return typeof s?.token === 'string' && s.token ? s : null; } catch { return null; } };
const saveSecret = (s: Secret) => { mkdirSync(SECRETS_DIR, { recursive: true }); writeFileSync(FILE, JSON.stringify(s, null, 2), { mode: 0o600 }); };
const linked = () => !!secret()?.chat;

// ───────────────────────── what may leave the computer
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);
/** One plain line that is safe to send: links cut to their site name; tokens, file paths, account ids and the panel's own ids removed. */
export function redact(input: unknown, max = 160): string {
  let t = String(input ?? '').replace(/\s+/g, ' ').trim();
  t = t.replace(/https?:\/\/[^\s)>\]]+/gi, (u) => { try { return new URL(u).hostname; } catch { return '[link]'; } });
  t = t.replace(/\b\d{6,}:[A-Za-z0-9_-]{30,}/g, '[hidden]'); // bot tokens
  t = t.replace(/\b(?:sk|pk|rk|ghp|gho|xox[abprs]|ya29|EAA)[A-Za-z0-9._-]{16,}/g, '[hidden]'); // the usual shapes of keys and access tokens
  t = t.replace(/\b[A-Za-z0-9_-]{40,}\b/g, '[hidden]'); // any long opaque string
  t = t.replace(/(?:[A-Za-z]:\\|\\\\)[^\s"'<>|)]+/g, '[file]'); // Windows and network paths
  t = t.replace(/(?<![\w.])(?:\.{0,2}\/)?(?:[\w.@-]+\/)+[\w.@-]+\.[A-Za-z][A-Za-z0-9]{1,4}\b/g, '[file]'); // a path that ends in a file name
  t = t.replace(/(?<![\w.])\/(?:[\w.@-]+\/)+[\w.@-]*/g, '[file]'); // other absolute paths
  t = t.replace(/\b(?:act|run|pr|rep|ws|cmp|sch|cpt|swp|cnt|ast|kw|les|out|chk|wn|sc)_[0-9a-f]{12}\b/g, ''); // the panel's own ids
  t = t.replace(/\bact_\d+\b/gi, '[id]').replace(/\b\d{3}-\d{3}-\d{4}\b/g, '[id]').replace(/\b\d{9,}\b/g, '[id]'); // ad account and customer ids
  return clip(t.replace(/\[\s*\]|\(\s*\)/g, '').replace(/\s+([,.;:])/g, '$1').replace(/\s{2,}/g, ' ').trim(), max);
}
const scrub = (text: string, token?: string) => (token ? text.split(token).join('[token]') : text).replace(/bot\d{6,}:[A-Za-z0-9_-]{30,}/g, 'bot[token]');
const deptName = (id: string) => DEPARTMENTS.find((d) => d.id === id)?.name ?? id;

// ───────────────────────── the Telegram API
class TgError extends Error { status: number; constructor(status: number, message: string) { super(message); this.status = status; } }
function plain(status: number, description: string): string {
  if (status === 401 || status === 404) return 'Telegram does not accept this token. Copy it again from @BotFather.';
  if (status === 409) return 'Another program is reading this bot\'s messages, and only one can. Stop the other one, or make a new bot with @BotFather.';
  if (status === 403) return 'The bot is not allowed to message you. Open the bot in Telegram and press Start.';
  if (status === 429) return 'Telegram asked the panel to slow down. It tries again by itself.';
  return `Telegram refused the request (${status}): ${clip(description || 'no reason given', 140)}`;
}
async function call(method: string, params: Record<string, unknown> = {}, token = secret()?.token, timeoutMs = 30_000): Promise<any> {
  if (!token) throw new TgError(400, 'No bot token is saved yet.');
  let r: { status: number; body: { toString(): string } };
  try { r = await http(`${API}/bot${token}/${method}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(params), timeoutMs }); }
  catch (e: any) { throw new TgError(502, `Telegram could not be reached: ${clip(scrub(String(e?.message ?? e), token), 160)}. Check the internet connection and the proxy in Settings.`); }
  let j: any = {}; try { j = JSON.parse(r.body.toString()); } catch { /* not JSON: treated as a refusal below */ }
  if (!j.ok) throw new TgError(r.status, plain(r.status, scrub(String(j.description ?? ''), token)));
  return j.result;
}
const noteError = (e: unknown) => setPrefs({ last_error: { at: now(), text: clip(String((e as any)?.message ?? e), 240) } });

/** Sends one message to the linked chat. Refuses, without any network call, when no chat is linked or sending is paused. */
async function send(kind: string, text: string, extra: Record<string, unknown> = {}): Promise<any | null> {
  const s = secret();
  if (!s?.chat || prefs().paused) return null;
  const body = clip(text, 3900); const preview = clip(body.split('\n')[0], 120);
  try {
    const m = await call('sendMessage', { chat_id: s.chat.id, text: body, disable_web_page_preview: true, ...extra }, s.token);
    setPrefs({ last_sent: { at: now(), ok: true, kind, preview }, last_error: null });
    return m;
  } catch (e) { setPrefs({ last_sent: { at: now(), ok: false, kind, preview } }); noteError(e); return null; }
}

// ───────────────────────── linking
export function telegramStatus() {
  const s = secret(); const p = prefs();
  return { state: !s ? 'not_set_up' : !s.chat ? 'token_saved' : 'linked', paused: p.paused, listening: polling,
    bot_username: s?.bot?.username ?? null, bot_name: s?.bot?.name ?? null, chat_name: s?.chat?.first_name ?? null, linked_at: s?.linked_at ?? null,
    digest_time: p.digest_time, digest_on: p.digest_on, alerts_on: p.alerts_on, quiet_line: p.quiet_line, last_sent: p.last_sent, last_error: p.last_error };
}
/** Step 2: check the pasted token with getMe and keep it. A new token always starts unlinked. */
export async function saveToken(raw: unknown) {
  const token = String(raw ?? '').trim();
  if (!/^\d{5,}:[A-Za-z0-9_-]{30,}$/.test(token)) throw new TgError(400, 'That does not look like a bot token. It is one line from @BotFather, numbers, a colon, then letters.');
  const me = await call('getMe', {}, token);
  stopPolling();
  saveSecret({ token, bot: { username: String(me.username ?? ''), name: clip(String(me.first_name ?? ''), 60) } });
  setPrefs({ offset: null, pending: [], alerted: [], last_error: null });
  return telegramStatus();
}
/** Step 3: take the private chat of the newest /start, keep its id, and send a test message there. */
export async function linkChat(nowDate: Date = new Date()) {
  const s = secret();
  if (!s) throw new TgError(400, 'Save the bot token first (step 2).');
  stopPolling();
  const updates: any[] = await call('getUpdates', { timeout: 0, allowed_updates: ['message'] }, s.token);
  const starts = updates.filter((u) => u.message?.chat?.type === 'private' && /^\/start(?:[\s@]|$)/.test(String(u.message.text ?? '')));
  if (!starts.length) throw new TgError(400, `No /start message was found. Open @${s.bot?.username || 'your bot'} in Telegram, press Start (or send /start), then press Link again.`);
  const chat = starts.reduce((a, b) => (b.update_id > a.update_id ? b : a)).message.chat;
  saveSecret({ ...s, chat: { id: chat.id, first_name: clip(String(chat.first_name ?? chat.username ?? 'your chat'), 60) }, linked_at: now() });
  // Everything read so far is marked as seen, so an old message is never taken for a command later.
  setPrefs({ paused: false, offset: Math.max(...updates.map((u) => u.update_id)) + 1, pending: [], alerted: [], last_digest_day: dayOf(nowDate), last_error: null });
  const p = prefs();
  const sent = await send('test', `Shahkelid is linked to this chat.\n${p.digest_on ? `The morning digest arrives at ${p.digest_time}. ` : ''}${p.alerts_on ? 'You get a message when a change waits for your approval or a cycle fails. ' : ''}\n${HELP}`);
  startPolling();
  return { ...telegramStatus(), test_delivered: !!sent };
}
export function unlinkTelegram() {
  stopPolling(); queue.length = 0;
  rmSync(FILE, { force: true });
  setPrefs({ offset: null, pending: [], alerted: [], last_alert_at: null, last_digest_day: null });
  return telegramStatus();
}
export function setTelegramPrefs(b: Record<string, unknown>) {
  const patch: Partial<Prefs> = {};
  for (const k of ['paused', 'digest_on', 'alerts_on', 'quiet_line'] as const) if (typeof b[k] === 'boolean') patch[k] = b[k] as boolean;
  if (b.digest_time !== undefined) {
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(String(b.digest_time))) throw new TgError(400, 'Give the digest time as hours and minutes, for example 08:00.');
    patch.digest_time = String(b.digest_time);
  }
  if (patch.paused) queue.length = 0;
  setPrefs(patch);
  return telegramStatus();
}
export async function sendTest() {
  if (!linked()) throw new TgError(400, 'Link your phone first.');
  if (prefs().paused) throw new TgError(400, 'Sending is paused. Switch it on first.');
  const m = await send('test', 'Test from Shahkelid: this chat is linked and messages arrive.');
  if (!m) throw new TgError(502, prefs().last_error?.text ?? 'The test message was not delivered.');
  return telegramStatus();
}

// ───────────────────────── the morning digest
const dayOf = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const hhmm = (d: Date) => `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
const LATE = ' (ran late, after the computer was off)';
/** At most five lines, then the count of the rest. Each entry says how many things it stands for. */
function section(title: string, total: number, entries: { text: string; n: number }[]): string[] {
  if (!entries.length) return [];
  const shown = entries.slice(0, MAX_LINES); const rest = total - shown.reduce((s, e) => s + e.n, 0);
  return [`${title} (${total})`, ...shown.map((e) => `- ${e.text}`), ...(rest > 0 ? [`+ ${rest} more in the panel`] : [])];
}
/** The digest as plain text, for every workspace that has something to say; null when none has. */
export async function buildDigest(nowDate: Date = new Date()): Promise<string | null> {
  if (!deps) return null;
  const blocks: string[] = [];
  for (const w of all('SELECT id, name FROM workspaces ORDER BY created_at')) {
    let d: any; try { d = await deps.digest(w.id); } catch { continue; }
    const outcomes: any[] = d.done?.outcomes ?? []; const n = d.needs_you ?? {};
    // "All schedules are switched off" stands every day; it is listed, but does not by itself make a client worth a message.
    const stuck: any[] = d.stuck ?? []; const news = stuck.filter((s) => s.kind !== 'schedules');
    if (!(d.done?.count || outcomes.length || d.done?.applied || news.length || n.total)) continue;
    const done = [...(d.done?.items ?? []).map((r: any) => ({ n: 1, text: `${redact(r.title, 110)} (${redact(r.agent, 40)})${r.late ? LATE : ''}` })),
      ...outcomes.map((o: any) => ({ n: 1, text: `Result checked: ${redact(o.title, 90)}. ${redact(o.line, 90)}` })),
      ...(d.done?.applied ? [{ n: d.done.applied, text: `${d.done.applied} approved ${d.done.applied === 1 ? 'change was' : 'changes were'} applied` }] : [])];
    const waits = [...(n.actions?.items ?? []).map((a: any) => ({ n: 1, text: `Decide: ${redact(a.title, 110)} (${a.risk} risk)` })),
      ...(n.to_apply?.count ? [{ n: n.to_apply.count, text: `${n.to_apply.count} approved ${n.to_apply.count === 1 ? 'change' : 'changes'} to apply` }] : []),
      ...(n.lessons ? [{ n: n.lessons, text: `${n.lessons} ${n.lessons === 1 ? 'lesson' : 'lessons'} to accept or discard` }] : [])];
    blocks.push([redact(w.name, 80),
      ...section('Done', (d.done?.count ?? 0) + outcomes.length + (d.done?.applied ?? 0), done),
      ...section('Stuck', stuck.length, stuck.map((s) => ({ n: 1, text: `${redact(s.name, 60)}: ${redact(s.reason, 120)}${s.late ? LATE : ''}` }))),
      ...section('Needs you', n.total ?? 0, waits)].join('\n'));
  }
  const head = `Morning digest, ${nowDate.toLocaleDateString('en-AU', { weekday: 'short', day: 'numeric', month: 'short' })}`;
  if (!blocks.length) return prefs().quiet_line ? `${head}: nothing new. No finished work, nothing stuck, nothing waiting for you.` : null;
  return [head, ...blocks].join('\n\n');
}
/** Sends the digest now. `force` (the /digest command, the first send of the day) ignores the "morning digest" switch, never the pause. */
export async function sendDigest(nowDate: Date = new Date(), force = false): Promise<boolean> {
  if (!linked() || prefs().paused || (!force && !prefs().digest_on)) return false;
  const text = await buildDigest(nowDate);
  if (!text) return false;
  return !!(await send('digest', text));
}
/** Called every half minute: sends the digest once a day, at or after the time the owner set (later if the computer was off then). */
export async function digestTick(nowDate: Date = new Date()): Promise<boolean> {
  const p = prefs();
  if (!linked() || p.paused || !p.digest_on || p.last_digest_day === dayOf(nowDate) || hhmm(nowDate) < p.digest_time) return false;
  setPrefs({ last_digest_day: dayOf(nowDate) });
  return sendDigest(nowDate);
}

// ───────────────────────── alerts: a new action waiting, a cycle that failed
type Alert = { kind: 'action' | 'cycle'; id: string };
const queue: Alert[] = [];
let alertTimer: ReturnType<typeof setTimeout> | null = null;
function arm(ms: number) {
  if (!timers || alertTimer) return;
  alertTimer = setTimeout(() => { alertTimer = null; flushAlerts().catch(noteError); }, Math.max(1000, ms));
  alertTimer.unref?.();
}
/** Fed from the server's event stream. Nothing is queued unless a chat is linked, sending is on and alerts are on. */
export function telegramEvent(e: any, nowMs: number = Date.now()) {
  const kind = e?.type === 'action' ? 'action' : e?.type === 'pipeline' && e.status === 'failed' ? 'cycle' : null;
  if (!kind || !e.id) return;
  const p = prefs();
  if (!linked() || p.paused || !p.alerts_on) return;
  const key = `${kind}:${e.id}`;
  if (p.alerted.includes(key) || queue.some((q) => q.kind === kind && q.id === e.id)) return;
  if (kind === 'action') {
    // Only an action that has just started waiting: an edit or a result on an old one is not news.
    const a = one('SELECT status, created_at FROM actions WHERE id = ?', e.id);
    if (!a || a.status !== 'proposed' || nowMs - new Date(a.created_at).getTime() > 6 * 3600_000) return;
  }
  queue.push({ kind, id: String(e.id) });
  arm(Math.max(ALERT_FIRST_MS, (p.last_alert_at ?? 0) + ALERT_GAP_MS - nowMs));
}
/** Sends everything queued as one message, unless one went out in the last 10 minutes. Returns whether a message was sent. */
export async function flushAlerts(nowMs: number = Date.now()): Promise<boolean> {
  if (!queue.length) return false;
  const p = prefs();
  if (!linked() || p.paused || !p.alerts_on) { queue.length = 0; return false; }
  if (p.last_alert_at != null && nowMs - p.last_alert_at < ALERT_GAP_MS) { arm(p.last_alert_at + ALERT_GAP_MS - nowMs); return false; }
  const batch = queue.splice(0, queue.length);
  // An action decided or withdrawn while it sat in the queue is no longer news.
  const actions = batch.filter((b) => b.kind === 'action').map((b) => one('SELECT a.id, a.title, a.department, a.risk, a.outcome, a.expectation, a.status, a.edited_at, a.workspace_id, a.run_id, a.platform, w.name AS ws FROM actions a JOIN workspaces w ON w.id = a.workspace_id WHERE a.id = ?', b.id)).filter((a) => a?.status === 'proposed');
  const cycles = batch.filter((b) => b.kind === 'cycle').map((b) => one('SELECT p.pipeline_id, p.note, p.trigger, w.name AS ws FROM pipeline_runs p JOIN workspaces w ON w.id = p.workspace_id WHERE p.id = ?', b.id)).filter(Boolean);
  setPrefs({ alerted: [...p.alerted, ...batch.map((b) => `${b.kind}:${b.id}`)].slice(-300) });
  if (!actions.length && !cycles.length) return false;
  const shown = actions.slice(0, MAX_LINES).map(a => ({ ...a, canDecide: a.risk === 'low' && !a.edited_at && !approvalHold(a) })); const one1 = shown.length === 1;
  const lines: string[] = [];
  if (actions.length) {
    lines.push(`${actions.length} ${actions.length === 1 ? 'change waits' : 'changes wait'} for your decision`);
    shown.forEach((a, i) => {
      let expect = ''; try { expect = JSON.parse(a.expectation ?? 'null')?.expect ?? ''; } catch { /* no expectation stored */ }
      lines.push('', `${one1 ? '' : `${i + 1}. `}${redact(a.title, 140)}`, `${redact(a.ws, 60)}, ${deptName(a.department)} team, ${a.risk} risk`,
        ...(expect || a.outcome ? [`Should do: ${redact(expect || a.outcome, 200)}`] : []), ...(a.canDecide ? [] : [a.risk === 'low' ? 'Open the panel to review.' : 'Open the panel to decide.']));
    });
    if (actions.length > shown.length) lines.push('', `+ ${actions.length - shown.length} more in the panel`);
  }
  for (const c of cycles) {
    const def = PIPELINES.find((x) => x.id === c.pipeline_id);
    lines.push('', `A cycle failed: ${redact(def?.name ?? 'a cycle', 80)}${def ? ` (${deptName(def.dept)})` : ''}, ${redact(c.ws, 60)}${c.trigger === 'catch-up' ? LATE : ''}`, ...(c.note ? [`Reason: ${redact(c.note, 160)}`] : []));
  }
  const low = shown.map((a, i) => ({ a, i })).filter(({ a }) => a.canDecide);
  if (low.length) lines.push('', NOT_APPLIED);
  setPrefs({ last_alert_at: nowMs });
  const m = await send('alert', lines.join('\n').trim(), low.length ? { reply_markup: { inline_keyboard: low.map(({ a, i }) => [
    { text: one1 ? 'Approve' : `Approve ${i + 1}`, callback_data: `a:${a.id}` }, { text: one1 ? 'Not this one' : `Not this one ${i + 1}`, callback_data: `r:${a.id}` }]) } } : {});
  return !!m;
}

// ───────────────────────── button presses, replies and commands (linked chat only)
const ack = (cq: any, text: string) => call('answerCallbackQuery', { callback_query_id: cq.id, text }).catch(noteError);
function tryDecide(id: string, decision: 'approve' | 'reject', note: string | null): 'ok' | 'gone' | 'failed' {
  try { deps!.decide(id, decision, note); return 'ok'; }
  catch (e: any) { if (e?.status === 409 || e?.status === 404) return 'gone'; noteError(e); return 'failed'; }
}
async function onPress(cq: any, nowMs: number) {
  const [kind, id] = String(cq.data ?? '').split(':');
  if (prefs().paused) return ack(cq, 'Sending is paused. Send /resume first, or decide in the panel.');
  const a = id ? one('SELECT id, title, status, risk, edited_at, workspace_id, run_id, platform FROM actions WHERE id = ?', id) : null;
  if (!a || !['a', 'r'].includes(kind)) return ack(cq, 'That change is no longer in the panel.');
  if (a.status !== 'proposed') return ack(cq, 'This one was already decided.');
  if (a.risk !== 'low') return ack(cq, 'Open the panel to decide this one.');
  if (kind === 'a') {
    if (a.edited_at) return ack(cq, 'This proposal changed. Review it in the panel.');
    if (approvalHold(a)) return ack(cq, 'The review is incomplete. Check the proposal in the panel.');
    const r = tryDecide(a.id, 'approve', null);
    if (r !== 'ok') return ack(cq, r === 'gone' ? 'This one was already decided.' : 'That could not be recorded. Decide in the panel.');
    await ack(cq, 'Approved.');
    await send('reply', `Approved: ${redact(a.title, 140)}\nIt is not applied yet. ${NOT_APPLIED}`);
    return;
  }
  const p = prefs();
  if (p.pending.some((x) => x.action_id === a.id)) return ack(cq, 'Reply with your reason, in one line.');
  await ack(cq, 'Tell me why, in one line.');
  const m = await send('reply', `Not this one: ${redact(a.title, 140)}\nWhy not? Reply with one line. With no reply in 10 minutes it is recorded without a reason.`, { reply_markup: { force_reply: true } });
  setPrefs({ pending: [...prefs().pending, { action_id: a.id, asked_at: nowMs, prompt_id: m?.message_id ?? null }] });
}
/** "Not this one" presses whose 10 minutes are up are recorded without a reason. */
export async function expirePending(nowMs: number = Date.now()) {
  const due = prefs().pending.filter((x) => nowMs - x.asked_at >= REASON_WAIT_MS);
  if (!due.length) return;
  setPrefs({ pending: prefs().pending.filter((x) => !due.some((d) => d.action_id === x.action_id)) });
  for (const x of due) {
    const title = one('SELECT title FROM actions WHERE id = ?', x.action_id)?.title;
    if (tryDecide(x.action_id, 'reject', null) === 'ok') await send('reply', `Recorded without a reason: not this one. ${redact(title, 120)}`);
  }
}
async function onText(m: any, nowMs: number) {
  const text = String(m.text).trim();
  const cmd = text.startsWith('/') ? text.slice(1).split(/[\s@]/)[0].toLowerCase() : null;
  if (cmd === 'resume') { setPrefs({ paused: false }); await send('reply', 'Sending is on again.'); return; }
  if (prefs().paused) return; // while paused nothing is sent, so nothing but /resume is answered
  if (cmd === 'pause') { await send('reply', 'Paused. Nothing more is sent until you send /resume or switch it on in the panel.'); setPrefs({ paused: true }); queue.length = 0; return; }
  if (cmd === 'digest') { if (!(await sendDigest(new Date(nowMs), true))) await send('reply', 'Nothing to report: no finished work, nothing stuck, nothing waiting for you.'); return; }
  if (cmd === 'status') { await send('reply', deps ? clip(deps.status(), 1500) : 'The panel is starting. Try again in a minute.'); return; }
  if (cmd) { await send('reply', HELP); return; }
  // Plain text is the reason for a "Not this one": the one being replied to, or the oldest still waiting.
  const pending = prefs().pending;
  const x = pending.find((p) => p.prompt_id != null && p.prompt_id === m.reply_to_message?.message_id) ?? pending[0];
  if (!x) { await send('reply', HELP); return; }
  setPrefs({ pending: pending.filter((p) => p.action_id !== x.action_id) });
  const r = tryDecide(x.action_id, 'reject', clip(text.replace(/\s+/g, ' '), 300));
  await send('reply', r === 'ok' ? 'Recorded: not this one. Your reason is kept as a lesson for the team.' : r === 'gone' ? 'That one was already decided in the panel.' : 'That could not be recorded. Decide in the panel.');
}
/** One update from getUpdates. Anything that is not from the linked private chat is ignored without an answer. */
export async function handleUpdate(u: any, nowMs: number = Date.now()) {
  const chat = secret()?.chat; if (!chat) return;
  const cq = u?.callback_query;
  if (cq) { if (cq.message?.chat?.id === chat.id && cq.from?.id === chat.id) await onPress(cq, nowMs); return; }
  const m = u?.message;
  if (m && m.chat?.type === 'private' && m.chat.id === chat.id && m.from?.id === chat.id && typeof m.text === 'string') await onText(m, nowMs);
}

// ───────────────────────── the poller: one loop, only while a chat is linked
let polling = false; let generation = 0; let wake: (() => void) | null = null;
const sleep = (ms: number) => new Promise<void>((r) => { const t = setTimeout(() => { wake = null; r(); }, ms); t.unref?.(); wake = () => { clearTimeout(t); wake = null; r(); }; });
async function pollLoop(gen: number) {
  let backoff = 0;
  while (gen === generation) {
    try {
      const updates: any[] = await call('getUpdates', { timeout: 25, allowed_updates: ['message', 'callback_query'], ...(prefs().offset != null ? { offset: prefs().offset } : {}) }, undefined, 40_000);
      if (gen !== generation) return;
      backoff = 0;
      for (const u of updates) { setPrefs({ offset: u.update_id + 1 }); await handleUpdate(u).catch(noteError); }
      await expirePending().catch(noteError);
    } catch (e: any) {
      if (gen !== generation) return;
      noteError(e);
      if (e?.status === 401 || e?.status === 404) { polling = false; generation++; return; } // the token was revoked: stop; the card says why
      backoff = Math.min(backoff ? backoff * 2 : 5_000, 5 * 60_000);
      await sleep(backoff);
    }
  }
}
/** Starts listening for presses and commands. It keeps listening while sending is paused, so /resume works; it never sends by itself. */
export function startPolling() {
  if (polling || !linked()) return;
  polling = true; const gen = ++generation;
  pollLoop(gen).catch(noteError);
}
/** Stops after the request in flight returns (at most about half a minute); a stopped loop handles nothing more. */
export function stopPolling() { generation++; polling = false; wake?.(); }

/** Called once when the server starts. With no linked chat it only arms a local timer and touches no network. */
export function startTelegram(d: TelegramDeps) {
  deps = d;
  startPolling();
  setInterval(() => { digestTick().catch(noteError); expirePending().catch(noteError); }, 30_000).unref?.();
}

export function mountTelegram(app: any, h: (fn: (req: any, res: any) => any) => any) {
  app.get('/api/telegram', h(() => telegramStatus()));
  app.put('/api/telegram/token', h((req: any) => saveToken(req.body?.token)));
  app.post('/api/telegram/link', h(() => linkChat()));
  app.delete('/api/telegram', h(() => unlinkTelegram()));
  app.put('/api/telegram/prefs', h((req: any) => { const s = setTelegramPrefs(req.body ?? {}); if (!s.paused) startPolling(); return s; }));
  app.post('/api/telegram/test', h(() => sendTest()));
}

/** For module tests only: a stubbed fetch, stubbed server functions, and no timers. */
export const _test = { use(o: { http?: Http; deps?: TelegramDeps; timers?: boolean }) { if (o.http) http = o.http; if (o.deps) deps = o.deps; if (o.timers !== undefined) timers = o.timers; }, queued: () => queue.length };
