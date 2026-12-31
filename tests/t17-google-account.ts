// Google Ads already signed in to Composio, twice, and no account chosen for the business: the panel asks, it does not hand out links.
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { all, DATA_DIR, exec, now, SECRETS_DIR, workspace } from '../server/db.ts';
import { connectAuthorization } from '../server/composio-connect.ts';
import { beginComposioLink, composioSetupStatus, googleAdsAccounts, refreshComposioAccounts } from '../server/connection-setup.ts';
import { businessMap, liveAdsEvidence } from '../server/business-intake.ts';
import { googleAccess } from '../server/google-execution.ts';
import { createThread, sendDesk } from '../server/desk.ts';

const id = 'ws_choose', other = 'ws_other', A = '1111111111', B = '2222222222', CLOSED = '3333333333', CHILD = '4444444444', MANAGER = '5555555555';
const business = (ws: string, settings: object) => exec('INSERT INTO workspaces(id,name,cwd,settings,created_at) VALUES(?,?,?,?,?)', ws, 'Example ' + ws, mkdtempSync(join(DATA_DIR, 'client-')), JSON.stringify(settings), now());
business(id, {}); business(other, { google_ads_customer_id: '222-222-2222' });
const signIn = () => writeFileSync(join(SECRETS_DIR, `composio-connect-${id}.json`), JSON.stringify({ id: 'grant', redirectUri: 'http://127.0.0.1/cb', client: { client_id: 'c' },
  tokens: { access_token: 'access', token_type: 'Bearer' }, accounts: {} }));
signIn();
let slow = false, status = 'active';
let added = 0, logins = ['login_a', 'login_b'], campaigns = true;
// What each sign-in really opens. Google lists every customer to both of them.
const opens: Record<string, string[]> = { login_a: [A, CHILD, MANAGER], login_b: [B] };
globalThis.fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  assert.equal(url.href, 'https://connect.composio.dev/mcp');
  if ((init?.method ?? 'GET') !== 'POST') return new Response(null, { status: 405 });
  const { method, id: call, params } = JSON.parse(String(init?.body));
  if (method === 'initialize') return Response.json({ jsonrpc: '2.0', id: call, result: { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'fixture', version: '1' } } });
  if (method !== 'tools/call') return new Response(null, { status: 202 });
  const answer = (data: unknown) => Response.json({ jsonrpc: '2.0', id: call, result: { content: [{ type: 'text', text: JSON.stringify({ successful: true, data }) }] } });
  if (params.name === 'COMPOSIO_MANAGE_CONNECTIONS') {
    if (params.arguments.toolkits[0].action === 'add') { added++; return answer({ results: { googleads: { redirect_url: 'https://connect.composio.dev/link/lk_new' } } }); }
    return answer({ results: { googleads: { accounts: logins.map((l, i) => ({ id: l, alias: 'Alias ' + l, status, is_default: i === 0 })) } } });
  }
  assert.equal(params.name, 'COMPOSIO_MULTI_EXECUTE_TOOL');
  if (slow) return Response.json({ jsonrpc: '2.0', id: call, result: { isError: true, content: [{ type: 'text', text: 'Upstream timeout' }] } });
  return answer({ results: params.arguments.tools.map((t: any) => {
    const good = (data: unknown) => ({ response: { successful: true, data } });
    if (t.tool_slug === 'GOOGLEADS_LIST_ACCESSIBLE_CUSTOMERS') return good({ resourceNames: [A, B, CLOSED, MANAGER].map(c => 'customers/' + c) });
    const customer = t.arguments.customer_id;
    if (!opens[t.account].includes(customer)) return { response: { successful: false, error: 'PERMISSION_DENIED' } };
    if (t.tool_slug === 'GOOGLEADS_LIST_SUB_ACCOUNTS') return good({ sub_accounts: customer === MANAGER ? [{ customer_id: CHILD, manager: false }] : [] });
    assert.equal(t.tool_slug, 'GOOGLEADS_SEARCH_GAQL'); assert.match(t.arguments.query, /^SELECT /);
    if (/ad_group_ad/.test(t.arguments.query)) return good({ results: customer === A ? [{ adGroupAd: { ad: { finalUrls: ['https://www.sample-cafe.com/menu'] } } }] : [] });
    if (/FROM campaign/.test(t.arguments.query)) return good({ results: campaigns ? [{ campaign: { id: '9' }, customer: { id: customer } }] : [] });
    return good({ results: [{ customer: { id: customer, manager: customer === MANAGER, ...(customer === B ? { descriptiveName: 'Shop B' } : {}) } }] });
  }) });
};

await refreshComposioAccounts(id);
assert.deepEqual([composioSetupStatus(id).connected, composioSetupStatus(id).chooseAds], [[], true]);
assert.match(businessMap(workspace(id)!).channels.google_ads, /signed in, no account chosen/);
const evidence = await liveAdsEvidence(id, 'کمپین‌های گوگل ادز الان چطورن؟', () => assert.fail('nothing to read'));
assert.equal(evidence.connect, 'google-ads'); assert.doesNotMatch(evidence.text, /Google Ads: not connected/);
assert.deepEqual((await googleAdsAccounts(id)).map(a => [a.id, a.name, a.login, a.taken]),
  [[A, 'sample-cafe.com', 'login_a', false], [CHILD, 'Alias login_a', 'login_a', false], [B, 'Shop B', 'login_b', true]]);
const link = await beginComposioLink(id, 'googleads');
assert.ok('accounts' in link); assert.equal(added, 0, 'no new link while a sign-in already opens an account');
console.log('ok - several Google Ads sign-ins without a chosen account count as signed in, and only accounts that open are offered');

const chat = createThread(id, 'chatgpt');
const last = () => { const m = all('SELECT text, meta FROM desk_messages WHERE thread_id = ? ORDER BY id DESC LIMIT 1', chat)[0]; return { text: m.text as string, meta: JSON.parse(m.meta) }; };
await sendDesk(chat, 'لینک ورود Google Ads');
assert.doesNotMatch(last().text, /https:/); assert.equal(added, 0);
assert.equal(last().meta.choices[0], `حساب گوگل ادز sample-cafe.com (${A})`);
await sendDesk(chat, `حساب گوگل ادز Closed (${CLOSED})`);
assert.equal(workspace(id)!.settings.google_ads_customer_id, undefined, 'an account the sign-in cannot open is refused');
await sendDesk(chat, last().meta.choices[0]);
assert.equal(workspace(id)!.settings.google_ads_customer_id, A);
assert.equal(connectAuthorization(id)!.accounts.googleads, 'login_a');
assert.deepEqual([composioSetupStatus(id).connected, composioSetupStatus(id).chooseAds], [['googleads'], false]);
assert.match(last().text, /با موفقیت خواندم/); assert.equal(googleAccess(workspace(id)!).on, false);
console.log('ok - the owner picks the account in chat, it is read at once and changes stay off');

const choose = (settings: object) => { exec('UPDATE workspaces SET settings=? WHERE id=?', JSON.stringify(settings), id); signIn(); };
campaigns = false; choose({ google_ads_customer_id: CHILD });
await refreshComposioAccounts(id);
assert.equal(connectAuthorization(id)!.accounts.googleads, 'login_a', 'an account without campaigns is matched too');
choose({ google_ads_customer_id: MANAGER });
await refreshComposioAccounts(id);
assert.equal(connectAuthorization(id)!.accounts.googleads, undefined, 'a manager account is not an advertising account');
campaigns = true; logins = ['login_b']; choose({});
assert.ok('accounts' in await beginComposioLink(id, 'googleads'), 'one sign-in without a chosen account asks as well');
logins = []; choose({});
assert.deepEqual({ ...await beginComposioLink(id, 'googleads'), changed: 0 }, { connected: false, url: 'https://connect.composio.dev/link/lk_new', changed: 0 });
console.log('ok - empty and manager accounts are told apart, and a link still comes when nothing is signed in');

// ── the owner says it is connected
const { connectedClaim } = await import('../server/chat-signin.ts');
for (const text of ['تو کمپوزیو هستش', 'من قبلا گوگل ادز به کمپوزیو وصل کردما', 'ببین اکانت گوگل ادز وصله', 'گوگل ادز که وصله', 'Google Ads is already connected', 'it is connected in Composio'])
  assert.ok(connectedClaim(text, 'google'), text);
assert.equal(connectedClaim('وصل کردم', 'google'), 'any'); assert.equal(connectedClaim('وصل کردم'), null);
for (const text of ['گوگل ادز را وصل کن', 'متا وصله', 'کمپین گوگل ادز رو متوقف کن', 'گزارش گوگل ادز که وصله رو بده', 'گوگل ادز این هفته چطور بود؟', 'هزینه گوگل ادز چقدر بوده؟', 'فرم سایت به CRM وصله؟', 'بودجه گوگل هست؟', 'بهت گفتم گوگل ادز وصله، پس بگو این هفته چطور بود'])
  assert.equal(connectedClaim(text, 'google'), null, text);

const { kvSet } = await import('../server/db.ts');
kvSet('app_settings', { max_concurrent: 0 });
const said = (thread: string) => { const m = all('SELECT text, meta FROM desk_messages WHERE thread_id = ? ORDER BY id DESC LIMIT 1', thread)[0]; return { text: m.text as string, meta: JSON.parse(m.meta) }; };
const image = { path: 'unused' } as any, asked = 'گوگل ادز را کامل بررسی کن و بگو هفته اخیر عملکردش چطور بود';
const talk = () => { const t = createThread(id, 'chatgpt'); exec("INSERT INTO desk_messages(thread_id,role,text,ts,meta) VALUES(?,'user',?,?,'{}')", t, asked, now());
  exec("INSERT INTO desk_messages(thread_id,role,text,ts,meta) VALUES(?,'assistant','link',?,?)", t, now(), JSON.stringify({ google_signin: true, toolkit: 'googleads' })); return t; };
logins = ['login_a', 'login_b']; added = 0;
for (const [text, shot] of [['تو کمپوزیو هستش'], ['من قبلا گوگل ادز به کمپوزیو وصل کردما'], ['ببین اکانت گوگل ادز وصله', image]] as [string, any?][]) {
  choose({}); exec("UPDATE workspaces SET site_url = 'https://sample-cafe.com' WHERE id = ?", id);
  const t = talk();
  await sendDesk(t, text, undefined, false, shot);
  assert.equal(workspace(id)!.settings.google_ads_customer_id, A, text);
  assert.doesNotMatch(said(t).text, /https:/, text); assert.match(said(t).text, /با موفقیت خواندم/);
  assert.equal(said(t).meta.choices[0], asked, 'the question that was waiting is offered again');
  assert.equal(googleAccess(workspace(id)!).on, false);
  if (shot) { await sendDesk(t, said(t).meta.choices[1]); assert.equal(workspace(id)!.settings.google_ads_customer_id, undefined); assert.equal(said(t).meta.choices.length, 3); }
}
assert.equal(added, 0);
exec("UPDATE workspaces SET site_url = '' WHERE id = ?", id); choose({});
let t = talk(); await sendDesk(t, 'تو کمپوزیو هستش');
assert.equal(workspace(id)!.settings.google_ads_customer_id, undefined, 'without the business’s own name the owner decides'); assert.equal(said(t).meta.choices.length, 3);
console.log('ok - "it is connected" is checked and solved without a link or a model');

choose({ google_ads_customer_id: CLOSED }); t = talk(); await sendDesk(t, 'گوگل ادز وصله');
assert.match(said(t).text, new RegExp('هیچ‌کدام حساب ' + CLOSED));
status = 'EXPIRED'; choose({}); t = talk(); await sendDesk(t, 'گوگل ادز وصله'); assert.match(said(t).text, /اعتبار آن ورود تمام شده/);
status = 'active'; logins = []; choose({}); t = talk(); await sendDesk(t, 'گوگل ادز وصله'); assert.match(said(t).text, /حساب دیگر Composio/);
logins = ['login_a', 'login_b']; choose({ google_ads_customer_id: A }); await refreshComposioAccounts(id);
slow = true; await refreshComposioAccounts(id);
assert.equal(connectAuthorization(id)!.accounts.googleads, 'login_a', 'a timeout does not disconnect a working account');
slow = false; opens.login_a = []; await refreshComposioAccounts(id);
assert.equal(connectAuthorization(id)!.accounts.googleads, undefined, 'a refusal does');
opens.login_a = [A, CHILD, MANAGER];
console.log('ok - each remaining cause is named, and a passing failure disconnects nothing');

// Another business of the same owner has not signed in: the sign-in already made serves it, without a link.
choose({ google_ads_customer_id: CHILD });
exec('UPDATE workspaces SET name = ? WHERE id = ?', 'Sample Cafe', other); exec("UPDATE workspaces SET settings = '{}' WHERE id = ?", other);
const o = createThread(other, 'chatgpt'); await sendDesk(o, 'گوگل ادز وصله');
assert.equal(workspace(other)!.settings.google_ads_customer_id, A); assert.equal(composioSetupStatus(other).sharedFrom, workspace(id)!.name);
assert.match(said(o).text, /با موفقیت خواندم/);
console.log('ok - a business without its own sign-in uses the one that already opens its account');
process.exit(0);
