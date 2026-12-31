// "Keeps running": whether the panel starts with Windows, when it last started, and what the scheduler caught up.
// The panel changes nothing on the computer by itself. The Startup shortcut is added or removed only by the two fixed
// scripts in scripts/, and only when the owner uses the switch (or double-clicks a script).
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT, one } from './db.ts';
import { pipelineById } from './registry.ts';
import { schedulerState } from './scheduler.ts';

const SCRIPTS = { on: 'autostart-on.cmd', off: 'autostart-off.cmd' } as const;
// AGENCY_STARTUP_DIR exists for tests; the scripts read the same variable.
const startupDir = () => process.env.AGENCY_STARTUP_DIR || (process.env.APPDATA ? join(process.env.APPDATA, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup') : '');
/** The shortcut keeps the product's earlier name, so one added before the rename is still found and removed.
 *  A read-only file check: does the "Agency OS" shortcut exist in this Windows user's Startup folder? null when this is not Windows. */
export const autostartOn = (): boolean | null => (process.platform === 'win32' && startupDir() ? existsSync(join(startupDir(), 'Agency OS.lnk')) : null);

function runScript(name: string): Promise<{ code: number | null; out: string }> {
  const file = join(ROOT, 'scripts', name);
  return new Promise((done, fail) => {
    // /s with the doubled quotes makes cmd take the quoted path as it is, spaces included.
    const child = spawn('cmd.exe', ['/d', '/s', '/c', `""${file}""`], { windowsVerbatimArguments: true, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = ''; const add = (d: Buffer) => { out = (out + d.toString()).slice(-2000); };
    child.stdout.on('data', add); child.stderr.on('data', add);
    const guard = setTimeout(() => child.kill(), 30_000);
    child.once('error', (e) => { clearTimeout(guard); fail(e); });
    child.once('close', (code) => { clearTimeout(guard); done({ code, out: out.trim() }); });
  });
}

export function keepsRunning(wsId: string) {
  const st = schedulerState();
  const sch = one('SELECT COUNT(*) AS n, COALESCE(SUM(enabled), 0) AS on_n FROM schedules WHERE workspace_id = ?', wsId);
  const name = (x: { workspace_id: string; pipeline_id: string }) => pipelineById(x.pipeline_id)?.name ?? x.pipeline_id;
  const mine = <T extends { workspace_id: string; pipeline_id: string }>(list: T[] = []) => list.filter((x) => x.workspace_id === wsId);
  return {
    windows: process.platform === 'win32', autostart: autostartOn(),
    started_at: st?.started_at ?? null, woke_at: st?.woke_at ?? null,
    schedules: { on: sch.on_n as number, off: (sch.n - sch.on_n) as number },
    caught_up: mine(st?.caught_up).map((x) => ({ name: name(x), planned_for: x.planned_for, started_at: x.started_at })),
    left: mine(st?.left).filter((x) => x.why !== 'it is already running').map((x) => ({ name: name(x), planned_for: x.planned_for, why: x.why })),
  };
}

export function mountUptime(app: any, h: (fn: (req: any, res: any) => any) => any, err: (status: number, message: string) => Error, wsOr404: (id: string) => any) {
  app.get('/api/ws/:ws/keeps-running', h((req: any) => keepsRunning(wsOr404(req.params.ws).id)));
  // The only thing this route can do is run one of the two fixed scripts. Nothing in the request names a file or a command.
  app.post('/api/autostart', h(async (req: any) => {
    if (process.platform !== 'win32') throw err(400, 'Starting with the computer is only set up for Windows.');
    const want = req.body?.on === true ? 'on' : req.body?.on === false ? 'off' : null;
    if (!want) throw err(400, 'Say whether to switch it on or off.');
    if (!existsSync(join(ROOT, 'scripts', SCRIPTS[want]))) throw err(500, `The file scripts/${SCRIPTS[want]} is missing from the agency-os folder.`);
    const r = await runScript(SCRIPTS[want]);
    const on = autostartOn();
    if (on !== (want === 'on')) throw err(500, `Windows did not ${want === 'on' ? 'add' : 'remove'} the shortcut.${r.out ? ` It said: ${r.out.split(/\r?\n/).filter(Boolean).at(-1)}` : ''} You can also double-click scripts/${SCRIPTS[want]} in the agency-os folder.`);
    return { autostart: on };
  }));
}
