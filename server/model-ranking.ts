// The model ranking: every model the connected accounts and API keys offer, ordered per kind of job. Automatic routing
// takes the first available model of the list for the job, so the panel can show the same list and the owner can
// reorder it. Pure functions here; agency-models.ts gathers the catalogue and applies the result.
import { z } from 'zod';

export type RankTier = 'deep' | 'standard' | 'fast';
export type Billing = 'subscription' | 'api';
/** own: a connection made for this business alone (its API key, Gemini project or custom endpoint), not a login every business shares. */
export type RankedModel = { key: string; provider: string; model: string; label: string; tier: RankTier; billing: Billing; images: boolean; own?: boolean; cost?: number };

export const RANK_TIERS: { id: RankTier; name: string; nameFa: string; line: string }[] = [
  { id: 'deep', name: 'Analysis and review', nameFa: 'تحلیل و بازبینی', line: 'Managers, strategists, analysts and every live change' },
  { id: 'standard', name: 'Production', nameFa: 'تولید', line: 'Writers, builders, auditors and longer Director requests' },
  { id: 'fast', name: 'Quick tasks', nameFa: 'کارهای سریع', line: 'Connection checks, daily monitoring and short Director replies' },
];
const PREFERENCE: Record<RankTier, RankTier[]> = { deep: ['deep', 'standard', 'fast'], standard: ['standard', 'deep', 'fast'], fast: ['fast', 'standard', 'deep'] };
// Among a business's own keys, each kind of job starts with the provider whose models suit it best. Shared logins
// come after them, flat-rate accounts before metered ones, because they cost nothing per token.
const PROVIDERS: Record<RankTier, string[]> = {
  deep: ['claude', 'openai', 'gemini', 'openrouter', 'custom', 'chatgpt', 'mixed'],
  // With both accounts signed in, ChatGPT does production and quick work and Claude keeps its allowance for analysis and review.
  standard: ['openai', 'chatgpt', 'claude', 'gemini', 'openrouter', 'custom', 'mixed'],
  fast: ['gemini', 'openai', 'chatgpt', 'claude', 'openrouter', 'custom', 'mixed'],
};
const stable = (model: string) => /(?:preview|experimental|:free)(?:$|[-:])/i.test(model) ? 1 : 0;

// What a model's own name says about it, whichever provider serves it.
const FAMILIES: [RegExp, number][] = [[/^claude-|^(?:opus|sonnet|haiku|fable)$/, 4], [/^gpt-(?!oss)/, 5], [/^gemini-/, 2.5], [/^grok-/, 3]];
const FAMILY_ORDER: Record<RankTier, number[]> = { deep: [0, 1, 2, 3], standard: [1, 0, 2, 3], fast: [2, 1, 0, 3] };
const shortName = (id: string) => id.split('/').at(-1)?.toLowerCase() ?? '';
/** The release number in a model's name: claude-opus-5-5 is 5.5, gpt-6.3-astra is 6.3. A date or a size in billions is not a release. */
export function modelVersion(id: string) {
  const found = shortName(id).match(/(?:^|[-_])v?(\d{1,2}(?:[.-]\d{1,2})?)(?=$|[-_:@])/);
  return found ? Number(found[1].replace('-', '.')) : 0;
}
/** A Claude account's short names always stand for the newest release. */
const release = (id: string) => /^(?:opus|sonnet|haiku|fable)$/.test(id) ? 99 : modelVersion(id);
const family = (id: string) => FAMILIES.findIndex(([name]) => name.test(shortName(id)));
/** 0 for a current model of a family known to work well with tools, 1 for any other, 2 for an outdated release of a known family. */
const proven = (id: string) => { const f = family(id); return f < 0 || f > 2 ? 1 : release(id) >= FAMILIES[f][1] ? 0 : 2; };
export const rankKey = (provider: string, model: string, billing: Billing) => `${billing === "api" ? "api" : "plan"}:${provider}:${model}`;

/** The panel's own order for a job: right size of model first; then the business's own connections, then shared
 *  flat-rate logins, then shared metered keys; then the provider that suits the job, and the newest release. */
export function defaultRanking(models: RankedModel[], want: RankTier): RankedModel[] {
  const pref = PREFERENCE[want];
  const reach = (m: RankedModel) => m.own ? 0 : m.billing === 'subscription' ? 1 : 2;
  // Comparing prices only on some pairs can produce cycles in the sort order.
  const bucket = (m: RankedModel) => m.tier + reach(m);
  const missingRates = new Set(models.filter(m => m.cost == null).map(bucket));
  // A newer release of the same family from the same connection stands in front of the older one, whatever they cost.
  const line = (m: RankedModel) => `${m.provider}:${m.billing}:${m.tier}:${family(m.model)}`;
  const newest = new Map<string, number>();
  for (const m of models) if (family(m.model) >= 0 && !stable(m.model)) newest.set(line(m), Math.max(newest.get(line(m)) ?? 0, release(m.model)));
  const superseded = (m: RankedModel) => release(m.model) < (newest.get(line(m)) ?? 0) ? 1 : 0;
  const place = (m: RankedModel) => { const f = family(m.model); return f < 0 ? 9 : FAMILY_ORDER[want].indexOf(f); };
  return [...models].sort((a, b) => pref.indexOf(a.tier) - pref.indexOf(b.tier)
    || reach(a) - reach(b)
    || stable(a.model) - stable(b.model)
    || proven(a.model) - proven(b.model)
    || superseded(a) - superseded(b)
    // Below the heaviest jobs, the cheaper of two published token rates wins; quality decides analysis and review.
    || (want !== 'deep' && !missingRates.has(bucket(a)) ? a.cost! - b.cost! : 0)
    || PROVIDERS[want].indexOf(a.provider) - PROVIDERS[want].indexOf(b.provider)
    || place(a) - place(b)
    || release(b.model) - release(a.model)
    || b.model.localeCompare(a.model, undefined, { numeric: true }));
}

const rankingList = z.array(z.string().min(1).max(240)).max(5000).optional();
export const ownerRanking = z.object({ deep: rankingList, standard: rankingList, fast: rankingList });
export type OwnerRanking = z.infer<typeof ownerRanking>;

/** The owner's order wins for the models it names; models it does not name keep the panel's order after them. */
export function ranking(models: RankedModel[], want: RankTier, owner?: OwnerRanking): RankedModel[] {
  const base = defaultRanking(models, want);
  const order = new Map((owner?.[want] ?? []).map((key, index) => [key, index]));
  const pos = (m: RankedModel) => order.get(m.key) ?? Infinity;
  const named = base.filter(m => pos(m) < Infinity).sort((a, b) => pos(a) - pos(b));
  return [...named, ...base.filter(m => pos(m) === Infinity)];
}

/** Which kind of job a model is built for, from its name; undefined when the name says nothing. */
export function modelTier(id: string): RankTier | undefined {
  const model = shortName(id);
  const word = (list: string) => new RegExp(`(?:^|[-_.:])(?:${list})(?:$|[-_.:])`).test(model);
  if (word('nano|mini|micro|tiny|small|lite|haiku|turbo|luna|air|instant|spark|scout|highspeed') || /^ministral|^phi-|^grok-.*-fast/.test(model)) return 'fast';
  if (word('opus|fable|mythos|pro|max|ultra|premier|large|reasoner|reasoning|thinking|astra|heavy') || /^(?:o[1-9]|deepseek-r\d|magistral)(?:$|[-_.:])|^grok-\d+(?:[.-]\d)?(?:$|-\d{4}|:)/.test(model)) return 'deep';
  // An open model's size in billions says more than words like "instruct"; 8x7b counts as 56.
  const size = model.match(/(?:^|[-_])(?:(\d+)x)?(\d+(?:\.\d+)?)b(?:$|[-_.:])/);
  if (size) { const billions = Number(size[1] ?? 1) * Number(size[2]); return billions >= 400 ? 'deep' : billions >= 60 ? 'standard' : 'fast'; }
  if (word('sonnet|flash|sol|terra|chat|instruct|plus|medium|coder|maverick') || /^gpt-\d|^(?:deepseek-v|kimi-|glm-|minimax-|command-|qwen)/.test(model)) return 'standard';
}
/** For a model whose name says nothing: what its provider charges, set against the current Haiku, Sonnet and Opus class. */
export const costTier = (cost?: number): RankTier | undefined => cost == null || cost === 0 ? undefined : cost < 4e-6 ? 'fast' : cost >= 30e-6 ? 'deep' : 'standard';
