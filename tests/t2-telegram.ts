// Telegram with a stubbed fetch, a temporary database and a scratch secrets folder. No network.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
const SRV = new URL('../server/', import.meta.url).href;
assert.ok(process.env.AGENCY_DATA_DIR && process.env.AGENCY_SECRETS_DIR, 'scratch dirs must be set');
const db = await import(SRV + 'db.ts');
assert.ok(!db.SECRETS_DIR.toLowerCase().includes('agency-os'), 'must not use the real secrets folder');
assert.ok(!db.DATA_DIR.toLowerCase().includes('agency-os'), 'must not use the real database');
const tg = await import(SRV + 'telegram.ts');
const { decideAction } = await import(SRV + 'decisions.ts');
const { exec, one, all, now, kvGet, kvSet } = db;
let n = 0; const ok = (name: string) => { n++; console.log('ok  ', name); };
const FILE = join(db.SECRETS_DIR, 'telegram.json');
const TOKEN = '123456789:AAHk3n0tARealT0ken_abcdefghijklmnopqrstu';
const OWNER = 5550001, STRANGER = 5559999;

// ── stubbed Telegram
type Call = { method: string; params: any };
let calls: Call[] = []; let updates: any[] = []; let fail: null | { status: number; description: string } = null; let msgId = 100;
const http = async (url: string, opts: any) => {
  const m = url.match(/^https:\/\/api\.telegram\.org\/bot([^/]+)\/(\w+)$/); assert.ok(m, 'only api.telegram.org is called: ' + url);
  const params = JSON.parse(opts.body ?? '{}'); calls.push({ method: m![2], params });
  if (fail) return { status: fail.status, body: JSON.stringify({ ok: false, description: fail.description }) };
  if (m![1] !== TOKEN) return { status: 401, body: JSON.stringify({ ok: false, description: 'Unauthorized' }) };
  const result = m![2] === 'getMe' ? { id: 1, is_bot: true, first_name: 'Acme Panel', username: 'acme_panel_bot' } : m![2] === 'getUpdates' ? updates : m![2] === 'sendMessage' ? { message_id: ++msgId } : true;
  return { status: 200, body: JSON.stringify({ ok: true, result }) };
};
const decided: any[] = [];
const deps = {
  digest: async (wsId: string) => digests[wsId] ?? empty,
  decide: (id: string, decision: any, note: any) => { decideAction(id, { decision, note, via: 'phone' }); decided.push({ id, decision, note }); },
  status: () => 'Working now: Meta Performance Lead (Acme).\nAcme: 2 to decide, 0 approved and waiting to be applied.',
};
const empty = { done: { count: 0, applied: 0, outcomes: [], items: [] }, stuck: [], needs_you: { total: 0, actions: { count: 0, items: [] }, to_apply: { count: 0, items: [] }, concepts: { count: 0, items: [] }, lessons: 0 } };
const digests: Record<string, any> = {};
tg._test.use({ http, deps, timers: false });
const sent = () => calls.filter((c) => c.method === 'sendMessage');
const reset = () => { calls = []; };

// ── a few waiting actions in the fixture workspace
const ws = one('SELECT id, name FROM workspaces ORDER BY created_at LIMIT 1');
const mk = (id: string, risk: string, title: string, extra: any = {}) => exec('INSERT INTO actions (id, workspace_id, agent_id, department, platform, type, title, why, outcome, rationale, risk, payload, hash, status, created_at, expectation) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
  id, ws.id, 'meta-optimiser', 'meta', 'meta', 'update_budget', title, 'why', extra.outcome ?? 'Frees about $27 a week; visible within 7 days.', 'r', risk, JSON.stringify({ secret_payload: 'DO-NOT-SEND', account: 'act_1000000000000001' }), 'h', 'proposed', extra.created_at ?? now(), extra.expectation ?? null);
mk('act_aaaaaaaaaaa1', 'low', 'Raise Spring offer budget from $40 to $48 a day');
mk('act_aaaaaaaaaaa2', 'high', 'Pause ad set 120212345678901 in account act_1000000000000001 (see F:\\Acme\\outputs\\ads\\plan.md)', { expectation: JSON.stringify({ expect: 'Cost per lead falls; details at https://business.facebook.com/adsmanager/manage?act=1000000000000001&token=abc and outputs/ads/2026-11-11-plan.md' }) });
mk('act_aaaaaaaaaaa3', 'low', 'Add 3 negative keywords to the Hybrid ad group');
mk('act_aaaaaaaaaaa4', 'medium', 'Rewrite the title of the hybrid flooring page');
mk('act_aaaaaaaaaaa5', 'low', 'Old proposal from last week', { created_at: new Date(Date.now() - 7 * 86_400_000).toISOString() });
const status = (id: string) => ({ ...one('SELECT status, decision_note, decided_via FROM actions WHERE id = ?', id) });

// ───────── nothing leaves the computer before linking
assert.equal(tg.telegramStatus().state, 'not_set_up');
tg.telegramEvent({ type: 'action', id: 'act_aaaaaaaaaaa1' }); assert.equal(tg._test.queued(), 0);
assert.equal(await tg.flushAlerts(), false); assert.equal(await tg.digestTick(new Date(2026, 10, 17, 9, 0)), false); assert.equal(await tg.sendDigest(new Date(), true), false);
await tg.handleUpdate({ update_id: 1, message: { message_id: 1, chat: { id: OWNER, type: 'private' }, from: { id: OWNER }, text: '/status' } });
tg.startPolling();
await assert.rejects(() => tg.sendTest(), /Link your phone first/);
assert.equal(calls.length, 0); assert.equal(existsSync(FILE), false);
ok('not set up: no call is made by alerts, digest, updates, polling or the test button');

// ───────── step 2: the token
await assert.rejects(() => tg.saveToken('hello'), /does not look like a bot token/); assert.equal(calls.length, 0);
await assert.rejects(() => tg.saveToken('999999999:AAHk3n0tARealT0ken_abcdefghijklmnopqrstu'), /does not accept this token/);
assert.equal(existsSync(FILE), false);
let st = await tg.saveToken(`  ${TOKEN} `);
assert.equal(st.state, 'token_saved'); assert.equal(st.bot_username, 'acme_panel_bot');
assert.ok(!JSON.stringify(st).includes(TOKEN) && !JSON.stringify(st).includes('AAHk'), 'the token is never returned');
assert.equal(JSON.parse(readFileSync(FILE, 'utf8')).token, TOKEN);
assert.ok(!JSON.stringify(all('SELECT value FROM kv')).includes('AAHk'), 'the token is not in the database');
reset(); tg.telegramEvent({ type: 'action', id: 'act_aaaaaaaaaaa1' }); assert.equal(await tg.flushAlerts(), false); assert.equal(await tg.sendDigest(new Date(), true), false); assert.equal(calls.length, 0);
ok('token: bad shape refused without a call, wrong token refused, good token kept in secrets only; still nothing is sent');

// ───────── step 3: linking picks the right chat
updates = [];
await assert.rejects(() => tg.linkChat(), /No \/start message was found.*@acme_panel_bot/);
updates = [
  { update_id: 10, message: { message_id: 1, date: 1, chat: { id: OWNER, type: 'private', first_name: 'Old' }, from: { id: OWNER }, text: 'hello' } },
  { update_id: 11, message: { message_id: 2, date: 2, chat: { id: -100777, type: 'group', title: 'Some group' }, from: { id: STRANGER }, text: '/start' } },
  { update_id: 12, message: { message_id: 3, date: 3, chat: { id: STRANGER, type: 'private', first_name: 'Earlier' }, from: { id: STRANGER }, text: '/start' } },
  { update_id: 13, message: { message_id: 4, date: 4, chat: { id: OWNER, type: 'private', first_name: 'Reza' }, from: { id: OWNER }, text: '/start' } },
  { update_id: 14, message: { message_id: 5, date: 5, chat: { id: -100778, type: 'supergroup', title: 'Later group' }, from: { id: STRANGER }, text: '/start@acme_panel_bot' } },
  { update_id: 15, message: { message_id: 6, date: 6, chat: { id: STRANGER, type: 'private', first_name: 'Later' }, from: { id: STRANGER }, text: '/startle me' } },
];
reset(); st = await tg.linkChat(new Date(2026, 10, 17, 15, 0)); tg.stopPolling();
assert.equal(st.state, 'linked'); assert.equal(st.chat_name, 'Reza'); assert.equal(st.test_delivered, true);
assert.equal(JSON.parse(readFileSync(FILE, 'utf8')).chat.id, OWNER);
assert.ok(!JSON.stringify(st).includes(String(OWNER)), 'the chat id is never returned'); assert.ok(!JSON.stringify(all('SELECT value FROM kv')).includes(String(OWNER)), 'the chat id is not in the database');
assert.equal(sent().length, 1); assert.equal(sent()[0].params.chat_id, OWNER); assert.match(sent()[0].params.text, /linked to this chat/);
assert.equal(kvGet('telegram', {} as any).offset, 16);
ok('linking: newest /start in a private chat wins (groups, other text and older chats ignored); test message goes there; ids stay out of the browser and the database');
updates = [];

// ───────── redaction
const r = tg.redact;
assert.equal(r('Pause ad set 120212345678901 in account act_1000000000000001'), 'Pause ad set [id] in account [id]');
assert.equal(r('See F:\\Acme\\outputs\\ads\\plan.md and outputs/ads/2026-11-11-plan.md and /home/me/.ssh/id_rsa'), 'See [file] and [file] and [file]');
assert.equal(r(`token ${TOKEN} and sk-ant-oat01-abcdefghijklmnopqrstuvwxyz0123456789ABCD`), 'token [hidden] and [hidden]');
assert.equal(r('Open https://business.facebook.com/adsmanager/manage?act=1000000000000001&token=abc now'), 'Open business.facebook.com now');
assert.equal(r('Customer 123-456-7890, run run_0123456789ab, action act_0123456789ab'), 'Customer [id], run, action');
assert.equal(r('Raise budget from $40 to $48 a day; most hybrid jobs land at $50–70/m², 4.9/5 from 120 reviews, call 02 5550 1234'), 'Raise budget from $40 to $48 a day; most hybrid jobs land at $50–70/m², 4.9/5 from 120 reviews, call 02 5550 1234');
assert.ok(r('x'.repeat(500)).length <= 160);
ok('redact: account ids, file paths, tokens, links and internal ids removed; ordinary prices and phone numbers kept');

// ───────── alerts: batching, redaction, buttons
const T0 = Date.now();
reset();
for (const id of ['act_aaaaaaaaaaa1', 'act_aaaaaaaaaaa2', 'act_aaaaaaaaaaa3', 'act_aaaaaaaaaaa4', 'act_aaaaaaaaaaa5', 'act_aaaaaaaaaaa1']) tg.telegramEvent({ type: 'action', id }, T0);
assert.equal(tg._test.queued(), 4, 'the old proposal and the duplicate are not queued');
assert.equal(await tg.flushAlerts(T0), true); assert.equal(sent().length, 1);
const alert = sent()[0].params; console.log('\n--- alert as sent ---\n' + alert.text + '\n--- buttons: ' + JSON.stringify(alert.reply_markup.inline_keyboard.map((row: any) => row.map((b: any) => b.text))) + '\n');
assert.equal(alert.chat_id, OWNER);
for (const bad of ['act_1000000000000001', '1000000000000001', '120212345678901', 'F:\\', 'outputs/ads', 'plan.md', 'DO-NOT-SEND', 'secret_payload', 'token=abc', 'act_aaaaaaaaaaa', TOKEN, 'adsmanager'])
  assert.ok(!alert.text.includes(bad), `alert must not contain ${bad}`);
assert.match(alert.text, /4 changes wait for your decision/); assert.match(alert.text, /Meta Ads team, low risk/); assert.match(alert.text, /Should do: Frees about \$27 a week/);
assert.match(alert.text, /Approving does not apply a change/);
assert.equal((alert.text.match(/Open the panel to decide\./g) ?? []).length, 2, 'the medium and the high risk action get the line, not buttons');
const kb = alert.reply_markup.inline_keyboard;
assert.deepEqual(kb.map((row: any) => row.map((b: any) => b.callback_data)), [['a:act_aaaaaaaaaaa1', 'r:act_aaaaaaaaaaa1'], ['a:act_aaaaaaaaaaa3', 'r:act_aaaaaaaaaaa3']], 'buttons for low-risk actions only');
ok('alert: one message, redacted, low-risk actions get Approve / Not this one, others "Open the panel to decide"');
// a second wave inside 10 minutes waits; after 10 minutes it goes out as one message
mk('act_bbbbbbbbbbb1', 'low', 'Second wave A'); mk('act_bbbbbbbbbbb2', 'low', 'Second wave B');
const pr = 'pr_cccccccccc01'; exec('INSERT INTO pipeline_runs (id, workspace_id, pipeline_id, trigger, status, started_at, note) VALUES (?,?,?,?,?,?,?)', pr, ws.id, 'meta-pulse', 'catch-up', 'failed', now(), 'No specialist completed, so there was nothing to review.');
reset(); tg.telegramEvent({ type: 'action', id: 'act_bbbbbbbbbbb1' }, T0 + 60_000); tg.telegramEvent({ type: 'pipeline', id: pr, status: 'failed' }, T0 + 120_000);
tg.telegramEvent({ type: 'pipeline', id: 'pr_other', status: 'succeeded' }, T0 + 120_000); tg.telegramEvent({ type: 'action', id: 'act_aaaaaaaaaaa1' }, T0 + 130_000); // already alerted
assert.equal(await tg.flushAlerts(T0 + 3 * 60_000), false); tg.telegramEvent({ type: 'action', id: 'act_bbbbbbbbbbb2' }, T0 + 5 * 60_000);
assert.equal(await tg.flushAlerts(T0 + 9 * 60_000 + 59_000), false); assert.equal(sent().length, 0, 'nothing inside the 10 minutes');
exec("UPDATE actions SET status = 'superseded' WHERE id = 'act_bbbbbbbbbbb2'"); // withdrawn while it waited: no longer news
assert.equal(await tg.flushAlerts(T0 + 10 * 60_000), true); assert.equal(sent().length, 1);
assert.match(sent()[0].params.text, /1 change waits for your decision/); assert.match(sent()[0].params.text, /Second wave A/); assert.ok(!sent()[0].params.text.includes('Second wave B'));
assert.match(sent()[0].params.text, /A cycle failed: Daily ads check \(Meta Ads\).*ran late, after the computer was off/); assert.deepEqual(sent()[0].params.reply_markup.inline_keyboard[0].map((b: any) => b.text), ['Approve', 'Not this one']);
assert.equal(await tg.flushAlerts(T0 + 30 * 60_000), false);
ok('batching: at most one alert message per 10 minutes; the queue goes out together; decided or withdrawn items are dropped');

// ───────── presses
const press = (from: number, data: string, id = 'cq1') => ({ update_id: 50, callback_query: { id, from: { id: from }, message: { message_id: 101, chat: { id: from, type: 'private' } }, data } });
reset(); await tg.handleUpdate(press(STRANGER, 'a:act_aaaaaaaaaaa1'));
await tg.handleUpdate({ update_id: 51, callback_query: { id: 'x', from: { id: STRANGER }, message: { message_id: 1, chat: { id: OWNER, type: 'private' } }, data: 'a:act_aaaaaaaaaaa1' } }); // forged chat, wrong sender
await tg.handleUpdate({ update_id: 52, message: { message_id: 9, chat: { id: STRANGER, type: 'private' }, from: { id: STRANGER }, text: '/status' } });
await tg.handleUpdate({ update_id: 53, message: { message_id: 9, chat: { id: -100777, type: 'group' }, from: { id: OWNER }, text: '/digest' } });
assert.equal(calls.length, 0); assert.equal(status('act_aaaaaaaaaaa1').status, 'proposed');
ok('a press or a command from another chat is ignored: no decision, no answer');
reset(); await tg.handleUpdate(press(OWNER, 'a:act_aaaaaaaaaaa2')); // high risk: no decision from the phone, even with a forged button
assert.equal(status('act_aaaaaaaaaaa2').status, 'proposed'); assert.match(calls[0].params.text, /Open the panel to decide/); assert.equal(sent().length, 0);
ok('a medium or high risk action cannot be decided from the phone');
reset(); await tg.handleUpdate(press(OWNER, 'a:act_aaaaaaaaaaa1'));
assert.deepEqual(status('act_aaaaaaaaaaa1'), { status: 'approved', decision_note: null, decided_via: 'phone' });
assert.equal(calls[0].method, 'answerCallbackQuery'); assert.match(sent()[0].params.text, /^Approved: Raise Spring offer budget/); assert.match(sent()[0].params.text, /It is not applied yet/);
assert.equal(one("SELECT exec_run_id, applied_at FROM actions WHERE id = 'act_aaaaaaaaaaa1'").applied_at, null, 'approving applies nothing');
ok('Approve from the linked chat: same decide function, recorded as decided from the phone, nothing applied');
reset(); await tg.handleUpdate(press(OWNER, 'a:act_aaaaaaaaaaa1')); await tg.handleUpdate(press(OWNER, 'r:act_aaaaaaaaaaa1'));
assert.deepEqual(calls.map((c) => [c.method, c.params.text]), [['answerCallbackQuery', 'This one was already decided.'], ['answerCallbackQuery', 'This one was already decided.']]);
assert.equal(status('act_aaaaaaaaaaa1').status, 'approved');
ok('a press on an already-decided action answers "already decided" and changes nothing');
// An old low-risk button cannot approve an edit that the recipient never saw.
exec("UPDATE actions SET edited_at = ? WHERE id = 'act_bbbbbbbbbbb1'",now());
reset(); await tg.handleUpdate(press(OWNER, 'a:act_bbbbbbbbbbb1'));
assert.match(calls[0].params.text,/proposal changed/);
assert.equal(status('act_bbbbbbbbbbb1').status,'proposed');
assert.equal(sent().length,0);
// decided in the panel between the alert and the press
decideAction('act_bbbbbbbbbbb1', { decision: 'reject', note: 'not now', via: 'panel' });
reset(); await tg.handleUpdate(press(OWNER, 'a:act_bbbbbbbbbbb1')); assert.match(calls[0].params.text, /already decided/); assert.deepEqual(status('act_bbbbbbbbbbb1'), { status: 'rejected', decision_note: 'not now', decided_via: null });
ok('decided in the panel first: the phone press does not override it');
// Not this one → asks for a reason → the reply is stored as the note
reset(); await tg.handleUpdate(press(OWNER, 'r:act_aaaaaaaaaaa3'), T0);
assert.equal(status('act_aaaaaaaaaaa3').status, 'proposed'); assert.match(sent()[0].params.text, /Why not\? Reply with one line/); assert.deepEqual(sent()[0].params.reply_markup, { force_reply: true });
const promptId = msgId;
await tg.handleUpdate({ update_id: 60, message: { message_id: 200, chat: { id: STRANGER, type: 'private' }, from: { id: STRANGER }, text: 'a stranger reason' } }, T0 + 1000);
assert.equal(status('act_aaaaaaaaaaa3').status, 'proposed');
await tg.handleUpdate({ update_id: 61, message: { message_id: 201, chat: { id: OWNER, type: 'private' }, from: { id: OWNER }, text: 'We already block\nthose words at campaign level', reply_to_message: { message_id: promptId } } }, T0 + 60_000);
assert.deepEqual(status('act_aaaaaaaaaaa3'), { status: 'rejected', decision_note: 'We already block those words at campaign level', decided_via: 'phone' });
assert.match(sent().at(-1)!.params.text, /Recorded: not this one/);
const lessons = kvGet<any[]>(`lessons_${ws.id}_meta`, []); assert.ok(lessons.some((l) => /rejected "Add 3 negative keywords.*saying: We already block those words/.test(l.text)), 'the reason becomes a lesson, as in the panel');
ok('Not this one: asks for a one-line reason; the reply from the linked chat is stored as the note and kept as a lesson');
mk('act_ddddddddddd1', 'low', 'Lower the Belrose radius to 12 km');
reset(); await tg.handleUpdate(press(OWNER, 'r:act_ddddddddddd1'), T0);
await tg.expirePending(T0 + 9 * 60_000); assert.equal(status('act_ddddddddddd1').status, 'proposed');
await tg.expirePending(T0 + 10 * 60_000); assert.deepEqual(status('act_ddddddddddd1'), { status: 'rejected', decision_note: null, decided_via: 'phone' });
assert.match(sent().at(-1)!.params.text, /Recorded without a reason/);
ok('no reply in 10 minutes: recorded without a reason');

// ───────── digest
digests[ws.id] = { done: { count: 7, applied: 2, outcomes: [{ title: 'Paused the weak ad', line: 'Kept: cost per lead $31.20 → $24.80 over 3–16 Nov' }],
    items: Array.from({ length: 7 }, (_, i) => ({ title: `Report ${i + 1} about act_1000000000000001 in F:\\Acme\\outputs\\x.md`, agent: 'Meta Performance Lead', late: i === 0 })) },
  stuck: [{ kind: 'cycle', name: 'Daily ads check', reason: 'Stopped: the Claude account is out of usage.', late: true }, { kind: 'schedules', name: 'Schedules', reason: '11 cycles are scheduled and all 11 are switched off, so nothing runs by itself.' }],
  needs_you: { total: 9, actions: { count: 6, items: Array.from({ length: 5 }, (_, i) => ({ title: `Decision ${i + 1}`, risk: i ? 'low' : 'high' })) }, to_apply: { count: 1, items: [] }, concepts: { count: 1, items: [] }, lessons: 1 } };
const other = all('SELECT id FROM workspaces ORDER BY created_at')[1]; if (other) digests[other.id] = { ...empty, stuck: [{ kind: 'schedules', name: 'Schedules', reason: 'all off' }] };
const text = (await tg.buildDigest(new Date(2026, 10, 17, 8, 0)))!; console.log('--- digest as sent ---\n' + text + '\n');
assert.match(text, /^Morning digest, Tue,? 17 Nov/); assert.ok(text.includes(ws.name));
for (const sec of ['Done (10)', 'Stuck (2)', 'Needs you (9)']) assert.ok(text.includes(sec), sec);
const lines = (title: string) => { const ls = text.split('\n'); const i = ls.findIndex((l) => l.startsWith(title)); const out = []; for (let j = i + 1; j < ls.length && ls[j].startsWith('- '); j++) out.push(ls[j]); return out; };
assert.equal(lines('Done').length, 5); assert.equal(lines('Needs you').length, 5); assert.ok(text.includes('+ 5 more in the panel')); assert.ok(text.includes('+ 4 more in the panel'));
assert.ok(text.includes('(ran late, after the computer was off)')); assert.ok(!text.includes('act_1000000000000001') && !text.includes('F:\\'));
if (other) assert.ok(!text.includes(one('SELECT name FROM workspaces WHERE id = ?', other.id).name), 'a workspace with nothing but the standing schedules notice is left out');
ok('digest: three sections, at most 5 lines each with the count of the rest, late runs marked, redacted, quiet workspaces left out');
kvSet('telegram', { ...kvGet('telegram', {}), last_digest_day: null });
reset(); assert.equal(await tg.digestTick(new Date(2026, 10, 18, 7, 59)), false); assert.equal(await tg.digestTick(new Date(2026, 10, 18, 8, 0)), true);
assert.equal(await tg.digestTick(new Date(2026, 10, 18, 8, 1)), false); assert.equal(await tg.digestTick(new Date(2026, 10, 18, 23, 0)), false); assert.equal(sent().length, 1);
assert.equal(await tg.digestTick(new Date(2026, 10, 19, 11, 30)), true); // the computer was off at 08:00: it goes out when it is next on
tg.setTelegramPrefs({ digest_time: '09:30' }); assert.equal(await tg.digestTick(new Date(2026, 10, 20, 9, 0)), false); assert.equal(await tg.digestTick(new Date(2026, 10, 20, 9, 30)), true);
assert.throws(() => tg.setTelegramPrefs({ digest_time: '25:00' }), /hours and minutes/);
tg.setTelegramPrefs({ digest_on: false }); assert.equal(await tg.digestTick(new Date(2026, 10, 21, 10, 0)), false); tg.setTelegramPrefs({ digest_on: true });
const saved = { ...digests }; for (const k of Object.keys(digests)) delete digests[k];
assert.match((await tg.buildDigest(new Date(2026, 10, 17, 8, 0)))!, /nothing new/); tg.setTelegramPrefs({ quiet_line: false }); assert.equal(await tg.buildDigest(), null);
reset(); assert.equal(await tg.digestTick(new Date(2026, 10, 22, 10, 0)), false); assert.equal(calls.length, 0); tg.setTelegramPrefs({ quiet_line: true }); Object.assign(digests, saved);
ok('digest timing: once a day at or after the set time, later if the computer was off; a quiet day sends one line, or nothing if the owner chose so');

// ───────── commands
const say = (t: string, id = 300) => tg.handleUpdate({ update_id: id, message: { message_id: id, chat: { id: OWNER, type: 'private' }, from: { id: OWNER }, text: t } });
reset(); await say('/status'); assert.match(sent()[0].params.text, /Working now: Meta Performance Lead/);
reset(); await say('/digest'); assert.match(sent()[0].params.text, /^Morning digest/);
reset(); await say('/run meta-review'); await say('hello there'); await say('/settings proxy http://x'); assert.equal(sent().length, 3); for (const m of sent()) assert.match(m.params.text, /^Commands: \/digest/);
assert.equal(one("SELECT COUNT(*) AS n FROM pipeline_runs WHERE started_at > ?", new Date(Date.now() - 5000).toISOString()).n, 1, 'no command starts a cycle (the one row is the test fixture)');
ok('commands: /status and /digest answer; anything else gets one line of help; nothing starts a cycle or changes a setting');

// ───────── paused: nothing is sent
reset(); await say('/pause'); assert.match(sent()[0].params.text, /^Paused/); assert.equal(tg.telegramStatus().paused, true);
reset(); mk('act_eeeeeeeeeee1', 'low', 'While paused');
tg.telegramEvent({ type: 'action', id: 'act_eeeeeeeeeee1' }); assert.equal(tg._test.queued(), 0); assert.equal(await tg.flushAlerts(Date.now() + 3600_000), false);
kvSet('telegram', { ...kvGet('telegram', {}), last_digest_day: null }); assert.equal(await tg.digestTick(new Date(2026, 10, 23, 10, 0)), false); assert.equal(await tg.sendDigest(new Date(), true), false);
await say('/status'); await say('/digest'); await say('why is it quiet'); await assert.rejects(() => tg.sendTest(), /paused/);
await tg.handleUpdate(press(OWNER, 'a:act_eeeeeeeeeee1')); assert.equal(status('act_eeeeeeeeeee1').status, 'proposed');
assert.equal(sent().length, 0, 'no message while paused'); assert.deepEqual(calls.map((c) => c.method), ['answerCallbackQuery']);
reset(); await say('/resume'); assert.equal(tg.telegramStatus().paused, false); assert.match(sent()[0].params.text, /Sending is on again/);
ok('paused: no alert, no digest, no test, no command answers, no decision; /resume switches it back on');

// ───────── errors are plain and never show the token
reset(); fail = { status: 403, description: `Forbidden: bot was blocked by the user (bot${TOKEN})` };
await assert.rejects(() => tg.sendTest(), /not allowed to message you/);
st = tg.telegramStatus(); assert.equal(st.last_sent.ok, false); assert.match(st.last_error.text, /Open the bot in Telegram and press Start/); assert.ok(!JSON.stringify(st).includes('AAHk'));
fail = null; tg._test.use({ http: async () => { throw new Error(`connect ECONNREFUSED https://api.telegram.org/bot${TOKEN}/sendMessage`); } });
await assert.rejects(() => tg.sendTest(), /could not be reached/); assert.ok(!tg.telegramStatus().last_error.text.includes('AAHk'));
tg._test.use({ http }); await tg.sendTest(); assert.equal(tg.telegramStatus().last_error, null); assert.equal(tg.telegramStatus().last_sent.ok, true);
ok('errors: plain words, delivery marked failed, the token never appears; cleared by the next delivery');

// ───────── unlink
tg.unlinkTelegram(); assert.equal(existsSync(FILE), false); assert.equal(tg.telegramStatus().state, 'not_set_up');
reset(); mk('act_fffffffffff1', 'low', 'After unlink'); tg.telegramEvent({ type: 'action', id: 'act_fffffffffff1' }); assert.equal(await tg.flushAlerts(Date.now() + 3600_000), false);
assert.equal(await tg.sendDigest(new Date(), true), false); await say('/status'); await tg.handleUpdate(press(OWNER, 'a:act_fffffffffff1')); tg.startPolling();
assert.equal(calls.length, 0); assert.equal(status('act_fffffffffff1').status, 'proposed');
ok('unlink deletes the file; after it nothing is sent and nothing is accepted');

console.log(`\n${n} groups passed`);
process.exit(0);
