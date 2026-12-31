import { createHash } from 'node:crypto';
import { z } from 'zod';
import { codexStatus, listCodexModels, type CodexModel } from './codex-desk.ts';
import { claudeAccount, claudeAccountModels, hasClaudeEnvironment } from './account.ts';
import { LIGHT_ROLES, modelFor } from './capabilities.ts';
import type { AgentDef } from './registry.ts';
import { kvGet, one } from './db.ts';
import { credentialStatus, modelKey, type ApiProvider, type DirectApiProvider } from './model-credentials.ts';
import { customBaseUrl, customConnection, customModelId, forgetCustomCatalogue, listCustomModels } from './custom-model-api.ts';
import { geminiAuthStatus } from './google.ts';
import { clearApiModels, listApiModels, verifyGeminiProject, type ApiModel } from './model-api.ts';
import { costTier, defaultRanking, modelTier, ranking, rankKey, type OwnerRanking, type RankedModel } from './model-ranking.ts';

export const modelId = z.string().trim().min(1).max(100).regex(/^[a-zA-Z0-9][a-zA-Z0-9._:-]*$/);
export const routerModelId = z.string().trim().max(150).regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]*\/[a-zA-Z0-9][a-zA-Z0-9._:-]*$/);
const googleProject = z.string().trim().regex(/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/);
const chatGptSettings = z.discriminatedUnion('mode', [
  z.object({ mode: z.literal('fixed'), model: modelId }),
  z.object({ mode: z.literal('auto'), models: z.array(modelId).max(20).default([]).transform(ids => [...new Set(ids)]) }),
]);
// OpenRouter and a custom API join as soon as this business connects them; false leaves one out.
const automaticSettings = z.object({ provider: z.literal('auto'), openrouter: z.boolean().optional(), custom: z.boolean().optional(),
  custom_endpoint: z.string().url().max(1000).optional(), gemini_project: googleProject.optional() });
export const agencyModelSettings = z.discriminatedUnion('provider', [
  automaticSettings,
  z.object({ provider: z.literal('mixed') }),
  z.object({ provider: z.literal('chatgpt'), routing: chatGptSettings }),
  z.object({ provider: z.literal('openai'), auth: z.literal('api'), model: modelId.optional() }),
  z.object({ provider: z.literal('openrouter'), auth: z.literal('api'), model: routerModelId.optional() }),
  z.object({ provider: z.literal('custom'), auth: z.literal('api'), endpoint: z.string().url().max(1000), model: customModelId.optional() }),
  z.object({ provider: z.literal('claude'), auth: z.enum(['api', 'oauth']), model: modelId.optional() }),
  z.object({ provider: z.literal('gemini'), auth: z.enum(['api', 'oauth']), model: modelId.optional(), project: googleProject.optional() })
    .refine(settings => settings.auth !== 'oauth' || !!settings.project, { message: 'Enter the Google Cloud project ID.' }),
]);
export type ModelSettings = z.infer<typeof agencyModelSettings>;
type AutomaticSettings = z.infer<typeof automaticSettings>;
type ConnectionSettings = Exclude<ModelSettings, AutomaticSettings>;
type ApiSettings = Extract<ConnectionSettings, { provider: 'openai' | 'gemini' | 'openrouter' | 'custom' }>;
export type ApiModels = Exclude<ApiSettings, { provider: 'custom' }> & { model: string }
  | Extract<ApiSettings, { provider: 'custom' }> & { model: string; connectionId: string };
export type ResolvedSettings = Exclude<ConnectionSettings, ApiSettings> | ApiModels;
export const usesModelApi = <T extends ModelSettings>(settings: T): settings is T & ApiSettings =>
  settings.provider === 'openai' || settings.provider === 'gemini' || settings.provider === 'openrouter' || settings.provider === 'custom';
export const agentProviders = z.enum(['claude', 'chatgpt', 'openai', 'gemini', 'openrouter', 'custom']);
export type AgentProvider = z.infer<typeof agentProviders>;
export const claudeModels = [
  { value: 'opus', label: 'Claude Opus' }, { value: 'sonnet', label: 'Claude Sonnet' }, { value: 'haiku', label: 'Claude Haiku' },
];
export const modelProvider = (settings: ModelSettings): AgentProvider => settings.provider === 'mixed' || settings.provider === 'auto' ? 'claude' : settings.provider;
export const agentModelOverride = (wsId: string, agentId: string, settings: ModelSettings): string | undefined =>
  one('SELECT model FROM agent_models WHERE workspace_id = ? AND agent_id = ? AND provider = ?', wsId, agentId, modelProvider(settings))?.model;
export function workConnection(settings:Record<string,any>,agent:string){
  if(['meta-manager','gads-manager'].includes(agent)){
    if(settings.ads_reviewer==='claude')return {provider:'claude',auth:'oauth'};
    if(settings.ads_reviewer==='chatgpt')return {provider:'chatgpt',routing:{mode:'auto',models:[]}};
  }
  return settings.agency_model;
}
const chatGptAuto = { provider: 'chatgpt', routing: { mode: 'auto', models: [] } } satisfies ModelSettings;

export function modelSettings(value: unknown): ModelSettings {
  const parsed = agencyModelSettings.safeParse(value);
  return parsed.success ? parsed.data : { provider: 'mixed' };
}

let catalogue: { expires: number; request: Promise<CodexModel[]> } | undefined;
export function codexModels(refresh = false) {
  if (!refresh && catalogue && catalogue.expires > Date.now()) return catalogue.request;
  const request = listCodexModels().catch(error => {
    if (catalogue?.request === request) catalogue = undefined;
    throw error;
  });
  catalogue = { request, expires: Date.now() + 5 * 60_000 };
  return request;
}
let localAccounts: { expires: number; executable: string; request: Promise<{ claude: boolean; chatgpt: boolean }> } | undefined;
function accounts(executable: string) {
  if (localAccounts?.executable === executable && localAccounts.expires > Date.now()) return localAccounts.request;
  const request = Promise.all([claudeAccount(executable, true), codexStatus()]).then(([claude, codex]) => ({
    claude: !!claude.logged_in, chatgpt: codex.status === 'connected',
  }));
  localAccounts = { executable, expires: Date.now() + 15_000, request };
  return request;
}
export function refreshModelConnections() { localAccounts = undefined; catalogue = undefined; vertexChecks.clear(); rankedCache.clear(); }

type Role = Pick<AgentDef, 'id' | 'kind'>;
type Tier = 'deep' | 'standard' | 'fast';
// The model plan decides how big a model each role needs, whichever provider runs it.
const PLAN_TIER = { strongest: 'deep', faster: 'standard', fastest: 'fast', custom: 'deep' } as const;
export const roleTier = (agent: Role, images?: boolean, workload?: Tier, plan?: unknown): Tier => {
  const tier: Tier = workload ?? (['desk', 'practice-judge'].includes(agent.id) || (LIGHT_ROLES.includes(agent.id) && plan !== 'best') ? 'fast'
    : PLAN_TIER[modelFor(agent, plan ?? 'balanced').tier]);
  return images && tier === 'fast' ? 'standard' : tier;
};
const tiers: Record<Tier, Tier[]> = { deep: ['deep', 'standard', 'fast'], standard: ['standard', 'deep', 'fast'], fast: ['fast', 'standard', 'deep'] };
const vertexModelsByTier = { deep: 'gemini-3.1-pro-preview', standard: 'gemini-3.8-flash', fast: 'gemini-3.5-flash-lite' };
const vertexChecks = new Map<string, { expires: number; request: Promise<void> }>();
function checkVertexModel(wsId: string, project: string, model: string) {
  const key = `${wsId}:${project}:${model}`;
  const cached = vertexChecks.get(key);
  if (cached && cached.expires > Date.now()) return cached.request;
  const request = verifyGeminiProject(wsId, project, model);
  const check = { expires: Date.now() + 300_000, request };
  vertexChecks.set(key, check);
  void request.catch(() => { check.expires = Date.now() + 30_000; });
  return request;
}
const apiFamilies: Record<DirectApiProvider, Record<Tier, RegExp>> = {
  openai: { deep: /^gpt-(?:[5-9]|[1-9]\d)(?:\.\d+)?-(?:astra|pro)$/, standard: /^gpt-(?:[5-9]|[1-9]\d)(?:\.\d+)?(?:-(?:sol|terra))?$/, fast: /^gpt-(?:[5-9]|[1-9]\d)(?:\.\d+)?-(?:luna|mini|nano)$/ },
  claude: { deep: /^claude-(?:opus|fable|mythos)-\d+(?:[.-]\d+)?(?:-\d{8})?$/, standard: /^claude-sonnet-\d+(?:[.-]\d+)?(?:-\d{8})?$/, fast: /^claude-haiku-\d+(?:[.-]\d+)?(?:-\d{8})?$/ },
  gemini: { deep: /^gemini-\d+(?:\.\d+)?-pro(?:-preview)?$/, standard: /^gemini-\d+(?:\.\d+)?-flash(?:-preview)?$/, fast: /^gemini-\d+(?:\.\d+)?-flash-lite(?:-preview)?$/ },
  openrouter: { deep: /^(?:anthropic\/claude-opus-\d|openai\/gpt-\d+(?:\.\d+)?-astra$|google\/gemini-\d+(?:\.\d+)?-pro(?:-preview)?$)/,
    standard: /^(?:anthropic\/claude-sonnet-\d|openai\/gpt-\d+(?:\.\d+)?-sol$|google\/gemini-\d+(?:\.\d+)?-flash(?:-preview)?$)/,
    fast: /^(?:anthropic\/claude-haiku-\d|openai\/gpt-\d+(?:\.\d+)?-(?:luna|mini)$|google\/gemini-\d+(?:\.\d+)?-flash-lite(?:-preview)?$)/ },
};
const newer = (a: ApiModel, b: ApiModel) => b.model.localeCompare(a.model, undefined, { numeric: true });

export function supportedApiModels(provider: ApiProvider, models: ApiModel[]) {
  if (provider === 'custom') return models.filter(row => customModelId.safeParse(row.model).success);
  if (provider === 'openrouter') return models.filter(row => routerModelId.safeParse(row.model).success).sort((a, b) => a.displayName.localeCompare(b.displayName));
  const patterns = Object.values(apiFamilies[provider]);
  return models.filter(row => patterns.some(pattern => pattern.test(row.model))).sort(newer);
}

type ChoiceOptions = { override?: string; legacy?: string; plan?: string; defaultModel?: string; available?: ApiModel[];
  images?: boolean; workload?: Tier; browser?: boolean };

const gatewayTier = modelTier;

function compareModels(a: ApiModel, b: ApiModel, tier: Tier, visual: boolean, price = false) {
  const visualFit = (model: string) => /(?:^|[-/])terra(?:$|[-:])/.test(model) ? 1 : 0;
  if (visual && tier === 'standard' && visualFit(a.model) !== visualFit(b.model)) return visualFit(b.model) - visualFit(a.model);
  const stable = (model: string) => /(?:preview|experimental|:free)(?:$|[-:])/.test(model) ? 0 : 1;
  if (stable(a.model) !== stable(b.model)) return stable(b.model) - stable(a.model);
  if (tier === 'deep') {
    const known = (model: string) => Number(apiFamilies.openrouter.deep.test(model)
      || (['openai', 'claude', 'gemini'] as const).some(provider => apiFamilies[provider].deep.test(model.split('/').at(-1) ?? '')));
    if (known(a.model) !== known(b.model)) return known(b.model) - known(a.model);
  }
  return price && a.cost != null && b.cost != null && a.cost !== b.cost ? a.cost - b.cost : newer(a, b);
}

/** One provider that serves many makers' models: the same order as the model ranking, with a browser-suited model first for visual work. */
function gatewayChoice(eligible: ApiModel[], tier: Tier, visual: boolean): ApiModel | undefined {
  const rows = defaultRanking(eligible.map(m => ({ key: m.model, provider: 'custom', model: m.model, label: m.displayName, billing: 'api' as const, images: true,
    tier: gatewayTier(m.model) ?? costTier(m.cost) ?? 'standard', cost: m.cost })), tier);
  const best = (visual && tier === 'standard' && rows.find(m => m.tier === rows[0].tier && /(?:^|[-/])terra(?:$|[-:])/.test(m.model))) || rows[0];
  return best && eligible.find(m => m.model === best.model);
}

export function agentModelChoice(settings: ConnectionSettings, agent: Role, options: ChoiceOptions = {}) {
  const { override, legacy, plan, defaultModel, available = [], images } = options;
  const provider = modelProvider(settings);
  const tier = roleTier(agent, images, options.workload, plan);
  const visual = !!(images || options.browser);
  const selected = (model: string | null) => ({ provider, model, reason: model ? `Selected for ${tier === 'deep' ? 'analysis and review' : tier === 'fast' ? 'a quick task' : visual ? 'browser or visual work' : 'production work'}` : 'No eligible model in the connected catalogue' });
  if (override) return { provider, model: override, reason: 'Set by you for this agent' };
  if (settings.provider === 'chatgpt') {
    const routing = settings.routing;
    if (routing.mode === 'fixed') return { provider, model: routing.model, reason: 'Workspace model' };
    const eligible = (available as CodexModel[]).filter(m => !m.hidden && (!routing.models.length || routing.models.includes(m.model))
      && (!images || !m.inputModalities?.length || m.inputModalities.some(type => type.toLowerCase() === 'image')));
    const preferred = tiers[tier].map(level => eligible.filter(m => gatewayTier(m.model) === level)
      .sort((a, b) => compareModels(a, b, tier, visual))[0]).find(Boolean);
    const choice = preferred ?? eligible.find(m => m.isDefault) ?? eligible[0];
    return selected(choice?.model ?? null);
  }
  if ('auth' in settings && settings.auth === 'api') {
    if (settings.model) return { provider, model: settings.model, reason: 'Workspace model' };
    if (settings.provider === 'claude' && legacy) return { provider, model: legacy, reason: 'Set by you for this agent' };
    if (settings.provider === 'claude' && defaultModel) {
      const planned = modelFor(agent, plan ?? 'balanced', undefined, defaultModel);
      if (planned.source === 'workspace') return { provider, model: defaultModel, reason: 'Workspace model' };
    }
    const order = settings.provider === 'claude' && plan && !options.workload
      ? tiers[({ strongest: 'deep', faster: 'standard', fastest: 'fast', custom: tier } as const)[modelFor(agent, plan).tier]] : tiers[tier];
    const eligible = supportedApiModels(settings.provider, available)
      .filter(m => !images || !m.inputModalities || m.inputModalities.includes('image'));
    if (settings.provider === 'custom' || settings.provider === 'openrouter') return selected(gatewayChoice(eligible, tier, visual)?.model ?? null);
    const families = apiFamilies[settings.provider];
    const preferred = order.map(level => eligible.filter(m => families[level].test(m.model))
      .sort((a, b) => compareModels(a, b, tier, visual))[0]).find(Boolean);
    return selected(preferred?.model ?? null);
  }
  if (settings.provider === 'gemini') return settings.model ? { provider, model: settings.model, reason: 'Workspace model' }
    : selected(gatewayChoice(available, tier, visual)?.model ?? null);
  if (legacy) return { provider, model: legacy, reason: 'Set by you for this agent' };
  if (settings.provider === 'claude' && settings.model) return { provider, model: settings.model, reason: 'Workspace model' };
  const workloadModel = options.workload && (!plan || plan === 'balanced') && !defaultModel
    ? ({ deep: 'opus', standard: 'sonnet', fast: 'haiku' } as const)[tier] : undefined;
  const choice = modelFor(agent, plan ?? 'balanced', workloadModel ?? (['practice-judge', 'desk'].includes(agent.id) && !defaultModel ? 'haiku' : undefined), defaultModel);
  return { provider, model: choice.model ?? 'opus', reason: choice.source === 'workspace' ? 'Workspace model' : 'Selected for this role' };
}

type Scope = 'workspace' | 'shared';
type Candidate = { settings: ConnectionSettings; scope: Scope };

async function* automaticCandidates(wsId: string, executable: string, tier: Tier, config?: AutomaticSettings): AsyncGenerator<Candidate[]> {
  const providers: DirectApiProvider[] = [
    ...(tier === 'deep' ? ['claude', 'openai', 'gemini'] as const
      : tier === 'fast' ? ['gemini', 'openai', 'claude'] as const : ['openai', 'claude', 'gemini'] as const),
    ...(joinsOpenRouter(wsId, config) ? ['openrouter'] as const : []),
  ];
  const api = providers.map(provider => ({ provider, source: credentialStatus(wsId, provider).source }));
  const workspace: Candidate[] = api.filter(row => row.source === 'workspace')
    .map(({ provider }) => ({ settings: { provider, auth: 'api' }, scope: 'workspace' }));
  if (config?.gemini_project) workspace.push({ settings: { provider: 'gemini', auth: 'oauth', project: config.gemini_project }, scope: 'workspace' });
  const custom = customConnection(wsId);
  if (custom && joinsCustom(custom, config)) workspace.push({ settings: { provider: 'custom', auth: 'api', endpoint: custom.baseUrl }, scope: 'workspace' });
  yield workspace;
  const shared: Candidate[] = [];
  if (hasClaudeEnvironment() && !api.some(item => item.provider === 'claude' && item.source === 'environment'))
    shared.push({ settings: { provider: 'mixed' }, scope: 'shared' });
  const local = await accounts(executable);
  if (local.claude && (tier === 'deep' || !local.chatgpt)) shared.push({ settings: { provider: 'claude', auth: 'oauth' }, scope: 'shared' });
  if (local.chatgpt) shared.push({ settings: chatGptAuto, scope: 'shared' });
  if (local.claude && local.chatgpt && tier !== 'deep') shared.push({ settings: { provider: 'claude', auth: 'oauth' }, scope: 'shared' });
  for (const { provider, source } of api) if (source === 'environment') shared.push({ settings: { provider, auth: 'api' }, scope: 'shared' });
  yield shared;
}

/** A key this business connected is there to be used. A shared OpenRouter key waits for the owner's word, because it forwards to other companies. */
const joinsOpenRouter = (wsId: string, config?: Partial<AutomaticSettings>) =>
  config?.openrouter ?? credentialStatus(wsId, 'openrouter').source === 'workspace';
/** A saved address that no longer matches the connection keeps it out until the owner confirms the new one. */
const joinsCustom = (custom: ReturnType<typeof customConnection>, config?: Partial<AutomaticSettings>) =>
  !!custom && config?.custom !== false && (!config?.custom_endpoint || customBaseUrl(config.custom_endpoint) === custom.baseUrl);

// ───────────────────────── a connection that just refused work
const REST_MINUTES = 20;
const resting = new Map<string, number>();
const connectionKey = (wsId: string, settings: { provider: string; auth?: string }) =>
  settings.auth === 'api' || settings.provider === 'gemini' ? `${wsId}:${settings.provider}` : settings.provider;
/** The account or key itself refused: its limit, billing or sign-in. Another model of the same connection would fail the same way. */
export const modelAccessProblem = (text: unknown) =>
  /spend limit|usage limit|limit reached|limit resets|hit your limit|rate limit|quota|credit balance|not logged in|invalid api key|authentication|unauthori[sz]ed|HTTP (?:401|402|403|429|529)\b|\b401\b|overloaded|Could not reach/i.test(String(text ?? ''));
export const automaticModels = (value: unknown) => value == null || (value as { provider?: string }).provider === 'auto';
/** Puts the connection behind the others for a while, so the next job starts on one that answers. */
export function restConnection(wsId: string, settings: { provider: string; auth?: string }) {
  resting.set(connectionKey(wsId, settings), Date.now() + REST_MINUTES * 60_000);
}
const isResting = (wsId: string, settings: { provider: string; auth?: string }) => {
  const key = connectionKey(wsId, settings), until = resting.get(key) ?? 0;
  if (until && until <= Date.now()) resting.delete(key);
  return until > Date.now();
};
export const restingConnections = (wsId: string) => [...resting].filter(([key, until]) => until > Date.now() && (!key.includes(':') || key.startsWith(wsId + ':')))
  .map(([key, until]) => ({ provider: key.split(':').at(-1)!, until: new Date(until).toISOString() }));

// ───────────────────────── model ranking
const CLAUDE_TIERS = { opus: 'deep', sonnet: 'standard', haiku: 'fast' } as const;
const rankedCache = new Map<string, { expires: number; request: Promise<RankedModel[]> }>();
/** Every model the connected accounts and API keys offer this workspace, with the job size it fits. */
export function rankedCatalogue(wsId: string, executable: string, refresh = false, config?: Partial<AutomaticSettings>): Promise<RankedModel[]> {
  // A key added, replaced or removed changes the fingerprint, so the list never outlives the connections it came from.
  const providers = ['openai', 'claude', 'gemini', 'openrouter'] as const;
  if (refresh) {
    refreshModelConnections();
    for (const p of providers) clearApiModels(wsId, p);
    forgetCustomCatalogue(wsId);
  }
  const keys = providers.map(p => `${p}=${credentialStatus(wsId, p).source ?? ''}:${modelKey(wsId, p) ?? ''}`);
  const custom = customConnection(wsId);
  const useOpenRouter = joinsOpenRouter(wsId, config);
  const useCustom = joinsCustom(custom, config);
  const key = `${wsId}:${executable}:${useOpenRouter}:${useCustom}:${createHash('sha256').update(keys.join('|') + '|' + JSON.stringify(custom ?? null)).digest('hex')}`;
  const cached = rankedCache.get(key);
  if (!refresh && cached && cached.expires > Date.now()) return cached.request;
  const request = (async () => {
    const out: RankedModel[] = [];
    const push = (provider: string, model: string, label: string, tier: Tier | undefined, billing: 'subscription' | 'api', images = true, own = false, cost?: number) => {
      if (tier) out.push({ key: rankKey(provider, model, billing), provider, model, label, tier, billing, images, own, ...(cost != null ? { cost } : {}) });
    };
    // Load independent catalogues together, keeping a stable order even when one provider is offline.
    const [local, direct, gateway] = await Promise.all([
      accounts(executable).then(async a => {
        const [models, claudes] = await Promise.all([a.chatgpt ? codexModels().catch(() => []) : [], a.claude ? claudeAccountModels(executable, refresh).catch(() => []) : []]);
        return { ...a, models, claudes };
      }).catch(() => ({ claude: false, chatgpt: false, models: [], claudes: [] })),
      Promise.all(providers.map(async provider => {
        const source = credentialStatus(wsId, provider).source;
        const models = source && (provider !== 'openrouter' || useOpenRouter)
          ? supportedApiModels(provider, await listApiModels(wsId, provider).catch(() => [])) : [];
        return { source, provider, models };
      })),
      custom && useCustom ? listCustomModels(wsId, custom).catch(() => []) : [],
    ]);
    for (const m of local.models) if (!m.hidden)
      push('chatgpt', m.model, m.displayName || m.model, modelTier(m.model) ?? 'standard', 'subscription', !m.inputModalities?.length || m.inputModalities.some(t => t.toLowerCase() === 'image'));
    const claudeSource = local.claude ? 'claude' : hasClaudeEnvironment() && credentialStatus(wsId, 'claude').source !== 'environment' ? 'mixed' : null;
    // The account's own list when it can be read; the three model names every plan understands otherwise.
    if (claudeSource === 'claude' && local.claudes.length) for (const m of local.claudes) push('claude', m.value, m.label, modelTier(m.model) ?? 'standard', 'subscription');
    else if (claudeSource) for (const m of claudeModels) push(claudeSource, m.value, m.label, CLAUDE_TIERS[m.value as keyof typeof CLAUDE_TIERS], claudeSource === 'claude' ? 'subscription' : 'api');
    for (const { provider, source, models } of direct) {
      for (const m of models) {
        const tier = provider === 'openrouter' ? modelTier(m.model) ?? costTier(m.cost) ?? 'standard'
          : (Object.entries(apiFamilies[provider]) as [Tier, RegExp][]).find(([, re]) => re.test(m.model))?.[0];
        push(provider, m.model, m.displayName || m.model, tier, 'api', !m.inputModalities || m.inputModalities.includes('image'), source === 'workspace', m.cost);
      }
    }
    for (const m of gateway as ApiModel[])
      push('custom', m.model, m.displayName || m.model, modelTier(m.model) ?? costTier(m.cost) ?? 'standard', 'api', !m.inputModalities || m.inputModalities.includes('image'), true, m.cost);
    return out;
  })();
  rankedCache.set(key, { expires: Date.now() + 60_000, request });
  void request.catch(() => rankedCache.delete(key));
  return request;
}
export const rankingKey = (wsId: string) => `model_ranking:${wsId}`;
export const ownerModelRanking = (wsId: string) => kvGet<OwnerRanking>(rankingKey(wsId), kvGet<OwnerRanking>('model_ranking', {}));
export function clearRankedCatalogue() { rankedCache.clear(); }
/** The connection settings that run exactly this ranked model. */
function rankedSettings(entry: RankedModel, wsId: string): ConnectionSettings | null {
  if (entry.provider === 'chatgpt') return { provider: 'chatgpt', routing: { mode: 'fixed', model: entry.model } };
  if (entry.provider === 'mixed') return { provider: 'mixed' };
  if (entry.provider === 'claude' && entry.billing === 'subscription') return { provider: 'claude', auth: 'oauth', model: entry.model };
  if (entry.provider === 'custom') { const c = customConnection(wsId); return c ? { provider: 'custom', auth: 'api', endpoint: c.baseUrl, model: entry.model } : null; }
  if (['openai', 'claude', 'gemini', 'openrouter'].includes(entry.provider)) return { provider: entry.provider, auth: 'api', model: entry.model } as ConnectionSettings;
  return null;
}
const TIER_NAMES: Record<Tier, string> = { deep: 'analysis and review', standard: 'production', fast: 'quick tasks' };

type ResolveOptions = Omit<ChoiceOptions, 'available' | 'override'> & { signal?: AbortSignal; catalogue?: boolean };
export async function resolveAgencyModel(wsId: string, value: unknown, executable: string, agent: Role, options: ResolveOptions = {}) {
  const parsed = agencyModelSettings.safeParse(value);
  if (value != null && !parsed.success) throw Error('Invalid model settings. Select a supported connection in Agency models.');
  const main = parsed.success ? parsed.data : modelSettings(undefined);
  const config = main.provider === 'auto' ? main : undefined;
  const automatic = value == null || !!config;
  const tier = roleTier(agent, options.images, options.workload, options.plan);
  const explicit = main.provider === 'auto' ? chatGptAuto : main;
  const candidates = automatic ? automaticCandidates(wsId, executable, tier, config)
    : [[{ settings: explicit, scope: 'shared' as Scope }]];
  const resolveCandidate = async (candidate: Candidate) => {
    options.signal?.throwIfAborted();
    const { settings } = candidate;
      const provider = modelProvider(settings);
      const override = agentModelOverride(wsId, agent.id, settings);
      const custom = settings.provider === 'custom' ? customConnection(wsId) : null;
      let available: ApiModel[] = [];
      let scope = candidate.scope;
      if (settings.provider === 'custom') {
        if (!custom) throw new Error('Connect a Custom API endpoint.');
        if (settings.endpoint !== custom.baseUrl) throw new Error('The saved Custom API endpoint changed. Select the connection again.');
        if (value != null && 'connectionId' in (value as object) && (value as { connectionId?: string }).connectionId !== custom.id)
          throw new Error('The Custom API connection changed. Start a new run.');
        available = await listCustomModels(wsId, custom);
        scope = 'workspace';
      } else if ('auth' in settings && settings.auth === 'api') {
        const source = credentialStatus(wsId, settings.provider).source;
        if (!source) throw new Error(`Connect the ${provider} API key.`);
        scope = source === 'workspace' ? 'workspace' : 'shared';
        const pinned = agentModelChoice(settings, agent, { ...options, override }).model;
        if (!pinned || options.catalogue || (options.images && settings.provider === 'openrouter')) {
          available = await listApiModels(wsId, settings.provider).catch(error => {
            if (pinned && !(options.images && settings.provider === 'openrouter')) return [];
            throw error;
          });
        }
      } else if (settings.provider === 'chatgpt') {
        const pinned = !!override || settings.routing.mode === 'fixed';
        if (pinned && !(await accounts(executable)).chatgpt) throw new Error('Sign in to ChatGPT.');
        if (!pinned || options.catalogue || options.images) {
          available = await codexModels().catch(error => {
            if (pinned && !options.images) return [];
            throw error;
          });
        }
      } else if (settings.provider === 'gemini') {
        if (!geminiAuthStatus(wsId).connected) throw new Error('Sign in to Google Cloud for Gemini.');
        const pinned = override ?? settings.model;
        if (pinned) await checkVertexModel(wsId, settings.project!, pinned);
        else {
          for (const level of tiers[tier]) {
            const model = vertexModelsByTier[level];
            try {
              await checkVertexModel(wsId, settings.project!, model);
              available = [{ model, displayName: model, inputModalities: ['text', 'image'] }];
              break;
            } catch (error) {
              options.signal?.throwIfAborted();
              if (!/HTTP (?:400|404)\b/.test((error as Error).message)) throw error;
            }
          }
        }
        scope = 'workspace';
      } else if (!automatic && !(settings.provider === 'mixed' && hasClaudeEnvironment()) && !(await accounts(executable)).claude) {
        throw new Error('Sign in to Claude.');
      }
      options.signal?.throwIfAborted();
      const choice = agentModelChoice(settings, agent, { ...options, available, override });
      if (!choice.model) throw new Error(`${provider}: ${choice.reason}.`);
      if (settings.provider === 'openrouter' && options.images &&
          !available.some(m=>m.model===choice.model && m.inputModalities?.includes('image')))
        throw Error('This OpenRouter model is not listed for image inputs. Choose a vision model.');
      if (settings.provider === 'chatgpt' && options.images) {
        const entry = (available as CodexModel[]).find(m => m.model === choice.model);
        if (entry?.inputModalities?.length && !entry.inputModalities.some(type => type.toLowerCase() === 'image'))
          throw new Error(`${choice.model} cannot review image inputs. Choose Automatic or a vision model.`);
      }
      if (settings.provider === 'custom' && !available.some(m => m.model === choice.model && (!options.images || !m.inputModalities || m.inputModalities.includes('image')))) {
        throw new Error(`${choice.model} is unavailable for this job on the current Custom API endpoint.`);
      }
      const resolved: ResolvedSettings = settings.provider === 'custom' ? { ...settings, model: choice.model, connectionId: custom!.id }
        : usesModelApi(settings) ? { ...settings, model: choice.model } : settings;
      const sourceModels = settings.provider === 'chatgpt'
        ? (available as CodexModel[]).filter(m => !m.hidden && (!options.images || !m.inputModalities?.length || m.inputModalities.some(type => type.toLowerCase() === 'image')))
        : 'auth' in settings && settings.auth === 'api' ? supportedApiModels(settings.provider, available) : available;
      const models = settings.provider === 'claude' && settings.auth === 'oauth' || settings.provider === 'mixed' ? claudeModels
        : sourceModels.map(m => ({ value: m.model, label: m.displayName }));
      return { settings: resolved, choice: { ...choice, model: choice.model }, scope, override, models,
        listed: available.find(entry => entry.model === choice.model) };
  };
  const failures: string[] = [];
  // Automatic: the first model of the owner's ranking for this kind of job that answers. An agent pinned by hand keeps its model.
  const pinnedAgent = one('SELECT 1 AS x FROM agent_models WHERE workspace_id = ? AND agent_id = ?', wsId, agent.id);
  // A Gemini Cloud project signs in per business and lists no models ahead of time: the pooled comparison below handles it.
  if (automatic && !pinnedAgent && !config?.gemini_project) {
    const list = ranking(await rankedCatalogue(wsId, executable, false, config), tier, ownerModelRanking(wsId)).filter(m => !options.images || m.images);
    const places = new Map(list.map((entry, index) => [entry, index + 1]));
    const planned = list.flatMap(entry => { const settings = rankedSettings(entry, wsId); return settings ? [{ entry, settings }] : []; });
    // A connection that just reached its limit goes last. One that fails here is not asked again for its other models.
    const down = new Set<string>();
    let tries = 0;
    for (const { entry, settings } of [...planned.filter(p => !isResting(wsId, p.settings)), ...planned.filter(p => isResting(wsId, p.settings))]) {
      const connection = connectionKey(wsId, settings);
      if (down.has(connection)) continue;
      if (++tries > 6) break;
      try {
        const { listed: _listed, ...winner } = await resolveCandidate({ settings, scope: entry.billing === 'api' ? 'workspace' : 'shared' });
        winner.choice.reason = `#${places.get(entry)} in the model ranking for ${TIER_NAMES[tier]}`;
        return winner;
      } catch (error) {
        options.signal?.throwIfAborted();
        failures.push((error as Error).message);
        if (modelAccessProblem((error as Error).message) || /^Connect|^Sign in/.test((error as Error).message)) down.add(connection);
      }
    }
  }
  let retained: { rank: number; route: Omit<Awaited<ReturnType<typeof resolveCandidate>>, 'listed'> } | undefined;
  for await (const pool of candidates) {
    const results = await Promise.allSettled(pool.map(resolveCandidate));
    options.signal?.throwIfAborted();
    const routes = results.flatMap(result => {
      if (result.status === 'fulfilled') return [result.value];
      failures.push((result.reason as Error).message);
      return [];
    });
    if (!routes.length) continue;
    const order = tiers[tier];
    const rank = (route: typeof routes[number]) => {
      if (route.override || route.choice.reason === 'Set by you for this agent') return -1;
      const actual = gatewayTier(route.choice.model);
      return actual ? order.indexOf(actual) : order.length;
    };
    const bestRank = Math.min(...routes.map(rank));
    const finalists = routes.filter(route => rank(route) === bestRank);
    const usePrice = automatic && tier !== 'deep' && bestRank >= 0 && finalists.length > 1 &&
      finalists.every(route => route.listed?.cost != null);
    if (usePrice) finalists.sort((a, b) => a.listed!.cost! - b.listed!.cost!);
    const { listed: _listed, ...winner } = finalists[0];
    if (automatic) {
      const path = routes.length > 1 ? `Compared ${routes.length} eligible connections` : 'One eligible connection in this pool';
      const reason = [winner.choice.reason, path, usePrice && 'Compared published token rates', bestRank > 0 && 'Preferred tier unavailable'].filter(Boolean).join(' · ');
      winner.choice.reason = reason;
    }
    if (!automatic || bestRank <= 0) return winner;
    if (!retained || bestRank < retained.rank) retained = { rank: bestRank, route: winner };
  }
  if (retained) return retained.route;
  const detail = failures.length ? failures.join(' ') : 'Connect an API key or sign in to a supported account.';
  throw new Error(`Agency models: ${detail}`);
}
