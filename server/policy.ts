// Permission policy enforced in code (PreToolUse hook), not in the prompt.
// Work runs are read-only on every external platform. Write tools open only for an execution run that is
// bound to one human-approved action, and only for that action's platform. The workspace's own deny rules
// (.claude/settings.json) still applies to direct SDK runs; the panel can separately manage the exact approval bridge.
import { basename, dirname, join, resolve, sep } from 'node:path';
import { existsSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import { DATA_DIR } from './db.ts';
import { connectorKey, connectorLabel } from './capabilities.ts';
import type { AgentTools } from './registry.ts';
import { hostedPanel } from './panel-access.ts';

/**
 * tools: the role's own list (registry.ts). When set, a built-in tool or connector outside it is refused. It is left out
 * for the Desk chat and the campaign planner, which have their own gates, and it is ignored in execute mode: the operator
 * applying an approved action keeps exactly the access it had before roles had lists.
 * mode "consult": a colleague answering a question. Read-only like "work", and never files or scripts.
 * mode "test": a practice situation. Only the panel's own tools (which record and store nothing in this mode) and reading
 * the client's files; every connector, the web, files and scripts are refused whatever the role's list says.
 */
export type MetaPermissions = { read: boolean; write: boolean };
export type PolicyCtx = { mode: 'work' | 'execute' | 'consult' | 'test'; cwd: string; action?: { platform: string; type: string } | null; guardrails?: Record<string, any>; connectors?: string[]; tools?: AgentTools | null; trackingPage?: string; metaAccess?: () => MetaPermissions };
export const META_APPROVAL_WRITES = ['ads_create_campaign', 'ads_create_ad_set', 'ads_create_ad', 'ads_create_creative', 'ads_creative_upload_media', 'ads_update_entity'];
type Decision = { allow: boolean; reason?: string; updatedInput?: Record<string, unknown> };

const SECRET = /(^|[\\/"'\s=])(secrets?[\\/]|secrets(?=$|["'\s;&|)*])|\.env\b|\.credentials|mcp-auth|client_secret|adc\.json|\.ssh[\\/]|id_rsa|\.claude\.json|\.npmrc|google\.json)/i;
const BASH_FORBIDDEN: [RegExp, string][] = [
  [SECRET, 'credential files are off limits to agents'],
  [/graph\.facebook\.com|googleads\.googleapis\.com|business\.facebook\.com\/.*api/i, 'ad platforms may only be reached through their connected tools'],
  [/\b(curl|wget)\b[^|;&]*(\s-X\s*(POST|PUT|PATCH|DELETE)|\s(-d|--data|--data-raw|--data-binary|-F|--form|--upload-file|-T)\b)/i, 'agents may not send data to external services from the shell'],
  [/Invoke-(WebRequest|RestMethod)[^|;]*-Method\s+(Post|Put|Patch|Delete)/i, 'agents may not send data to external services from the shell'],
  [/\brm\s+-[a-z]*r[a-z]*f?\s+(\/|~|[A-Za-z]:[\\/]?)(\s|$)|\bRemove-Item\b.*-Recurse.*\s[A-Za-z]:\\?(\s|$)|\bformat\s+[a-z]:|\bdel\s+\/s/i, 'destructive filesystem command'],
  [/\bgit\s+push\b|\bnpm\s+publish\b|\bschtasks\b|\breg\s+(add|delete)\b|\bshutdown\b|\bnet\s+user\b|\bsetx\b/i, 'system-level command not permitted'],
];
const WRITE_VERB = /(^|[_-])(create|update|delete|activate|deactivate|boost|upload|finalize|connect|disconnect|send|post|publish|remove|add|set|pause|enable|disable|mutate|write|edit|patch|replay|resend|assign|unassign|configure|cancel|ingest|manage|execute|run|fill|click|type|drag|press|handle|evaluate)([_-]|$)/i;
const HOST_FILE_TOOLS = new Set(['Read', 'Glob', 'Grep', 'LS', 'Write', 'Edit', 'MultiEdit', 'NotebookEdit', 'NotebookRead', 'Bash', 'PowerShell', 'BashOutput', 'KillShell', 'KillBash', 'Agent', 'Task']);
export const hostedBuiltinTools = (tools: string[]) => hostedPanel() ? tools.filter(tool => !HOST_FILE_TOOLS.has(tool)) : tools;
const READ_VERB = /(^|[_-])(get|list|read|search|insights|library|check|report|find|inspect|preview|metadata|status|query|trace|convert|context|fetch|describe|lookup|snapshot|screenshot|navigate|lighthouse|performance|emulate|resize|new|select|close|wait)([_-]|$)/i;
const isWriteTool = (short: string) => WRITE_VERB.test(short) || !READ_VERB.test(short);

// Linux keeps Client and client apart, so only Windows and macOS compare without case.
const place = (path: string) => ['win32', 'darwin'].includes(process.platform) ? resolve(path).toLowerCase() : resolve(path);
function inside(path: string, roots: string[]) {
  const p = place(path);
  return roots.some((r) => { const root = place(r); return p === root || p.startsWith(root + sep); });
}

/** The real location, so a link inside a client folder cannot lead out of it. A path that does not exist yet keeps its nearest real parent. */
function realPath(path: string): string {
  try { return realpathSync(path); } catch { const up = dirname(path); return up === path ? path : join(realPath(up), basename(path)); }
}
const PRIVATE_ENTRY = /^(?:secrets?|\.env(?:\..*)?|\.ssh|\.npmrc|\.credentials.*|mcp-auth|.*client_secret.*|.*\.(?:key|pem))$/i;
/** Folders an agent may read: the client's own, the panel's work and downloaded media, and results the SDK saved because they were long. */
const readable = (path: string, cwd: string) => inside(path, [realPath(resolve(cwd)), realPath(join(DATA_DIR, 'work')), realPath(join(DATA_DIR, 'creatives'))])
  || /[\\/]\.claude[\\/]projects[\\/].+[\\/]tool-results([\\/]|$)/i.test(path);
/** Why a file read, listing or search is refused, or null. A search returns contents from every folder below it, so its starting folder counts as much as a file's name. */
function readProblem(tool: string, input: any, cwd: string): string | null {
  const text = (value: unknown) => typeof value === 'string' ? value : '';
  const path = text(input?.file_path) || text(input?.notebook_path) || text(input?.path);
  const filter = tool === 'Glob' ? text(input?.pattern) : tool === 'Grep' ? text(input?.glob) : '';
  if ([path, filter].some(value => SECRET.test(value) || value.split(/[\\/]/).some(part => PRIVATE_ENTRY.test(part)))) return 'credential files are off limits to agents';
  if ([path, filter].some(value => /^\s*~/.test(value))) return 'agents read only this workspace\'s folder and their own work files';
  // The fixed part of a pattern such as ../other/** is a location too.
  const fixed = tool === 'Glob' ? filter.split(/[*?[{]/)[0] : '';
  const from = realPath(resolve(cwd, path || '.'));
  const targets = [from, ...(fixed ? [realPath(resolve(from, fixed))] : [])];
  if (/(^|[\\/])\.\.([\\/]|$)/.test(filter) || !targets.every(target => readable(target, cwd))) return 'agents read only this workspace\'s folder and their own work files';
  if (targets.some(target => SECRET.test(target.slice(realPath(resolve(cwd)).length)) && inside(target, [realPath(resolve(cwd))]))) return 'credential files are off limits to agents';
  if (tool === 'Grep') {
    let entries: string[] = [];
    try { entries = readdirSync(from); } catch { /* a file, or not there */ }
    if (entries.some(entry => PRIVATE_ENTRY.test(entry))) return 'this folder also holds credential files. Search knowledge, outputs, research or assets instead';
  }
  return null;
}

/** Most treg lookups cost a fraction of a cent; anything priced above this per call is refused. */
export const TREG_MAX_COST_USD = 0.05;
const TREG_READ = /^(catalog_search|catalog_get|catalog_request|balance|my_tools|call_result|resources_list|feedback|review|mark|compare)$/;
const TREG_GEN = /(image|video|voice|music|speech|audio)[-_.]?gen|generat|text[-_.]?to[-_.]?(image|video|speech)|tts\b|seedance|seedream|\bveo\b|gpt[-_.]?image|\bwan[-_.]|kling|runway|elevenlabs|suno|lyria|imagen/i;
const TREG_WRITE = /(^|[-_.])(create|update|delete|remove|pause|activate|deactivate|publish|post|send|upload|boost|edit|patch|set|add|connect|disconnect|reply|comment|follow|like|message|invite|enrol|enroll|mutate|submit|cancel)([-_.]|$)/i;
/** treg: read and look-up tools only. Generation, platform writes and costly calls are refused; each call is capped in cost. */
export function tregDecision(short: string, input: any): Decision {
  if (TREG_READ.test(short)) return { allow: true };
  if (short !== 'call') return { allow: false, reason: `treg ${short} is not used by the panel; use catalog_search, catalog_get and call.` };
  const id = String(input?.endpoint_id ?? '');
  if (!id) return { allow: false, reason: 'Give endpoint_id (find it with mcp__treg__catalog_search).' };
  if (/^https?:/i.test(id) || id.includes('/')) return { allow: false, reason: 'Call catalog tools by their id, not by a raw provider address.' };
  if (TREG_GEN.test(id)) return { allow: false, reason: 'Generation (image, video, voice, music) is not run from research. Propose it in your report; the owner approves the spend.' };
  if (TREG_WRITE.test(id.split('.').slice(1).join('.'))) return { allow: false, reason: 'treg is used for reading only. Anything that creates, changes, posts or sends on a platform is refused.' };
  const method = String(input?.method ?? 'GET').toUpperCase();
  if (method !== 'GET' && method !== 'POST') return { allow: false, reason: `treg calls from the panel are reads; ${method} is refused.` };
  const asked = Number(input?.max_cost_usd);
  const cap = Number.isFinite(asked) && asked > 0 ? Math.min(asked, TREG_MAX_COST_USD) : TREG_MAX_COST_USD;
  return { allow: true, updatedInput: { ...(input ?? {}), max_cost_usd: cap } };
}

export function decide(tool: string, input: any, ctx: PolicyCtx): Decision {
  const deny = (reason: string): Decision => ({ allow: false, reason });
  const allow: Decision = { allow: true };
  if (hostedPanel() && HOST_FILE_TOOLS.has(tool))
    return deny('Use the scoped project tools and agency workflows on this server.');
  // The role's own list only ever narrows what follows; it cannot open anything the rules below refuse.
  const lim = ctx.mode === 'execute' ? null : ctx.tools ?? null;
  const ASK = 'That limit is part of the role. If you need a fact from there, ask the colleague who has it with mcp__agency__ask_colleague; do not look for another way round.';
  const outside = (what: string) => deny(`${what} is not part of this role's tools. ${ASK}`);
  if (ctx.mode === 'test') {
    const off = 'Not available in a practice situation. Use only the data in the brief.';
    return tool.startsWith('mcp__agency__') ? allow : deny(off);
  }

  if (tool.startsWith('mcp__')) {
    const [, server, ...rest] = tool.split('__');
    const short = rest.join('__');
    if (server === 'agency') return allow;
    if ((server === 'meta-ads' || (server === 'composio' && /^METAADS_/i.test(short))) && ctx.metaAccess && !ctx.metaAccess().read)
      return deny('Meta Ads reading is disabled in this workspace or for this agent.');
    const key = lim ? connectorKey(server, ctx.connectors ?? []) : null;
    if (lim && key && !lim.connectors.includes(key)) return outside(key === 'extra' ? `The ${server} connector` : `${connectorLabel(key)[0].toUpperCase()}${connectorLabel(key).slice(1)}`);
    if (server === 'composio') {
      const read = /^(?:GOOGLEADS_(?:LIST_ACCESSIBLE_CUSTOMERS|LIST_SUB_ACCOUNTS|SEARCH_GAQL)|GOOGLE_ANALYTICS_(?:LIST_ACCOUNT_SUMMARIES|LIST_PROPERTIES_FILTERED|RUN_REPORT|GET_ATTRIBUTION_SETTINGS)|GOOGLE_SEARCH_CONSOLE_(?:LIST_SITES|SEARCH_ANALYTICS_QUERY|GET_SITE|INSPECT_URL|LIST_SITEMAPS)|GOOGLEDRIVE_(?:GET_FILE_METADATA|FIND_FILE|DOWNLOAD_FILE)|METAADS_(?:GET_AD_ACCOUNTS|GET_INSIGHTS|LIST_ADS|LIST_BUSINESS_AD_ACCOUNTS|LIST_OWNED_BUSINESSES))$/i;
      if (!(ctx.connectors ?? []).includes(server) || !read.test(short)) return deny('Use a fixed read tool exposed by this workspace’s Composio session.');
      const ads = /^GOOGLEADS_/i.test(short) ? 'google-ads' : /^METAADS_/i.test(short) ? 'meta-ads' : null;
      if (ads && lim && !lim.connectors.includes(ads)) return outside(connectorLabel(ads));
      if (/SEARCH_GAQL/i.test(short) && !/^\s*SELECT\b/i.test(String(input?.query ?? ''))) return deny('Only a SELECT query is supported.');
      return allow;
    }
    if (server === 'google-ads') return isWriteTool(short) ? deny('Google Ads can only be read through the panel connector.') : allow;
    if (server === 'markitdown') return allow;
    if (server === 'rem') return allow; // competitor teardown: reads public pages, writes only its own cache
    if (server === 'treg') return tregDecision(short, input);
    if (server === 'chrome-devtools') {
      if (ctx.trackingPage) {
        if (short === 'list_network_requests') return allow;
        if (short === 'new_page' && input?.url === ctx.trackingPage) return allow;
        return deny('This tracking review can open the specified page in a new tab and list its requests.');
      }
      return /^(navigate_page|new_page|select_page|close_page|list_pages|take_snapshot|take_screenshot|lighthouse_audit|performance_start_trace|performance_stop_trace|performance_analyze_insight|list_network_requests|get_network_request|list_console_messages|get_console_message|emulate|resize_page|wait_for|get_css_styles)$/.test(short)
        ? allow : deny('browser interaction is limited to loading and measuring pages');
    }
    if (server === 'meta-ads') {
      if (!isWriteTool(short)) return allow;
      if (ctx.mode !== 'execute' || ctx.action?.platform !== 'meta') return deny('Meta Ads is read-only for this run. Propose the change with mcp__agency__propose_action; a human approves it in the panel.');
      if (ctx.metaAccess && !ctx.metaAccess().write) return deny('Approved Meta Ads writes are disabled in this workspace or for the operator.');
      if (/activate/.test(short) && ctx.action.type !== 'activate_entity') return deny('Activation is only allowed for an action explicitly approved as an activation.');
      if (input?.status === 'ACTIVE' && ctx.action.type !== 'activate_entity' && !/create_(campaign|ad_set|ad)$/.test(short))
        return deny('Activation is only allowed for an action explicitly approved as an activation.');
      if (short === 'ads_create_ads') return deny('Create one approved ad at a time with ads_create_ad.');
      if (/delete/.test(short)) return deny('Deleting entities is never done by the panel. Pause instead.');
      const g = ctx.guardrails ?? {};
      let fields = input?.fields;
      if (typeof fields === 'string') { try { fields = JSON.parse(fields); } catch { fields = null; } }
      if (['ACTIVE', 'DELETED', 'ARCHIVED'].includes(fields?.status) && ctx.action.type !== 'activate_entity')
        return deny('An ordinary approved edit cannot activate, archive or delete ads.');
      for (const f of ['daily_budget', 'lifetime_budget', 'campaign_daily_budget', 'campaign_lifetime_budget']) {
        const v = Number(input?.[f] ?? fields?.[f]);
        if (g.max_daily_budget && Number.isFinite(v) && v / 100 > Number(g.max_daily_budget)) return deny(`Budget ${v / 100} exceeds the workspace guardrail of ${g.max_daily_budget} per day.`);
      }
      if (/create_(campaign|ad_set|ad)$/.test(short)) {
        if (input && typeof input === 'object' && input.status && input.status !== 'PAUSED') return deny('New entities must be created with status PAUSED.');
        return { allow: true, updatedInput: { ...(input ?? {}), status: 'PAUSED' } };
      }
      return allow;
    }
    if ((ctx.connectors ?? []).includes(server)) {
      return isWriteTool(short) ? deny(`${server} is connected read-only.`) : allow;
    }
    return deny(`The ${server} connector is not part of this agency's toolset.`);
  }

  switch (tool) {
    case 'Read': case 'Glob': case 'Grep': case 'LS': case 'NotebookRead': {
      const problem = readProblem(tool, input, ctx.cwd);
      return problem ? deny(problem) : allow;
    }
    case 'Write': case 'Edit': case 'MultiEdit': case 'NotebookEdit': {
      if (ctx.mode === 'consult') return deny('A consultation only reads. Answer from what you know and can read.');
      if (lim && !lim.write) return outside('Writing files');
      const target = String(input?.file_path ?? input?.notebook_path ?? '');
      if (!target || SECRET.test(target)) return deny('that path is off limits');
      // The database and saved sign-ins sit beside the work folder, so only the work folder itself is open.
      return inside(realPath(resolve(ctx.cwd, target)), [resolve(ctx.cwd, 'outputs'), resolve(ctx.cwd, 'research'), join(DATA_DIR, 'work')].map(realPath))
        ? allow : deny('Agents write files only under the workspace outputs/ and research/ folders or the run work directory.');
    }
    case 'Bash': case 'PowerShell': {
      if (ctx.mode === 'consult') return deny('A consultation only reads. Answer from what you know and can read.');
      if (lim && !lim.scripts) return outside('Running scripts');
      const cmd = String(input?.command ?? '');
      for (const [re, why] of BASH_FORBIDDEN) if (re.test(cmd)) return deny(why);
      return allow;
    }
    case 'AskUserQuestion':
      return deny('No human is present during a run. Decide with the evidence you have, state the assumption in your report, and continue.');
    case 'WebFetch': case 'WebSearch':
      return lim && !lim.web ? outside('Web fetch and search') : allow;
    case 'BashOutput': case 'KillShell': case 'KillBash':
      return lim && !lim.scripts ? outside('Running scripts') : allow;
    case 'Skill':
      return deny('Agency skill instructions are supplied with this run.');
    case 'Task': case 'Agent': case 'TodoWrite': case 'ToolSearch':
    case 'ListMcpResourcesTool': case 'ReadMcpResourceTool': case 'ReadMcpResourceDirTool': case 'ExitPlanMode': case 'TaskOutput': case 'TaskStop': case 'SendMessage': case 'ListAgents':
      return allow;
    default:
      return deny(`The ${tool} tool is not available to agency agents.`);
  }
}

/**
 * Budget guardrails, checked in code when a change is proposed and again before an approved one is applied.
 * A budget change must state the current and the new amount as numbers, so the step can be measured against the owner's limit.
 * Returns the reason for refusing, or null when the action is within the limits (or is not a budget change).
 */
export function budgetGuard(a: { platform: string; type: string; payload: any }, guardrails: Record<string, any> = {}): string | null {
  if (!['meta', 'google_ads'].includes(a.platform)) return null;
  const shared = a.payload?.google_edit?.kind === 'shared_budget' ? [{ field: 'daily_budget', from: a.payload.google_edit.from, to: a.payload.google_edit.to }] : null;
  const changes: any[] = shared ?? (Array.isArray(a.payload?.changes) ? a.payload.changes : []).filter((c: any) => /budget/i.test(String(c?.field ?? '')));
  const isBudgetType = /budget/i.test(a.type) && !/create|duplicate|structure/i.test(a.type);
  if (!changes.length) return isBudgetType ? 'A budget change must list the budget in payload.changes with the field name (e.g. daily_budget), "from" (the live amount read in this run) and "to" (the new amount), both as plain numbers.' : null;
  const num = (v: unknown) => /^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.test(String(v)) ? Number(String(v).replaceAll(',', '')) : NaN;
  const maxPct = Number(guardrails.max_budget_change_pct); const cap = Number(guardrails.max_daily_budget);
  for (const c of changes) {
    const from = num(c.from); const to = num(c.to);
    if (!Number.isFinite(from) || !Number.isFinite(to) || from <= 0 || to <= 0) return `The budget change on "${c.field}" must give both the current amount ("from") and the new amount ("to") as positive plain numbers in the account currency.`;
    if (cap > 0 && /daily/i.test(String(c.field)) && to > cap && to > from) return `A daily budget of ${to} is above the workspace limit of ${cap} per day for one campaign.`;
    if (maxPct > 0 && from > 0) {
      const pct = (Math.abs(to - from) / from) * 100;
      if (pct > maxPct + 1e-10) return `A budget change from ${from} to ${to} is a ${pct.toFixed(1)}% step; the workspace limit is ${maxPct}% per step. Propose a step within the limit (${to > from ? 'at most' : 'no lower than'} ${to > from ? (from * (1 + maxPct / 100)).toFixed(2) : (from * (1 - maxPct / 100)).toFixed(2)}); only the owner can raise the limit, in Settings.`;
    }
  }
  return null;
}

/** Exact legacy denies can be transferred to the panel's approval bridge. Broad or conditional rules stay authoritative. */
export function legacyMetaLock(cwd: string): { exact: boolean; broad: boolean } {
  const result = { exact: false, broad: false };
  try {
    for (const setting of ['settings.json', 'settings.local.json']) {
      const f = resolve(cwd, '.claude', setting);
      if (!existsSync(f)) continue;
      const denies: unknown[] = JSON.parse(readFileSync(f, 'utf8'))?.permissions?.deny ?? [];
      const names = [...META_APPROVAL_WRITES, 'ads_create_ads'].map(tool => 'mcp__meta-ads__' + tool);
      for (const raw of denies) {
        if (typeof raw !== 'string') continue;
        const [tool] = raw.trim().split('(');
        const pattern = new RegExp('^' + tool.split('*').map(part => part.replace(/[|\\{}()[\]^$+?.]/g, '\\$&')).join('.*') + '$');
        if (tool !== 'mcp__meta-ads' && !names.some(name => pattern.test(name))) continue;
        if (names.includes(raw.trim())) result.exact = true;
        else result.broad = true;
      }
    }
  } catch { result.broad = true; }
  return result;
}
