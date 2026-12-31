// One approved edit inside an existing Google Ads campaign. The agent supplies a typed plan, never a query or a mutation body.
// Every edit follows the same path: read live, compare with what was approved, validate without writing, read again, write once, read back.
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';

const id = z.string().regex(/^[1-9]\d{0,18}$/);
const line = (limit: number) => z.string().trim().min(1).max(limit).regex(/^[^\x00-\x1f\x7f]+$/);
const money = z.string().regex(/^(?:0|[1-9]\d{0,8})(?:\.\d{1,6})?$/).refine(v => Number(v) > 0);
const ratio = z.string().regex(/^(?:0|[1-9]\d{0,2})(?:\.\d{1,4})?$/).refine(v => Number(v) > 0);
const match = z.enum(['EXACT', 'PHRASE', 'BROAD']);
const word = { text: line(80), match };
const page = z.string().max(2048).url().refine(s => { try { const u = new URL(s); return u.protocol === 'https:' && !u.username && !u.password; } catch { return false; } });
const SNIPPETS = ['Amenities', 'Brands', 'Courses', 'Degree programs', 'Destinations', 'Featured hotels', 'Insurance coverage', 'Models', 'Neighborhoods', 'Service catalog', 'Shows', 'Styles', 'Types'] as const;

const DAYS = ['MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY', 'SUNDAY'] as const;
const slot = z.strictObject({ day: z.enum(DAYS), start: z.string().regex(/^(?:[01]\d|2[0-3]):(?:00|15|30|45)$/), end: z.string().regex(/^(?:(?:[01]\d|2[0-3]):(?:00|15|30|45)|24:00)$/) });
const named = z.strictObject({ id, name: line(255) });
const adjustment = z.string().regex(/^(?:0|-100|-(?:[1-9]|[1-8]\d|90)|[1-9]\d?|[1-8]\d\d|900)$/);
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(v => { const d = new Date(v + 'T00:00:00Z'); return !Number.isNaN(+d) && d.toISOString().slice(0, 10) === v; });

export const googleEditSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('add_negatives'), campaign: id, group: id.optional().describe('Leave out for the whole campaign.'), items: z.array(z.strictObject(word)).min(1).max(500) }),
  z.strictObject({ kind: z.literal('lift_negatives'), campaign: id, group: id.optional(), items: z.array(z.strictObject({ id, ...word })).min(1).max(50) })
    .describe('Undo a negative that blocks wanted searches. Needs the live criterion IDs.'),
  z.strictObject({ kind: z.literal('status'), campaign: id, level: z.enum(['ad_group', 'ad', 'keyword', 'asset']), group: id.optional().describe('Required for ads and keywords.'),
    to: z.enum(['ENABLED', 'PAUSED']), items: z.array(z.strictObject({ id, name: line(200).describe('As it stands live: the ad group name, the keyword text, one headline of the ad, or the asset text.'),
      from: z.enum(['ENABLED', 'PAUSED']).optional().describe('Not needed: the panel reads it.') })).min(1).max(100) })
    .describe('Switch existing items on, or pause them. To pause keywords use google_keywords.'),
  z.strictObject({ kind: z.literal('bids'), campaign: id, group: id, items: z.array(z.strictObject({ id: id.optional().describe('Keyword criterion ID. Leave out for the default bid of the ad group.'), text: line(80).optional(), from: money, to: money })).min(1).max(100) })
    .describe('Manual CPC campaigns only. Amounts in account currency. For a keyword, from is its effective max CPC.'),
  z.strictObject({ kind: z.literal('target'), campaign: id, setting: z.enum(['target_cpa', 'target_roas', 'max_cpc']), from: money.optional().describe('Leave out when no target is set.'), to: money })
    .describe('Change the target of the bid strategy the campaign already uses. target_roas is a ratio: 3.5 means 350%.'),
  z.strictObject({ kind: z.literal('strategy'), campaign: id, from: z.string().regex(/^[A-Z_]{3,40}$/).describe('The live campaign.bidding_strategy_type.'),
    to: z.enum(['MAXIMIZE_CONVERSIONS', 'MAXIMIZE_CONVERSION_VALUE', 'MAXIMIZE_CLICKS', 'MANUAL_CPC']),
    target_cpa: money.optional(), target_roas: ratio.optional(), max_cpc: money.optional().describe('Required for MAXIMIZE_CLICKS.') }),
  z.strictObject({ kind: z.literal('ad'), campaign: id, group: id, final_url: page, path1: line(15).optional(), path2: line(15).optional(),
    headlines: z.array(line(30)).min(3).max(15), descriptions: z.array(line(90)).min(2).max(4) })
    .describe('A new responsive search ad, created paused beside the current ones. Also the way to change ad text: add, compare, then switch.'),
  z.strictObject({ kind: z.literal('assets'), campaign: id,
    sitelinks: z.array(z.strictObject({ text: line(25), final_url: page, description1: line(35).optional(), description2: line(35).optional() })).max(20).optional(),
    callouts: z.array(line(25)).max(20).optional(), snippets: z.array(z.strictObject({ header: z.enum(SNIPPETS), values: z.array(line(25)).min(3).max(10) })).max(5).optional(),
    calls: z.array(z.strictObject({ country: z.string().regex(/^[A-Z]{2}$/), phone: z.string().regex(/^[\d ()+-]{6,24}$/) })).max(3).optional(),
    promotions: z.array(z.strictObject({ target: line(20).describe('What is on offer, such as "Oak flooring".'), percent_off: z.string().regex(/^(?:[1-9]\d?|100)$/).optional(), amount_off: money.optional(), final_url: page, language: z.string().regex(/^[a-z]{2}(?:-[A-Z]{2})?$/),
      code: line(15).optional(), orders_over: money.optional(), start: day.optional(), end: day.optional() })).max(5).optional() })
    .describe('New sitelinks, callouts, structured snippets, phone numbers and promotions on the campaign, attached paused. A promotion must be a real, current offer from the client\'s files or the owner.'),
  z.strictObject({ kind: z.literal('locations'), campaign: id, mode: z.enum(['add', 'exclude']), items: z.array(z.strictObject({ id, name: line(200).describe('The canonical name of the geo target constant.') })).min(1).max(200) }),
  z.strictObject({ kind: z.literal('network'), campaign: id, setting: z.enum(['search_partners', 'display_network']), from: z.boolean(), to: z.boolean() }).describe('Search campaigns only.'),
  z.strictObject({ kind: z.literal('schedule'), campaign: id, from: z.array(slot).max(42).describe('Every live slot. Empty means the ads run at all hours.'), to: z.array(slot).max(42).describe('The complete new schedule. Empty means all hours.') })
    .describe('When the ads run, in the account time zone. At most six slots a day.'),
  z.strictObject({ kind: z.literal('device'), campaign: id, device: z.enum(['MOBILE', 'DESKTOP', 'TABLET', 'CONNECTED_TV']), from: adjustment, to: adjustment })
    .describe('Bid adjustment in percent. 0 is none, -100 switches the device off. Automatic bidding accepts only 0 and -100.'),
  z.strictObject({ kind: z.literal('audience'), campaign: id, mode: z.enum(['observe', 'exclude']), items: z.array(named).min(1).max(20) })
    .describe('Existing audience lists of this account by user_list ID and name. observe measures them without narrowing who sees the ads. exclude stops the ads for them.'),
  z.strictObject({ kind: z.literal('negative_list'), campaign: id, mode: z.enum(['attach', 'detach']), list: named }).describe('Attach or detach an existing shared negative keyword list.'),
  z.strictObject({ kind: z.literal('shared_budget'), campaign: id, from: money, to: money, campaigns: z.array(named).min(1).max(100).describe('Every campaign that spends from this budget, this one included.') })
    .describe('A daily budget shared by several campaigns. An ordinary budget uses changes with update_budget.'),
]);
export type GoogleEdit = z.infer<typeof googleEditSchema>;
type Call = (tool: string, args: any, write?: boolean) => Promise<any>;

function need(ok: unknown, message: string): asserts ok { if (!ok) throw Object.assign(new Error(message), { status: 409 }); }
const micros = (amount: string) => String(Math.round(Number(amount) * 1e6));
const get = (o: any, path: string) => path.split('.').reduce((v, k) => v?.[k] ?? v?.[k.replace(/_([a-z])/g, (_, c) => c.toUpperCase())], o);
const plain = (text: string) => text.toLowerCase().trim().replace(/\s+/g, ' ');
const key = (k: { text: string; match: string }) => `${k.match} ${plain(k.text)}`;
const digits = (phone: string) => phone.replace(/\D/g, '');
const slotKey = (s: { day: string; start: string; end: string }) => `${s.day} ${s.start}-${s.end}`;
const unique = (values: string[]) => new Set(values).size === values.length;

/** The one action type each edit is queued under, so the approval, the result check and the edit always describe the same thing. */
export function editType(e: GoogleEdit): string {
  switch (e.kind) {
    case 'add_negatives': return 'add_negative_keywords';
    case 'lift_negatives': return 'lift_negative_keywords';
    case 'status': return e.to === 'PAUSED' ? 'pause_entity' : 'activate_entity';
    case 'bids': return 'update_bids';
    case 'target': return 'update_bid_target';
    case 'strategy': return 'update_bid_strategy';
    case 'ad': return 'create_responsive_search_ad';
    case 'assets': return 'create_campaign_assets';
    case 'locations': return e.mode === 'add' ? 'add_locations' : 'exclude_locations';
    case 'network': return 'update_network';
    case 'schedule': return 'update_ad_schedule';
    case 'device': return 'update_device_adjustment';
    case 'audience': return e.mode === 'observe' ? 'add_audiences' : 'exclude_audiences';
    case 'negative_list': return e.mode === 'attach' ? 'attach_negative_list' : 'detach_negative_list';
    case 'shared_budget': return 'update_shared_budget';
  }
}
const minutes = (clock: string) => Number(clock.slice(0, 2)) * 60 + Number(clock.slice(3));
/** Minutes a week the ads can run. No schedule means every hour. */
const airtime = (slots: any[] | undefined) => (slots?.length ? slots.reduce((sum, s) => sum + minutes(s.end) - minutes(s.start), 0) : 7 * 24 * 60);
/** Whether an edit takes delivery away and so needs its reduction evidence. */
export function editReduces(e: any): boolean {
  const lower = (i: any) => Number(i?.to) < Number(i?.from);
  return e?.kind === 'status' ? e.to === 'PAUSED' : e?.kind === 'bids' ? !!e.items?.some(lower) : e?.kind === 'target' ? (e.setting === 'target_roas' ? Number(e.to) > Number(e.from ?? 0) : lower(e))
    : e?.kind === 'locations' ? e.mode === 'exclude' : e?.kind === 'audience' ? e.mode === 'exclude'
    : e?.kind === 'schedule' ? airtime(e.to) < airtime(e.from) : e?.kind === 'device' || e?.kind === 'shared_budget' ? lower(e) : e?.kind === 'network' && e.to === false;
}
/** Google matches negatives word for word, without close variants. */
export function blocks(negative: { text: string; match: string }, search: string): boolean {
  const n = plain(negative.text).split(' '), s = plain(search).split(' ');
  if (negative.match === 'EXACT') return isDeepStrictEqual(n, s);
  if (negative.match === 'PHRASE') return s.some((_, i) => n.every((w, j) => s[i + j] === w));
  return n.every(w => s.includes(w));
}

/** The edit already says which campaign or ad group it belongs to. The panel fills in the entity from it, so a different wording of the same thing never loses a correct proposal. */
export function settleEntity(payload: any): void {
  const e = payload?.google_edit, words = payload?.google_keywords;
  if (!e === !words) return;
  // An ad group that is switched is itself the item. Its own ID as "group" says nothing more.
  if (e?.kind === 'status' && ['ad_group', 'asset'].includes(e.level)) delete e.group;
  const group = (words ?? e).group, id = String(group ?? (words ?? e).campaign ?? '');
  if (!/^[1-9]\d{0,18}$/.test(id)) return;
  const level = group ? 'ad_group' : 'campaign', given = payload.entity;
  payload.entity = { level, id, ...(given?.name && String(given.id) === id ? { name: given.name } : {}) };
}

const FIELDS = ['google_edit', 'execution', 'google_customer', 'google_binding', 'currency', 'notes', 'rollback', 'reduction_check', 'entity'];
export function validateEdit(payload: any, type: string, settings: any = {}): GoogleEdit {
  const parsed = googleEditSchema.safeParse(payload?.google_edit);
  need(parsed.success, `Check google_edit${parsed.error?.issues[0]?.path.length ? '.' + parsed.error.issues[0].path.join('.') : ''}: ${parsed.error?.issues[0]?.message ?? 'invalid'}.`);
  const e = parsed.data;
  need(payload.execution === 'api' && Object.keys(payload).every(k => FIELDS.includes(k)), 'Send google_edit on its own, with only entity, notes and rollback beside it.');
  need(type === editType(e), `Use type "${editType(e)}" for this edit.`);
  const group = 'group' in e ? e.group : undefined;
  need(payload.entity?.level === (group ? 'ad_group' : 'campaign') && payload.entity?.id === (group ?? e.campaign), `Set entity to the ${group ? 'ad group' : 'campaign'} this edit belongs to.`);
  const limit = Number(settings.guardrails?.max_budget_change_pct);
  const step = (from: string, to: string) => {
    need(Number(from) !== Number(to), 'Nothing has changed.');
    const pct = Math.abs(Number(to) - Number(from)) / Number(from) * 100;
    need(!(limit > 0) || pct <= limit + 1e-10, `A bid step from ${from} to ${to} is ${pct.toFixed(1)}%; the workspace limit is ${limit}% per step.`);
  };
  switch (e.kind) {
    case 'add_negatives': case 'lift_negatives': need(unique(e.items.map(key)), 'Duplicate negative keyword.'); break;
    case 'status':
      need(unique(e.items.map(i => i.id)), 'Duplicate item.');
      need(e.items.every(i => i.from !== e.to), 'Nothing has changed.');
      need(['ad', 'keyword'].includes(e.level) === !!e.group, 'Give the ad group for ads and keywords only.');
      if (e.to === 'PAUSED') {
        need(e.level !== 'keyword', 'Pause keywords with google_keywords.');
        need(payload.reduction_check && (e.items.length === 1 || payload.reduction_check.ground === 'owner_request'), 'Pausing several items at once needs an explicit owner request.');
      }
      break;
    case 'bids':
      need(unique(e.items.map(i => i.id ?? 'group')) && e.items.every(i => !!i.id === !!i.text), 'Give each keyword its ID and text once.');
      e.items.forEach(i => step(i.from, i.to));
      break;
    case 'target': if (e.from) step(e.from, e.to); break;
    case 'strategy':
      need(e.to !== e.from && !(e.to === 'MAXIMIZE_CLICKS' && e.from === 'TARGET_SPEND'), 'Nothing has changed.');
      need((e.to === 'MAXIMIZE_CLICKS') === !!e.max_cpc && (!e.target_cpa || e.to === 'MAXIMIZE_CONVERSIONS') && (!e.target_roas || e.to === 'MAXIMIZE_CONVERSION_VALUE'), 'Give only the limit that belongs to the new strategy.');
      break;
    case 'ad': need(unique(e.headlines.map(plain)) && unique(e.descriptions.map(plain)) && (!e.path2 || e.path1), 'Duplicate ad text, or a second path without a first.'); break;
    case 'assets':
      need((e.sitelinks?.length ?? 0) + (e.callouts?.length ?? 0) + (e.snippets?.length ?? 0) + (e.calls?.length ?? 0) + (e.promotions?.length ?? 0) > 0, 'Add at least one asset.');
      need(unique([...(e.sitelinks ?? []).map(s => 's' + plain(s.text)), ...(e.callouts ?? []).map(c => 'c' + plain(c)), ...(e.snippets ?? []).map(s => 'h' + s.header), ...(e.calls ?? []).map(c => 't' + digits(c.phone)), ...(e.promotions ?? []).map(p => 'p' + plain(p.target))]), 'Duplicate asset.');
      need((e.sitelinks ?? []).every(s => !!s.description1 === !!s.description2), 'Give a sitelink both descriptions or neither.');
      for (const p of e.promotions ?? []) {
        need(!!p.percent_off !== !!p.amount_off, 'Give a promotion either percent_off or amount_off.');
        need(!(p.code && p.orders_over), 'Give a promotion a code or a minimum order, not both.');
        need(!p.end || p.end >= new Date().toISOString().slice(0, 10) && (!p.start || p.start <= p.end), `The promotion "${p.target}" has already ended or its dates are reversed.`);
      }
      break;
    case 'locations': need(unique(e.items.map(i => i.id)), 'Duplicate location.'); break;
    case 'network': need(e.from !== e.to, 'Nothing has changed.'); break;
    case 'schedule':
      for (const slots of [e.from, e.to]) for (const d of DAYS) {
        const today = slots.filter(s => s.day === d).sort((a, b) => minutes(a.start) - minutes(b.start));
        need(today.length <= 6 && today.every((s, i) => minutes(s.start) < minutes(s.end) && (!i || minutes(today[i - 1].end) <= minutes(s.start))), `Check the hours of ${d.toLowerCase()}: at most six slots that do not overlap.`);
      }
      need(!isDeepStrictEqual(e.from.map(slotKey).sort(), e.to.map(slotKey).sort()), 'Nothing has changed.');
      break;
    case 'device':
      need(e.from !== e.to, 'Nothing has changed.');
      // Switching a device off or back on is a decision of its own. Every other step follows the bid limit.
      if (e.from !== '-100' && e.to !== '-100') step(String(100 + Number(e.from)), String(100 + Number(e.to)));
      break;
    case 'audience': need(unique(e.items.map(i => i.id)), 'Duplicate audience.'); break;
    case 'negative_list': break;
    case 'shared_budget':
      step(e.from, e.to);
      need(unique(e.campaigns.map(c => c.id)) && e.campaigns.some(c => c.id === e.campaign), 'List every campaign on this budget once, this one included.');
      break;
  }
  return e;
}

const TARGETS: Record<string, Record<string, string>> = {
  target_cpa: { MAXIMIZE_CONVERSIONS: 'maximize_conversions.target_cpa_micros', TARGET_CPA: 'target_cpa.target_cpa_micros' },
  target_roas: { MAXIMIZE_CONVERSION_VALUE: 'maximize_conversion_value.target_roas', TARGET_ROAS: 'target_roas.target_roas' },
  max_cpc: { TARGET_SPEND: 'target_spend.cpc_bid_ceiling_micros' },
};
const NETWORK = { search_partners: 'network_settings.target_search_network', display_network: 'network_settings.target_content_network' };
const MINUTE: Record<string, string> = { '00': 'ZERO', 15: 'FIFTEEN', 30: 'THIRTY', 45: 'FORTY_FIVE' };
const nest = (path: string, value: unknown) => path.split('.').reduceRight<any>((v, k) => ({ [k]: v }), value);
const host = (url: unknown) => URL.parse(String(url ?? ''))?.hostname.replace(/^www\./, '') ?? '';

/** Returns the summary shown to the owner. Any difference between the approval and the live account stops the edit. */
export async function executeEdit(cid: string, e: GoogleEdit, context: { currency?: string; site?: string | null }, call: Call): Promise<string> {
  const root = `customers/${cid}/`, campaign = `${root}campaigns/${e.campaign}`;
  const groupId = 'group' in e ? e.group : undefined, group = `${root}adGroups/${groupId}`;
  const read = async (query: string) => {
    const r = await call('GOOGLEADS_SEARCH_GAQL', { query });
    need(Array.isArray(r.results) && !get(r, 'next_page_token') && !r.truncated, 'Incomplete Google Ads read.');
    return r.results as any[];
  };
  const inCampaign = ` WHERE campaign.id = ${e.campaign} AND campaign.status != 'REMOVED'`;
  const inGroup = `${inCampaign} AND ad_group.id = ${groupId} AND ad_group.status != 'REMOVED'`;

  const readCampaign = async () => {
    const paths = [...new Set([...Object.values(TARGETS).flatMap(t => Object.values(t)), ...Object.values(NETWORK), 'targeting_setting.target_restrictions', 'campaign_budget'])];
    const rows = await read(`SELECT customer.id, customer.currency_code, campaign.id, campaign.status, campaign.advertising_channel_type, campaign.bidding_strategy, campaign.bidding_strategy_type, ${paths.map(p => 'campaign.' + p).join(', ')} FROM campaign${inCampaign}`);
    const row = rows[0];
    need(rows.length === 1 && String(row?.customer?.id) === cid && String(row?.campaign?.id) === e.campaign, 'Could not confirm the campaign in the selected account.');
    if (['bids', 'target', 'strategy', 'shared_budget'].includes(e.kind) || e.kind === 'assets' && e.promotions?.length)
      need(context.currency && get(row, 'customer.currency_code') === context.currency, 'The account currency differs from the approved one.');
    if (['bids', 'target', 'strategy'].includes(e.kind)) {
      need(!get(row, 'campaign.bidding_strategy'), 'This campaign uses a shared bid strategy. Change that strategy in Google Ads.');
    }
    return row.campaign;
  };
  const channel = (c: any, allowed: string[]) => need(allowed.includes(get(c, 'advertising_channel_type')), `This edit is not available for a ${String(get(c, 'advertising_channel_type')).toLowerCase().replaceAll('_', ' ')} campaign.`);
  const readGroup = async () => {
    const rows = await read(`SELECT customer.id, campaign.id, ad_group.resource_name, ad_group.name, ad_group.type, ad_group.status, ad_group.cpc_bid_micros FROM ad_group${inGroup}`);
    const g = get(rows[0], 'ad_group');
    need(rows.length === 1 && String(rows[0]?.customer?.id) === cid && get(g, 'resource_name') === group, 'Could not confirm the ad group.');
    return g;
  };

  /** Live rows of one resource by resource name. */
  const list = async (from: string, columns: string[], where: string) => {
    // Google refuses a filter on a field that is not selected for link resources such as campaign_asset.
    const filters = where.replace(/'[^']*'/g, '').match(/\b[a-z_]+(?:\.[a-z_]+)+/g) ?? [];
    const rows = await read(`SELECT ${[...new Set([`${from}.resource_name`, ...columns, ...filters])].join(', ')} FROM ${from}${where}`);
    const map = new Map<string, any>();
    for (const row of rows) {
      const name = get(row, `${from}.resource_name`);
      need(typeof name === 'string' && name.startsWith(root) && !map.has(name), 'Unexpected Google Ads row.');
      map.set(name, row);
    }
    return map;
  };
  const KEYWORD = (from: string) => [`${from}.keyword.text`, `${from}.keyword.match_type`];
  const wordOf = (row: any, from: string) => ({ text: String(get(row, `${from}.keyword.text`)), match: String(get(row, `${from}.keyword.match_type`)) });
  const criterion = groupId ? 'ad_group_criterion' : 'campaign_criterion';
  const negatives = () => list(criterion, KEYWORD(criterion), `${groupId ? inGroup : inCampaign} AND ${criterion}.type = 'KEYWORD' AND ${criterion}.negative = TRUE${groupId ? " AND ad_group_criterion.status != 'REMOVED'" : ''}`);
  const keywords = () => list('ad_group_criterion', [...KEYWORD('ad_group_criterion'), 'ad_group_criterion.criterion_id', 'ad_group_criterion.status', 'ad_group_criterion.effective_cpc_bid_micros', 'ad_group_criterion.cpc_bid_micros'],
    `${groupId ? inGroup : `${inCampaign} AND ad_group.status != 'REMOVED'`} AND ad_group_criterion.type = 'KEYWORD' AND ad_group_criterion.negative = FALSE AND ad_group_criterion.status != 'REMOVED'`);
  const ads = () => list('ad_group_ad', ['ad_group_ad.status', 'ad_group_ad.ad.id', 'ad_group_ad.ad.name', 'ad_group_ad.ad.final_urls', 'ad_group_ad.ad.responsive_search_ad.headlines', 'ad_group_ad.ad.responsive_search_ad.descriptions'],
    `${groupId ? inGroup : inCampaign} AND ad_group_ad.status != 'REMOVED'`);
  const assets = () => list('campaign_asset', ['campaign_asset.status', 'campaign_asset.field_type', 'campaign_asset.asset', 'asset.id', 'asset.final_urls', 'asset.sitelink_asset.link_text', 'asset.callout_asset.callout_text', 'asset.structured_snippet_asset.header', 'asset.structured_snippet_asset.values', 'asset.call_asset.phone_number', 'asset.promotion_asset.promotion_target'],
    `${inCampaign} AND campaign_asset.status != 'REMOVED'`);
  const texts = (items: any[] | undefined) => (items ?? []).map(i => String(i?.text ?? i));
  const assetLabel = (row: any) => String(get(row, 'asset.sitelink_asset.link_text') ?? get(row, 'asset.callout_asset.callout_text') ?? get(row, 'asset.structured_snippet_asset.header') ?? get(row, 'asset.call_asset.phone_number') ?? get(row, 'asset.promotion_asset.promotion_target') ?? '');
  /** Criteria of one type on this campaign. */
  const criteria = (type: string, columns: string[]) => list('campaign_criterion', columns, `${inCampaign} AND campaign_criterion.type = '${type}'`);
  const cash = (amount: string) => ({ currency_code: context.currency, amount_micros: micros(amount) });
  const sameSite = (urls: string[], live: Map<string, any>) => {
    const known = new Set([host(context.site), ...[...live.values()].flatMap(r => (get(r, 'ad_group_ad.ad.final_urls') ?? []).map(host))].filter(Boolean));
    need(known.size && urls.every(u => known.has(host(u))), 'The page is on a different website from this business and its current ads.');
  };

  type Plan = { operations: Record<string, any>[]; verify: (names: string[]) => Promise<void>; summary: string };
  const update = (family: string, resource_name: string, path: string, value: unknown) => ({ [`${family}_operation`]: { update: { resource_name, ...nest(path, value) }, update_mask: path } });
  const create = (family: string, value: object) => ({ [`${family}_operation`]: { create: value } });

  const prepare = async (): Promise<Plan> => {
    const c = await readCampaign();
    if (groupId) need(await readGroup(), 'Missing ad group.');
    switch (e.kind) {
      case 'add_negatives': {
        channel(c, groupId ? ['SEARCH', 'SHOPPING'] : ['SEARCH', 'SHOPPING', 'PERFORMANCE_MAX']);
        const live = [...(await negatives()).values()].map(r => key(wordOf(r, criterion)));
        const fresh = e.items.filter(i => live.includes(key(i)));
        need(!fresh.length, `Already excluded: ${fresh.map(i => i.text).join(', ')}.`);
        for (const row of (await keywords()).values()) {
          if (get(row, 'ad_group_criterion.status') !== 'ENABLED') continue;
          const k = wordOf(row, 'ad_group_criterion'), clash = e.items.find(i => blocks(i, k.text));
          need(!clash, `"${clash?.text}" (${clash?.match.toLowerCase()}) would block the active keyword "${k.text}".`);
        }
        return {
          operations: e.items.map(i => create(criterion, { ...(groupId ? { ad_group: group } : { campaign }), negative: true, keyword: { text: i.text, match_type: i.match } })),
          verify: async names => { const after = await negatives(); need(e.items.every((i, n) => after.has(names[n]) && key(wordOf(after.get(names[n]), criterion)) === key(i)), 'Negative keyword verification failed.'); },
          summary: `Verified ${e.items.length} negative keyword(s) on ${groupId ? 'ad group ' + groupId : 'campaign ' + e.campaign}`,
        };
      }
      case 'lift_negatives': {
        const live = await negatives();
        const names = e.items.map(i => `${root}${groupId ? `adGroupCriteria/${groupId}` : `campaignCriteria/${e.campaign}`}~${i.id}`);
        e.items.forEach((i, n) => need(live.has(names[n]) && key(wordOf(live.get(names[n]), criterion)) === key(i), `The negative "${i.text}" has changed. Review again.`));
        return {
          operations: names.map(name => ({ [`${criterion}_operation`]: { remove: name } })),
          verify: async () => { const after = await negatives(); need(names.every(name => !after.has(name)), 'Negative keyword verification failed.'); },
          summary: `Verified ${names.length} negative keyword(s) lifted from ${groupId ? 'ad group ' + groupId : 'campaign ' + e.campaign}`,
        };
      }
      case 'status': {
        const from = e.to === 'ENABLED' ? 'PAUSED' : 'ENABLED';
        const [family, rows, idPath, label] = e.level === 'ad_group'
          ? ['ad_group', await list('ad_group', ['ad_group.id', 'ad_group.name', 'ad_group.status'], `${inCampaign} AND ad_group.status != 'REMOVED'`), 'ad_group.id', (r: any) => [String(get(r, 'ad_group.name'))]] as const
          : e.level === 'ad' ? ['ad_group_ad', await ads(), 'ad_group_ad.ad.id', (r: any) => [String(get(r, 'ad_group_ad.ad.name') ?? ''), ...texts(get(r, 'ad_group_ad.ad.responsive_search_ad.headlines'))]] as const
          : e.level === 'keyword' ? ['ad_group_criterion', await keywords(), 'ad_group_criterion.criterion_id', (r: any) => [wordOf(r, 'ad_group_criterion').text]] as const
          : ['campaign_asset', await assets(), 'asset.id', (r: any) => [assetLabel(r)]] as const;
        const targets = e.items.map(i => {
          const found = [...rows].filter(([, r]) => String(get(r, idPath)) === i.id);
          need(found.length === 1, `Could not find "${i.name}" (${i.id}).`);
          const [name, row] = found[0];
          need(label(row).some(v => v && plain(v) === plain(i.name)), `${i.id} is not "${i.name}". Read it again.`);
          need(get(row, `${family}.status`) === from, `"${i.name}" is no longer ${from.toLowerCase()}. Review again.`);
          return name;
        });
        if (e.to === 'PAUSED' && e.level !== 'asset')
          need([...rows.values()].filter(r => get(r, `${family}.status`) === 'ENABLED').length > targets.length, e.level === 'ad' ? 'This would leave the ad group without an active ad.' : 'This would leave the campaign without an active ad group. Pause the campaign instead.');
        return {
          operations: targets.map(name => update(family, name, 'status', e.to)),
          verify: async () => {
            const after = e.level === 'ad_group' ? await list('ad_group', ['ad_group.status'], `${inCampaign} AND ad_group.status != 'REMOVED'`) : e.level === 'ad' ? await ads() : e.level === 'keyword' ? await keywords() : await assets();
            need(targets.every(name => get(after.get(name), `${family}.status`) === e.to), 'Status verification failed.');
          },
          summary: `Verified ${targets.length} ${e.level.replace('_', ' ')}(s) ${e.to} in campaign ${e.campaign}`,
        };
      }
      case 'bids': {
        need(get(c, 'bidding_strategy_type') === 'MANUAL_CPC', 'This campaign sets bids automatically. Change its target instead of single bids.');
        const g = await readGroup(), live = await keywords();
        const plan = e.items.map(i => {
          const name = i.id ? `${root}adGroupCriteria/${groupId}~${i.id}` : group, row = live.get(name);
          if (i.id) need(row && plain(wordOf(row, 'ad_group_criterion').text) === plain(i.text!), `Could not confirm the keyword "${i.text}".`);
          need(String(i.id ? get(row, 'ad_group_criterion.effective_cpc_bid_micros') : get(g, 'cpc_bid_micros')) === micros(i.from), `The live bid of ${i.text ? `"${i.text}"` : 'the ad group'} has changed. Review again.`);
          return { name, family: i.id ? 'ad_group_criterion' : 'ad_group', to: micros(i.to) };
        });
        return {
          operations: plan.map(p => update(p.family, p.name, 'cpc_bid_micros', p.to)),
          verify: async () => {
            const after = await keywords(), again = await readGroup();
            need(plan.every(p => String(p.family === 'ad_group' ? get(again, 'cpc_bid_micros') : get(after.get(p.name), 'ad_group_criterion.cpc_bid_micros')) === p.to), 'Bid verification failed.');
          },
          summary: `Verified ${plan.length} max CPC bid(s) in ad group ${groupId}`,
        };
      }
      case 'target': {
        const path = TARGETS[e.setting][get(c, 'bidding_strategy_type')];
        need(path, `The current bid strategy (${get(c, 'bidding_strategy_type')}) has no ${e.setting.replace('_', ' ')}.`);
        const roas = e.setting === 'target_roas';
        const same = (live: unknown, approved?: string) => approved ? Math.abs(Number(live ?? 0) - (roas ? Number(approved) : Number(micros(approved)))) < 1e-9 : !Number(live ?? 0);
        need(same(get(c, path), e.from), 'The live target has changed. Review again.');
        return {
          operations: [update('campaign', campaign, path, roas ? Number(e.to) : micros(e.to))],
          verify: async () => need(same(get(await readCampaign(), path), e.to), 'Target verification failed.'),
          summary: `Verified campaign ${e.campaign} · ${e.setting.replace('_', ' ')} ${e.from ?? 'none'} → ${e.to}`,
        };
      }
      case 'strategy': {
        need(get(c, 'bidding_strategy_type') === e.from, 'The live bid strategy has changed. Review again.');
        channel(c, e.to === 'MAXIMIZE_CLICKS' || e.to === 'MANUAL_CPC' ? ['SEARCH', 'SHOPPING'] : ['SEARCH', 'PERFORMANCE_MAX', 'DISPLAY']);
        const [path, value] = e.to === 'MAXIMIZE_CLICKS' ? ['target_spend.cpc_bid_ceiling_micros', micros(e.max_cpc!)]
          : e.to === 'MANUAL_CPC' ? ['manual_cpc.enhanced_cpc_enabled', false]
          : e.to === 'MAXIMIZE_CONVERSIONS' ? ['maximize_conversions.target_cpa_micros', e.target_cpa ? micros(e.target_cpa) : '0']
          : ['maximize_conversion_value.target_roas', Number(e.target_roas ?? 0)];
        return {
          operations: [update('campaign', campaign, path as string, value)],
          verify: async () => {
            const after = await readCampaign();
            need(get(after, 'bidding_strategy_type') === (e.to === 'MAXIMIZE_CLICKS' ? 'TARGET_SPEND' : e.to) && (e.to === 'MANUAL_CPC' || Number(get(after, path as string) ?? 0) === Number(value)), 'Bid strategy verification failed.');
          },
          summary: `Verified campaign ${e.campaign} · bid strategy ${e.from} → ${e.to}`,
        };
      }
      case 'ad': {
        channel(c, ['SEARCH']);
        const live = await ads();
        sameSite([e.final_url], live);
        const wording = (h: string[], d: string[]) => JSON.stringify([h.map(plain).sort(), d.map(plain).sort()]);
        const wanted = wording(e.headlines, e.descriptions);
        const wordingOf = (r: any) => wording(texts(get(r, 'ad_group_ad.ad.responsive_search_ad.headlines')), texts(get(r, 'ad_group_ad.ad.responsive_search_ad.descriptions')));
        need(![...live.values()].some(r => wordingOf(r) === wanted), 'This ad already exists in the ad group.');
        return {
          operations: [create('ad_group_ad', { ad_group: group, status: 'PAUSED', ad: { final_urls: [e.final_url], responsive_search_ad: {
            ...(e.path1 ? { path1: e.path1 } : {}), ...(e.path2 ? { path2: e.path2 } : {}), headlines: e.headlines.map(text => ({ text })), descriptions: e.descriptions.map(text => ({ text })) } } })],
          verify: async ([name]) => { const row = (await ads()).get(name); need(row && get(row, 'ad_group_ad.status') === 'PAUSED' && wordingOf(row) === wanted && isDeepStrictEqual(get(row, 'ad_group_ad.ad.final_urls'), [e.final_url]), 'Ad verification failed.'); },
          summary: `Verified 1 PAUSED responsive search ad in ad group ${groupId}`,
        };
      }
      case 'assets': {
        channel(c, ['SEARCH', 'PERFORMANCE_MAX']);
        const live = await assets(), links = e.sitelinks ?? [];
        const urls = [...links, ...(e.promotions ?? [])].map(s => s.final_url);
        if (urls.length) sameSite(urls, await ads());
        const wanted = [
          ...links.map(s => ({ type: 'SITELINK', label: s.text, body: { final_urls: [s.final_url], sitelink_asset: { link_text: s.text, ...(s.description1 ? { description1: s.description1, description2: s.description2 } : {}) } } })),
          ...(e.callouts ?? []).map(text => ({ type: 'CALLOUT', label: text, body: { callout_asset: { callout_text: text } } })),
          ...(e.snippets ?? []).map(s => ({ type: 'STRUCTURED_SNIPPET', label: s.header, body: { structured_snippet_asset: { header: s.header, values: s.values } } })),
          ...(e.calls ?? []).map(c => ({ type: 'CALL', label: c.phone, body: { call_asset: { country_code: c.country, phone_number: c.phone } } })),
          ...(e.promotions ?? []).map(p => ({ type: 'PROMOTION', label: p.target, body: { final_urls: [p.final_url], promotion_asset: { promotion_target: p.target, language_code: p.language,
            ...(p.percent_off ? { percent_off: String(Number(p.percent_off) * 10_000) } : { money_amount_off: cash(p.amount_off!) }),
            ...(p.code ? { promotion_code: p.code } : p.orders_over ? { orders_over_amount: cash(p.orders_over) } : {}),
            ...(p.start ? { redemption_start_date: p.start, start_date: p.start } : {}), ...(p.end ? { redemption_end_date: p.end, end_date: p.end } : {}) } } })),
        ];
        const has = (rows: Map<string, any>, type: string, label: string, status?: string) => [...rows.values()].some(r => get(r, 'campaign_asset.field_type') === type && plain(assetLabel(r)) === plain(label) && (!status || get(r, 'campaign_asset.status') === status));
        for (const w of wanted) need(!has(live, w.type, w.label), `"${w.label}" is already on this campaign.`);
        return {
          operations: [...wanted.map((w, i) => create('asset', { resource_name: `${root}assets/-${i + 1}`, ...w.body })),
            ...wanted.map((w, i) => create('campaign_asset', { campaign, asset: `${root}assets/-${i + 1}`, field_type: w.type, status: 'PAUSED' }))],
          verify: async names => {
            const after = await assets();
            wanted.forEach((w, i) => { const name = names[wanted.length + i], row = after.get(name); need(row && has(new Map([[name, row]]), w.type, w.label, 'PAUSED'), 'Asset verification failed.'); });
          },
          summary: `Verified ${wanted.length} PAUSED asset(s) on campaign ${e.campaign}`,
        };
      }
      case 'locations': {
        const known = await read(`SELECT geo_target_constant.id, geo_target_constant.canonical_name, geo_target_constant.status FROM geo_target_constant WHERE geo_target_constant.id IN (${e.items.map(i => i.id).join(', ')})`);
        for (const i of e.items) need(known.some(r => String(get(r, 'geo_target_constant.id')) === i.id && get(r, 'geo_target_constant.status') === 'ENABLED' && plain(String(get(r, 'geo_target_constant.canonical_name'))) === plain(i.name)), `Location ${i.id} is not "${i.name}".`);
        const places = () => list('campaign_criterion', ['campaign_criterion.location.geo_target_constant', 'campaign_criterion.negative'], `${inCampaign} AND campaign_criterion.type = 'LOCATION'`);
        const live = [...(await places()).values()], place = (value: string) => `geoTargetConstants/${value}`;
        for (const i of e.items) need(!live.some(r => get(r, 'campaign_criterion.location.geo_target_constant') === place(i.id)), `"${i.name}" is already set on this campaign.`);
        // The first target location would silently narrow a campaign that runs everywhere.
        if (e.mode === 'add') need(live.some(r => !get(r, 'campaign_criterion.negative')), 'This campaign targets every location. Adding one would restrict it; set its area in Google Ads.');
        return {
          operations: e.items.map(i => create('campaign_criterion', { campaign, ...(e.mode === 'exclude' ? { negative: true } : {}), location: { geo_target_constant: place(i.id) } })),
          verify: async names => { const after = await places(); need(e.items.every((i, n) => get(after.get(names[n]), 'campaign_criterion.location.geo_target_constant') === place(i.id) && !!get(after.get(names[n]), 'campaign_criterion.negative') === (e.mode === 'exclude')), 'Location verification failed.'); },
          summary: `Verified ${e.items.length} location(s) ${e.mode === 'add' ? 'added to' : 'excluded from'} campaign ${e.campaign}`,
        };
      }
      case 'network': {
        channel(c, ['SEARCH']);
        const path = NETWORK[e.setting];
        need(!!get(c, path) === e.from, 'The live network setting has changed. Review again.');
        return {
          operations: [update('campaign', campaign, path, e.to)],
          verify: async () => need(!!get(await readCampaign(), path) === e.to, 'Network verification failed.'),
          summary: `Verified campaign ${e.campaign} · ${e.setting.replace('_', ' ')} ${e.to ? 'on' : 'off'}`,
        };
      }
      case 'schedule': {
        const F = 'campaign_criterion.ad_schedule.';
        const slots = async () => {
          const rows = await criteria('AD_SCHEDULE', [...['day_of_week', 'start_hour', 'start_minute', 'end_hour', 'end_minute'].map(f => F + f), 'campaign_criterion.bid_modifier']);
          const clock = (r: any, side: string) => `${String(Number(get(r, `${F}${side}_hour`) ?? 0)).padStart(2, '0')}:${Object.keys(MINUTE).find(k => MINUTE[k] === (get(r, `${F}${side}_minute`) ?? 'ZERO'))}`;
          return new Map([...rows].map(([name, r]) => [name, { key: slotKey({ day: String(get(r, F + 'day_of_week')), start: clock(r, 'start'), end: clock(r, 'end') }), modifier: Number(get(r, 'campaign_criterion.bid_modifier') || 1) }]));
        };
        const live = await slots(), keys = (rows: typeof live) => [...rows.values()].map(s => s.key).sort();
        need(isDeepStrictEqual(keys(live), e.from.map(slotKey).sort()), 'The live ad schedule has changed. Review again.');
        const wanted = e.to.map(slotKey), gone = [...live].filter(([, s]) => !wanted.includes(s.key)), fresh = e.to.filter(s => !e.from.some(old => slotKey(old) === slotKey(s)));
        need(gone.every(([, s]) => Math.abs(s.modifier - 1) < 1e-6), 'A slot that would be removed carries its own bid adjustment. Change this schedule in Google Ads.');
        return {
          operations: [...gone.map(([name]) => ({ campaign_criterion_operation: { remove: name } })),
            ...fresh.map(s => create('campaign_criterion', { campaign, ad_schedule: { day_of_week: s.day, start_hour: Number(s.start.slice(0, 2)), start_minute: MINUTE[s.start.slice(3)], end_hour: Number(s.end.slice(0, 2)), end_minute: MINUTE[s.end.slice(3)] } }))],
          verify: async () => need(isDeepStrictEqual(keys(await slots()), [...wanted].sort()), 'Ad schedule verification failed.'),
          summary: `Verified campaign ${e.campaign} · ${e.to.length ? `${e.to.length} ad schedule slot(s)` : 'ads at all hours'}`,
        };
      }
      case 'device': {
        const strategy = String(get(c, 'bidding_strategy_type'));
        need(['MANUAL_CPC', 'TARGET_SPEND'].includes(strategy) || ['0', '-100'].includes(e.to), 'This campaign bids automatically, so Google only accepts switching a device off or back on.');
        const devices = () => criteria('DEVICE', ['campaign_criterion.device.type', 'campaign_criterion.bid_modifier']);
        const percent = (row: any) => { const v = get(row, 'campaign_criterion.bid_modifier'); return String(v == null ? 0 : Math.round((Number(v) - 1) * 100)); };
        const find = (rows: Map<string, any>, type: string) => [...rows].find(([, r]) => get(r, 'campaign_criterion.device.type') === type);
        const rows = await devices(), live = find(rows, e.device);
        need((live ? percent(live[1]) : '0') === e.from, 'The live device adjustment has changed. Review again.');
        if (e.to === '-100') need(['MOBILE', 'DESKTOP', 'TABLET'].some(d => d !== e.device && percent(find(rows, d)?.[1]) !== '-100'), 'This would leave the campaign without any device.');
        const value = Number((1 + Number(e.to) / 100).toFixed(2));
        return {
          operations: [live ? update('campaign_criterion', live[0], 'bid_modifier', value) : create('campaign_criterion', { campaign, device: { type: e.device }, bid_modifier: value })],
          verify: async () => { const after = find(await devices(), e.device); need(after && percent(after[1]) === e.to, 'Device verification failed.'); },
          summary: `Verified campaign ${e.campaign} · ${e.device.toLowerCase().replace('_', ' ')} bid adjustment ${e.from}% → ${e.to}%`,
        };
      }
      case 'audience': {
        channel(c, ['SEARCH', 'SHOPPING']);
        const lists = await list('user_list', ['user_list.name', 'user_list.membership_status', 'user_list.eligible_for_search'], ` WHERE user_list.id IN (${e.items.map(i => i.id).join(', ')})`);
        const names = e.items.map(i => {
          const found = [...lists].find(([, r]) => String(get(r, 'user_list.id')) === i.id);
          need(found && plain(String(get(found[1], 'user_list.name'))) === plain(i.name), `Audience ${i.id} is not "${i.name}".`);
          need(get(found[1], 'user_list.eligible_for_search') === true, `"${i.name}" cannot be used on Google Search.`);
          return found[0];
        });
        const used = () => criteria('USER_LIST', ['campaign_criterion.user_list.user_list', 'campaign_criterion.negative']);
        const live = [...(await used()).values()], observing = (campaignRow: any) => (get(campaignRow, 'targeting_setting.target_restrictions') ?? []).some((r: any) => get(r, 'targeting_dimension') === 'AUDIENCE' && get(r, 'bid_only') === true);
        names.forEach((name, i) => need(!live.some(r => get(r, 'campaign_criterion.user_list.user_list') === name), `"${e.items[i].name}" is already set on this campaign.`));
        const exclude = e.mode === 'exclude', open = observing(c);
        // Without this setting Google would show the ads to the listed people only.
        if (!exclude) need(open || !live.some(r => !get(r, 'campaign_criterion.negative')), 'This campaign shows ads only to its audiences. Change that in Google Ads first.');
        return {
          operations: [...(exclude || open ? [] : [update('campaign', campaign, 'targeting_setting.target_restriction_operations', [{ operator: 'ADD', value: { targeting_dimension: 'AUDIENCE', bid_only: true } }])]),
            ...names.map(name => create('campaign_criterion', { campaign, ...(exclude ? { negative: true } : {}), user_list: { user_list: name } }))],
          verify: async () => {
            const after = [...(await used()).values()];
            need(names.every(name => after.some(r => get(r, 'campaign_criterion.user_list.user_list') === name && !!get(r, 'campaign_criterion.negative') === exclude)) && (exclude || observing(await readCampaign())), 'Audience verification failed.');
          },
          summary: `Verified ${names.length} audience(s) ${exclude ? 'excluded from' : 'observed on'} campaign ${e.campaign}`,
        };
      }
      case 'negative_list': {
        const shared = `${root}sharedSets/${e.list.id}`;
        const set = (await list('shared_set', ['shared_set.name', 'shared_set.type', 'shared_set.status'], ` WHERE shared_set.id = ${e.list.id}`)).get(shared);
        need(set && get(set, 'shared_set.type') === 'NEGATIVE_KEYWORDS' && get(set, 'shared_set.status') === 'ENABLED' && plain(String(get(set, 'shared_set.name'))) === plain(e.list.name), `Negative keyword list ${e.list.id} is not "${e.list.name}".`);
        const attached = async () => [...await list('campaign_shared_set', ['campaign_shared_set.shared_set', 'campaign_shared_set.status'], `${inCampaign} AND campaign_shared_set.status = 'ENABLED'`)].find(([, r]) => get(r, 'campaign_shared_set.shared_set') === shared);
        const live = await attached();
        if (e.mode === 'attach') {
          need(!live, `"${e.list.name}" is already on this campaign.`);
          const words = [...(await list('shared_criterion', KEYWORD('shared_criterion'), ` WHERE shared_set.id = ${e.list.id} AND shared_criterion.type = 'KEYWORD'`)).values()].map(r => wordOf(r, 'shared_criterion'));
          need(words.length, `"${e.list.name}" has no keywords.`);
          for (const row of (await keywords()).values()) {
            if (get(row, 'ad_group_criterion.status') !== 'ENABLED') continue;
            const k = wordOf(row, 'ad_group_criterion'), clash = words.find(w => blocks(w, k.text));
            need(!clash, `"${clash?.text}" in this list would block the active keyword "${k.text}".`);
          }
        } else need(live, `"${e.list.name}" is not on this campaign.`);
        return {
          operations: [e.mode === 'attach' ? create('campaign_shared_set', { campaign, shared_set: shared }) : { campaign_shared_set_operation: { remove: live![0] } }],
          verify: async () => need(!!(await attached()) === (e.mode === 'attach'), 'Negative list verification failed.'),
          summary: `Verified negative keyword list "${e.list.name}" ${e.mode === 'attach' ? 'attached to' : 'detached from'} campaign ${e.campaign}`,
        };
      }
      case 'shared_budget': {
        const budget = String(get(c, 'campaign_budget') ?? '');
        need(new RegExp(`^${root}campaignBudgets/\\d+$`).test(budget), 'Could not confirm the budget of this campaign.');
        const readBudget = async () => {
          const rows = await list('campaign_budget', ['campaign_budget.amount_micros', 'campaign_budget.explicitly_shared', 'campaign_budget.period'], ` WHERE campaign_budget.resource_name = '${budget}'`);
          const b = rows.get(budget);
          need(b && get(b, 'campaign_budget.explicitly_shared') === true && get(b, 'campaign_budget.period') === 'DAILY', 'This is not a shared daily budget. Use update_budget for the campaign itself.');
          return String(get(b, 'campaign_budget.amount_micros'));
        };
        need(await readBudget() === micros(e.from), 'The live shared budget has changed. Review again.');
        const sharing = [...(await list('campaign', ['campaign.id', 'campaign.name'], ` WHERE campaign.campaign_budget = '${budget}' AND campaign.status != 'REMOVED'`)).values()].map(r => `${get(r, 'campaign.id')} ${plain(String(get(r, 'campaign.name')))}`).sort();
        need(isDeepStrictEqual(sharing, e.campaigns.map(x => `${x.id} ${plain(x.name)}`).sort()), 'The campaigns on this shared budget differ from the approved list. Review again.');
        return {
          operations: [update('campaign_budget', budget, 'amount_micros', micros(e.to))],
          verify: async () => need(await readBudget() === micros(e.to), 'Shared budget verification failed.'),
          summary: `Verified shared daily budget of ${e.campaigns.length} campaign(s) ${e.from} → ${e.to} ${context.currency}`,
        };
      }
    }
  };

  const first = await prepare();
  const request = { mutate_operations: first.operations, partial_failure: false, response_content_type: 'RESOURCE_NAME_ONLY' };
  await call('GOOGLEADS_BATCH_MUTATE', { ...request, validate_only: true });
  const plan = await prepare();
  need(isDeepStrictEqual(plan.operations, first.operations), 'The account changed during the check. Review again.');
  const result = await call('GOOGLEADS_BATCH_MUTATE', { ...request, validate_only: false }, true);
  const receipts = get(result, 'mutate_operation_responses');
  need(Array.isArray(receipts) && receipts.length === plan.operations.length, 'Incomplete receipts.');
  const names = plan.operations.map((op, i) => String(get(receipts[i], `${Object.keys(op)[0].replace(/_operation$/, '_result')}.resource_name`) ?? ''));
  need(names.every(name => name.startsWith(root)), 'Incomplete receipts.');
  await plan.verify(names);
  return plan.summary;
}
