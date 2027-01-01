// Speed of the panel's own reading, a question that gets only an answer, and the explanation when the owner finds it slow.
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { all, DATA_DIR, exec, J, kvSet, now, one, SECRETS_DIR, workspace } from '../server/db.ts';
import { connectAuthorization, runComposioReads, runComposioTool } from '../server/composio-connect.ts';
import { changeOrder, chatGoogleRead, deniesChange, liveAdsEvidence, periodSpans, quickQuestion, switchOrder } from '../server/business-intake.ts';
import { reviewPack } from '../server/review-pack.ts';
import { causeOf, cycleTimes, duration, speedComplaint, speedFacts, speedReply, usualMs } from '../server/run-speed.ts';
import { storeModelKey } from '../server/model-credentials.ts';
import { chatWorkload, createThread, sendDesk, stagePanelChange } from '../server/desk.ts';
import { bus } from '../server/engine.ts';

const ok = (text: string) => console.log('ok - ' + text);
const realFetch = globalThis.fetch, id = 'ws_speed', account = '1234567890';
const business = (ws: string, settings: object) => exec('INSERT INTO workspaces(id,name,cwd,settings,created_at) VALUES(?,?,?,?,?)', ws, 'Example ' + ws, mkdtempSync(join(DATA_DIR, 'client-')), JSON.stringify(settings), now());
business(id, { google_ads_customer_id: account, currency: 'EUR', agency_model: { provider: 'openai', auth: 'api', model: 'fixture-model' } });
kvSet('app_settings', { max_concurrent: 0 }); // work is queued and never reaches a model here

// ── a small Composio
const signIn = () => writeFileSync(join(SECRETS_DIR, `composio-connect-${id}.json`), JSON.stringify({ id: 'grant', redirectUri: 'http://127.0.0.1/cb', client: { client_id: 'c' },
  tokens: { access_token: 'access-1', refresh_token: 'refresh-1', token_type: 'Bearer' }, accounts: { googleads: 'ads_one' } }));
signIn();
const net = { opened: 0, calls: [] as string[], refreshed: 0, valid: 'access-1', atOnce: 0, most: 0, dropNext: 0, refuse: '', packed: '', offsets: [] as number[] };
let ads: (query: string) => any[] = () => [];
let model: (body: string) => object = () => ({});
let asked: string[] = [];
globalThis.fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : String(input)), origin = 'https://connect.composio.dev', login = 'https://login.composio.dev';
  if (url.host === 'api.openai.com') {
    asked.push(String(init?.body));
    const reply = { message: 'Fixture answer.', choices: [], setup: null, campaign_id: null, pipeline_id: null, brief_json: null, params_json: null, instruction: null, jobs: null, ...model(String(init?.body)) };
    return Response.json({ output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify(reply) }] }] });
  }
  if (url.pathname === '/.well-known/oauth-protected-resource' || url.pathname === '/.well-known/oauth-protected-resource/mcp') return Response.json({ resource: origin + '/mcp', authorization_servers: [origin] });
  if (url.pathname.startsWith('/.well-known/')) return Response.json({ issuer: origin, authorization_endpoint: origin + '/oauth/authorize', token_endpoint: login + '/oauth2/token', registration_endpoint: login + '/oauth2/register',
    response_types_supported: ['code'], code_challenge_methods_supported: ['S256'], token_endpoint_auth_methods_supported: ['none'] });
  if (url.pathname === '/oauth2/token') {
    const token = new URLSearchParams(String(init?.body)).get('refresh_token');
    if (token !== 'refresh-' + (net.refreshed + 1)) return Response.json({ error: 'invalid_grant' }, { status: 400 }); // a refresh token works once
    net.refreshed++; net.valid = 'access-' + (net.refreshed + 1);
    await new Promise(r => setTimeout(r, 15));
    return Response.json({ token_type: 'Bearer', access_token: net.valid, refresh_token: 'refresh-' + (net.refreshed + 1) });
  }
  assert.equal(url.href, origin + '/mcp');
  if ((init?.method ?? 'GET') !== 'POST') return new Response(null, { status: 405 });
  if (new Headers(init?.headers).get('authorization') !== 'Bearer ' + net.valid) return new Response(null, { status: 401, headers: { 'WWW-Authenticate': 'Bearer' } });
  const { method, id: call, params } = JSON.parse(String(init?.body));
  if (method === 'initialize') { net.opened++; return Response.json({ jsonrpc: '2.0', id: call, result: { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'fixture', version: '1' } } }); }
  if (method !== 'tools/call') return new Response(null, { status: 202 });
  net.calls.push(params.name);
  if (net.dropNext) { net.dropNext--; throw new TypeError('fetch failed'); }
  net.most = Math.max(net.most, ++net.atOnce);
  await new Promise(r => setTimeout(r, 5));
  net.atOnce--;
  const answer = (data: unknown) => Response.json({ jsonrpc: '2.0', id: call, result: { content: [{ type: 'text', text: JSON.stringify({ successful: true, data }) }] } });
  if (net.refuse) return Response.json({ jsonrpc: '2.0', id: call, result: { isError: true, content: [{ type: 'text', text: net.refuse }] } });
  if (params.name === 'COMPOSIO_REMOTE_BASH_TOOL') {
    const offset = Number(/ (\d+)$/.exec(params.arguments.command)![1]); net.offsets.push(offset);
    return answer({ stdout: net.packed.length + ':' + net.packed.slice(offset, offset + 16_000) + '\n' });
  }
  const data = params.arguments.tools.map((t: any) => ({ results: ads(String(t.arguments.query ?? '')) }));
  if (net.packed) return answer({ results: data.map(() => ({ response: { successful: true, data_preview: {} } })), session: { id: 'sess' }, remote_file_info: { file_path: '/mnt/files/a/reply.json' } });
  return answer({ results: data.map((d: any) => ({ response: { successful: true, data: d } })) });
};
const reset = () => { Object.assign(net, { opened: 0, calls: [], atOnce: 0, most: 0, dropNext: 0, refuse: '', packed: '', offsets: [] }); };
const ask = { tool_slug: 'GOOGLEADS_SEARCH_GAQL', account: 'ads_one', arguments: { query: 'SELECT campaign.id FROM campaign' } };

// ── one connection for many reads, and none shared by a change
await Promise.all(Array.from({ length: 12 }, () => runComposioTool(id, ask, undefined, true)));
assert.equal(net.opened, 1); assert.equal(net.calls.length, 12); assert.ok(net.most > 1 && net.most <= 6, 'reads run together, a few at a time');
reset();
await runComposioTool(id, ask, () => {}); await runComposioTool(id, ask, () => {});
assert.equal(net.opened, 2, 'a change always gets its own connection');
reset(); net.dropNext = 1;
await assert.rejects(runComposioTool(id, ask, () => {}));
assert.equal(net.calls.length, 1, 'a change is never sent twice');
reset(); net.dropNext = 1;
await runComposioTool(id, ask, undefined, true);
assert.deepEqual([net.opened, net.calls.length], [1, 2], 'a read on a dead connection is asked once more on a new one');
reset(); net.dropNext = 9;
await assert.rejects(runComposioTool(id, ask, undefined, true));
assert.ok(net.calls.length <= 3);
reset(); net.refuse = 'Unknown field';
await assert.rejects(runComposioTool(id, ask, undefined, true), /Unknown field/);
assert.equal(net.calls.length, 1, 'a refusal is an answer');
reset();
// The access token runs out while several reads are on their way.
await runComposioTool(id, ask, undefined, true);
net.valid = 'expired-for-everyone';
await Promise.all(Array.from({ length: 5 }, () => runComposioTool(id, ask, undefined, true)));
assert.equal(net.refreshed, 1); assert.equal(connectAuthorization(id)!.tokens.refresh_token, 'refresh-2');
// A long reply arrives in pieces fetched together and is put back in order.
reset();
const rows = Array.from({ length: 6000 }, (_, i) => ({ n: i, x: Math.random() }));
net.packed = gzipSync(JSON.stringify([rows, 'second'])).toString('base64');
const [first, second] = await runComposioReads(id, [ask, ask]);
assert.deepEqual(first, rows); assert.equal(second, 'second');
assert.ok(net.offsets.length > 3 && net.most > 1 && new Set(net.offsets).size === net.offsets.length);
ok('Reads share one connection and one token renewal; a change has its own connection and is never repeated');

// ── the figures of a question are calculated by the panel
assert.deepEqual(periodSpans('last_7d', '2026-03-31'), { now: ['2026-03-24', '2026-03-30'], before: ['2026-03-17', '2026-03-23'] });
assert.deepEqual(periodSpans('this_month', '2026-03-31'), { now: ['2026-03-01', '2026-03-31'], before: ['2026-02-01', '2026-02-28'] });
assert.deepEqual(periodSpans('last_month', '2026-01-10'), { now: ['2025-12-01', '2025-12-31'], before: ['2025-11-01', '2025-11-30'] });
assert.deepEqual(periodSpans('this_month', '2026-05-01'), { now: ['2026-05-01', '2026-05-01'], before: ['2026-04-01', '2026-04-01'] });
assert.equal(periodSpans('today', '2026-03-31').before, null);
reset();
const zone = 'Pacific/Kiritimati', today = new Intl.DateTimeFormat('en-CA', { timeZone: zone }).format(new Date()), week = periodSpans('last_7d', today);
const campaign = (n: string, name: string, cost: number, conversions: number, status = 'ENABLED') => ({ customer: { id: account, currencyCode: 'EUR', timeZone: zone }, campaign: { id: n, name, status }, campaignBudget: { amountMicros: '50000000' },
  metrics: { costMicros: String(cost * 1e6), clicks: '10', impressions: '100', conversions } });
ads = query => query.includes(`BETWEEN '${week.now[0]}' AND '${week.now[1]}'`) ? [campaign('11', 'North', 600, 3), campaign('12', 'South', 200, 0), campaign('13', 'Old', 0, 0, 'PAUSED')]
  : query.includes(`BETWEEN '${week.before![0]}' AND '${week.before![1]}'`) ? [campaign('11', 'North', 400, 4), campaign('12', 'South', 100, 1)] : [campaign('11', 'Wrong days', 1, 1)];
const read = await chatGoogleRead(id, 'last_7d');
assert.deepEqual([read.period.from, read.period.to], week.now, 'days are counted in the time zone of the account');
assert.equal(read.account.now.cost_per_result, 266.67); assert.equal(read.account.before!.cost_per_result, 100); assert.equal(read.account.cost_per_result_change_pct, 167);
assert.deepEqual(read.campaigns.map(c => [c.name, c.cost_per_result, c.cost_per_result_change_pct]), [['North', 200, 100], ['South', null, null]]);
assert.ok(read.still_filling_from);
ok('Cost per result and the change against the period before are calculated before a model answers');

// ── the second step of a review uses the reading of the first
reset(); ads = query => /FROM campaign WHERE campaign\.status = 'ENABLED'|FROM campaign /.test(query) ? [campaign('11', 'North', 600, 3)] : [];
const specialist = (await reviewPack(workspace(id)!, 'gads-review'))!, used = net.calls.length;
assert.ok(used > 0 && specialist.sections > 1);
const manager = (await reviewPack(workspace(id)!, 'gads-review', null, true))!;
assert.equal(net.calls.length, used, 'nothing is read twice within ten minutes');
const stamp = (text: string) => /at (\S+Z)/.exec(text)![1];
assert.equal(stamp(manager.text), stamp(specialist.text), 'the text states when the account was really read');
ok('The manager checks the same account reading without fetching it again');

// ── a question is answered and nothing starts behind it
for (const text of ['این چند روز cpl گوگل ادز خیلی بد شده درسته؟\nیه بررسی کن و بهم بگو', 'چرا هزینه لید گوگل بالا رفته؟', 'How are my Google ads doing?', 'Is the Meta CPL worse this week?']) assert.ok(quickQuestion(text), text);
for (const text of ['کمپین‌های گوگل را بهینه کن', 'گوگل ادز رو کامل بررسی کن و بگو چی رو عوض کنم؟', 'Audit my Google Ads', 'review Google Ads and propose changes?', 'یه کمپین گوگل بساز', 'سلام', 'بررسی کن']) assert.ok(!quickQuestion(text), text);
storeModelKey(id, 'openai', 'fake-api-key-for-tests-only');
const chat = createThread(id);
const feed = (t = chat) => all('SELECT role,text,meta FROM desk_messages WHERE thread_id=? ORDER BY id', t).map(m => ({ role: m.role as string, text: m.text as string, meta: J<any>(m.meta, {}) }));
const say = async (text: string, t = chat) => { const before = feed(t).length; await sendDesk(t, text); for (let i = 0; i < 400 && feed(t).length < before + 2; i++) await new Promise(r => setTimeout(r, 10)); return feed(t).at(-1)!; };
const cycles = () => all('SELECT id,pipeline_id,params FROM pipeline_runs WHERE workspace_id=? ORDER BY rowid', id);
model = () => ({ pipeline_id: 'gads-review', message: 'Yes, it rose from 100 to 266.67 EUR.' });
const answered = await say('Is my Google Ads cost per lead worse these days? Check and tell me');
assert.match(asked.at(-1)!, /start nothing/); assert.match(asked.at(-1)!, /cost_per_result_change_pct/);
assert.equal(cycles().length, 0, 'an uninvited review is not started');
assert.match(answered.text, /^Yes, it rose/); assert.match(answered.text, /nothing else is running/);
assert.deepEqual(answered.meta.choices, ['Start the full Google Ads review']); assert.ok(Number.isFinite(answered.meta.timing.model));
const farsi = await say('این چند روز cpl گوگل ادز خیلی بد شده درسته؟');
assert.deepEqual(farsi.meta.choices, ['بررسی کامل تبلیغات گوگل را شروع کن']); assert.equal(cycles().length, 0);
const models = asked.length;
await say(farsi.meta.choices[0]);
assert.equal(asked.length, models, 'the button needs no model');
assert.equal(cycles().at(-1)!.pipeline_id, 'gads-review'); assert.match(cycles().at(-1)!.params, /cpl گوگل/);
const stopped = await say('کار در حال اجرا را متوقف کن');
assert.match(stopped.text, /متوقف کردم/); assert.equal(one("SELECT count(*) n FROM pipeline_runs WHERE workspace_id=? AND status='running'", id).n, 0);
// An answer without a review of its own accord still offers one, only for the platform it was about.
const plainChat = createThread(id); model = () => ({});
assert.deepEqual((await say('How are my Google ads doing?', plainChat)).meta.choices, ['Start the full Google Ads review']);
assert.deepEqual((await say('Who are you?', plainChat)).meta.choices, ['Ask me the starting questions'], 'any other answer offers the one next step');
assert.deepEqual((await say('And what can you do?', plainChat)).meta.choices, [], 'and does not repeat it in the next answer');
model = () => ({ pipeline_id: 'gads-review', message: 'Starting.' });
// Asking for changes still starts the review.
const other = createThread(id);
await say('Optimise my Google Ads campaigns', other);
assert.equal(cycles().length, 2); assert.equal(feed(other).find(m => m.meta.kind === 'started')!.meta.pipeline_id, 'gads-review');
await say('Stop the running work', other);
assert.match((await liveAdsEvidence(id, 'این چند روز نتیجه گوگل ادز چطوره؟', () => {})).text, /start nothing/);
ok('A plain question is answered in one reply; the full review is offered and starts only when asked for');

// ── "pause it" is carried out, in the owner's own words, and never answered with "I have no tool"
{
  const about = ['بله؛ چون دانشجوها فعلا نیستند، مکث موقت گروه دانشگاه منطقی‌تر است.', 'اد گروپ دانشگاه فعلا پاز کنی بهتره چون دانشجوها فعلا نیستن\nبهتر نیست؟'];
  assert.deepEqual(switchOrder('پاز کن', about), { to: 'PAUSED', platform: 'google' });
  assert.deepEqual(switchOrder('پاز کن دیگه اون اد گروپ دانشگاه'), { to: 'PAUSED', platform: 'google' });
  assert.deepEqual(switchOrder('ادست سیدنی رو روشن کن'), { to: 'ENABLED', platform: 'meta' });
  assert.deepEqual(switchOrder('Pause the Near Uni ad group'), { to: 'PAUSED', platform: 'google' });
  assert.deepEqual(switchOrder('turn on the Google campaign Kebab'), { to: 'ENABLED', platform: 'google' });
  for (const text of ['اد گروپ دانشگاه فعلا پاز کنی بهتره چون دانشجوها فعلا نیستن\nبهتر نیست؟', 'پاز نکن', 'پایش روزانه را خاموش کن', 'دسترسی ادیت گوگل را روشن کن', 'دارک مود رو روشن کن', 'اگر تا فردا بد بود کمپین را پاز کن',
    'کمپین را پاز کن و بودجه را کم کن', 'don’t pause the campaign', 'Should I pause the campaign?', 'کار در حال اجرا را متوقف کن']) assert.equal(switchOrder(text, about), null, text);
  assert.equal(switchOrder('پاز کن', ['سلام! چه کمکی لازم داری؟']), null, 'nothing was being discussed');
  for (const text of ['پاز کن', 'کار اول انجام بده', 'این سه عبارت را مسدود کن', 'این دو تا جست‌وجوی restaurants near me و food near me رو تو گروه دانشگاه ببند', 'Raise the budget to 40']) assert.ok(changeOrder(text), text);
  for (const text of ['این هفته گوگل ادز چطور بود؟', 'سلام', 'چرا گرون شده؟']) assert.ok(!changeOrder(text), text);
  for (const text of ['ابزار تغییر وضعیت گروه در دسترس این گفت‌وگو نیست.', 'در این گفت‌وگو ابزار مجاز برای تغییر زندهٔ گوگل ادز در دسترس نیست', 'I cannot pause it from this chat.']) assert.ok(deniesChange(text), text);
  for (const text of ['گروه دانشگاه هنوز روشن است. کدام گروه را می‌گویی؟', 'The card is ready for your approval.']) assert.ok(!deniesChange(text), text);

  const uni = createThread(id), started = () => feed(uni).filter(m => m.meta.kind === 'started');
  model = () => ({ message: about[0] });
  await say('اد گروپ دانشگاه فعلا پاز کنی بهتره چون دانشجوها فعلا نیستن\nبهتر نیست؟', uni);
  assert.equal(started().length, 0, 'a suggestion is discussed first');
  const calls = asked.length;
  const reply = await say('پاز کن', uni);
  assert.equal(asked.length, calls, 'the order does not wait for a model');
  assert.equal(reply.meta.pipeline_id, 'gads-edit'); assert.match(reply.text, /گوگل ادز/); assert.match(reply.text, /تأیید و اجرای تو/);
  const params = cycles().at(-1)!.params;
  assert.match(params, /پاز کن/); assert.match(params, /گروه دانشگاه/, 'the specialist learns which item is meant');
  await say('کار در حال اجرا را متوقف کن', uni);
  // A longer order goes to a model. When that model denies having a tool, the work starts anyway.
  model = () => ({ message: 'در این گفت‌وگو ابزار مجاز برای تغییر زندهٔ گوگل ادز در دسترس نیست؛ بنابراین مکث نشده است.' });
  const denied = await say('اون اد گروپ دانشگاه رو تا برگشتن دانشجوها پاز کن', uni);
  assert.equal(denied.meta.pipeline_id, 'gads-edit'); assert.ok(!feed(uni).some(m => /ابزار مجاز/.test(m.text)), 'the owner never sees the denial');
  await say('کار در حال اجرا را متوقف کن', uni);
  // A sign-in that already works is not asked for again when the owner gives an order.
  model = () => ({ message: 'برای این کار باید گوگل ادز وصل باشد.', setup: 'google-ads' });
  const linked = await say('این دو تا جست‌وجوی restaurants near me و food near me رو تو گروه دانشگاه ببند', uni);
  assert.equal(linked.meta.pipeline_id, 'gads-edit');
  await say('کار در حال اجرا را متوقف کن', uni);
  // An order about a proposal that already waits brings its card.
  const pr = JSON.parse(one('SELECT state FROM desk_threads WHERE id=?', uni).state).runs[0].id;
  exec("INSERT INTO runs(id,workspace_id,agent_id,pipeline_run_id,trigger,mode,status,created_at) VALUES('run_wait',?,'gads-builder',?,'desk','work','succeeded',?)", id, pr, now());
  exec("INSERT INTO actions(id,workspace_id,run_id,agent_id,department,platform,type,title,risk,payload,hash,status,created_at) VALUES('act_wait',?,'run_wait','gads-builder','google','google_ads','add_negative_keywords','Two searches','low','{\"execution\":\"api\"}','h','proposed',?)", id, now());
  exec("UPDATE pipeline_runs SET status='succeeded' WHERE id=?", pr);
  model = () => ({ message: 'این مورد آمادهٔ تأیید است.' });
  await say('کار اول انجام بده', uni);
  assert.deepEqual(feed(uni).find(m => m.text === 'این مورد آمادهٔ تأیید است.')?.meta.decision_groups, [{ workspace_id: id, ids: ['act_wait'] }]);
  // An older proposal is set aside only when the owner says so, whatever the model decides.
  const drop = { type: 'decision', id: 'act_wait', outcome: 'reject' };
  await say('این دو تا جست‌وجو چی شد؟', uni);
  assert.throws(() => stagePanelChange(uni, drop), /did not ask to reject/);
  await say('اون پیشنهاد رو رد کن', uni);
  assert.doesNotThrow(() => stagePanelChange(uni, drop));
  exec("DELETE FROM actions WHERE id='act_wait'");
  for (const text of ['پاز کن', 'کار اول انجام بده']) assert.notEqual(chatWorkload(text), 'fast', text);
  assert.equal(chatWorkload('سلام'), 'fast');
  // Without a working Google sign-in nothing is started blindly: the Director explains what is missing.
  business('ws_unlinked', { agency_model: { provider: 'openai', auth: 'api', model: 'fixture-model' } });
  const bare = createThread('ws_unlinked');
  model = () => ({ message: 'اول باید گوگل ادز وصل شود.' });
  await say('اد گروپ دانشگاه را پاز کن', bare);
  assert.ok(!feed(bare).some(m => m.meta.kind === 'started'));
}
ok('An order to pause or change an ad starts the work at once, and a denial from the model never reaches the owner');

// ── the panel explains its own slowness
const complaints = ['من الان بهش گفتم چک کنه چرا جواب داده و داره یه چیزی هم بررسی میکنه\nهنوزهم تموم نشده\nسرعت پلتفرم پایینه\nیه گزارش ساده خیلی طول کشید', 'چرا اینقدر کندی؟', 'چرا بررسی کمپین گوگل اینقدر طول کشید؟', 'why is this taking so long?', 'The platform is slow'];
for (const text of complaints) assert.equal(speedComplaint(text)?.only, true, text);
for (const text of ['خیلی طول کشید. هزینه کمپین گوگل این هفته چقدره؟', 'This is too slow. Build a campaign for kitchens']) assert.equal(speedComplaint(text)?.only, false, text);
for (const text of ['سرعت سایت پایینه', 'چرا فروش کند شده', 'our website is slow', 'گزارش بده چرا سایت اینقدر کنده', 'why is the campaign still not running?', 'آگهی هنوز کامل نشده؟', 'سلام', 'How are my Google ads doing?', 'Sales are slow this month']) assert.equal(speedComplaint(text), null, text);

const at = (seconds: number) => new Date(Date.now() - 3600_000 + seconds * 1000).toISOString(), slow = createThread(id);
const cycle = (pr: string, seconds: number, status = 'succeeded', thread: string | null = null, from = 0) => exec('INSERT INTO pipeline_runs(id,workspace_id,pipeline_id,trigger,status,params,current_step,started_at,finished_at,desk_thread_id) VALUES(?,?,?,?,?,?,?,?,?,?)', pr, id, 'gads-review', 'desk', status, '{}', 1, at(from), status === 'running' ? null : at(from + seconds), thread);
const step = (run: string, pr: string, agent: string, from: number, start: number, end: number | null, timing: object[], status = 'succeeded') => {
  exec('INSERT INTO runs(id,workspace_id,agent_id,pipeline_run_id,step_index,trigger,mode,status,created_at,started_at,finished_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)', run, id, agent, pr, 0, 'desk', 'work', status, at(from), at(start), end === null ? null : at(end));
  for (const t of timing) exec('INSERT INTO run_events(run_id,ts,kind,data) VALUES(?,?,?,?)', run, at(start), 'timing', JSON.stringify(t));
};
cycle('pr_a', 300, 'succeeded', null, -9000); cycle('pr_b', 360, 'succeeded', null, -8000);
cycle('pr_slow', 600, 'succeeded', slow);
step('run_s1', 'pr_slow', 'gads-builder', 0, 2, 402, [{ phase: 'review_data', ms: 300_000 }, { phase: 'model_with_tools', ms: 90_000, tool_ms: 20_000 }]);
step('run_s2', 'pr_slow', 'gads-manager', 402, 402, 600, [{ phase: 'review_data', ms: 100_000 }, { phase: 'model_with_tools', ms: 90_000, tool_ms: 0 }]);
const times = cycleTimes('pr_slow')!;
assert.deepEqual(times.stages, { queue: 2000, read: 400_000, model: 160_000, tools: 20_000, other: 18_000 });
assert.equal(usualMs('gads-review', id, 'pr_slow'), 360_000); assert.equal(causeOf(times), 'read');
assert.equal(causeOf({ ...times, stages: { ...times.stages, read: 0 } }), 'model'); assert.equal(causeOf({ ...times, status: 'failed' }), 'failed');
assert.equal(causeOf({ ...times, status: 'running', quiet: 20 * 60_000, total: 30 * 60_000 }), 'stuck');
assert.equal(duration(402_000, false), '6 min 42 s'); assert.equal(duration(604_000, true), '۱۰ دقیقه');
const before = asked.length, why = await say(complaints[0], slow);
assert.equal(asked.length, before, 'the explanation does not wait for a model');
assert.match(why.text, /۱۰ دقیقه/); assert.match(why.text, /خواندن داده‌های حساب: ۶ دقیقه و ۴۰ ثانیه/); assert.match(why.text, /مشکل/); assert.match(why.text, /راه‌حل/);
assert.match((await say('Why is this taking so long?', slow)).text, /Cause:[\s\S]*Fix:/);
// Mixed with another request, the recorded cause goes to the model.
model = () => ({});
await say('That took too long. What did Google Ads spend this week?', slow);
assert.match(asked.at(-1)!, /also complains about speed/);
const quiet = createThread(id);
assert.match((await say('چرا اینقدر کندی؟', quiet)).text, /زمان پاسخ تازه‌ای هم ثبت نشده/, 'without a record no cause is made up');
assert.match(speedReply({ cycle: null, reply: { at: now(), total: 50_000, read: 5000, model: 44_000, run: undefined } }, false, x => x).text, /50 s.*the model’s answer 44 s/);
assert.equal(speedFacts([]).cycle, null);
ok('A complaint about speed gets the recorded cause and a fix at once');

// ── the specialist's findings do not wait for the manager
const live = createThread(id);
cycle('pr_live', 0, 'running', live, 3400);
step('run_l1', 'pr_live', 'gads-builder', 3400, 3401, 3500, []);
exec('INSERT INTO reports(id,workspace_id,run_id,pipeline_run_id,agent_id,department,title,summary,brief,markdown,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)', 'rep_early', id, 'run_l1', 'pr_live', 'gads-builder', 'google', 'Review', 'Long', 'North doubled its cost.', '# Review', now());
for (let i = 0; i < 2; i++) { bus.emit('event', { type: 'run', id: 'run_l1', status: 'succeeded', wsId: id }); await new Promise(r => setTimeout(r, 30)); }
const early = feed(live).filter(m => m.meta.kind === 'early');
assert.equal(early.length, 1); assert.match(early[0].text, /not checked it yet[\s\S]*North doubled its cost/); assert.equal(early[0].meta.report_id, 'rep_early');
assert.match((await say('Is it stuck?', live)).text, /still running/);
ok('The first result is shown, marked as unchecked, while the manager works');

globalThis.fetch = realFetch;
process.exit(0);
