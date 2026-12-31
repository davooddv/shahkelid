// What each role may use and which model it runs on. Pure functions with no database access, so they can be tested alone.
// engine.ts uses them to decide what a run is given, policy.ts to refuse a call outside the role's list, and the panel
// to say both in plain words.
import type { AgentDef, AgentKind, AgentTools } from './registry.ts';

/** Connectors a role can be given by name. Any other allowed server is one the owner added in Connections ('extra'). */
export const NAMED_CONNECTORS = ['meta-ads', 'google-ads', 'chrome-devtools', 'rem', 'treg'];
const CONNECTOR_LABEL: Record<string, string> = { 'meta-ads': 'Meta Ads (read only)', 'google-ads': 'Google Ads (read only)', 'chrome-devtools': 'the browser', rem: 'the competitor teardown tool', treg: 'treg (ad libraries, TikTok, Google results, social and SEO data)', extra: 'the connectors you added' };
export const connectorLabel = (key: string) => CONNECTOR_LABEL[key] ?? key;

/** What a consultation may use: the colleague's own connectors and web access, never files or scripts. */
export const consultTools = (t: AgentTools): AgentTools => ({ connectors: t.connectors, web: t.web });

/**
 * Roles given the panel's watch_video tool (frames, contact sheet and transcript of a video ad). The
 * researchers who judge competitors' ads; everyone else never sees the tool, so it costs them no context.
 */
export const VIDEO_ROLES = ['meta-builder', 'gads-builder', 'seo-onpage-auditor'];
/** Whether a run gets watch_video. A practice situation never does: it downloads and stores files. */
export const mayWatchVideo = (agentId: string, mode?: string) => mode !== 'test' && VIDEO_ROLES.includes(agentId);

/** The built-in tools a run is given. Reading project files and tool search are for everyone. */
export function builtinTools(t: AgentTools): string[] {
  return ['Read', 'Glob', 'Grep', ...(t.write ? ['Write', 'Edit'] : []), ...(t.scripts ? ['Bash'] : []), ...(t.web ? ['WebFetch', 'WebSearch'] : []), 'ToolSearch'];
}
/** Which key of a role's connector list a server falls under, or null for a server the panel does not manage. */
export function connectorKey(server: string, extra: string[] = []): string | null {
  return NAMED_CONNECTORS.includes(server) ? server : extra.includes(server) ? 'extra' : null;
}
export const mayUseConnector = (t: AgentTools, server: string, extra: string[] = []) => { const k = connectorKey(server, extra); return !!k && t.connectors.includes(k); };

/** A connector's name as it appears in tool names (mcp__<name>__tool): anything but letters, digits, _ and - becomes _. */
export const toolPrefix = (server: string) => `mcp__${server.replace(/[^a-zA-Z0-9_-]/g, '_')}`;
/**
 * Connectors that load from the project's own settings and that this role may not use, as server-level rules for the
 * SDK's disallowedTools, so their tools are not shown to the model at all. `known` is every connector the last engine
 * check found; `extra` are the ones the owner added in Connections (those are simply not passed, so they are skipped here).
 */
export function hiddenServers(t: AgentTools, known: string[], extra: string[] = []): string[] {
  const skip = ['agency', 'markitdown', 'rem', 'treg', ...extra]; // rem, treg and the owner's connectors are passed by the panel, or not at all
  const names = [...new Set([...NAMED_CONNECTORS, ...known])];
  return names.filter((n) => !skip.includes(n) && !t.connectors.includes(n)).map(toolPrefix);
}

const list = (parts: string[]) => (parts.length <= 1 ? parts.join('') : `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}`);
/** One line for the owner, e.g. "Meta Ads (read only), the browser and web search; cannot write files or run scripts". */
export function describeTools(t: AgentTools, hasExtra = false): string {
  const can = [...t.connectors.filter((c) => c !== 'extra' || hasExtra).map(connectorLabel), ...(t.web ? ['web search'] : []), ...(t.write ? ['writing files'] : []), ...(t.scripts ? ['running scripts'] : [])];
  const cannot = [...(t.write ? [] : ['write files']), ...(t.scripts ? [] : ['run scripts']), ...(t.web ? [] : ['search the web'])];
  return `${can.length ? `${list(can)[0].toUpperCase()}${list(can).slice(1)}` : 'The client\'s files and the team\'s reports only'}${cannot.length ? `; cannot ${list(cannot).replace(/ and /, ' or ')}` : ''}`;
}
/**
 * How research is done once treg is connected (owner's decision, 28 Nov 2026: "from now on research is done with treg").
 * Given to every role whose list holds 'treg'. policy.ts enforces the limits named here.
 */
export const TREG_BRIEF = `Research goes through treg first (mcp__treg__*). It is one catalog of live data tools: the Meta Ad Library, Google Ads Transparency Center, TikTok ad library and Top Ads, TikTok/Instagram/YouTube search, Google results and local pack by location, keyword volumes, backlinks and site data. Use it before the browser or web search:
- Find the tool for the job: mcp__treg__catalog_search with the job in plain words ("Meta ad library ads of one advertiser", "TikTok top ads by industry", "Google ads of a domain", "Google local pack for a keyword in a city"). Then mcp__treg__catalog_get on the id for its parameters and price, then mcp__treg__call.
- For common jobs call the routed treg.* tool (treg.google.serp.organic, treg.google.serp.local, treg.tiktok.search.videos and the like) rather than naming a provider.
- Set the country and city of the market you are studying, every time; never leave a search on a default country. Which market depends on the job: where this client's customers and direct competitors are (from the client's files) for the local picture and for what customers see; the lookalikes' own cities and countries when you are looking for proven ads to model, which is often abroad. Run the same search in several markets when that is the point. Check the rows against your filters and record each ad's market.
- Each call is capped at US$0.05 and the panel refuses image, video, voice and music generation, and anything that creates, changes, posts or sends on a platform. Keep a run under about US$0.50 in total, and in your report give the number of treg calls and their total cost (cost_usd on each answer).
- Ad libraries never show spend or return. A start date and "still active" are the evidence; keep the proven-ad rules of your playbook.
- If treg has no tool for the job, or a call fails twice, fall back to the browser or web search and say so. Record every ad's source address (the library link) as usual.`;

/** The same limits, said to the agent itself at the top of its instructions. */
export function toolsBrief(t: AgentTools, hasExtra = false, canAsk = true): string {
  return toolsLine(t, hasExtra, canAsk) + (t.connectors.includes('treg') ? `\n\n${TREG_BRIEF}` : '');
}
function toolsLine(t: AgentTools, hasExtra: boolean, canAsk: boolean): string {
  const cons = t.connectors.filter((c) => c !== 'extra' || hasExtra).map(connectorLabel);
  const off = [...NAMED_CONNECTORS.filter((c) => !t.connectors.includes(c)).map(connectorLabel), ...(t.write ? [] : ['writing files']), ...(t.scripts ? [] : ['running scripts']), ...(t.web ? [] : ['web fetch and search'])];
  return `You can read the client's files and use the panel's own tools (mcp__agency__*)${cons.length ? `, plus ${list(cons)}` : ''}${t.web ? ', web fetch and web search' : ''}${t.write ? ', and you can write files under outputs/ and research/' : ''}${t.scripts ? ', and run scripts' : ''}.${off.length ? ` Not part of ${canAsk ? 'your role' : 'this run'}: ${list(off)}. Do not try them; a call is refused.${canAsk ? ' If you need a fact that lives there, ask the colleague who has it with mcp__agency__ask_colleague.' : ''}` : ''}`;
}

// ───────────────────────── model plan
export type ModelPlan = 'best' | 'balanced' | 'saver';
export const MODEL_PLANS: { id: ModelPlan; name: string; line: string }[] = [
  { id: 'best', name: 'Best everywhere', line: 'Every agent runs on the strongest model. Only the two light roles (checking connections, importing ad assets) use the faster one.' },
  { id: 'balanced', name: 'Balanced', line: 'Managers, the CMO, performance leads, strategists and analysts stay on the strongest model. Writers, builders, checklist auditors and operators use the faster one, and the light checking roles the fastest.' },
  { id: 'saver', name: 'Saver', line: 'Only the managers and the CMO stay on the strongest model. Everyone else uses the faster one, and the two light roles the fastest.' },
];
export const planOf = (v: unknown): ModelPlan => (v === 'balanced' || v === 'saver' ? v : 'best');
/** Checking and filing roles with no judgement calls. */
export const LIGHT_ROLES = ['ops-integrations'];
const STRONG_IN_BALANCED: AgentKind[] = ['manager', 'lead', 'strategist', 'analyst'];
export type Tier = 'strongest' | 'faster' | 'fastest' | 'custom';
export type ModelChoice = { model: string | null; tier: Tier; source: 'agent' | 'workspace' | 'plan' };

/**
 * The one place that decides a run's model. `model` is what is passed to the engine; null means the account's own
 * default, which is its strongest. Order: a model set by hand on the agent; then the plan; a workspace default set by
 * hand replaces "strongest" wherever the plan leaves an agent on it. Under "Best everywhere" the workspace default
 * applies to every agent, the light roles included, because that is what the panel did before plans existed.
 */
export function modelFor(agent: Pick<AgentDef, 'id' | 'kind'>, plan: unknown, agentModel?: string | null, workspaceModel?: string | null): ModelChoice {
  if (agentModel) return { model: agentModel, tier: 'custom', source: 'agent' };
  const p = planOf(plan); const light = LIGHT_ROLES.includes(agent.id);
  if (p === 'best' && workspaceModel) return { model: workspaceModel, tier: 'custom', source: 'workspace' };
  const tier: Tier = p === 'best' ? (light ? 'faster' : 'strongest')
    : p === 'balanced' ? (STRONG_IN_BALANCED.includes(agent.kind) ? 'strongest' : 'faster')
    : agent.kind === 'manager' ? 'strongest' : light ? 'fastest' : 'faster';
  if (tier === 'strongest') return workspaceModel ? { model: workspaceModel, tier: 'custom', source: 'workspace' } : { model: null, tier, source: 'plan' };
  return { model: tier === 'faster' ? 'sonnet' : 'haiku', tier, source: 'plan' };
}
/** One line for the agent drawer, e.g. "Runs on the strongest model (plan: Best everywhere)". */
export function modelLine(c: ModelChoice, plan: unknown, modelName?: (value: string) => string): string {
  const planName = MODEL_PLANS.find((x) => x.id === planOf(plan))!.name;
  const name = (v: string) => modelName?.(v) ?? v;
  if (c.source === 'agent') return `Runs on ${name(c.model!)}, set by hand for this agent (the plan, ${planName}, is not used)`;
  if (c.source === 'workspace') return `Runs on ${name(c.model!)}, the model set by hand for this workspace (plan: ${planName})`;
  return `Runs on the ${c.tier} model (plan: ${planName})`;
}

/** Role groups for the cost breakdown in Settings. */
export const COST_GROUPS: { id: string; label: string; kinds: AgentKind[] }[] = [
  { id: 'managers', label: 'Managers and the CMO', kinds: ['manager'] },
  { id: 'leads', label: 'Performance leads', kinds: ['lead'] },
  { id: 'thinkers', label: 'Strategists and analysts', kinds: ['strategist', 'analyst'] },
  { id: 'makers', label: 'Writers, builders, designers and producers', kinds: ['writer', 'builder', 'designer', 'producer'] },
  { id: 'auditors', label: 'Auditors', kinds: ['auditor'] },
  { id: 'operators', label: 'Operators', kinds: ['operator'] },
];
export const costGroupOf = (kind: AgentKind) => COST_GROUPS.find((g) => g.kinds.includes(kind))!.id;
