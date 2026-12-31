import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { inspectPublicPage } from '../server/local-browser.ts';

const address = process.argv[2] ?? 'http://127.0.0.1:4317';
const origin = new URL(address);
if (origin.protocol !== 'https:' && !(origin.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(origin.hostname)))
  throw new Error('Use HTTPS or a loopback address for the VPS smoke test.');
if (origin.username || origin.password || origin.pathname !== '/' || origin.search || origin.hash)
  throw new Error('Pass the panel origin without credentials or a path.');
const keyFile = process.env.AGENCY_ADMIN_PASSWORD_FILE;
if (!keyFile) throw new Error('Set AGENCY_ADMIN_PASSWORD_FILE to the owner password file.');
const password = (await readFile(keyFile, 'utf8')).trim();
const authorization = `Basic ${Buffer.from(`owner:${password}`).toString('base64')}`;

const request = (path: string, init?: RequestInit) =>
  fetch(new URL(path, origin), { ...init, signal: AbortSignal.timeout(8_000), redirect: 'error' });
assert.deepEqual(await request('/healthz').then(response => response.json()), { ok: true }, 'Health endpoint');
assert.equal((await request('/api/bootstrap')).status, 401, 'Private API challenge');
assert.equal((await request('/api/stream')).status, 401, 'Private event stream challenge');
assert.equal((await request('/api/bootstrap', { headers: { authorization } })).status, 200, 'Owner access');
assert.equal((await request('/api/vps-origin-probe', {
  method: 'POST', headers: { authorization, origin: 'https://outside.invalid' },
})).status, 403, 'Cross-origin mutation rejection');

const stream = await request('/api/stream', { headers: { authorization } });
assert.match(stream.headers.get('content-type') ?? '', /text\/event-stream/i, 'Authenticated live stream');
await stream.body?.cancel();
console.log('Health, owner authentication, origin checks and event stream passed.');

if (process.argv.includes('--browser')) {
  const site = new URL('https://example.com/');
  const inspected = await inspectPublicPage(site.href, [site], AbortSignal.timeout(30_000));
  assert.ok(inspected.title && inspected.text, 'Public page content');
  console.log('The sandboxed Chromium browser loaded a public test page.');
}
