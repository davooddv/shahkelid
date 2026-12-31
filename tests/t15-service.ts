// The background keeper: starts without a window, survives a crash, restarts and stops on request, and never runs twice.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const free = createServer(); await new Promise<void>(done => free.listen(0, '127.0.0.1', done));
const port = (free.address() as any).port; await new Promise(done => free.close(done));
const env = { ...process.env, PORT: String(port) }, script = fileURLToPath(new URL('../scripts/panel-service.mjs', import.meta.url));
const say = (word: string) => { const r = spawnSync(process.execPath, [script, word], { env, encoding: 'utf8', timeout: 45_000, windowsHide: true }); return { code: r.status, out: r.stdout }; };
const up = () => fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(2000) }).then(() => true, () => false);
const until = async (want: boolean) => { for (let i = 0; i < 80; i++) { if (await up() === want) return true; await new Promise(done => setTimeout(done, 250)); } return false; };
const log = () => readFileSync(join(process.env.AGENCY_DATA_DIR!, 'panel.log'), 'utf8');
const starts = () => log().split('The panel is starting.').length - 1;
try {
  assert.match(say('status').out, /Not running/);
  const first = say('start'); assert.equal(first.code, 0, first.out); assert.equal(await up(), true);
  assert.match(say('status').out, /in the background/);
  assert.equal(say('start').code, 0); assert.equal(starts(), 1, 'a second start leaves the running panel alone');
  if (process.platform === 'win32') {
    const pid = /LISTENING\s+(\d+)/.exec(spawnSync('netstat', ['-ano', '-p', 'TCP'], { encoding: 'utf8', windowsHide: true }).stdout.split('\n').find(l => l.includes(`127.0.0.1:${port} `) && l.includes('LISTENING')) ?? '')?.[1];
    assert.ok(pid); process.kill(Number(pid));
    for (let i = 0; i < 80 && starts() < 2; i++) await new Promise(done => setTimeout(done, 250));
    assert.equal(await until(true), true, 'a panel that stops by itself comes back'); assert.match(log(), /stopped by itself/);
  }
  const before = starts(); assert.equal(say('restart').code, 0); assert.equal(starts(), before + 1);
} finally { say('stop'); }
assert.equal(await until(false), true); assert.match(say('stop').out, /was not running/);
console.log('Background start, single instance, crash recovery, restart and stop passed.');
