// Typed edits inside a live Google Ads campaign, against a small simulated account. No network.
import assert from 'node:assert/strict';
import { blocks, editReduces, editType, executeEdit, validateEdit, type GoogleEdit } from '../server/google-edits.ts';
import { proposalChecks, addDays, today } from '../server/checks.ts';
import { metaExecutionSteps } from '../server/meta-execution.ts';
import { agencyToolDefinitions } from '../server/tools.ts';
import { exec, now, one } from '../server/db.ts';
import { PIPELINES, taskAgent } from '../server/registry.ts';

const cid = '1234567890', root = `customers/${cid}/`, campaign = '101', group = '55';
type Row = Record<string, any>;
/** Applies the exact operations it receives, so a wrong field name or resource shows up as a failed read-back. */
function account(change: Row = {}) {
  const state: Record<string, Row[]> = {
    campaign: [{ customer: { id: cid, currency_code: 'EUR' }, campaign: { resource_name: `${root}campaigns/101`, id: campaign, name: 'Repairs', campaign_budget: `${root}campaignBudgets/8`, status: 'ENABLED', advertising_channel_type: 'SEARCH', bidding_strategy_type: 'MANUAL_CPC',
      network_settings: { target_search_network: true, target_content_network: false }, ...change.campaign } }],
    ad_group: [{ customer: { id: cid }, ad_group: { resource_name: `${root}adGroups/55`, id: group, name: 'Repairs', status: 'ENABLED', type: 'SEARCH_STANDARD', cpc_bid_micros: '2000000' } },
      { customer: { id: cid }, ad_group: { resource_name: `${root}adGroups/56`, id: '56', name: 'Installs', status: 'PAUSED', type: 'SEARCH_STANDARD', cpc_bid_micros: '2000000' } }],
    ad_group_criterion: [
      { ad_group_criterion: { resource_name: `${root}adGroupCriteria/55~11`, criterion_id: '11', keyword: { text: 'boiler repair', match_type: 'PHRASE' }, status: 'ENABLED', negative: false, effective_cpc_bid_micros: '2000000' } },
      { ad_group_criterion: { resource_name: `${root}adGroupCriteria/55~12`, criterion_id: '12', keyword: { text: 'boiler service', match_type: 'EXACT' }, status: 'PAUSED', negative: false, effective_cpc_bid_micros: '2000000' } }],
    campaign_criterion: [{ campaign_criterion: { resource_name: `${root}campaignCriteria/101~90`, keyword: { text: 'jobs', match_type: 'BROAD' }, negative: true, type: 'KEYWORD' } },
      { campaign_criterion: { resource_name: `${root}campaignCriteria/101~2840`, location: { geo_target_constant: 'geoTargetConstants/2840' }, negative: false, type: 'LOCATION' } }],
    ad_group_ad: [{ ad_group_ad: { resource_name: `${root}adGroupAds/55~71`, status: 'ENABLED', ad: { id: '71', final_urls: ['https://www.example.com/repair'], responsive_search_ad: { headlines: [{ text: 'Boiler Repair' }, { text: 'Same Day' }, { text: 'Call Us' }], descriptions: [{ text: 'One' }, { text: 'Two' }] } } } }],
    campaign_asset: [], asset: [], campaign_shared_set: [],
    campaign_budget: [{ campaign_budget: { resource_name: `${root}campaignBudgets/8`, amount_micros: '50000000', explicitly_shared: true, period: 'DAILY' } }],
    user_list: [{ user_list: { resource_name: `${root}userLists/9`, id: '9', name: 'All visitors', eligible_for_search: true } }],
    shared_set: [{ shared_set: { resource_name: `${root}sharedSets/8`, id: '8', name: 'Job seekers', type: 'NEGATIVE_KEYWORDS', status: 'ENABLED' } }],
    shared_criterion: [{ shared_criterion: { resource_name: `${root}sharedCriteria/8~1`, keyword: { text: 'vacancy', match_type: 'BROAD' }, type: 'KEYWORD' } }],
    geo_target_constant: [{ geo_target_constant: { id: '1023191', canonical_name: 'New York,New York,United States', status: 'ENABLED' } }],
  };
  let next = 500, writes = 0, reads = 0; const sent: any[] = [];
  const RESOURCE: Record<string, string> = { ad_group_criterion: 'adGroupCriteria', campaign_criterion: 'campaignCriteria', ad_group_ad: 'adGroupAds', campaign_asset: 'campaignAssets', asset: 'assets', campaign_shared_set: 'campaignSharedSets' };
  const merge = (to: Row, from: Row) => { for (const [k, v] of Object.entries(from)) if (v && typeof v === 'object' && !Array.isArray(v)) merge(to[k] ??= {}, v); else to[k] = v; };
  const call = async (tool: string, args: any, write = false) => {
    if (tool === 'GOOGLEADS_SEARCH_GAQL') {
      reads++; change.onRead?.(reads, state);
      const family = / FROM (\w+)/.exec(args.query)![1];
      assert.doesNotMatch(args.query, /undefined|null/);
      // Google refuses a filter on a field that the query does not select for link resources.
      const [selected, filter] = args.query.replace(/'[^']*'/g, '').split(' FROM ');
      if (family === 'campaign_asset') for (const field of filter.match(/\b[a-z_]+\.[a-z_.]+/g)) assert.ok(selected.includes(field), field);
      const rows = state[family].filter(r => {
        const v = r[family];
        if (/negative = TRUE/.test(args.query) && !(v.negative && v.keyword)) return false;
        if (/negative = FALSE/.test(args.query) && v.negative) return false;
        for (const [type, field] of [['LOCATION', 'location'], ['AD_SCHEDULE', 'ad_schedule'], ['DEVICE', 'device'], ['USER_LIST', 'user_list']]) if (args.query.includes(`type = '${type}'`) && !v[field]) return false;
        const g = /ad_group\.id = (\d+)/.exec(args.query)?.[1];
        return !(family === 'ad_group' && g && v.id !== g);
      });
      return { results: structuredClone(rows) };
    }
    assert.equal(tool, 'GOOGLEADS_BATCH_MUTATE'); assert.equal(args.partial_failure, false);
    if (args.validate_only) { change.onValidate?.(state); return {}; }
    assert.ok(write); writes++; sent.push(...args.mutate_operations);
    const temp = new Map<string, string>();
    return { mutate_operation_responses: args.mutate_operations.map((op: any) => {
      const family = Object.keys(op)[0].replace('_operation', ''), body = op[`${family}_operation`];
      let name = body.remove ?? body.update?.resource_name;
      if (body.remove) state[family] = state[family].filter(r => r[family].resource_name !== name);
      else if (body.update) { const row = state[family].find(r => r[family].resource_name === name)!; assert.ok(row, name);
        if (!change.misread) { const added = body.update.targeting_setting?.target_restriction_operations;
          if (added) row.campaign.targeting_setting = { target_restrictions: added.map((o: any) => o.value) }; else merge(row[family], body.update);
          if (family === 'campaign') for (const [k, t] of Object.entries({ target_spend: 'TARGET_SPEND', maximize_conversions: 'MAXIMIZE_CONVERSIONS', manual_cpc: 'MANUAL_CPC' })) if (k in body.update) row.campaign.bidding_strategy_type = t; } }
      else {
        name = `${root}${RESOURCE[family]}/${family.startsWith('ad_group') ? group + '~' : family.startsWith('campaign') ? campaign + '~' : ''}${++next}`;
        if (body.create.resource_name) temp.set(body.create.resource_name, name);
        const row: Row = { [family]: { ...structuredClone(body.create), resource_name: name } };
        if (family === 'campaign_asset') { row.campaign_asset.asset = temp.get(row.campaign_asset.asset); row.asset = state.asset.find(a => a.asset.resource_name === row.campaign_asset.asset)!.asset; }
        if (family === 'campaign_shared_set') row.campaign_shared_set.status = 'ENABLED';
        if (family === 'asset') row.asset.id = String(next);
        state[family].push(row);
      }
      return { [`${family}_result`]: { resource_name: name } };
    }) };
  };
  return { state, call, sent, writes: () => writes };
}
const settings = { guardrails: { max_budget_change_pct: 20 } };
const spec = (e: any, extra: Row = {}) => ({ google_edit: e, execution: 'api', entity: { level: e.group ? 'ad_group' : 'campaign', id: e.group ?? e.campaign }, ...extra });
const approve = (e: any, extra: Row = {}) => validateEdit(spec(e, extra), editType(e), settings);
const run = (e: any, a = account(), extra: Row = {}) => executeEdit(cid, approve(e, extra), { currency: 'EUR', site: 'https://example.com' }, a.call);
const refused = async (e: any, reason: RegExp, change: Row = {}, extra: Row = {}) => { const a = account(change); await assert.rejects(run(e, a, extra), reason); assert.equal(a.writes(), 0, 'nothing may be written'); };

// Google matches negatives word for word.
assert.ok(blocks({ text: 'Free', match: 'BROAD' }, 'boiler free quote')); assert.ok(!blocks({ text: 'free', match: 'BROAD' }, 'boiler freedom'));
assert.ok(blocks({ text: 'boiler repair', match: 'PHRASE' }, 'cheap boiler repair')); assert.ok(!blocks({ text: 'repair boiler', match: 'PHRASE' }, 'boiler repair'));
assert.ok(!blocks({ text: 'boiler', match: 'EXACT' }, 'boiler repair'));

const base = { campaign };
const negative = { kind: 'add_negatives', ...base, items: [{ text: 'free course', match: 'PHRASE' }, { text: 'salary', match: 'BROAD' }] };
{ const a = account(); assert.match(await run(negative, a), /2 negative/); assert.equal(a.writes(), 1); assert.equal(a.state.campaign_criterion.length, 4); assert.ok(a.sent.every(o => o.campaign_criterion_operation.create.negative)); }
{ const a = account(); await run({ ...negative, group }, a); assert.ok(a.sent.every(o => o.ad_group_criterion_operation.create.ad_group === `${root}adGroups/55`)); }
await refused({ ...negative, items: [{ text: 'repair', match: 'BROAD' }] }, /block the active keyword "boiler repair"/);
await refused({ ...negative, items: [{ text: 'Jobs', match: 'BROAD' }] }, /Already excluded/);
await refused(negative, /not available/, { campaign: { advertising_channel_type: 'VIDEO' } });
{ const a = account(); await run({ kind: 'lift_negatives', ...base, items: [{ id: '90', text: 'jobs', match: 'BROAD' }] }, a); assert.equal(a.state.campaign_criterion.length, 1); }
await refused({ kind: 'lift_negatives', ...base, items: [{ id: '90', text: 'other', match: 'BROAD' }] }, /changed/);

// Keywords, ads and groups the panel created paused can be switched on.
const on = { kind: 'status', ...base, level: 'keyword', group, to: 'ENABLED', items: [{ id: '12', name: 'boiler service' }] };
{ const a = account(); await run(on, a); assert.equal(a.state.ad_group_criterion[1].ad_group_criterion.status, 'ENABLED'); }
await refused({ ...on, items: [{ id: '11', name: 'boiler repair' }] }, /no longer paused/);
await refused({ ...on, items: [{ id: '12', name: 'another name' }] }, /is not/);
{ const a = account(); await run({ kind: 'status', ...base, level: 'ad_group', to: 'ENABLED', items: [{ id: '56', name: 'Installs' }] }, a); assert.equal(a.state.ad_group[1].ad_group.status, 'ENABLED'); }
const stop = { kind: 'status', ...base, level: 'ad', group, to: 'PAUSED', items: [{ id: '71', name: 'Boiler Repair' }] };
assert.throws(() => approve(stop), /owner request/);
await refused(stop, /without an active ad/, {}, { reduction_check: { ground: 'owner_request' } });
assert.throws(() => approve({ ...on, to: 'PAUSED' }, { reduction_check: { ground: 'owner_request' } }), /google_keywords/);

// Bids and targets start from the live value and respect the step limit.
{ const a = account(); await run({ kind: 'bids', ...base, group, items: [{ from: '2', to: '2.2' }, { id: '11', text: 'boiler repair', from: '2', to: '1.8' }] }, a); assert.equal(a.state.ad_group[0].ad_group.cpc_bid_micros, '2200000'); assert.equal(a.state.ad_group_criterion[0].ad_group_criterion.cpc_bid_micros, '1800000'); }
assert.throws(() => approve({ kind: 'bids', ...base, group, items: [{ from: '2', to: '3' }] }), /50\.0%/);
await refused({ kind: 'bids', ...base, group, items: [{ from: '1.9', to: '2' }] }, /has changed/);
const auto = { campaign: { bidding_strategy_type: 'MAXIMIZE_CONVERSIONS', maximize_conversions: { target_cpa_micros: '40000000' } } };
await refused({ kind: 'bids', ...base, group, items: [{ from: '2', to: '2.2' }] }, /automatically/, auto);
const target = { kind: 'target', ...base, setting: 'target_cpa', from: '40', to: '44' };
{ const a = account(auto); assert.match(await run(target, a), /40 → 44/); assert.equal(a.sent[0].campaign_operation.update_mask, 'maximize_conversions.target_cpa_micros'); }
await refused(target, /has no target cpa/);
await refused(target, /shared bid strategy/, { campaign: { ...auto.campaign, bidding_strategy: `${root}biddingStrategies/4` } });
await refused(target, /currency/, { onRead: (_: number, s: any) => { s.campaign[0].customer.currency_code = 'USD'; } });
{ const a = account(); await run({ kind: 'strategy', ...base, from: 'MANUAL_CPC', to: 'MAXIMIZE_CLICKS', max_cpc: '3' }, a); assert.equal(a.state.campaign[0].campaign.target_spend.cpc_bid_ceiling_micros, '3000000'); }
assert.throws(() => approve({ kind: 'strategy', ...base, from: 'MANUAL_CPC', to: 'MAXIMIZE_CLICKS' }), /limit/);

// New ads and assets are always paused and stay on the business website.
const ad = { kind: 'ad', ...base, group, final_url: 'https://example.com/boilers', headlines: ['Fast Boiler Help', 'Local Engineers', 'Book Online'], descriptions: ['Book a visit today.', 'Clear prices before we start.'] };
{ const a = account(); await run(ad, a); assert.equal(a.state.ad_group_ad.at(-1)!.ad_group_ad.status, 'PAUSED'); }
await refused({ ...ad, final_url: 'https://elsewhere.test/x' }, /different website/);
assert.throws(() => approve({ ...ad, headlines: ['This headline is far longer than thirty', 'b', 'c'] }), /headlines/);
const assets = { kind: 'assets', ...base, sitelinks: [{ text: 'Prices', final_url: 'https://example.com/prices' }], callouts: ['Same day visits'], snippets: [{ header: 'Types', values: ['Combi', 'System', 'Regular'] }] };
{ const a = account(); assert.match(await run(assets, a), /3 PAUSED/); assert.ok(a.state.campaign_asset.every(r => r.campaign_asset.status === 'PAUSED'));
  await run({ kind: 'status', ...base, level: 'asset', to: 'ENABLED', items: [{ id: a.state.asset[0].asset.id, name: 'Prices' }] }, a); assert.equal(a.state.campaign_asset[0].campaign_asset.status, 'ENABLED'); }

const place = { kind: 'locations', ...base, mode: 'exclude', items: [{ id: '1023191', name: 'New York,New York,United States' }] };
{ const a = account(); await run(place, a); assert.equal(a.state.campaign_criterion.at(-1)!.campaign_criterion.negative, true); }
await refused({ ...place, items: [{ id: '1023191', name: 'London' }] }, /is not/);
await refused({ ...place, mode: 'add' }, /every location/, { onRead: (_: number, s: any) => { s.campaign_criterion = []; } });
{ const a = account(); await run({ kind: 'network', ...base, setting: 'search_partners', from: true, to: false }, a); assert.equal(a.state.campaign[0].campaign.network_settings.target_search_network, false); }

// Hours: the complete live schedule is compared, unchanged slots stay, and shorter hours count as a reduction.
const weekday = (day: string, start = '07:00', end = '20:00') => ({ day, start, end });
const hours = { kind: 'schedule', ...base, from: [], to: [weekday('MONDAY'), weekday('TUESDAY', '07:30', '24:00')] };
{ const a = account(); await run(hours, a);
  assert.deepEqual(a.sent.map(o => o.campaign_criterion_operation.create.ad_schedule)[1], { day_of_week: 'TUESDAY', start_hour: 7, start_minute: 'THIRTY', end_hour: 24, end_minute: 'ZERO' });
  const before = a.sent.length; await run({ ...hours, from: hours.to, to: [weekday('MONDAY'), weekday('FRIDAY')] }, a);
  assert.deepEqual(a.sent.slice(before).map(o => Object.keys(o.campaign_criterion_operation)[0]), ['remove', 'create'], 'the unchanged Monday slot is left alone');
  await run({ ...hours, from: [weekday('MONDAY'), weekday('FRIDAY')], to: [] }, a); assert.equal(a.state.campaign_criterion.length, 2); }
await refused({ ...hours, from: [weekday('SUNDAY')] }, /schedule has changed/);
assert.throws(() => approve({ ...hours, to: [weekday('MONDAY'), weekday('MONDAY', '19:00', '21:00')] }), /overlap/);
assert.throws(() => approve({ ...hours, to: [weekday('MONDAY', '20:00', '07:00')] }), /monday/);
assert.throws(() => approve({ ...hours, from: hours.to }), /Nothing has changed/);
assert.equal(editReduces(hours), true); assert.equal(editReduces({ ...hours, from: hours.to, to: [] }), false);

const device = { kind: 'device', ...base, device: 'MOBILE', from: '0', to: '15' };
{ const a = account(); await run(device, a); assert.equal(a.state.campaign_criterion.at(-1)!.campaign_criterion.bid_modifier, 1.15);
  await run({ ...device, from: '15', to: '-100' }, a); assert.equal(a.sent[1].campaign_criterion_operation.update.bid_modifier, 0); assert.equal(a.sent[1].campaign_criterion_operation.update_mask, 'bid_modifier'); }
await refused(device, /automatically/, auto);
{ const a = account(auto); await run({ ...device, device: 'TABLET', to: '-100' }, a); assert.equal(a.writes(), 1); }
await refused({ ...device, from: '5' }, /has changed/);
assert.throws(() => approve({ ...device, to: '40' }), /40\.0%/); assert.equal(editReduces({ ...device, to: '-100' }), true);
await refused({ ...device, to: '-100' }, /without any device/, { onRead: (n: number, s: any) => { if (n === 1) s.campaign_criterion.push(...['DESKTOP', 'TABLET'].map((type, i) => ({ campaign_criterion: { resource_name: `${root}campaignCriteria/101~3000${i}`, device: { type }, bid_modifier: 0 } }))); } });

// Watching an audience must never narrow who sees the ads.
const people = { kind: 'audience', ...base, mode: 'observe', items: [{ id: '9', name: 'All visitors' }] };
{ const a = account(); await run(people, a); assert.deepEqual(a.sent[0].campaign_operation.update.targeting_setting.target_restriction_operations, [{ operator: 'ADD', value: { targeting_dimension: 'AUDIENCE', bid_only: true } }]);
  await assert.rejects(run(people, a), /already set/); }
{ const a = account(); await run({ ...people, mode: 'exclude' }, a); assert.equal(a.sent.length, 1); assert.equal(a.sent[0].campaign_criterion_operation.create.negative, true); }
await refused({ ...people, items: [{ id: '9', name: 'Customers' }] }, /is not/);
await refused(people, /only to its audiences/, { onRead: (_: number, s: any) => { s.campaign_criterion[1] = { campaign_criterion: { resource_name: `${root}campaignCriteria/101~5`, user_list: { user_list: `${root}userLists/5` } } }; } });

const sharedList = { kind: 'negative_list', ...base, mode: 'attach', list: { id: '8', name: 'Job seekers' } };
{ const a = account(); await run(sharedList, a); assert.equal(a.state.campaign_shared_set.length, 1); await run({ ...sharedList, mode: 'detach' }, a); assert.equal(a.state.campaign_shared_set.length, 0); }
await refused(sharedList, /would block the active keyword/, { onRead: (_: number, s: any) => { s.shared_criterion[0].shared_criterion.keyword.text = 'boiler'; } });
await refused({ ...sharedList, mode: 'detach' }, /is not on this campaign/);

// A shared budget names every campaign it moves and follows the same limits as any other budget.
const pool = { kind: 'shared_budget', ...base, from: '50', to: '55', campaigns: [{ id: campaign, name: 'Repairs' }] };
{ const a = account(); assert.match(await run(pool, a), /1 campaign\(s\) 50 → 55 EUR/); assert.equal(a.state.campaign_budget[0].campaign_budget.amount_micros, '55000000'); }
await refused({ ...pool, campaigns: [...pool.campaigns, { id: '102', name: 'Installs' }] }, /differ from the approved list/);
await refused(pool, /not a shared daily budget/, { onRead: (_: number, s: any) => { s.campaign_budget[0].campaign_budget.explicitly_shared = false; } });
assert.throws(() => approve({ ...pool, to: '90' }), /80\.0%/);

// Offers and phone numbers are created paused, in the account currency.
const offer = { kind: 'assets', ...base, calls: [{ country: 'GB', phone: '020 5550 1234' }], promotions: [{ target: 'Boiler service', percent_off: '15', final_url: 'https://example.com/offer', language: 'en', end: '2999-01-31' }, { target: 'New boiler', amount_off: '200', orders_over: '1500', final_url: 'https://example.com/offer', language: 'en' }] };
{ const a = account(); await run(offer, a); assert.ok(a.state.campaign_asset.every(r => r.campaign_asset.status === 'PAUSED'));
  assert.equal(a.sent[1].asset_operation.create.promotion_asset.percent_off, '150000'); assert.deepEqual(a.sent[2].asset_operation.create.promotion_asset.money_amount_off, { currency_code: 'EUR', amount_micros: '200000000' }); }
assert.throws(() => approve({ ...offer, promotions: [{ ...offer.promotions[0], end: '2020-01-01' }] }), /already ended/);
assert.throws(() => approve({ ...offer, promotions: [{ ...offer.promotions[0], amount_off: '5' }] }), /either percent_off or amount_off/);
await refused({ ...offer, calls: undefined, promotions: [{ ...offer.promotions[0], final_url: 'https://elsewhere.test/x' }] }, /different website/);

// A change between the check and the write, or a write that did not land, is never reported as done.
await refused(target, /has changed/, { ...auto, onValidate: (s: any) => { s.campaign[0].campaign.maximize_conversions.target_cpa_micros = '41000000'; } });
{ const a = account({ ...structuredClone(auto), campaign: { bidding_strategy_type: 'TARGET_CPA', target_cpa: { target_cpa_micros: '40000000' } }, misread: true }); await assert.rejects(run(target, a), /verification failed/); assert.equal(a.writes(), 1); }

// Approval wording and limits.
assert.throws(() => validateEdit(spec(negative), 'pause_entity'), /add_negative_keywords/);
assert.throws(() => validateEdit({ ...spec(negative), steps: [] }, 'add_negative_keywords'), /on its own/);
assert.throws(() => validateEdit({ ...spec(negative), entity: { level: 'campaign', id: '999' } }, 'add_negative_keywords'), /entity/);
const expectation = { expect: 'Cost on irrelevant searches falls', reverse_if: 'Conversions fall by 20%', review_on: addDays(today(), 15), measure: { name: 'Cost', current_value: '58 EUR', date_range: '30 days', source: 'Google Ads', direction: 'down' as const } };
exec('INSERT INTO workspaces(id,name,cwd,settings,created_at) VALUES (?,?,?,?,?)', 'ws_edit', 'Example', process.cwd(), JSON.stringify({ currency: 'EUR', google_ads_customer_id: cid }), now());
const check = (e: GoogleEdit | any, title: string, extra: Row = {}) => proposalChecks({ wsId: 'ws_edit', platform: 'google_ads', type: editType(e), title, payload: spec(e), expectation, ...extra }, 'propose');
assert.equal(check(negative, 'Block free course searches in Repairs'), null);
assert.match(check(negative, 'Block free course searches', { expectation: null })!, /live/);
assert.equal(check(ad, 'Create paused ad in Repairs', { expectation: null }), null);
assert.equal(check(assets, 'Add 3 paused assets', { expectation: null }), null);
assert.match(check(stop, 'Pause one ad')!, /reduction_check/);
assert.equal(check(on, 'Switch on 1 paused keyword'), null);
assert.match(check({ kind: 'bids', ...base, group, items: [{ from: '2', to: '1.8' }] }, 'Set the bid to 1.80')!, /reduction_check/);
assert.match(check(hours, 'Run ads in opening hours')!, /reduction_check/);
assert.equal(check(pool, 'Raise the shared budget from 50 to 55'), null);
assert.match(check(pool, 'Raise the shared budget from 50 to 55', { guardrails: { max_daily_budget: 52 } })!, /above the workspace limit/);

// Which campaign or ad group an edit belongs to is in the edit. A different entity beside it never loses a correct proposal.
{
  const { settleEntity } = await import('../server/google-edits.ts');
  const pause = (extra: object = {}, entity: any = { level: 'ad_group', id: '8101', name: 'Near Uni' }): any => ({ google_edit: { kind: 'status', campaign, level: 'ad_group', to: 'PAUSED', items: [{ id: '8101', name: 'Near Uni', from: 'ENABLED' }], ...extra }, entity,
    execution: 'api', reduction_check: { ground: 'owner_request' } });
  for (const p of [pause(), pause({ group: '8101' }), pause({}, undefined), pause({}, { level: 'campaign', id: campaign, name: 'Homepage' })]) {
    const name = p.entity?.id === campaign ? { name: 'Homepage' } : {};
    settleEntity(p); assert.deepEqual(p.entity, { level: 'campaign', id: campaign, ...name });
    assert.equal(validateEdit(p, 'pause_entity').kind, 'status');
  }
  const ad: any = { google_edit: { kind: 'status', campaign, group, level: 'ad', to: 'PAUSED', items: [{ id: '5', name: 'Fresh' }] }, entity: { level: 'ad', id: '5' } };
  settleEntity(ad); assert.deepEqual([ad.entity, ad.google_edit.group], [{ level: 'ad_group', id: group }, group]);
  assert.throws(() => validateEdit({ ...pause({ items: [{ id: '8101', name: 'Near Uni', from: 'PAUSED' }] }), entity: { level: 'campaign', id: campaign } }, 'pause_entity'), /Nothing has changed/);
}

// The tool only accepts these edits from the Google specialist, and only once the Google account is connected.
exec("INSERT INTO pipeline_runs(id,workspace_id,pipeline_id,trigger,status,started_at) VALUES('pr_edit','ws_edit','gads-edit','manual','running',?)", now());
exec("INSERT INTO runs(id,workspace_id,agent_id,pipeline_run_id,trigger,mode,status,created_at) VALUES('run_edit','ws_edit','gads-builder','pr_edit','manual','work','running',?)", now());
const tools = (pipeline: string) => agencyToolDefinitions({ runId: 'run_edit', wsId: 'ws_edit', agentId: 'gads-builder', taskPipeline: pipeline, pipelineRunId: 'pr_edit', mode: 'work', state: {}, emit: () => {} } as any);
const propose: any = tools('gads-edit').find(x => x.name === 'propose_action');
assert.ok(propose, 'the requested change can be proposed');
const answer = await propose.handler({ platform: 'google_ads', type: 'add_negative_keywords', title: 'Block free course searches', why: '58 EUR on 37 clicks with 0 leads in 30 days', outcome: 'Stops that spend', rationale: 'x', expected_impact: 'x', risk: 'low', priority: 'important', execution: 'api',
  payload: { google_edit: negative, entity: { level: 'campaign', id: campaign } }, ...expectation }, {});
assert.match(answer.content[0].text, /cannot apply this yet.*(customer ID|Sign in)/i);
assert.equal(one('SELECT COUNT(*) n FROM actions').n, 0);
for (const name of ['gads-edit', 'meta-edit']) assert.ok(PIPELINES.find(p => p.id === name));
const method = taskAgent('gads-builder', 'gads-edit')!;
assert.match(method.playbook, /add_negatives/); assert.doesNotMatch(method.playbook, /undefined|Part 1/); assert.equal(method.id, 'gads-builder');
assert.match(taskAgent('meta-builder', 'meta-edit')!.playbook, /PAUSED to ACTIVE/);

// Builds and edits carry only the tools they use; the safety and approval tools always stay.
const names = (pipeline: string) => agencyToolDefinitions({ runId: 'run_edit', wsId: 'ws_edit', agentId: 'gads-builder', taskPipeline: pipeline, campaignId: 'cmp_x', pipelineRunId: 'pr_edit', mode: 'work', state: {}, emit: () => {} } as any).map((x: any) => x.name);
for (const name of ['propose_action', 'save_report', 'compare_paid_windows', 'list_cycle_actions']) assert.ok(names('gads-edit').includes(name), name);
for (const name of ['record_metrics', 'gsc_query', 'save_content', 'watch_video']) assert.ok(!names('gads-edit').includes(name), name);
for (const name of ['save_blueprint', 'measure_ad_copy', 'list_keywords']) assert.ok(names('gads-build').includes(name), name);

// A requested edit is given the campaign it names, by ID or by full name, and never a similar one.
const { namedIn } = await import('../server/review-pack.ts');
const listed = [{ id: '7001001', name: 'Shoes' }, { id: '7001002', name: 'Shoes - Sale 2026' }, { id: '7001003', name: 'Boots' }];
const hit = (text: string) => namedIn(text, listed, 'id', 'name').map(r => r.id).join();
assert.equal(hit('In "Shoes - Sale 2026" add negatives'), '7001002'); assert.equal(hit('pause shoes'), '7001001');
assert.equal(hit('pause campaign 7001003'), '7001003'); assert.equal(hit('pause the boot campaign'), ''); assert.equal(hit('کمپین Boots را متوقف کن'), '7001003');

// The business's own ads playbooks are handed over with the reference of the platform at work only.
const { adsPlaybooks } = await import('../server/business-skills.ts');
const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = await import('node:fs');
const { join } = await import('node:path'), { tmpdir } = await import('node:os');
const shop = mkdtempSync(join(tmpdir(), 'shop-'));
for (const name of ['shop-ads', 'shop-meta-ads', 'shop-voice']) { mkdirSync(join(shop, '.claude/skills', name, 'references'), { recursive: true }); writeFileSync(join(shop, '.claude/skills', name, 'SKILL.md'), `---\nname: ${name}\ndescription: Rules\n---\nText`); }
for (const name of ['google-rules.md', 'meta-rules.md']) writeFileSync(join(shop, '.claude/skills/shop-ads/references', name), 'x');
assert.deepEqual(adsPlaybooks(shop, true), ['.claude/skills/shop-ads/SKILL.md', '.claude/skills/shop-ads/references/google-rules.md']);
assert.ok(adsPlaybooks(shop, false).includes('.claude/skills/shop-meta-ads/SKILL.md')); assert.deepEqual(adsPlaybooks(null, true), []);
rmSync(shop, { recursive: true, force: true });

// A long answer of an outside research tool is shortened to valid JSON; a normal one is passed on unchanged.
const { fitResult } = await import('../server/codex-tools.ts');
const big = JSON.stringify({ items: Array.from({ length: 500 }, (_, i) => ({ rank: i, text: 'word '.repeat(80) })) }), cutDown = fitResult(big);
assert.ok(cutDown.length < 17_000); assert.equal(JSON.parse(cutDown.slice(0, cutDown.lastIndexOf('\n['))).items[0].rank, 0); assert.match(cutDown, /Shortened by the panel/);
assert.equal(fitResult('{"a":1}'), '{"a":1}');

// Saving a plan says which negatives would block searches that already bring results.
const lab: any = agencyToolDefinitions({ runId: 'run_edit', wsId: 'ws_edit', agentId: 'gads-builder', taskPipeline: 'gads-build', pipelineRunId: 'pr_edit', mode: 'work', state: { converting: [{ term: 'cheap red shoes', results: 3 }] }, emit: () => {} } as any).find((x: any) => x.name === 'save_keywords');
const plan = async (keyword: string) => JSON.parse((await lab.handler({ keywords: [{ keyword, match_type: 'phrase', ad_group: 'A', negative: true }] }, {})).content[0].text);
assert.match((await plan('red shoes')).check_negatives, /cheap red shoes.*3/); assert.equal((await plan('jobs')).check_negatives, undefined);

// A file is sent once per run: a repeat points to the first copy, and a third request or a changed file gets the text.
const { repeatReads } = await import('../server/project-files.ts');
const once = repeatReads(), page = 'rule '.repeat(300);
assert.equal(once('knowledge/a.md', page), page); assert.match(once('./knowledge/a.md', page), /Unchanged since you read/); assert.equal(once('knowledge/a.md', page), page);
assert.equal(once('knowledge/a.md', page + 'new'), page + 'new'); assert.equal(once('knowledge/b.md', page, ['price']), page); assert.equal(once('knowledge/b.md', page), page);

// Creating a paused campaign needs no proof for taking something away, whatever words its title uses.
assert.equal(proposalChecks({ wsId: 'ws_edit', platform: 'google_ads', type: 'create_campaign_structure', title: 'Create Search campaign (new, all paused)', payload: { execution: 'manual' }, guardrails: {}, expectation: null } as any, 'propose')?.includes('reduction_check') ?? false, false);

// The check of one requested change is short, keeps its safety rules, and leaves the account review untouched.
for (const [id, edit, build, review] of [['gads-manager', 'gads-edit', 'gads-build', 'gads-review'], ['meta-manager', 'meta-edit', 'meta-clone', 'meta-review']] as const) {
  const short = taskAgent(id, edit)!.playbook, paused = taskAgent(id, build)!.playbook, full = taskAgent(id, review)!.playbook;
  assert.ok(short.length < full.length / 3); assert.match(short, /live value/); assert.match(short, /verify_figures/); assert.doesNotMatch(short, /undefined/);
  assert.match(paused, /Everything built here is paused/); assert.match(paused, /Before submit_review/); assert.doesNotMatch(paused, /Do no harm/); assert.match(full, /Do no harm/);
}

// A specialist that withdraws the only proposal is asked once for its replacement.
exec("INSERT INTO actions(id,workspace_id,run_id,agent_id,department,platform,type,title,payload,hash,status,created_at) VALUES('act_gone','ws_edit','run_edit','gads-builder','google','google_ads','add_negative_keywords','Gone','{}','h','superseded',?)", now());
const reporting: any = tools('gads-edit').find((x: any) => x.name === 'save_report');
const note = { title: 'Edit', brief: 'Nothing is waiting.', markdown: 'Nothing is waiting.', score: null };
assert.match((await reporting.handler(note, {})).content[0].text, /queued no replacement/);
exec("DELETE FROM actions WHERE id='act_gone'");

// Small reversible changes go straight to the owner; everything that touches spend, reach, results or text keeps the manager.
{
const { needsReview } = await import('../server/simple-change.ts');
const asked = (payload: Row, platform = 'google_ads', type = 'x') => ({ platform, type, payload: { execution: 'api', ...payload } });
const term = (text: string, n = 1) => asked({ google_edit: { kind: 'add_negatives', campaign, items: Array.from({ length: n }, (_, i) => ({ text: i ? text + i : text, match: 'PHRASE' })) } });
const brought = [{ term: 'cheap red shoes', results: 3 }];
assert.equal(needsReview([term('jobs')], brought), null);
assert.match(needsReview([term('red shoes')], brought)!, /blocks a search/);
assert.match(needsReview([term('jobs')])!, /could not be read/, 'an unread account never skips the review');
assert.match(needsReview([term('jobs', 21)], brought)!, /long list/); assert.ok(needsReview([], brought));
assert.equal(needsReview([asked({ google_keywords: { mode: 'add', items: [{ text: 'a', match: 'EXACT' }] } })], brought), null);
const idle = (results?: number) => ({ reduction_check: { ground: 'owner_request', entity_goal_results: results } });
assert.equal(needsReview([asked({ google_edit: { kind: 'status', to: 'PAUSED', items: [{}] }, ...idle(0) })], brought), null);
for (const results of [4, undefined]) assert.ok(needsReview([asked({ google_edit: { kind: 'status', to: 'PAUSED', items: [{}] }, ...idle(results) })], brought));
assert.equal(needsReview([asked({ entity: { level: 'ad' }, ...idle(0) }, 'meta', 'pause_entity')]), null);
for (const c of [asked({ entity: { level: 'campaign' }, ...idle(0) }, 'meta', 'pause_entity'), asked({ entity: { level: 'ad' } }, 'meta', 'update_budget'), asked({ changes: [{ field: 'daily_budget' }] }),
  ...['status', 'bids', 'target', 'strategy', 'ad', 'assets', 'locations', 'network', 'lift_negatives', 'schedule', 'device', 'audience', 'negative_list', 'shared_budget'].map(kind => asked({ google_edit: { kind, to: 'ENABLED', items: [] } })),
  { ...term('jobs'), payload: { ...term('jobs').payload, execution: 'manual' } }]) assert.ok(needsReview([term('jobs'), c], brought), JSON.stringify(c));
}

// Meta: one existing entity can be switched on, only as its own approved action.
const metaEdit = (type: string, from: string, to: string) => metaExecutionSteps({ entity: { id: '900' }, changes: [{ field: 'status', from, to }], steps: [{ order: 1, tool: 'ads_update_entity', params: { ad_account_id: '77', entity_id: '900', entity_type: 'ad_set', fields: JSON.stringify({ status: to }) } }] }, '77', type).length;
assert.equal(metaEdit('activate_entity', 'PAUSED', 'ACTIVE'), 1); assert.equal(metaEdit('pause_entity', 'ACTIVE', 'PAUSED'), 1);
assert.equal(metaEdit('update_entity', 'PAUSED', 'ACTIVE'), 0); assert.equal(metaEdit('pause_entity', 'PAUSED', 'ACTIVE'), 0); assert.equal(metaEdit('activate_entity', 'ARCHIVED', 'ACTIVE'), 0);
console.log('Google campaign edits, conflicts, drift, read-back and requested changes passed.');
