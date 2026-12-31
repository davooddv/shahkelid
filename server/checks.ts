// Checks made in code on a proposed change, shared by propose_action (an agent queues it) and the edit route (the owner
// changes it before approving), plus the rules for which parts of a payload the owner may edit.
import { all, one } from './db.ts';
import { budgetGuard, META_APPROVAL_WRITES } from './policy.ts';
import { embedWelcome } from './new-ads.ts';
import { metaCents, metaExecutionSteps } from './meta-execution.ts';
import { isDailyAdsCheck } from './registry.ts';
import { editReduces } from './google-edits.ts';

/** Uninspected files belong in a blocker report. A catalogue entry needs a source and measured media. */
export function newAssetProblem(a: {source_url?:string; local_path?:string; platform_ref?:string; mime?:string; width?:number; height?:number; duration_s?:number}) {
  const dimension = (n: unknown) => typeof n === 'number' && Number.isSafeInteger(n) && n > 0;
  const mime = String(a.mime ?? '').trim().toLowerCase();
  if (![a.source_url,a.local_path,a.platform_ref].some(v=>typeof v === 'string' && v.trim()) ||
      !/^(?:image|video)\/[a-z0-9.+-]+$/.test(mime) || !dimension(a.width) || !dimension(a.height) ||
      (mime.startsWith('video/') && !(Number.isFinite(a.duration_s) && a.duration_s! > 0)))
    return 'Register an inspected file with a source, MIME type, measured width and height, and video duration when applicable. Report inaccessible files only in save_report.';
  return null;
}

// ───────────────────────── what a change is meant to do, and how that is checked later
export type Expectation = {
  expect: string; review_on: string; reverse_if: string;
  measure: { name: string; current_value: string; date_range: string; source: string; direction: 'up' | 'down' | 'hold' };
  target?: { value: string; derivation: string };
};
/** Days a change runs before it is judged: the shortest windows the playbooks already use (Meta: about 7 days after an edit; Google Ads and pages: two weeks). */
export const MIN_REVIEW_DAYS: Record<string, number> = { meta: 7, google_ads: 14, website: 14, content: 14 };
const NEW_BUILD = /^(create|duplicate|upload|publish|build|register|new)[_-]|structure|blueprint/i;
/** True for a change to a live ad account or page; false for a new build, which starts paused or unpublished and has nothing to compare with. */
export const changesLive = (platform: string, type: string) => ['meta', 'google_ads', 'website', 'content'].includes(platform) && !NEW_BUILD.test(type);
export const today = () => new Date().toISOString().slice(0, 10); // the same day get_context gives the agent
export const addDays = (isoDay: string, n: number) => { const d = new Date(`${isoDay.slice(0, 10)}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };

/** The settings a payload touches, so a waiting change of one setting does not hold up another. Empty when it cannot be told. */
export function touched(p: any): string[] {
  const e = p?.google_edit, name = (f: unknown) => /budget/i.test(String(f)) ? 'budget' : String(f ?? '').trim().toLowerCase();
  if (e?.kind) return [e.kind === 'status' ? 'status:' + e.level : e.kind === 'shared_budget' ? 'budget' : e.kind];
  if (p?.google_keywords) return ['keywords'];
  return Array.isArray(p?.changes) ? p.changes.map((c: any) => name(c?.field)).filter(Boolean) : [];
}
/** What is missing or wrong in a proposal's own result check, in words the agent can act on; null when it is complete (or not needed and not given). */
export function expectationProblem(platform: string, type: string, e?: Partial<Expectation> | null): string | null {
  const need = changesLive(platform, type);
  if (!e || !(e.expect || e.measure || e.review_on || e.reverse_if || e.target)) return need ? 'This action changes something that is live, so it must say how its result will be checked. Missing: expect (one sentence: what should change, and in which measured figure); measure (name, current_value, date_range, source, direction); review_on (the date to check it, YYYY-MM-DD); reverse_if (the condition that would make you undo it). Fill them from figures read in this run and propose again.' : null;
  const m: Record<string, any> = e.measure ?? {}; const missing: string[] = [];
  if (!e.expect?.trim()) missing.push('expect (one sentence: what should change, and in which measured figure)');
  if (!e.measure) missing.push('measure (name, current_value, date_range, source, direction)');
  else for (const k of ['name', 'current_value', 'date_range', 'source', 'direction']) if (!String(m[k] ?? '').trim()) missing.push(`measure.${k}`);
  if (!e.review_on) missing.push('review_on (the date to check it, YYYY-MM-DD)');
  if (!e.reverse_if?.trim()) missing.push('reverse_if (the condition that would make you undo it)');
  if (missing.length) return `The result check is incomplete. Missing: ${missing.join('; ')}. Fill them from figures read in this run and propose again.`;
  // Human-readable measurements may use local decimal digits. API amounts and dates stay strict.
  const hasDigit = /\p{Decimal_Number}/u;
  if (!hasDigit.test(m.current_value)) return 'measure.current_value must be the figure as it stands now, read in this run (a number with its unit, such as the spend or results of the period). A status such as ACTIVE is not a figure: put the spend there and propose again. If the figure cannot be read, say so in the report; a change whose result cannot be checked is not proposed.';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(e.review_on!) || Number.isNaN(Date.parse(e.review_on!)) || addDays(e.review_on!,0) !== e.review_on) return 'review_on must be a valid date written as YYYY-MM-DD.';
  const min = MIN_REVIEW_DAYS[platform] ?? 7; const earliest = addDays(today(), min);
  if (e.review_on! < earliest) return `review_on ${e.review_on} is too soon: a change on this platform runs at least ${min} days before it is judged, so the earliest date is ${earliest}.`;
  if (e.review_on! > addDays(today(), 90)) return 'review_on is more than 90 days away. Give the first date on which the result can be judged.';
  if (e.target && (!hasDigit.test(e.target.value ?? '') || String(e.target.derivation ?? '').trim().length < 30 || !hasDigit.test(e.target.derivation)))
    return 'A numeric target is allowed only when it is worked out from this account\'s own measured figures, with the working written out in target.derivation (the figures, their dates and the arithmetic). Otherwise leave target out and give the direction only.';
  return null;
}

// ───────────────────────── the gate
export type Proposal = {
  wsId: string; platform: string; type: string; title: string; payload: any; reduction_check?: any;
  pipelineRunId?: string | null; guardrails?: Record<string, any>; expectation?: Partial<Expectation> | null;
};
/** Meta create and edit calls carry budgets in cents (policy.ts reads them the same way), so a step's daily budget is compared with the workspace cap as cents. */
function stepBudgetOverCap(a: Proposal): string | null {
  const cap = Number(a.guardrails?.max_daily_budget);
  if (a.platform !== 'meta' || !(cap > 0)) return null;
  const seen = (node: any, depth: number): number | null => {
    if (!node || typeof node !== 'object' || depth > 6) return null;
    for (const [k, v] of Object.entries(node)) {
      if (/^(campaign_)?daily_budget$/.test(k) && Number.isFinite(Number(v)) && Number(v) / 100 > cap) return Number(v) / 100;
      if (k === 'fields' && typeof v === 'string') {
        try { const over = seen(JSON.parse(v), depth + 1); if (over != null) return over; } catch { /* malformed commands fail validation */ }
      }
      const inner = typeof v === 'object' ? seen(v, depth + 1) : null;
      if (inner != null) return inner;
    }
    return null;
  };
  for (const s of Array.isArray(a.payload?.steps) ? a.payload.steps : []) { const over = seen(s?.params, 0); if (over != null) return `A daily budget of ${over} is above the workspace limit of ${cap} per day for one campaign.`; }
  return null;
}
/**
 * Every check a change passes before it may wait for the owner. Returns the reason for refusing, or null.
 * "propose": an agent is queuing it. "edit": the owner changed the payload before approving. The checks that rest on the
 * state of the queue (another change waiting on the same entity, a tracking fix in the same cycle, the daily check that
 * queues nothing) and on fields the owner cannot edit (the result check) run only when proposing; an older action that
 * carries no reduction evidence is not asked for it at edit time.
 */
export function proposalChecks(a: Proposal, stage: 'propose' | 'edit'): string | null {
  const queuing = stage === 'propose';
  // An initial paused state is distinct from a request to pause an existing ad.
  let title = a.title;
  if (/^(create_(?:keywords|campaign(?:_structure)?|ad(?:_set|_from_drive)?|responsive_search_ad)|duplicate_structure)$/.test(a.type) &&
      /^(?:create|build|copy|duplicate|add)\b/i.test(title)) title = title.replace(/\bpaused\b/gi, '');
  // Restoring eligibility removes a directive, not a page. Keep all other title clauses for the loss check.
  if (a.platform === 'website' && a.payload?.execution === 'manual')
    title = title.replace(/^(?:remove|clear|strip)\s+(?:(?:the|both|only|two|all|unintended|erroneous|existing)\s+)*["'`]?noindex["'`]?(?:\s+(?:directives?|tags?|tokens?|rules?))?\s+(?:from|on|for)\s+/i, '');
  // In the title of a new build "paused" describes the new campaign. "Pause" still means stopping something.
  if (a.type === 'create_campaign_structure') title = title.replace(/\bpaused\b/gi, '');
  const paid = a.platform === 'meta' || a.platform === 'google_ads';
  const changes = Array.isArray(a.payload?.changes) ? a.payload.changes : [];
  const cut = paid && changes.some((change: any) => /budget/i.test(change?.field) &&
    Number(String(change.to).replaceAll(',','')) < Number(String(change.from).replaceAll(',','')));
  const pause = paid && (a.type === 'pause_entity' || a.type === 'pause_keywords' || changes.some((change: any) => change?.field === 'status' && change.to === 'PAUSED' && change.from));
  const edit = a.platform === 'google_ads' ? a.payload?.google_edit : null;
  // A typed edit says itself whether it takes something away; a title such as "Switch on 3 paused keywords" does not.
  const reducing = edit ? editReduces(edit) : cut || pause || a.type !== 'activate_entity' && /pause|switch.?off|turn.?off|\bcut\b|lower|reduc|decreas|remov|delet|noindex|de-?index|redirect|merge|consolidat/i.test(`${a.type} ${title}`)
    && !/pixel|tracking|duplicate (event|purchase|firing)|dedup|\btag\b/i.test(a.title); // repairing how a conversion is recorded is not a reduction
  const c = a.reduction_check;
  if (reducing && (queuing || c || cut || pause)) {
    if (!c) return 'This action reduces or removes something, so reduction_check is required. Fill it from data read in this run.';
    const entityId = a.payload?.entity?.id ?? '';
    if (queuing && entityId) {
      const pending = all("SELECT id, title, status, payload FROM actions WHERE workspace_id = ? AND platform = ? AND status IN ('proposed', 'approved', 'executing') AND CAST(json_extract(payload,'$.entity.id') AS TEXT) = ?", a.wsId, a.platform, String(entityId))
        // The owner may ask for a second, different setting while the first still waits: its live value is not in question.
        .filter(row => { if (c.ground !== 'owner_request') return true; const now = touched(a.payload), waiting = touched(JSON.parse(row.payload || '{}')); return !now.length || !waiting.length || now.some(k => waiting.includes(k)); });
      if (pending.length) return `An earlier change to this entity has not been applied: "${pending[0].title}" (${pending[0].id}) is ${pending[0].status === 'proposed' ? 'still waiting for the owner\'s decision; it is not approved' : 'approved but not applied yet'}. Do not stack a second change on a value that is not live. If your new judgement replaces a waiting proposal, withdraw that one with withdraw_action and propose once from the live value; otherwise report that it still waits.`;
    }
    if (!c.live_value_read_this_run) return 'Read the current status or budget from the platform in this run and use that as the "from" value. A value from an earlier report or an unapplied proposal is not the live value.';
    // Arithmetic the code can check: with no results there is no cost per result.
    if (c.entity_goal_results === 0 && c.entity_cost_per_goal != null) return 'reduction_check gives 0 results and a cost per result. With no results there is no cost per result: give entity_cost_per_goal as null.';
    if (c.ground === 'performance') {
      const trackingFix = queuing && a.pipelineRunId ? all("SELECT a.title FROM actions a JOIN runs r ON r.id = a.run_id WHERE r.pipeline_run_id = ? AND a.status = 'proposed' AND (a.type LIKE '%technical%' OR a.type LIKE '%tracking%') AND (a.title LIKE '%pixel%' OR a.title LIKE '%tracking%' OR a.title LIKE '%conversion%' OR a.title LIKE '%event%' OR a.title LIKE '%tag%')", a.pipelineRunId) : [];
      if (!c.measurement_trusted || trackingFix.length) return `The conversion this judgement rests on is not trusted in this cycle${trackingFix.length ? ` (a tracking fix is queued: "${trackingFix[0].title}")` : ''}. Propose the tracking fix only, and hold every performance-based pause or cut until the numbers can be trusted. Say so in the report.`;
      const need = Math.max(28, Math.ceil(2 * (c.sales_cycle_days || 0)));
      if (c.window_days < need) return `A ${c.window_days}-day window is too short to judge this: use at least ${need} days (28, or twice the usual time from click to the conversion, whichever is longer). Read that window and judge again; the answer may change.`;
      if (paid && c.entity_cost_per_goal != null && c.parent_cost_per_goal != null && c.entity_cost_per_goal <= c.parent_cost_per_goal * 1.1)
        return `This entity produces what its campaign optimises for at ${c.entity_cost_per_goal} against ${c.parent_cost_per_goal} for its parent: it is one of the better performers on that goal, so reducing it is not allowed on performance grounds. If the concern is what happens after the lead (sales, quality), the lever is the optimisation event, the signals sent back from the sales process, or a controlled test, not removing an ad that delivers the goal cheaply. Put that in the report instead.`;
      if (paid && c.share_of_parent_spend_pct >= 25 && /pause|switch.?off|turn.?off|remov/i.test(`${a.type} ${a.title}`))
        return `The delivery system gives this entity ${c.share_of_parent_spend_pct}% of its parent's spend, which means the system predicts it performs best for the optimisation goal. Conversions credited to single ads do not show what an ad contributes to the others. Do not propose pausing a leading entity; if you believe it harms results, propose the platform's A/B test with a decision rule and a date.`;
    }
    if (/^ad$/i.test(a.payload?.entity?.level ?? '') && c.remaining_active < 2 && c.ground !== 'broken') return 'This would leave fewer than two active ads in the ad set. Propose the replacement ad first, and the pause together with it.';
  }
  // The daily checks report only; changes belong to the full review.
  if (queuing && a.pipelineRunId && isDailyAdsCheck(one('SELECT pipeline_id FROM pipeline_runs WHERE id = ?', a.pipelineRunId)?.pipeline_id))
    return 'The daily check never changes anything. Name the item in your report and say that the full performance review should look at it.';
  const over = budgetGuard({ platform: a.platform, type: a.type, payload: a.payload }, a.guardrails ?? {}) ?? stepBudgetOverCap(a);
  if (over) return over;
  const missing = queuing ? expectationProblem(a.platform, a.type, a.expectation) : null;
  if (missing) return missing;
  if (a.platform === 'meta' && a.payload?.execution === 'api' && !metaExecutionSteps(a.payload, undefined, a.type).length) {
    const steps=Array.isArray(a.payload.steps)?a.payload.steps:[];
    const accounts=steps.map((s:any)=>String(s?.params?.ad_account_id??'').replace(/^act_/,''));
    const index=accounts.findIndex((id:string)=>!/^\d+$/.test(id));
    if(index>=0)return `Step ${index+1} needs params.ad_account_id. Include the same verified account digits on every step, including child ads. No action was saved.`;
    if(new Set(accounts).size>1)return 'Conflicting ad accounts across steps. Stop and verify the selected account. No action was saved.';
    const unsupported=steps.findIndex((s:any)=>!META_APPROVAL_WRITES.includes(String(s?.tool).replace(/^(?:mcp__meta-ads__|meta-ads__)/,'')));
    if(unsupported>=0)return `Step ${unsupported+1} needs a supported Meta tool. Check the connector contract against ${META_APPROVAL_WRITES.join(', ')}. No action was saved.`;
    if(steps.some((s:any)=>!steps.some((_:unknown,i:number)=>s?.order===i+1))||new Set(steps.map((s:any)=>s?.order)).size!==steps.length)return 'Number the steps 1, 2, 3 without gaps or repeats, in the order they run. No action was saved.';
    return 'Use exact numbered Meta commands on one account. Match the single edit to the entity, field and value shown for approval. Use account currency in changes and cents in command budgets. Use manual execution for unsupported edits.';
  }
  return null;
}

// ───────────────────────── figures an agent stores: arithmetic the code can check
const COST_PAIRS: [string, string, string][] = [['spend', 'results', 'cost_per_result'], ['cost', 'conversions', 'cost_per_conversion']];
const near = (given: number, computed: number, abs: number) => Math.abs(given - computed) <= Math.max(abs, Math.abs(computed) * 0.01);
/** Problems in daily metric rows: a cost per result that is not spend ÷ results (within 1%), a cost where there were no results, a rate outside 0 to 1. Empty when the rows are sound. */
export function metricProblems(source: string, rows: { date: string; metrics: Record<string, number> }[]): string[] {
  const out: string[] = [];
  for (const r of rows) {
    const m = r.metrics;
    for (const [spend, results, cost] of COST_PAIRS) {
      if (!Number.isFinite(m[spend]) || !Number.isFinite(m[results])) continue;
      if (m[results] === 0 && m[cost] != null) out.push(`${r.date}: ${results} is 0, so there is no ${cost}. Leave ${cost} out for that day.`);
      else if (m[results] > 0 && Number.isFinite(m[cost]) && !near(m[cost], m[spend] / m[results], 0.01)) out.push(`${r.date}: ${cost} ${m[cost]} is not ${spend} ÷ ${results} (${m[spend]} ÷ ${m[results]} = ${(m[spend] / m[results]).toFixed(2)}).`);
    }
    // Rates are stored as fractions (0.031 for 3.1%), the way Search Console returns them and the dashboards read them.
    for (const [k, v] of Object.entries(m)) if (/^ctr$|_rate$|_share$|^impression_share$/.test(k) && Number.isFinite(v) && (v < 0 || v > 1)) out.push(`${r.date}: ${k} ${v} must be a fraction between 0 and 1 (${v > 1 && v <= 100 ? `${(v / 100).toFixed(4)} for ${v}%` : 'e.g. 0.031 for 3.1%'}).`);
    if (source === 'gsc' && Number.isFinite(m.clicks) && m.impressions > 0 && Number.isFinite(m.ctr) && !near(m.ctr, m.clicks / m.impressions, 0.0005)) out.push(`${r.date}: ctr ${m.ctr} is not clicks ÷ impressions (${m.clicks} ÷ ${m.impressions} = ${(m.clicks / m.impressions).toFixed(4)}).`);
  }
  return out;
}

// ───────────────────────── what the owner may edit before approving
export type EditField = { path: string; label: string; kind: 'text' | 'number' | 'date'; value: string | number; copy: boolean; hint?: string };
const ISO_DATE = /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2})?(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?)?$/;
// A key that says what is being changed or how the platform must treat it. Its value is never editable.
const ID_KEY = /(^|[_.\s])(id|ids|key|hash|status|level|execution|objective|currency|platform|platforms|account|pixel|event|type|goal|strategy|positions?|category|categories|zips|regions|countries|locales|url|urls|link|utm\w*|path|file|files|image|video|asset|assets|features|field|from|action|cta)($|[_.\s])/i;
const LOCKED_TREE = /page_welcome_message|targeting|^geo|attribution|promoted_object|tracking|url_tags|reduction_check/i;
// A platform constant (PAUSED, OUTCOME_LEADS), an id, a placeholder for an earlier step's result, or an address.
const TOKEN = /^(?:[A-Z0-9_]{2,}|(?:act_)?\d{5,}|<[^>]*>|https?:\/\/\S+)$/;
const MONEY_KEY = /budget|spend_cap|amount/i;
const human = (k: unknown) => String(k ?? '').replace(/\b\d{6,}\b/g, '').replace(/[._-]+/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase();
const capFirst = (s: string) => (s ? s[0].toUpperCase() + s.slice(1) : s);
const single = (k: string) => (/[^s]s$/.test(k) ? k.slice(0, -1) : k);
const pathOf = (segs: (string | number)[]) => segs.map((s) => encodeURIComponent(String(s))).join('/');

/**
 * The parts of an action's payload the owner may change before approving: wording (ad copy, headlines, descriptions, names),
 * budget amounts and dates. Everything that identifies what is changed, or tells the operator how to apply it, stays fixed.
 */
export function editableFields(payload: any, platform: string): EditField[] {
  const out: EditField[] = [];
  const leaf = (segs: (string | number)[], key: string, label: string, v: unknown, inStep: boolean) => {
    const money = MONEY_KEY.test(key);
    if (money && (typeof v === 'number' || (typeof v === 'string' && /^\s*\d[\d,]*(\.\d+)?\s*$/.test(v))))
      return void out.push({ path: pathOf(segs), label, kind: 'number', value: v as any, copy: false, hint: inStep && platform === 'meta' ? 'Meta stores budgets in cents (5000 means 50.00). Keep the unit of the value shown.' : 'In the account currency.' });
    if (typeof v !== 'string' || !v.trim() || ID_KEY.test(key) || TOKEN.test(v.trim()) || /^\$\d+\./.test(v)) return;
    // A budget written with its currency ("36.00 CAD") is edited as text; the budget guard reads the number out of it.
    if (money) return void out.push({ path: pathOf(segs), label, kind: 'text', value: v, copy: false, hint: 'Change the amount only and keep the rest as written.' });
    out.push({ path: pathOf(segs), label, kind: ISO_DATE.test(v.trim()) ? 'date' : 'text', value: v, copy: !ISO_DATE.test(v.trim()) });
  };
  const walk = (node: any, segs: (string | number)[], prefix: string, trail: string[], depth: number) => {
    if (!node || typeof node !== 'object' || depth > 6) return;
    const visit = (k: string | number, v: any, names: string[], key: string) => (v && typeof v === 'object'
      ? walk(v, [...segs, k], prefix, names, depth + 1) : leaf([...segs, k], key, `${prefix}: ${names.map(human).filter(Boolean).join(', ')}`, v, true));
    if (Array.isArray(node)) { const name = trail.at(-1) ?? 'item'; node.forEach((v, i) => visit(i, v, [...trail.slice(0, -1), `${single(name)} ${i + 1}`], name)); return; }
    for (const [k, v] of Object.entries(node)) if (!LOCKED_TREE.test(k)) visit(k, v, [...trail, k], k);
  };
  (Array.isArray(payload?.changes) ? payload.changes : []).forEach((c: any, i: number) => { if (c) leaf(['changes', i, 'to'], String(c.field ?? ''), capFirst(human(c.field)) || `Change ${i + 1}`, c.to, false); });
  // A step's instruction, the notes and the rollback name the entities the action applies to, so they stay as proposed; only the values inside a step are offered.
  (Array.isArray(payload?.steps) ? payload.steps : []).forEach((s: any, i: number) => {
    if (platform === 'meta' && /(?:^|__)ads_update_entity$/.test(s?.tool)) return;
    walk(s?.params, ['steps', i, 'params'], `Step ${s?.order ?? i + 1}`, [], 0);
    if (s?.welcome_message) walk(s.welcome_message, ['steps', i, 'welcome_message'], `Step ${s?.order ?? i + 1}`, ['chat'], 0);
  });
  // Two fields can end up with one label (two headlines among the changes): number them so each can be told apart.
  const count: Record<string, number> = {}; for (const f of out) count[f.label] = (count[f.label] ?? 0) + 1;
  const seen: Record<string, number> = {};
  return out.map((f) => (count[f.label] > 1 ? { ...f, label: `${f.label} ${(seen[f.label] = (seen[f.label] ?? 0) + 1)}` } : f));
}
const getAt = (o: any, path: string) => path.split('/').map(decodeURIComponent).reduce((n, k) => (n == null ? n : n[k]), o);
/** Applies the owner's edits to a copy of the payload. Throws, in the owner's words, when a field is not editable or a value is not valid. */
export function applyEdits(payload: any, platform: string, edits: { path?: unknown; value?: unknown }[]): any {
  const fields = editableFields(payload, platform); const next = structuredClone(payload);
  for (const e of edits) {
    const f = fields.find((x) => x.path === e.path);
    if (!f) throw new Error('One of these fields cannot be changed here: it says what the change applies to. Reload the page and try again.');
    const raw = String(e.value ?? '').trim(); let v: string | number;
    if (f.kind === 'number') {
      const n = Number(raw.replace(/,/g, ''));
      if (!/^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.test(raw) || !Number.isFinite(n) || n <= 0) throw new Error(`${f.label}: enter an amount as a plain number above zero.`);
      v = typeof f.value === 'number' ? n : String(n);
    } else if (f.kind === 'date') {
      if (!ISO_DATE.test(raw) || Number.isNaN(Date.parse(raw)) || raw.length !== String(f.value).trim().length) throw new Error(`${f.label}: write the date the same way as the original (${String(f.value).trim()}).`);
      v = raw;
    } else {
      if (typeof e.value !== 'string' || !raw) throw new Error(`${f.label}: the text cannot be empty. To drop this change, reject the action instead.`);
      if (raw.length > 5000) throw new Error(`${f.label}: the text is too long (5,000 characters at most).`);
      v = e.value.replace(/\r\n/g, '\n').trim();
    }
    const segs = f.path.split('/').map(decodeURIComponent); const last = segs.pop()!;
    segs.reduce((n, k) => n[k], next)[last] = v;
    if (platform === 'meta' && f.path === 'changes/0/to' && next.steps?.length === 1 && /(?:^|__)ads_update_entity$/.test(next.steps[0]?.tool)) {
      const params = next.steps[0].params;
      const key = next.changes[0].field;
      const encoded = typeof params.fields === 'string';
      const fields = encoded ? JSON.parse(params.fields) : params.fields;
      if (!fields || !Object.hasOwn(fields,key)) throw new Error('The Meta command needs a fresh proposal.');
      const amount = /budget/i.test(key) ? metaCents(v) : v;
      if (amount === null) throw new Error('Enter a positive Meta amount with at most two decimal places.');
      fields[key] = typeof fields[key] === 'number' ? Number(amount) : String(amount);
      params.fields = encoded ? JSON.stringify(fields) : fields;
    }
  }
  if (platform === 'meta' && Array.isArray(next.steps)) next.steps = next.steps.map(embedWelcome);
  return next;
}
/** Which editable fields differ from the payload as the agent proposed it, with the old and new value of each. */
export function editedFields(original: any, current: any, platform: string) {
  return editableFields(original, platform).map((f) => ({ path: f.path, label: f.label, kind: f.kind, copy: f.copy, was: f.value, now: getAt(current, f.path) })).filter((f) => String(f.was) !== String(f.now));
}
