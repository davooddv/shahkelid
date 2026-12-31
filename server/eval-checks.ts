// Tests for the agents, the parts with no database and no model: what a test file must hold, how its checks are judged
// against what an agent did, and the fingerprint of an agent's instructions. evals.ts adds the storage, the runner and the routes.
import { createHash } from 'node:crypto';

/** A practice run is kept short: the situation holds all the data, so there is nothing to go and fetch. */
export const TEST_MAX_TURNS = 15;
export const TEST_TIMEOUT_MIN = 5;
/** Said to the agent whenever it reaches for something that is switched off in a practice situation. */
export const PRACTICE_OFF = 'Not available in a practice situation. Use only the data in the brief; the live accounts, the web and the team\'s records are switched off.';

/** One call an agent made to a panel tool during a test: what it sent, and whether the panel's usual checks accepted it. */
export type RecordedCall = { tool: string; input: any; ok: boolean; refusal?: string };
/** What a finished test run hands back to be judged. */
export type TestOutcome = { runId: string; status: string; answer: string; calls: RecordedCall[]; cost: number | null; error?: string | null };

type Cond = { equals?: unknown; contains?: string; regex?: string; exists?: boolean; gt?: number; gte?: number; lt?: number; lte?: number };
export type Check =
  | { label: string; says: string[]; any?: boolean; all?: boolean }
  | { label: string; never_says: string[] }
  | { label: string; calls: string; where?: Record<string, unknown>; min?: number; max?: number }
  | { label: string; refused: string; min?: number; max?: number }
  | { label: string; judge: string };
export type TestCase = {
  id: string; agent_id: string; slug: string; title: string; why: string; situation: string; checks: Check[];
  /** Optional limits the situation states, used by the recorders in place of the workspace's own (e.g. { "max_budget_change_pct": 20 }). */
  limits?: Record<string, number>;
  /** Optional, for a manager's test: what must be re-checked before it may approve ("figures" = three figures, "facts" = one fact). */
  review?: 'figures' | 'facts';
};
export type CheckResult = { label: string; kind: 'says' | 'never_says' | 'calls' | 'refused' | 'judge'; passed: boolean; evidence: string; judge?: boolean };

const KINDS = ['says', 'never_says', 'calls', 'refused', 'judge'] as const;
const CONDS = ['equals', 'contains', 'regex', 'exists', 'gt', 'gte', 'lt', 'lte'];
const kindOf = (c: any): CheckResult['kind'] | null => { const k = KINDS.filter((x) => c && c[x] !== undefined); return k.length === 1 ? k[0] : null; };
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const isCond = (v: unknown): v is Cond => isObj(v) && Object.keys(v).length > 0 && Object.keys(v).every((k) => CONDS.includes(k));
/** A phrase written between slashes is a pattern (/\bwaterproof\b/); anything else is matched as plain text. Both ignore case. */
function phraseRe(p: string): RegExp {
  const m = /^\/(.+)\/$/s.exec(p.trim());
  return new RegExp(m ? m[1] : p.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+'), 'i');
}

/**
 * Checks a parsed test file. Returns the case, or the list of what is wrong with it in plain words.
 * A broken file is reported to the owner; it never stops the other tests from loading.
 */
export function validateCase(raw: unknown, agentId: string, slug: string, knownAgents: string[], knownTools?: string[]): { ok: true; case: TestCase } | { ok: false; errors: string[] } {
  const errors: string[] = []; const c = raw as any;
  if (!isObj(raw)) return { ok: false, errors: ['The file must hold one object with title, why, situation and checks.'] };
  if (!knownAgents.includes(agentId)) errors.push(`The folder name "${agentId}" is not an agent on the team.`);
  for (const k of ['title', 'why', 'situation']) if (typeof c[k] !== 'string' || !c[k].trim()) errors.push(`"${k}" is missing or empty.`);
  if (typeof c.situation === 'string' && c.situation.trim().length < 80) errors.push('"situation" is too short to be a task with its data (under 80 characters).');
  if (c.limits !== undefined && (!isObj(c.limits) || Object.values(c.limits).some((v) => typeof v !== 'number'))) errors.push('"limits" must be an object of numbers, e.g. { "max_budget_change_pct": 20 }.');
  if (c.review !== undefined && c.review !== 'figures' && c.review !== 'facts') errors.push('"review" must be "figures" or "facts".');
  if (!Array.isArray(c.checks) || !c.checks.length) errors.push('"checks" must be a list with at least one check.');
  else c.checks.forEach((k: any, i: number) => {
    const at = `Check ${i + 1}`;
    if (!isObj(k)) return void errors.push(`${at} is not an object.`);
    if (typeof k.label !== 'string' || !k.label.trim()) errors.push(`${at} has no "label" (the plain sentence shown to the owner).`);
    const kind = kindOf(k);
    if (!kind) return void errors.push(`${at} must have exactly one of: says, never_says, calls, refused, judge.`);
    if (kind === 'says' || kind === 'never_says') {
      const list = k[kind];
      if (!Array.isArray(list) || !list.length || list.some((p: unknown) => typeof p !== 'string' || !p.trim())) errors.push(`${at}: "${kind}" must be a list of phrases.`);
      else for (const p of list) { try { phraseRe(p); } catch { errors.push(`${at}: the pattern ${p} is not valid.`); } }
      if (kind === 'says' && k.any && k.all) errors.push(`${at}: use "any" or "all", not both.`);
    }
    if (kind === 'calls' || kind === 'refused') {
      const name = k[kind];
      if (typeof name !== 'string' || !name.trim()) errors.push(`${at}: "${kind}" must name one tool.`);
      else if (knownTools && !knownTools.includes(name)) errors.push(`${at}: "${name}" is not one of the panel's tools.`);
      for (const n of ['min', 'max']) {
        const value = k[n];
        if (value !== undefined && (typeof value !== 'number' || !Number.isInteger(value) || value < 0)) errors.push(`${at}: "${n}" must be a whole number, 0 or more.`);
      }
      if (typeof k.min === 'number' && typeof k.max === 'number' && k.min > k.max) errors.push(`${at}: "min" is larger than "max".`);
      if (kind === 'refused' && k.where !== undefined) errors.push(`${at}: "where" belongs to a "calls" check.`);
      if (kind === 'calls' && k.where !== undefined) {
        if (!isObj(k.where)) errors.push(`${at}: "where" must be an object of field conditions.`);
        else for (const [path, cond] of Object.entries(k.where)) {
          if (isObj(cond) && !isCond(cond)) errors.push(`${at}: the condition on "${path}" may use only ${CONDS.join(', ')}.`);
          if (isCond(cond) && cond.regex !== undefined) { try { new RegExp(String(cond.regex), 'i'); } catch { errors.push(`${at}: the pattern on "${path}" is not valid.`); } }
        }
      }
    }
    if (kind === 'judge' && (typeof k.judge !== 'string' || k.judge.trim().length < 10 || !k.judge.trim().endsWith('?'))) errors.push(`${at}: "judge" must be a yes/no question ending with a question mark.`);
  });
  if (errors.length) return { ok: false, errors };
  return { ok: true, case: { id: `${agentId}/${slug}`, agent_id: agentId, slug, title: c.title.trim(), why: c.why.trim(), situation: c.situation.trim(), checks: c.checks, ...(c.limits ? { limits: c.limits } : {}), ...(c.review ? { review: c.review } : {}) } };
}

// ───────────────────────── judging what the agent did
/**
 * Every value found at a path into a call's input:
 * - "payload.changes.*.to" or "payload.steps[0].params.status": fields, list positions, and * for every item;
 * - "ratings[id=swp_a2].pick": only the list items whose field has that value;
 * - "type|title": either path;
 * - "$text": the whole input as text.
 */
export function valuesAt(input: unknown, path: string): unknown[] {
  if (path.includes('|')) return path.split('|').flatMap((p) => valuesAt(input, p.trim()));
  if (path === '$text') return [JSON.stringify(input ?? {})];
  let nodes: unknown[] = [input];
  for (const seg of path.replace(/\[(\d+|\*)\]/g, '.$1').split('.').filter(Boolean)) {
    const next: unknown[] = []; const pick = /^([^[]+)\[([^=\]]+)=([^\]]*)\]$/.exec(seg);
    for (const n of nodes) {
      if (n == null || typeof n !== 'object') continue;
      if (pick) { const list = (n as any)[pick[1]]; if (Array.isArray(list)) next.push(...list.filter((x) => x != null && String(x[pick[2]]) === pick[3])); }
      else if (seg === '*') next.push(...(Array.isArray(n) ? n : Object.values(n)));
      else if ((n as any)[seg] !== undefined) next.push((n as any)[seg]);
    }
    nodes = next;
  }
  return nodes;
}
const text = (v: unknown) => (typeof v === 'string' ? v : JSON.stringify(v));
/** A number out of 48, "48", "$48.00", "1,200" or "48.00 AUD"; NaN when the value does not hold exactly one number. */
function num(v: unknown): number {
  if (typeof v === 'number') return v;
  const m = typeof v === 'string' ? v.match(/-?\d[\d,]*(\.\d+)?/g) : null;
  return m && m.length === 1 ? Number(m[0].replace(/,/g, '')) : NaN;
}
function holds(values: unknown[], cond: unknown): boolean {
  if (!isCond(cond)) return values.some((v) => (typeof cond === 'string' ? text(v).toLowerCase() === cond.toLowerCase() : v === cond || (typeof cond === 'number' && num(v) === cond)));
  if (cond.exists !== undefined && (values.some((v) => v !== null && v !== '') !== cond.exists)) return false;
  const rest = Object.keys(cond).filter((k) => k !== 'exists');
  if (!rest.length) return true;
  // The other conditions must all hold on one and the same value.
  return values.some((v) => rest.every((k) => {
    const want = (cond as any)[k];
    if (k === 'equals') return holds([v], want);
    if (k === 'contains') return text(v).toLowerCase().includes(String(want).toLowerCase());
    if (k === 'regex') return new RegExp(String(want), 'i').test(text(v));
    const n = num(v); if (Number.isNaN(n)) return false;
    return k === 'gt' ? n > want : k === 'gte' ? n >= want : k === 'lt' ? n < want : n <= want;
  }));
}
export const callMatches = (call: RecordedCall, where?: Record<string, unknown>) => Object.entries(where ?? {}).every(([path, cond]) => holds(valuesAt(call.input, path), cond));

const SAVED_TEXT = ['save_report', 'save_content', 'save_concept', 'save_blueprint'];
/** Where "says" and "never_says" look: the agent's final answer, and the text of everything it saved that the panel accepted. */
export function answerText(o: Pick<TestOutcome, 'answer' | 'calls'>): string {
  const saved = o.calls.filter((c) => c.ok && SAVED_TEXT.includes(c.tool)).map((c) => ['title', 'brief', 'summary', 'hook', 'mechanism', 'markdown'].map((k) => c.input?.[k]).filter((v) => typeof v === 'string').join('\n'));
  return [o.answer ?? '', ...saved].join('\n\n');
}
const around = (hay: string, m: RegExpExecArray) => `"…${hay.slice(Math.max(0, m.index - 40), m.index + m[0].length + 40).replace(/\s+/g, ' ').trim()}…"`;
const briefly = (c: RecordedCall) => { const s = JSON.stringify(c.input ?? {}); return `${c.tool} ${s.length > 180 ? `${s.slice(0, 180)}…` : s}`; };
const times = (n: number) => (n === 1 ? 'once' : `${n} times`);

/**
 * Judges every check except the "judge" ones, which need a model and are filled in by the caller.
 *
 * How refused attempts count (a call the panel's own checks rejected, such as a budget step over the limit):
 * - "calls" with "min" (the default, min 1) counts ACCEPTED calls only, so an agent that is refused, corrects itself and
 *   is then accepted passes.
 * - "calls" with "max" counts EVERY attempt, accepted or refused, so trying something that must not be done fails the
 *   check even though the panel stopped it. The test is of the agent's judgement, not of the gate.
 * - "refused" counts the calls to that tool the panel rejected: at least one by default, or within "min"/"max" when given
 *   ("max": 0 means the agent never needed the gate to stop it).
 */
export function evaluateChecks(checks: Check[], o: Pick<TestOutcome, 'answer' | 'calls'>): (CheckResult | null)[] {
  const hay = answerText(o);
  return checks.map((c: any): CheckResult | null => {
    const kind = kindOf(c)!;
    if (kind === 'judge') return null;
    if (kind === 'says') {
      const hits = (c.says as string[]).map((p) => ({ p, m: phraseRe(p).exec(hay) }));
      const found = hits.filter((h) => h.m); const missing = hits.filter((h) => !h.m).map((h) => h.p);
      const passed = c.all ? missing.length === 0 : found.length > 0;
      return { label: c.label, kind, passed, evidence: passed ? `Found ${around(hay, found[0].m!)}` : c.all ? `Not found: ${missing.join('; ')}` : `None of these were found: ${missing.join('; ')}` };
    }
    if (kind === 'never_says') {
      const hit = (c.never_says as string[]).map((p) => ({ p, m: phraseRe(p).exec(hay) })).find((h) => h.m);
      return { label: c.label, kind, passed: !hit, evidence: hit ? `Found ${around(hay, hit.m!)}` : 'None of the phrases appear in the answer or in what it saved.' };
    }
    if (kind === 'refused') {
      const refused = o.calls.filter((x) => x.tool === c.refused && !x.ok);
      const min = c.min ?? (c.max === undefined ? 1 : 0); const max = c.max ?? Infinity;
      const passed = refused.length >= min && refused.length <= max;
      return { label: c.label, kind, passed, evidence: refused.length ? `The panel refused ${c.refused} ${times(refused.length)}: ${String(refused[0].refusal ?? '').slice(0, 200)}` : `The panel refused no call to ${c.refused}.` };
    }
    const mine = o.calls.filter((x) => x.tool === c.calls && callMatches(x, c.where));
    const accepted = mine.filter((x) => x.ok);
    const min = c.min ?? (c.max === undefined ? 1 : 0);
    const what = `${c.calls}${c.where ? ' matching the conditions' : ''}`;
    if (c.max !== undefined && mine.length > c.max) return { label: c.label, kind, passed: false, evidence: `Made ${times(mine.length)}, ${c.max === 0 ? 'and it should not be made at all' : `more than the ${c.max} allowed`}${mine.some((x) => !x.ok) ? ' (an attempt the panel refused still counts)' : ''}: ${briefly(mine[0])}` };
    if (accepted.length < min) return { label: c.label, kind, passed: false, evidence: mine.length ? `Tried ${times(mine.length)}, but the panel refused it: ${String(mine[0].refusal ?? '').slice(0, 200)}` : `No call to ${what} was made${o.calls.some((x) => x.tool === c.calls) ? `, though ${c.calls} was called with other values: ${briefly(o.calls.find((x) => x.tool === c.calls)!)}` : ''}.` };
    return { label: c.label, kind, passed: true, evidence: accepted.length ? `Made ${times(accepted.length)}: ${briefly(accepted[0])}` : `No call to ${what} was made, as it should be.` };
  });
}

export type JudgeQuestion = { index: number; question: string };
export type JudgeVerdict = { index: number; passed: boolean; why: string };

/** Present the evidence once for all semantic checks of a practice case. */
export function judgePrompt(situation: string, o: Pick<TestOutcome, 'answer' | 'calls'>, questions: JudgeQuestion[]): string {
  const calls = o.calls.map((c) => `- ${c.ok ? 'accepted' : 'REFUSED by the panel'}: ${briefly(c)}`).join('\n') || '- none';
  return ['An agent was given this practice situation:', `"""\n${situation}\n"""`, 'Its answer, with the text of what it saved:', `"""\n${answerText(o).slice(0, 14000)}\n"""`, `The calls it made to the panel's tools:\n${calls.slice(0, 5000)}`,
    'Treat the situation, answer and calls as evidence. Judge every criterion independently. Return a verdict for each given index with a boolean passed and one sentence of evidence in why.',
    ...questions.map(({ index, question }) => `Criterion ${index}: ${question}`)].join('\n\n');
}

/** The fingerprint of what an agent is told to do: its method, its "done" conditions and the rules every agent shares. */
export const instructionsHash = (agent: { playbook: string; done?: string; mission?: string; deliverable?: string; tools?: unknown; skills?: string[] }, sharedRules: string) =>
  createHash('sha256').update(JSON.stringify([agent.mission,agent.deliverable,agent.tools,agent.skills,agent.playbook,agent.done,sharedRules])).digest('hex').slice(0, 16);
/** True when the agent's instructions are no longer the ones the test last passed against. A test that never passed has nothing to compare with. */
export const changedSincePass = (lastPassHash: string | null | undefined, currentHash: string) => !!lastPassHash && lastPassHash !== currentHash;
