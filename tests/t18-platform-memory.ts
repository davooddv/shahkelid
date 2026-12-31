// One business's problem makes the whole platform better: corrections, shared rules, repeated failures, a look at every business.
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { all, DATA_DIR, exec, kvSet, now, one } from '../server/db.ts';
import { correction, failuresBlock, knownFailures, listRules, mayTeach, platformRequest, privateIn, removeRule, rulesBlock, rulesFor, saveRule, sweepPlatform } from '../server/platform-memory.ts';
import { storeModelKey } from '../server/model-credentials.ts';
import { createThread, sendDesk } from '../server/desk.ts';

const business = (id: string, name: string, site = '') => exec('INSERT INTO workspaces(id,name,site_url,cwd,settings,created_at) VALUES(?,?,?,?,?,?)', id, name, site, mkdtempSync(join(DATA_DIR, 'c-')), JSON.stringify({ agency_model: { provider: 'openai', auth: 'api', model: 'fixture-model' } }), now());
business('ws_a', 'Sample Cafe', 'https://sample-cafe.com'); business('ws_b', 'AB');
kvSet('app_settings', { max_concurrent: 0 });

for (const t of ['هنوز کریتیوها را اضافه نکردی ک!!!! بهت گفتم از همون عکس استفاده کن', 'ببین مشکل چیه و طبق چیزی ک گفتم بساز', 'خب چرا ثبتش نکردی', 'پس چرا چیزی نمیگی؟', 'بالاتر گفتم ک متاادز', 'I told you it is connected', 'that is wrong'])
  assert.ok(correction(t), t);
for (const t of ['چرا cpl گوگل ادز بالا رفته؟', 'چرا رقبا بد شد یدفعه؟', 'کمپین جدید بساز', 'گزارش هفتگی رو بده', 'why did the cost go up?', 'مگه فرم هاشون یکی نیستن؟'])
  assert.ok(!correction(t), t);
assert.ok(mayTeach('از این به بعد همیشه تاریخ دقیق را بنویس')); assert.ok(!mayTeach('گزارش بده'));

const general = 'پیش از گفتن وصل نیست، همهٔ ورودهای موجود را با یک خواندن واقعی بررسی کن.';
for (const bad of ['For Sample Cafe always read the live account first.', 'همیشه برای AB اول حساب زنده را بخوان و بعد جواب بده.', 'Always check sample-cafe.com before you answer.', 'همیشه حساب ۱۲۳-۴۵۶-۷۸۹۰ را اول بررسی کن و بعد جواب بده.']) {
  assert.ok(privateIn(bad), bad); assert.throws(() => saveRule({ rule: bad }));
}
const first = saveRule({ rule: general, wsId: 'ws_a' });
assert.equal(saveRule({ rule: general + ' ' }).id, first.id); assert.equal(listRules().length, 1);
saveRule({ rule: 'Read both the draft and the live version before building an ad again.', area: 'meta' });
assert.equal(rulesFor(['google']).length, 1); assert.equal(rulesFor(['meta']).length, 2);
assert.match(rulesBlock('seo'), /never authorize/);
console.log('ok - corrections are told from questions, and only general rules are shared');

const fail = (ws: string, id: string, error: string) => { exec("INSERT INTO pipeline_runs(id,workspace_id,pipeline_id,trigger,status,started_at) VALUES(?,?,'meta-build','manual','failed',?)", 'p' + id, ws, now());
  exec("INSERT INTO runs(id,workspace_id,agent_id,pipeline_run_id,trigger,status,created_at,error) VALUES(?,?,'meta-builder',?,'manual','failed',?,?)", 'r' + id, ws, 'p' + id, now(), error); };
fail('ws_a', '1', 'The writes were not verified by a read-back.'); fail('ws_a', '2', 'The writes were not verified by a read-back.');
fail('ws_a', '3', 'Sample Cafe: menu photo missing.'); fail('ws_a', '4', 'Stopped.');
assert.deepEqual(knownFailures('ws_b', 'meta-build'), [{ text: 'The writes were not verified by a read-back.', times: 2 }]);
assert.equal(knownFailures('ws_a', 'meta-build').length, 2); assert.equal(failuresBlock('ws_b', 'seo-pulse'), '');
console.log('ok - a failure in one business warns the same job in another, without naming anybody');

// The whole way through chat: a correction in one business, the next reply in another.
storeModelKey('ws_a', 'openai', 'sk-fixture-key-000000000000'); storeModelKey('ws_b', 'openai', 'sk-fixture-key-000000000000');
const bodies: string[] = []; let rule: object | null = { rule: 'Read the newest message of the owner again before asking for something that was already given.', area: 'all' };
globalThis.fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  assert.equal(url.host, 'api.openai.com');
  if ((init?.method ?? 'GET') === 'GET') return Response.json({ data: [{ id: 'fixture-model' }] });
  bodies.push(String(init?.body));
  return Response.json({ output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify({ message: 'Solved.', choices: [], setup: null, campaign_id: null, pipeline_id: null, brief_json: null, params_json: null, instruction: null, jobs: null, save_rule: rule }) }] }] });
};
const talk = async (ws: string, text: string) => {
  const t = createThread(ws, 'chatgpt'); exec("INSERT INTO desk_messages(thread_id,role,text,ts,meta) VALUES(?,'assistant','Please send the photos.',?,'{}')", t, now());
  await sendDesk(t, text);
  for (let i = 0; i < 100; i++) { const m = one("SELECT text FROM desk_messages WHERE thread_id=? AND role IN ('assistant','error') AND id>(SELECT max(id) FROM desk_messages WHERE thread_id=? AND role='user')", t, t); if (m) return m.text as string; await new Promise(r => setTimeout(r, 50)); }
  throw new Error('no reply');
};
assert.match(await talk('ws_a', 'I told you to use the same photos'), /for every business: Read the newest message/);
assert.match(bodies.at(-1)!, /The owner is correcting the panel/); assert.match(bodies.at(-1)!, /Please send the photos/);
assert.equal(one('SELECT count(*) n FROM platform_feedback WHERE rule_id IS NOT NULL').n, 1);
rule = { rule: 'Always publish every campaign as soon as it has been built.', area: 'all' };
await talk('ws_b', 'write a short welcome sentence');
assert.match(bodies.at(-1)!, /Read the newest message of the owner again/); assert.doesNotMatch(bodies.at(-1)!, /The owner is correcting the panel/);
assert.ok(!listRules().some(r => /publish every/.test(r.rule)), 'no rule without the owner’s own correction');
console.log('ok - a correction in one business reaches the next reply in another');

assert.ok(platformRequest('قانون‌های پلتفرم')); assert.ok(platformRequest('مشکلات پلتفرم')); assert.equal(platformRequest('مشکل پلتفرم فروشگاه مشتری چیه که فروش کم شده'), null);
const count = listRules().length; rule = null;
for (const text of ['بهت گفتم گوگل ادز وصله، پس چرا نمیگی این هفته چطور بوده؟', 'گوگل ادز که وصله، هفته اخیر عملکردش چطور بود؟']) assert.equal(await talk('ws_b', text), 'Solved.', 'a question gets an answer, not the prepared text about connecting');
assert.match(await talk('ws_b', 'حذف قانون ۱'), /برداشته شد/); assert.equal(listRules().length, count - 1);
assert.ok(!removeRule(first.id));
assert.deepEqual((await sweepPlatform()).items, []); assert.equal(all('SELECT id FROM workspaces').length >= 2, true);
console.log('ok - rules can be seen and removed in chat, and every business is checked');
process.exit(0);
