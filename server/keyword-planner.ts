// Search volumes and ideas from Google's own Keyword Planner, through the business's connected Google Ads account.
// One free call replaces a hunt through outside research catalogues.
import { z } from 'zod';
import { connectAuthorization, runComposioTool } from './composio-connect.ts';
import { compactTable } from './ads-lab.ts';

type Business = { id: string; settings?: Record<string, any> };
const customer = (w: Business) => String(w.settings?.google_ads_customer_id ?? '').replace(/[- ]/g, '');
const account = (w: Business) => connectAuthorization(w.id)?.accounts?.googleads;
export const plannerReady = (w: Business) => /^\d{10}$/.test(customer(w)) && !!account(w);

const id = z.string().regex(/^[1-9]\d{0,18}$/);
export const plannerInputs = {
  keywords: z.array(z.string().trim().min(1).max(80)).min(1).max(200).describe('Every keyword you consider, together in one call.'),
  locations: z.array(id).min(1).max(10).describe('Geo target constant IDs of the area served. For many small areas use the region or country that contains them.'),
  language: id.describe('Language constant ID, e.g. 1000 for English.'),
  ideas: z.boolean().optional().describe('Also return related keywords Google suggests for the first 20 keywords.'),
};
type Input = { keywords: string[]; locations: string[]; language: string; ideas?: boolean };

const pick = (o: any, key: string) => o?.[key] ?? o?.[key.replace(/_([a-z])/g, (_, c) => c.toUpperCase())];
const money = (v: any) => v == null ? null : Number(v) / 1e6;
/** One line per keyword. A missing volume stays empty: Google gave none, which is not the same as zero. */
export function volumeRows(list: any[], metrics: 'keyword_metrics' | 'keyword_idea_metrics') {
  return list.map(r => { const m = pick(r, metrics); return { keyword: r.text, monthly: pick(m, 'avg_monthly_searches') ?? null, competition: m?.competition ?? null,
    top_bid_low: money(pick(m, 'low_top_of_page_bid_micros')), top_bid_high: money(pick(m, 'high_top_of_page_bid_micros')) }; });
}

export async function keywordVolumes(w: Business, input: Input) {
  const cid = customer(w), via = account(w);
  if (!plannerReady(w)) throw Error('Connect Google Ads through Composio and select the customer account first.');
  const base = { customer_id: cid, language: 'languageConstants/' + input.language, geo_target_constants: input.locations.map(l => 'geoTargetConstants/' + l), keyword_plan_network: 'GOOGLE_SEARCH' };
  const read = async (tool_slug: string, args: object) => {
    const envelope = await runComposioTool(w.id, { tool_slug, account: via!, arguments: { ...base, ...args } }, undefined, true);
    const item = envelope.results?.[0], reply = item?.response ?? item;
    if (!reply || item.error || reply.error || reply.successful === false) throw Error('Google Keyword Planner refused the request. ' + String(reply?.error ?? item?.error ?? '').slice(0, 300));
    const list = (reply.data ?? reply).results;
    if (!Array.isArray(list)) throw Error('Google Keyword Planner returned an incomplete answer.');
    return list;
  };
  const [known, ideas] = await Promise.allSettled([
    read('GOOGLEADS_GENERATE_KEYWORD_HISTORICAL_METRICS', { keywords: input.keywords }),
    input.ideas ? read('GOOGLEADS_GENERATE_KEYWORD_IDEAS', { keyword_seed: { keywords: input.keywords.slice(0, 20) }, page_size: 200 }) : Promise.resolve([]),
  ]);
  if (customer(w) !== cid || account(w) !== via) throw Error('The Google Ads account changed.');
  if (known.status === 'rejected') throw known.reason;
  const asked = new Set(input.keywords.map(k => k.toLowerCase())), most = (rows: ReturnType<typeof volumeRows>) => rows.sort((a, b) => Number(b.monthly) - Number(a.monthly));
  return {
    source: 'Google Keyword Planner, average monthly searches of the last 12 months in the given area. Bids are top-of-page estimates in account currency.',
    keywords: compactTable(most(volumeRows(known.value, 'keyword_metrics'))),
    ...(input.ideas ? ideas.status === 'fulfilled' ? { ideas: compactTable(most(volumeRows(ideas.value, 'keyword_idea_metrics').filter(r => !asked.has(String(r.keyword).toLowerCase()))).slice(0, 60)) } : { ideas_error: String(ideas.reason?.message).slice(0, 200) } : {}),
  };
}
