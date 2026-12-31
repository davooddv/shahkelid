// Runs the panel in the background, without a window that someone could close by accident.
//   node scripts/panel-service.mjs start [--open]   start it, or say that it already runs; --open also opens the browser
//   node scripts/panel-service.mjs stop | restart | status
// A small keeper process starts the server, writes its output to data/panel.log and starts it again if it stops unexpectedly.
import { spawn, spawnSync } from 'node:child_process';
import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, statSync } from 'node:fs';
import { get } from 'node:http';
import { connect, createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const self = fileURLToPath(import.meta.url), root = join(dirname(self), '..');
const port = Number(process.env.PORT || 4317), url = `http://127.0.0.1:${port}/`;
const data = process.env.AGENCY_DATA_DIR || join(root, 'data'), log = join(data, 'panel.log');
// One keeper for each port. The same address carries "stop" and "restart", so no process is ever looked up by a stored number.
const door = process.platform === 'win32' ? `\\\\.\\pipe\\agency-os-keeper-${port}` : join(tmpdir(), `agency-os-keeper-${port}.sock`);
const wait = ms => new Promise(done => setTimeout(done, ms));
const answers = () => new Promise(done => {
  const q = get(url, { agent: false, timeout: 2000 }, r => { r.resume(); done(r.statusCode < 500); });
  q.on('timeout', () => q.destroy()).on('error', () => done(false));
});
const tell = word => new Promise(done => {
  const c = connect(door); let said = '';
  c.setTimeout(15_000, () => c.destroy());
  // The word ends with a line break. Closing this side first would lose the answer: a Windows pipe closes both ways at once.
  c.on('connect', () => c.write(`${word}\n`)).on('data', d => { said += d; }).on('error', () => {}).on('close', () => done(said || null));
});
const note = text => { try { appendFileSync(log, `[${new Date().toISOString()}] ${text}\n`); } catch { /* the panel matters more than its log */ } };

async function keep() {
  let child = null, stopping = false, quick = 0;
  const kill = () => { if (child?.pid) process.platform === 'win32' ? spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }) : child.kill(); };
  const run = () => {
    mkdirSync(data, { recursive: true });
    try { if (statSync(log).size > 5_000_000) renameSync(log, `${log}.old`); } catch { /* no log yet */ }
    const out = openSync(log, 'a'), began = Date.now();
    note('The panel is starting.');
    const { AGENCY_OPEN_BROWSER: _browser, ...env } = process.env;
    child = spawn(process.execPath, ['server/index.ts'], { cwd: root, env, windowsHide: true, stdio: ['ignore', out, out] });
    closeSync(out);
    child.once('error', e => note(`The panel could not start: ${e.message}`));
    child.once('close', async code => {
      child = null;
      if (stopping) return;
      quick = Date.now() - began < 60_000 ? quick + 1 : 0;
      note(`The panel stopped by itself (code ${code}).`);
      // Something is wrong that a new start does not repair, such as a busy port or a broken update.
      if (quick >= 3) { note('It stopped three times within a minute of starting. Read the lines above, then start it again with start.cmd.'); process.exit(1); }
      await wait(quick ? 3000 : 1000);
      if (!stopping && !child) run();
    });
  };
  const listener = createServer(c => {
    let word = ''; c.on('error', () => {}).on('data', d => {
      word += d; if (!word.endsWith('\n')) return;
      word = word.trim();
      if (word === 'stop') { stopping = true; note('Stopped on request.'); kill(); c.end('stopped', () => process.exit(0)); }
      else if (word === 'restart') { quick = -1; note('Restart requested.'); kill(); c.end('restarting'); }
      else c.end('running');
    });
  });
  listener.once('error', () => process.exit(0)); // another keeper already has this port
  listener.listen(door, run);
}

async function start(open) {
  const already = await tell('status') || await answers();
  // Windows closes the starting window right after this line. The keeper has to outlive it.
  if (!already) spawn(process.execPath, [self, 'keep'], { cwd: root, detached: true, windowsHide: true, stdio: 'ignore' }).unref();
  for (let i = 0; i < 60; i++) {
    if (await answers()) {
      if (open && process.platform === 'win32') spawn('explorer.exe', [url], { detached: true, stdio: 'ignore' }).unref();
      console.log(`The panel is running at ${url} You can close this window.`); return 0;
    }
    await wait(500);
  }
  console.log(`The panel did not start. The last lines of ${log}:\n${existsSync(log) ? readFileSync(log, 'utf8').split('\n').slice(-15).join('\n') : '(no log)'}`);
  return 1;
}

// The short commands set an exit code and end by themselves: a forced exit can crash Node on Windows while a connection closes.
const word = process.argv[2] ?? 'start';
if (word === 'keep') await keep();
else if (word === 'start') process.exitCode = await start(process.argv.includes('--open'));
else if (word === 'stop' || word === 'restart') {
  const said = await tell(word);
  if (!said && await answers()) { console.log('The panel was started in its own window. Close that window first.'); process.exitCode = 1; }
  else if (word === 'restart') { await wait(1500); process.exitCode = await start(false); }
  else console.log(said ? 'The panel is stopped.' : 'The panel was not running.');
} else console.log(await tell('status') ? 'Running in the background.' : await answers() ? 'Running in its own window.' : 'Not running.');
