import { skillInstructions } from './skills.ts';
// Tests for the agents: small fixed situations with a known right answer, kept as files in evals/<agent-id>/<name>.json and run
// against the real agent with its real instructions and every side effect switched off (engine.ts, mode "test"; practice.ts).
// This file loads the test files, runs one, judges its checks, keeps each result, and serves the routes of the Tests view.
// eval-checks.ts holds the parts that need neither the database nor a model.
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { J, ROOT, all, db, exec, now, one, uid } from './db.ts';
import { AGENTS, ASSET_PLAYBOOK, agentById, methodOwner, methodFingerprint } from './registry.ts';
import { OPERATING_RULES, askJudge, bus, runTest } from './engine.ts';
import { agencyToolNames } from './tools.ts';
import { changedSincePass, evaluateChecks, instructionsHash, judgePrompt, validateCase, type CheckResult, type JudgeVerdict, type TestCase, type TestOutcome } from './eval-checks.ts';

// AGENCY_EVALS_DIR exists for module tests, so they can load test files from a scratch folder.
export const EVALS_DIR = process.env.AGENCY_EVALS_DIR || join(ROOT, 'evals');

db.exec(`
CREATE TABLE IF NOT EXISTS eval_results (
  id TEXT PRIMARY KEY, case_id TEXT NOT NULL, agent_id TEXT NOT NULL, workspace_id TEXT NOT NULL, run_id TEXT,
  passed INTEGER NOT NULL, checks TEXT NOT NULL DEFAULT '[]', cost_usd REAL, playbook_hash TEXT NOT NULL,
  error TEXT, answer TEXT, calls TEXT, created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS eval_results_case ON eval_results (workspace_id, case_id, created_at DESC);
`);

export type CaseProblem = { file: string; errors: string[] };
let toolNames: string[] | null = null;
/** Reads every test file. A file that cannot be read or is not a valid test is listed with what is wrong; it never stops the others. */
export function loadCases(dir: string = EVALS_DIR): { cases: TestCase[]; problems: CaseProblem[] } {
  const cases: TestCase[] = []; const problems: CaseProblem[] = [];
  if (!existsSync(dir)) return { cases, problems };
  const agents = AGENTS.map((a) => a.id); toolNames ??= agencyToolNames();
  for (const folder of readdirSync(dir).sort()) {
    if (!statSync(join(dir, folder)).isDirectory()) continue;
    for (const name of readdirSync(join(dir, folder)).filter((f) => f.endsWith('.json')).sort()) {
      const file = `${folder}/${name}`;
      let raw: unknown;
      try { raw = JSON.parse(readFileSync(join(dir, folder, name), 'utf8').replace(/^﻿/, '')); }
      catch (e: any) { problems.push({ file, errors: [`The file is not valid JSON: ${e.message}`] }); continue; }
      // Keep old case identifiers so that the test history remains accessible.
      const r = validateCase(raw, methodOwner(folder), name.replace(/\.json$/, ''), agents, toolNames);
      if (r.ok) cases.push({...r.case,id:folder+'/'+r.case.slug}); else problems.push({ file, errors: r.errors });
    }
  }
  return { cases, problems };
}

/** The fingerprint of an agent's instructions as they are now. */
const codexRules = readFileSync(join(ROOT, 'server', 'agency-codex.md'), 'utf8');
export const hashFor = (agentId: string) => {
  const a=agentById(agentId);
  if(!a)return '';
  const methods=methodFingerprint(agentId);
  return instructionsHash(a,[OPERATING_RULES,codexRules,skillInstructions(a.skills),
    ...(a.production?[a.production]:[]),...(a.kind==='builder'?[ASSET_PLAYBOOK]:[]),
    ...(methods.length>1?[JSON.stringify(methods)]:[])].join('\n\n'));
};
export const caseHash = (c: TestCase, method = hashFor(c.agent_id)) =>
  instructionsHash({playbook:method}, JSON.stringify([c.situation,c.limits,c.review,c.checks]));

export type EvalDeps = {
  run: (o: { wsId: string; agentId: string; test: { case_id: string; title: string; situation: string; limits?: Record<string, number>; review?: string } }) => Promise<TestOutcome>;
  judge: (prompt: string, runId?: string) => Promise<{ verdicts: JudgeVerdict[]; cost: number | null }>;
};
const LIVE: EvalDeps = { run: runTest, judge: askJudge };

/** Runs one test and keeps its result. `deps` is replaced by stubs in the module tests, so they start no model run. */
export async function runCase(wsId: string, c: TestCase, deps: EvalDeps = LIVE) {
  // Taken before the run: the result belongs to the instructions the agent was given, even if a file changes meanwhile.
  const hash = caseHash(c);
  const out = await deps.run({ wsId, agentId: c.agent_id, test: { case_id: c.id, title: c.title, situation: c.situation, limits: c.limits, review: c.review } });
  const judged = evaluateChecks(c.checks, out);
  let cost = out.cost ?? null;
  const nothing = !out.answer && !out.calls.length;
  const questions = c.checks.flatMap((check, index) => 'judge' in check ? [{ index: index + 1, question: check.judge }] : []);
  let verdicts: JudgeVerdict[] = [];
  let judgeError = '';
  if (questions.length && !nothing) {
    try {
      const j = await deps.judge(judgePrompt(c.situation, out, questions), out.runId);
      verdicts = j.verdicts;
      if (j.cost) cost = (cost ?? 0) + j.cost;
    } catch (e: any) { judgeError = String(e?.message ?? e).slice(0, 200); }
  }
  const checks: CheckResult[] = c.checks.map((check, index) => {
    const done = judged[index];
    if (done) return done;
    const replies = verdicts.filter(result => result.index === index + 1);
    const verdict = replies.length === 1 ? replies[0] : undefined;
    const evidence = nothing ? 'The agent gave no answer to judge.' : judgeError ? `The judging model could not be asked: ${judgeError}`
      : verdict ? `The judging model said ${verdict.passed ? 'yes' : 'no'}: ${verdict.why}` : 'The judging model did not return one verdict for this criterion.';
    return { label: check.label, kind: 'judge', judge: true, passed: verdict?.passed === true, evidence };
  });
  const finished = out.status === 'succeeded';
  const error = finished ? null : out.error || (out.status === 'cancelled' ? 'The test was stopped.' : 'The test run did not finish.');
  const id = uid('ev');
  exec('INSERT INTO eval_results (id, case_id, agent_id, workspace_id, run_id, passed, checks, cost_usd, playbook_hash, error, answer, calls, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)',
    id, c.id, c.agent_id, wsId, out.runId || null, finished && checks.every((k) => k.passed), JSON.stringify(checks), cost, hash, error, out.answer ?? '', JSON.stringify(out.calls ?? []), now());
  return resultOut(one('SELECT * FROM eval_results WHERE id = ?', id));
}

const resultOut = (r: any, full = false) => ({ id: r.id, case_id: r.case_id, agent_id: r.agent_id, run_id: r.run_id, passed: !!r.passed, checks: J<CheckResult[]>(r.checks, []), cost_usd: r.cost_usd, error: r.error, created_at: r.created_at,
  ...(full ? { answer: r.answer ?? '', calls: J<any[]>(r.calls, []), playbook_hash: r.playbook_hash } : {}) });

// Tests that are waiting or running now, by workspace. Kept in memory: a restart ends them, as it ends every run.
const running = new Map<string, Set<string>>();
const busy = (wsId: string) => running.get(wsId) ?? running.set(wsId, new Set()).get(wsId)!;
const changed = (wsId: string) => bus.emit('event', { type: 'test', wsId, ts: now() });

/** Everything the Tests view shows for one workspace: each agent's tests with their last result, and the files that could not be used. */
export function listTests(wsId: string, dir: string = EVALS_DIR) {
  const { cases, problems } = loadCases(dir);
  const rows = all(`WITH ranked AS (
    SELECT id,case_id,agent_id,run_id,passed,checks,cost_usd,error,playbook_hash,created_at,
      row_number() OVER (PARTITION BY case_id,passed ORDER BY created_at DESC,rowid DESC) AS position, rowid AS seq
    FROM eval_results WHERE workspace_id = ?
  ) SELECT * FROM ranked WHERE position=1 ORDER BY created_at,seq`, wsId);
  const last: Record<string, any> = {}; const lastPass: Record<string, any> = {};
  for (const r of rows) { last[r.case_id] = r; if (r.passed) lastPass[r.case_id] = r; }
  const now_ = busy(wsId);
  const agents = AGENTS.map((a) => {
    const mine = cases.filter((c) => c.agent_id === a.id);
    if (!mine.length) return null;
    const hash = hashFor(a.id);
    const list = mine.map((c) => ({ id: c.id, title: c.title, why: c.why, checks: c.checks.map((k: any) => ({ label: k.label, judge: k.judge !== undefined })),
      last: last[c.id] ? resultOut(last[c.id]) : null, last_passed_at: lastPass[c.id]?.created_at ?? null,
      // The agent's instructions are not the ones this test last passed against, so the pass may no longer hold.
      changed: changedSincePass(lastPass[c.id]?.playbook_hash, caseHash(c,hash)),
      stale: !!last[c.id] && last[c.id].playbook_hash !== caseHash(c,hash), running: now_.has(c.id) }));
    const ran = list.filter((c) => c.last);
    return { agent_id: a.id, dept: a.dept, tests: list.length, ran: ran.length, passed: ran.filter((c) => c.last!.passed && !c.stale).length,
      stale: ran.filter(c => c.stale).length, failed: ran.filter(c => !c.stale && !c.last!.passed).length,
      last_at: ran.map((c) => c.last!.created_at).sort().at(-1) ?? null, changed: list.some((c) => c.changed), running: list.some((c) => c.running), cases: list };
  }).filter(Boolean);
  // Measured only: the average of what earlier tests in this workspace actually cost. Null until there is one.
  const cost = one('SELECT AVG(cost_usd) AS avg, COUNT(*) AS n FROM eval_results WHERE workspace_id = ? AND cost_usd IS NOT NULL', wsId);
  return { agents, problems, avg_cost_usd: cost.n ? cost.avg : null, costed: cost.n, total: cases.length };
}

/** Starts the given tests one after another (each also waits its turn in the engine's queue). Returns at once. */
function start(wsId: string, cases: TestCase[]) {
  const set = busy(wsId);
  for (const c of cases) set.add(c.id);
  changed(wsId);
  (async () => {
    for (const c of cases) {
      try { await runCase(wsId, c); } catch (e) { console.error('[tests]', c.id, (e as Error).message); }
      set.delete(c.id); changed(wsId);
    }
  })();
}

export function mountEvals(app: any, h: (fn: (req: any, res: any) => any) => any, err: (status: number, message: string) => Error, wsOr404: (id: string) => any) {
  app.get('/api/ws/:ws/tests', h((req: any) => listTests(wsOr404(req.params.ws).id)));
  app.post('/api/ws/:ws/tests/run', h((req: any) => {
    const w = wsOr404(req.params.ws);
    const c = loadCases().cases.find((x) => x.id === String(req.body?.case_id ?? ''));
    if (!c) throw err(404, 'That test was not found. Its file may have been renamed or have a mistake in it.');
    if (busy(w.id).has(c.id)) throw err(409, 'This test is already running.');
    start(w.id, [c]);
    return { started: 1 };
  }));
  app.post('/api/ws/:ws/tests/agents/:agent/run', h((req: any) => {
    const w = wsOr404(req.params.ws);
    if (!agentById(req.params.agent)) throw err(404, 'Unknown agent.');
    const todo = loadCases().cases.filter((c) => c.agent_id === req.params.agent && !busy(w.id).has(c.id));
    if (!todo.length) throw err(409, 'This agent has no test to start: it has none, or they are already running.');
    start(w.id, todo);
    return { started: todo.length };
  }));
  app.get('/api/tests/results/:id', h((req: any) => {
    const r = one('SELECT * FROM eval_results WHERE id = ?', req.params.id);
    if (!r) throw err(404, 'Result not found.');
    const c = loadCases().cases.find((x) => x.id === r.case_id);
    return { ...resultOut(r, true), title: c?.title ?? r.case_id, why: c?.why ?? null, situation: c?.situation ?? null, changed: !!r.passed && (!c || changedSincePass(r.playbook_hash, caseHash(c))) };
  }));
}
