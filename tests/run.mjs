// Each module gets a fresh database and empty folders for secrets and the Startup shortcut.
// No live data, agent sessions or network calls. Run with npm test.
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isolatedEnv } from './isolated-env.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const setup = new URL('./setup.ts', import.meta.url).href;
// npm test -- t3 t9 runs only those modules. Each has its own folder, so groups can run side by side.
const only = process.argv.slice(2);
let failed = 0;
for (const test of ['t1-pure.ts', 't2-telegram.ts', 't3-wiring.ts', 't4-evals.ts', 't5-codex.ts', 't6-paid.ts', 't7-reporting.ts','t8-google-execution.ts','t9-approval.ts','t10-paid-workflows.ts','t11-ads-audit.ts','t12-campaigns.ts','t13-business-report.ts','t14-google-edits.ts','t15-service.ts','t16-speed.ts','t17-google-account.ts','t18-platform-memory.ts','t19-automations.ts'].filter(t => !only.length || only.some(name => t.startsWith(name + '-')))) {
  const dir = mkdtempSync(join(tmpdir(), 'aos-test-'));
  for (const d of ['data', 'secrets', 'startup']) mkdirSync(join(dir, d));
  const r = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', '--import', setup, join(here, test)], { stdio: 'inherit',
    env: isolatedEnv(dir) });
  if (r.status !== 0) { failed++; console.error(`FAILED: ${test}`); }
  try { rmSync(dir, { recursive: true, force: true }); } catch { /* a file still open on Windows: the temp folder is left for the system to clear */ }
}
console.log(failed ? `\n${failed} test file(s) failed.` : '\nAll test files passed.');
process.exit(failed ? 1 : 0);
