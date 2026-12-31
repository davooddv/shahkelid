// The business report: daily figures collected without a model, what they mean, and the requests that reach them.
import assert from 'node:assert/strict';
import { join, dirname } from 'node:path';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { all, exec, kvSet, now, one, workspace } from '../server/db.ts';
import { dailyTotals, dueReportRefresh, forgetCollected, googleDaily, metaDaily, refreshProblem, refreshReport, refreshStatus, storeAdDays, storeDaily, windows, type DailyRow } from '../server/report-refresh.ts';
import { campaignRows, campaignTotals, filterCampaigns, insights, insightText, shift, summarize, type CampaignDay } from '../server/performance.ts';
import { adCoverage, briefingTiles, campaignDays, performanceSummary, reportEvidence, reportingData, savedAds } from '../server/reporting.ts';
import { appearanceRequest, asksToStop, reportFigures } from '../server/chat-controls.ts';
import { panelChange, panelState, preparePanelChange } from '../server/panel-operations.ts';
import { reportRequest } from '../server/report-request.ts';
import { replyLanguage, timedDeskRequest } from '../server/desk.ts';
import { businessMap, liveAdsEvidence } from '../server/business-intake.ts';
import { agencyToolDefinitions } from '../server/tools.ts';
import { metaConnector } from '../server/project-connectors.ts';

const ok = (text: string) => console.log('ok - ' + text);
const id = 'ws_test', quiet = 'ws_quiet', account = '123456789';
const set = (ws: string, settings: object) => exec('UPDATE workspaces SET settings=? WHERE id=?', JSON.stringify(settings), ws);

// ── reading Meta
set(id, { meta_account_id: account });
const props = { time_range: { type: 'string' }, time_increment: { type: 'string' }, limit: { maximum: 500 }, fields: { items: { enum: ['id', 'name', 'objective'] } } };
const metaRow = (campaign: string, day: string, spend: string, results?: string, event = 'actions:offsite_conversion.fb_pixel_lead') => ({ id: campaign, name: 'Campaign ' + campaign, effective_status: 'ACTIVE', objective: 'OUTCOME_LEADS',
  date_start: day, date_stop: day, amount_spent: { value: spend, unit: 'EUR' }, impressions: '100', link_click: '10', ...(results ? { results: { value: results, indicator: event } } : {}) });
{
  const asked: any[] = [];
  const rows = await metaDaily(workspace(id)!, account, { since: '2026-05-01', until: '2026-06-04' }, async args => {
    asked.push(args);
    const range = JSON.parse(args.time_range as string);
    if (range.since === '2026-05-01') return args.cursor ? { ad_entities: [metaRow('2', '2026-05-02', '5')] }
      : { ad_entities: [metaRow('1', '2026-05-01', '10', '2'), metaRow('1', '2026-05-02', '12')], pagination: { next_cursor: 'next' } };
    return { ad_entities: [metaRow('1', '2026-06-04', '8', '1')] };
  }, props);
  assert.equal(rows.length, 4); // the same campaign on several days is not a duplicate
  assert.deepEqual(asked.map(a => a.cursor ?? null), [null, 'next', null]);
  assert.ok(asked.every(a => a.time_increment === '1' && a.ad_account_id === account && a.level === 'campaign'));
  assert.ok(asked.every(a => a.fields.includes('objective') && !a.fields.includes('attribution_setting'))); // only fields this connector knows
  assert.equal(rows.find(r => r.day === '2026-05-01')?.results, 2);
  await assert.rejects(metaDaily(workspace(id)!, account, { since: '2026-05-01', until: '2026-05-02' }, async () => ({ ad_entities: [{ ...metaRow('1', '2026-05-01', '10'), date_stop: '2026-05-02' }] }), props), /split results by day/);
  await assert.rejects(metaDaily(workspace(id)!, account, { since: '2026-05-01', until: '2026-05-02' }, async () => ({ ad_entities: [], has_more: true }), props), /Incomplete/);
  await assert.rejects(metaDaily(workspace(id)!, account, { since: '2026-05-01', until: '2026-05-02' }, async () => ({ account_id: '999', ad_entities: [] }), props), /Unconfirmed/);
  await assert.rejects(metaDaily(workspace(id)!, account, { since: '2026-05-01', until: '2026-05-02' }, async () => ({ ad_entities: [] }), {}), /not available/);
}
assert.deepEqual(windows({ since: '2026-01-01', until: '2026-01-31' }), [{ since: '2026-01-01', until: '2026-01-30' }, { since: '2026-01-31', until: '2026-01-31' }]);
ok('Meta daily rows are paged, split by day and refused when the account or the days do not match');

// ── reading Google Ads
{
  set(id, { google_ads_customer_id: '1112223333' });
  const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Pacific/Auckland' }).format(new Date());
  const day = shift(today, -1);
  const customer = { id: '1112223333', currencyCode: 'NZD', timeZone: 'Pacific/Auckland' };
  const seen: string[] = [];
  const read = await googleDaily(workspace(id)!, '1112223333', 30, async args => {
    seen.push(String(args.query));
    if (/FROM customer/.test(String(args.query))) return { results: [{ customer }] };
    if (!args.page_token) return { results: [{ customer, segments: { date: day }, campaign: { id: '7', name: 'Brand', status: 'ENABLED' }, metrics: { costMicros: '12500000', clicks: '5', impressions: '50', conversions: 2 } }], next_page_token: 'p2' };
    return { results: [{ customer, segments: { date: shift(day, -1) }, campaign: { id: '7', name: 'Brand', status: 'ENABLED' }, metrics: { costMicros: '2000000', clicks: '1', impressions: '9', conversions: 0 } }] };
  });
  assert.deepEqual(read.range, { since: shift(day, -29), until: day }); // the account's own calendar, today left out
  assert.deepEqual(read.rows.map(r => [r.day, r.spend, r.results]), [[day, 12.5, 2], [shift(day, -1), 2, 0]]);
  assert.ok(seen.every(q => q.startsWith('SELECT')));
  await assert.rejects(googleDaily(workspace(id)!, '1112223333', 7, async () => ({ results: [{ customer: { id: '9999999999', timeZone: 'UTC' } }] })), /No selected customer/);
}
{
  // Google names each conversion. The wording of a business goal must never turn quote requests into link clicks.
  set(id, { google_ads_customer_id: '1112223333', goal: 'Website visits', connectors: [{ name: 'google-ads', type: 'http', url: 'http://127.0.0.1:9/google' }] });
  const customer = { id: '1112223333', currencyCode: 'NZD', timeZone: 'UTC' }, day = shift(new Date().toISOString().slice(0, 10), -1);
  const days: number[] = [], kinds: Record<string, string[]> = { '7': ['REQUEST_QUOTE', 'PHONE_CALL_LEAD'], '8': ['PURCHASE', 'REQUEST_QUOTE'], '9': [] };
  const call = (fail = false) => async (args: any) => {
    const q = String(args.query);
    if (/FROM customer/.test(q)) return { results: [{ customer }] };
    if (fail && /conversion_goal|conversion_action/.test(q)) throw Error('Not allowed');
    if (/FROM campaign_conversion_goal/.test(q)) return { results: Object.entries(kinds).flatMap(([c, list]) => list.map(category => ({ customer, campaign: { id: c }, campaignConversionGoal: { category, biddable: true } }))) };
    if (/conversion_action_category/.test(q)) return { results: [{ customer, campaign: { id: '8' }, segments: { conversionActionCategory: 'REQUEST_QUOTE' }, metrics: { conversions: 3 } }] };
    return { results: ['7', '8', '9'].map(c => ({ customer, segments: { date: day }, campaign: { id: c, name: 'C' + c, status: 'ENABLED' }, metrics: { costMicros: '1000000', clicks: '5', impressions: '50', conversions: 3 } })) };
  };
  const read = await googleDaily(workspace(id)!, '1112223333', 30, call());
  assert.deepEqual(read.rows.map(r => [r.id, r.goal]).sort(), [['7', 'leads'], ['8', 'leads'], ['9', 'results']]);
  assert.equal(dailyTotals(read)[0].results, 9);
  assert.deepEqual((await googleDaily(workspace(id)!, '1112223333', 30, call(true))).rows.map(r => r.goal), ['results', 'results', 'results']);
  // Days saved with the wrong name by an older version are read again once, over the full first range.
  const reader = async (w: any, _p: any, account: string, n: number) => { days.push(n); return googleDaily(w, account, n, call()); };
  await refreshReport(id, { only: ['google_ads'], read: reader });
  exec("UPDATE ad_daily SET goal='traffic' WHERE workspace_id=? AND platform='google_ads'", id);
  for (let i = 0; i < 2; i++) await refreshReport(id, { only: ['google_ads'], read: reader });
  assert.deepEqual(days, [90, 90, 30]);
  forgetCollected(id, 'google_ads'); set(id, {});
}
ok('Google Ads daily rows follow the account timezone, currency and paging');

// ── one line per day
const row = (day: string, campaign: string, spend: number, results: number | null, goal = 'leads', extra: object = {}): DailyRow =>
  ({ day, id: campaign, name: 'Campaign ' + campaign, state: 'ACTIVE', goal, event: goal === 'traffic' ? 'link_click' : 'lead', currency: 'EUR', campaign, campaignName: '', spend, impressions: 100, clicks: 10, results, value: null, ...extra }) as any;
{
  const range = { since: '2026-01-01', until: '2026-01-05' };
  const days = dailyTotals({ range, rows: [row('2026-01-02', 'a', 10, 3), row('2026-01-02', 'b', 5, 900, 'traffic'), row('2026-01-04', 'a', 7, null)] });
  assert.deepEqual(days.map(d => [d.day, d.spend, d.results]), [['2026-01-02', 15, 3], ['2026-01-03', 0, 0], ['2026-01-04', 7, 0], ['2026-01-05', 0, 0]]);
  assert.equal(dailyTotals({ range, rows: [row('2026-01-02', 'a', 10, null)] })[0].results, null); // never reported: unknown, not zero
  assert.equal(dailyTotals({ range, rows: [row('2026-01-02', 'a', 10, null)] }, ['a'])[0].results, 0); // reported before: a quiet month is zero
  assert.deepEqual(dailyTotals({ range, rows: [] }), []);
}
ok('Reach and clicks never count as leads, quiet days are zero and unknown results stay unknown');

// ── saving
const end = shift(new Date().toISOString().slice(0, 10), -1);
const metric = (ws: string, day: string, key: string) => one('SELECT value FROM metric_daily WHERE workspace_id=? AND source=? AND date=? AND key=?', ws, 'meta', day, key)?.value;
{
  set(id, { meta_account_id: account });
  exec("INSERT INTO metric_daily(workspace_id,source,date,key,value) VALUES(?,'meta','2025-01-01','spend',9)", id);
  storeDaily(id, 'meta', account, { range: { since: shift(end, -9), until: end }, rows: [row(shift(end, -9), 'a', 10, 2), row(end, 'a', 20, 1)] });
  assert.equal(metric(id, end, 'spend'), 20);
  assert.equal(workspace(id)!.settings.currency, 'EUR'); // a new business takes the currency its ad account states
  storeDaily(id, 'meta', account, { range: { since: shift(end, -2), until: end }, rows: [row(end, 'a', 25, 4)] });
  assert.equal(metric(id, end, 'results'), 4); // later credit replaces the first count
  assert.equal(metric(id, shift(end, -9), 'spend'), 10);
  assert.equal(campaignDays(id).length, 2);
  assert.throws(() => storeDaily(id, 'meta', account, { range: { since: end, until: end }, rows: [row(end, 'a', 1, 1), row(end, 'b', 1, 1, 'leads', { currency: 'USD' })] }), /currency/);
  assert.equal(metric(id, end, 'results'), 4);
  storeDaily(id, 'meta', '555', { range: { since: end, until: end }, rows: [row(end, 'z', 3, 1, 'leads', { currency: 'USD' })] });
  assert.equal(metric(id, '2025-01-01', 'spend'), undefined); // another account's history is never mixed in
  assert.deepEqual(campaignDays(id).map(r => r.id), ['z']);
  assert.equal(workspace(id)!.settings.currency, 'EUR'); // a currency the owner has is never overwritten
  forgetCollected(id, 'meta');
  assert.equal(all("SELECT 1 FROM metric_daily WHERE workspace_id=? AND source='meta'", id).length, 0);
}
ok('Saving replaces re-read days, keeps older ones and never mixes accounts or currencies');

// ── single ads by day
{
  const asked: any[] = [], ids = { ...props, fields: { items: { enum: ['id', 'name', 'campaign_id', 'adset_name', 'objective'] } } };
  const rows = await metaDaily(workspace(id)!, account, { since: '2026-05-01', until: '2026-05-02' }, async args => { asked.push(args);
    return { ad_entities: [{ ...metaRow('91', '2026-05-01', '10', '2'), campaign_id: '7', adset_name: 'Women 25+' }] }; }, ids, 'ad');
  assert.deepEqual([asked[0].level, asked[0].fields.includes('campaign_id'), asked[0].fields.includes('objective')], ['ad', true, false]);
  assert.deepEqual([rows[0].campaign, rows[0].group, rows[0].day], ['7', 'Women 25+', '2026-05-01']);
  const customer = { id: '1112223333', currencyCode: 'NZD', timeZone: 'UTC' }, day = shift(new Date().toISOString().slice(0, 10), -1), queries: string[] = [];
  set(id, { google_ads_customer_id: '1112223333', meta_account_id: account });
  const google = await googleDaily(workspace(id)!, '1112223333', 30, async args => { queries.push(String(args.query));
    return /FROM customer/.test(String(args.query)) ? { results: [{ customer }] } : { results: ['5', '6'].map(ad => ({ customer, segments: { date: day }, campaign: { id: '7', name: 'Brand', status: 'ENABLED' }, adGroup: { id: '3', name: 'Core' },
      adGroupAd: { status: 'PAUSED', ad: { id: ad, responsiveSearchAd: { headlines: [{ text: 'Headline ' + ad }] } } }, metrics: { costMicros: '1000000', clicks: '1', impressions: '9', conversions: 1 } })) }; }, 'ad');
  assert.match(queries[1], /headlines.* FROM ad_group_ad /);
  assert.match(queries[2], /segments\.date, .* FROM ad_group_ad /);
  assert.doesNotMatch(queries[2], /headlines/); // long wording is read once, not for every day
  assert.deepEqual(google.rows.map(r => [r.id, r.name, r.state, r.group]), [['3~5', 'Headline 5', 'PAUSED', 'Core'], ['3~6', 'Headline 6', 'PAUSED', 'Core']]);

  const item = (day: string, ad: string, spend: number, results: number | null, extra: object = {}) => row(day, ad, spend, results, 'results', { campaign: 'a', event: '', goalSource: 'business', ...extra });
  storeDaily(id, 'meta', account, { range: { since: shift(end, -40), until: end }, rows: [row(shift(end, -40), 'a', 10, 2), row(end, 'a', 20, 1)] });
  storeAdDays(id, 'meta', account, { range: { since: shift(end, -40), until: shift(end, -10) }, rows: [item(shift(end, -40), 'x', 6, 2), item(shift(end, -12), 'x', 9, 9)] });
  storeAdDays(id, 'meta', account, { range: { since: shift(end, -12), until: end }, rows: [item(end, 'x', 5, null), item(end, 'y', 4, 1), item(end, 'idle', 0, null, { impressions: 0 })] });
  const ads = await savedAds(workspace(id)!);
  assert.deepEqual(adCoverage(workspace(id)!), { meta: { from: shift(end, -40), to: end } }); // two overlapping reads make one stretch
  assert.deepEqual(ads.map(a => [a.id, a.spend, a.results, a.goal, a.campaign, a.campaignId]), [['x', 11, 2, 'leads', 'Campaign a', 'a'], ['y', 4, 1, 'leads', 'Campaign a', 'a']]); // the campaign states what counts
  assert.deepEqual(ads[0].days?.map(d => d[1]), [6, 5]); // a day read again is replaced, and an earlier result is not lost
  // y brought the one result the campaign counted that day, so x brought none. Without that proof a missing result stays unknown.
  const ofX = () => (one("SELECT results FROM ad_item_daily WHERE workspace_id=? AND day=? AND ad='x'", id, end) as any).results;
  assert.equal(ofX(), 0);
  storeAdDays(id, 'meta', account, { range: { since: end, until: end }, rows: [item(end, 'x', 5, null), item(end, 'y', 4, null), item(end, 'idle', 0, null, { impressions: 0 })] });
  assert.equal(ofX(), null);
  storeAdDays(id, 'meta', account, { range: { since: end, until: end }, rows: [item(end, 'x', 5, null), item(end, 'y', 4, 1), item(end, 'idle', 0, null, { impressions: 0 })] });
  // The same figures, asked for in the chat.
  const best = reportFigures(id, { by: 'ad', days: 41 }) as any;
  assert.deepEqual(best.rows.map((r: any) => [r.name, r.campaign, r.spend, r.results, r.cost_per_result]), [['Campaign x', 'Campaign a', 11, 2, 5.5], ['Campaign y', 'Campaign a', 4, 1, 4]]);
  assert.deepEqual([best.total.spend, best.total.results, best.collected.to], [15, 3, end]);
  const cheapest = reportFigures(id, { by: 'ad', from: end, to: end, sort: 'results' }) as any;
  assert.deepEqual(cheapest.rows.map((r: any) => r.id), ['y', 'x']); // an ad without a result comes last, never first
  assert.equal((reportFigures(id, { by: 'ad', days: 41, ad: 'campaign Y' }) as any).total.spend, 4);
  assert.equal((reportFigures(id, { by: 'campaign', days: 41, campaign: 'nothing like it' }) as any).nothing_matched, true);
  const days = reportFigures(id, { by: 'day', days: 41 }) as any;
  assert.deepEqual(days.rows.map((r: any) => [r.day, r.spend]), [[shift(end, -40), 10], [end, 20]]);
  assert.equal(days.previous_period, undefined); // nothing was collected before, so there is nothing to compare with
  assert.throws(() => reportFigures(id, { by: 'day', from: end, to: shift(end, -1) }), /after the last day/);
  storeAdDays(id, 'meta', account, { range: { since: shift(end, 20), until: shift(end, 30) }, rows: [item(shift(end, 25), 'x', 1, null)] });
  assert.deepEqual(adCoverage(workspace(id)!), { meta: { from: shift(end, 20), to: shift(end, 30) } }); // a gap is never passed off as covered
  storeAdDays(id, 'meta', '555', { range: { since: end, until: end }, rows: [item(end, 'other', 1, null)] });
  assert.deepEqual([adCoverage(workspace(id)!), await savedAds(workspace(id)!)], [{}, []]); // another account's ads stay out
  forgetCollected(id, 'meta');
  assert.equal(all('SELECT 1 FROM ad_item_daily').length + all('SELECT 1 FROM ad_item_refresh').length, 0);
}
ok('Single ads are kept per day, follow their campaign and never mix accounts or hide a gap');

// ── narrowing the report to some campaigns
{
  const day = (n: number, r: Partial<CampaignDay>): CampaignDay => ({ day: '2026-01-0' + n, channel: 'meta', id: 'a', name: 'A', state: 'ACTIVE', goal: 'leads', event: 'lead', currency: 'EUR', spend: 10, impressions: 100, clicks: 10, results: null, value: null, ...r });
  const rows = [day(1, { results: 2 }), day(3, {}), day(1, { id: 'b', goal: 'traffic', results: 50 }), day(4, { id: 'b', goal: 'traffic', state: 'PAUSED', results: 50 }), day(2, { id: 'g', channel: 'google_ads', results: 5 })];
  const pick = (f: object) => [...new Set(filterCampaigns(rows, { campaigns: [], state: 'all', goal: 'all', ...f }).map(r => r.id))];
  assert.deepEqual([pick({}), pick({ campaigns: ['metaa'] }), pick({ state: 'on' }), pick({ state: 'off' }), pick({ goal: 'leads' }), pick({ goal: 'leads', campaigns: ['metab'] })], [['a', 'b', 'g'], ['a'], ['a', 'g'], ['b'], ['a', 'g'], []]);
  const made = campaignRows(filterCampaigns(rows, { campaigns: ['metaa', 'metab'], state: 'all', goal: 'all' }), rows);
  assert.deepEqual(made.map(r => [r.spend, r.results]), [[20, 2], [0, 0], [10, 0], [10, 0]]); // site clicks are not leads, and a quiet day is zero
  const s = summarize({ daily: made, cohorts: [] }, '2026-01-01', '2026-01-04', 'all', 'EUR');
  assert.deepEqual([s.metrics.spend, s.metrics.clicks, s.metrics.ctr, s.metrics.cpc, s.partial], [40, 40, .1, 1, false]);
  assert.equal('results' in campaignRows(rows.filter(r => r.id === 'b'), rows)[0], false); // a campaign that brings no outcome shows none
}
ok('A campaign filter keeps the same counting rules as the whole report');

// ── refreshing
const folder = dirname(process.env.AGENCY_DATA_DIR!);
writeFileSync(join(folder, '.mcp.json'), JSON.stringify({ mcpServers: { 'meta-ads': { type: 'http', url: 'http://127.0.0.1:9/meta' } } }));
exec('UPDATE workspaces SET cwd=? WHERE id=?', folder, id);
const checked = (status: string, at = now()) => { const w = workspace(id)!;
  kvSet('meta_connector_check_' + id, { key: createHash('sha256').update(JSON.stringify([w.cwd, metaConnector(w)])).digest('hex'), status, checked_at: at, accounts: null }); };
{
  assert.ok(metaConnector(workspace(id)!), 'the test project has a Meta connector');
  checked('connected');
  let reads: number[] = [];
  const read = async (_w: unknown, _p: unknown, _a: unknown, days: number) => { reads.push(days); await new Promise(r => setTimeout(r, 5));
    return { range: { since: shift(end, 1 - days), until: end }, rows: Array.from({ length: days }, (_, i) => row(shift(end, -i), 'a', 10, 1)) }; };
  const [status] = await Promise.all([refreshReport(id, { read: read as any }), refreshReport(id, { read: read as any })]);
  assert.deepEqual(reads, [90]); // two requests at once share one read
  const meta = status.sources.find(s => s.source === 'meta')!;
  assert.deepEqual([meta.connected, meta.through, meta.problem, meta.running], [true, end, null, false]);
  reads = [];
  await refreshReport(id, { read: read as any });
  assert.deepEqual(reads, [30]);
  const before = all('SELECT * FROM metric_daily WHERE workspace_id=? ORDER BY date,key', id);
  await refreshReport(id, { read: async () => { throw Error('401 Unauthorized'); } });
  assert.equal(refreshStatus(id).sources[0].problem, 'access');
  assert.ok(refreshStatus(id).sources[0].ok_at); // the last good read stays on record
  assert.deepEqual(all('SELECT * FROM metric_daily WHERE workspace_id=? ORDER BY date,key', id), before);
  // The owner picks another account while the old one is still being read.
  await refreshReport(id, { read: async () => { const w = workspace(id)!; set(id, { ...w.settings, meta_account_id: '777' }); return { range: { since: end, until: end }, rows: [row(end, 'a', 999, 1)] }; } });
  assert.equal(all('SELECT 1 FROM ad_daily WHERE spend=999').length, 0);
  set(id, { ...workspace(id)!.settings, meta_account_id: account });
  assert.equal(refreshProblem(Error('429 Too Many Requests')), 'busy');
  assert.equal(refreshProblem(Error('nonsense')), 'unreadable');

  const calls: any[] = [];
  const sweep = () => dueReportRefresh(() => {}, (async (ws: string, o: any) => { calls.push([ws, o.only, o.unattended]); return refreshStatus(ws); }) as any);
  exec("UPDATE report_refresh SET problem=NULL, ok_at=?, tried_at=? WHERE workspace_id=?", now(), now(), id);
  await sweep(); assert.deepEqual(calls, []); // read today already
  const old = new Date(Date.now() - 30 * 3600_000).toISOString();
  exec('UPDATE report_refresh SET ok_at=?, tried_at=? WHERE workspace_id=?', old, old, id);
  await sweep(); assert.deepEqual(calls, [[id, ['meta'], true]]);
  exec("UPDATE report_refresh SET problem='network', tried_at=? WHERE workspace_id=?", now(), id);
  await sweep(); assert.equal(calls.length, 1); // a failed read rests before the next attempt
  exec("UPDATE report_refresh SET problem='access', tried_at=? WHERE workspace_id=?", new Date(Date.now() - 60_000).toISOString(), id);
  checked('connected'); await sweep(); assert.equal(calls.length, 2); // signed in again: read at once
  exec('UPDATE report_refresh SET problem=NULL WHERE workspace_id=?', id);
  checked('needs-auth'); await sweep(); assert.equal(calls.length, 2); // never opens a sign-in window by itself
  checked('connected'); set(id, { ...workspace(id)!.settings, report_auto: false });
  await sweep(); assert.equal(calls.length, 2);
  set(id, { ...workspace(id)!.settings, report_auto: true });
}
ok('Refreshing shares reads, keeps earlier figures after a failure and stays quiet when it should');

// ── what the figures say
const days = (from: string, n: number, make: (day: string) => Partial<CampaignDay>[]) => Array.from({ length: n }, (_, i) => shift(from, i)).flatMap(day => make(day).map(r =>
  ({ day, channel: 'meta', id: 'x', name: 'X', state: 'ACTIVE', goal: 'leads', event: 'lead', currency: 'EUR', spend: 0, impressions: 100, clicks: 10, results: 0, value: null, ...r }) as CampaignDay));
{
  const start = '2026-03-08', last = '2026-03-14', prevStart = '2026-03-01', prevEnd = '2026-03-07';
  const rows = [...days(prevStart, 7, () => [{ id: 'a', name: 'Good', spend: 20, results: 4 }, { id: 'b', name: 'Bad', spend: 20, results: 4 }]),
    ...days(start, 7, () => [{ id: 'a', name: 'Good', spend: 20, results: 4 }, { id: 'b', name: 'Bad', spend: 40, results: 0 }, { id: 'c', name: 'Reach', goal: 'awareness', event: 'reach', spend: 5, results: 5000 }])];
  const daily = [...new Set(rows.map(r => r.day))].map(day => ({ day, channel: 'meta' as const, spend: rows.filter(r => r.day === day).reduce((n, r) => n + r.spend!, 0), results: rows.filter(r => r.day === day && r.goal === 'leads').reduce((n, r) => n + r.results!, 0) }));
  const found = insights({ daily, cohorts: [] }, rows, { start, end: last, prevStart, prevEnd, currency: 'EUR', goal: { metric: 'results', target: 50, days: 7 } });
  assert.deepEqual(found.map(f => f.id), ['goal', 'waste', 'cost', 'best', 'focus'].filter(k => found.some(f => f.id === k)));
  assert.equal(found.find(f => f.id === 'waste')?.name, 'Bad');
  assert.equal(found.find(f => f.id === 'waste')?.now, 280);
  assert.equal(found.find(f => f.id === 'cost')?.tone, 'bad');
  assert.equal(found.find(f => f.id === 'goal')?.tone, 'bad');
  for (const f of found) for (const fa of [true, false]) { const text = insightText(f, fa, n => n + ' EUR', () => 'Cost per result'); assert.ok(text.length > 20); assert.doesNotMatch(text, /undefined|NaN|null/); }
  const total = campaignTotals(rows, start, last);
  assert.deepEqual(total.map(c => [c.name, c.spend, c.results, c.cpr]), [['Bad', 280, 0, null], ['Good', 140, 28, 5], ['Reach', 35, 35000, null]]);
  // Too few results, or an unfinished earlier period: say less.
  const few = days(start, 7, () => [{ spend: 3, results: 0 }]); few[0].results = 2;
  assert.deepEqual(insights({ daily: few.map(r => ({ day: r.day, channel: 'meta', spend: r.spend!, results: r.results! })), cohorts: [] }, few, { start, end: last, prevStart, prevEnd, currency: 'EUR' }), []);
}
ok('Findings compare equal periods, find waste and stay silent on small numbers');

// ── the Reporting agent's evidence, also for a business added a minute ago
{
  const e: any = reportEvidence(id);
  assert.equal(e.period.end, end); assert.equal(e.period.days, 30);
  assert.equal(e.totals.now.spend, 300); assert.equal(e.campaigns[0].cost_per_result, 10);
  assert.ok(e.sources.some((s: any) => s.source === 'meta' && s.figures_until === end));
  assert.equal(briefingTiles(id).highlights[0].tone, 'neutral');
  assert.equal(briefingTiles(id, 7).period?.days, 7);
  const none: any = reportEvidence(quiet);
  assert.equal(none.no_figures, true); assert.ok(none.sources.every((s: any) => !s.connected));
  assert.deepEqual(briefingTiles(quiet).highlights, []);
  const data = await reportingData(quiet);
  assert.deepEqual([data.daily, data.campaignDays, data.ads, data.briefing], [[], [], [], null]);
  assert.match(performanceSummary(workspace(id)!, true, 7), /هزینهٔ تبلیغات/);
}
{
  exec("INSERT INTO pipeline_runs(id,workspace_id,pipeline_id,trigger,status,params,started_at) VALUES('pr_report',?,'business-report','manual','running','{\"days\":7}',?)", id, now());
  exec("INSERT INTO runs(id,workspace_id,agent_id,pipeline_run_id,trigger,mode,status,created_at) VALUES('run_report',?,'reporter','pr_report','manual','work','running',?)", id, now());
  const tools = agencyToolDefinitions({ runId: 'run_report', wsId: id, agentId: 'reporter', mode: 'work', pipelineRunId: 'pr_report', taskPipeline: 'business-report', emit: () => {}, state: {} });
  assert.deepEqual(tools.map((t: any) => t.name).sort(), ['get_context', 'list_reports', 'read_business_report', 'read_report', 'save_report']);
  const save: any = tools.find((t: any) => t.name === 'save_report');
  const saved = await save.handler({ title: 'Week in review', brief: 'Leads held at 10 EUR.', markdown: 'Detail', highlights: [{ label: 'Invented', value: '1' }] }, {});
  assert.ok(!saved.isError, JSON.stringify(saved));
  const report = one("SELECT data FROM reports WHERE agent_id='reporter' AND workspace_id=?", id);
  assert.doesNotMatch(report.data, /Invented/); // tiles always come from the panel's own totals
  assert.equal(JSON.parse(report.data).report_period.days, 7);
  const data = await reportingData(id);
  assert.equal(data.briefing?.title, 'Week in review'); assert.equal(data.briefing_run, 'pr_report');
}
ok('The Reporting agent gets finished evidence and its tiles match the report page');

// The Director holds the saved figures before it answers, also when the ad account is signed out.
for (const text of ['Which campaign is best and what should I do next week?', 'کدوم کمپین بهتره و هفتهٔ بعد چی کار کنم؟', 'How were sales this month?', 'فروش این ماه چطور بود؟']) {
  const { text: known } = await liveAdsEvidence(id, text, () => {});
  assert.match(known, /Saved figures for this business/, text); assert.match(known, /"cost_per_result":10/, text);
}
for (const text of ['What changed this week?', 'این هفته چه تغییری کرد؟', 'عملکرد هفتهٔ گذشته چطور بود؟'])
  assert.match((await liveAdsEvidence(id, text, () => {})).text, /"days":7/, text);
for (const text of ['Hello there', 'Build a campaign for leads']) assert.equal((await liveAdsEvidence(id, text, () => {})).text, '', text);
assert.doesNotMatch((await liveAdsEvidence(quiet, 'Which campaign is best?', () => {})).text, /Saved figures/);
assert.match(businessMap(workspace(id)!).saved_figures!, /Ad spend 300/); assert.equal(businessMap(workspace(id)!).new_business, false);
assert.equal(businessMap(workspace(quiet)!).saved_figures, undefined);
assert.match(replyLanguage('How were sales in Köln?'), /English/); assert.match(replyLanguage('فروش North Bikes چطور بود؟'), /Persian/); assert.doesNotMatch(replyLanguage('Как продажи?'), /English|Persian/); assert.match(replyLanguage('واحد پول را یورو بگذار'), /Persian \(Farsi\)/); assert.match(replyLanguage('كيف المبيعات؟'), /Arabic or another/);
ok('The Director always knows the saved figures of a business');

// ── how owners ask
for (const [text, refresh, written, period] of [
  ['ریپورت رو آپدیت کن', true, false], ['گزارش بده', false, false], ['ریپورت بده', false, false], ['آمار رو به‌روز کن', true, false], ['گزارش عملکرد کسب‌وکارها را نشان بده', false, false],
  ['لطفاً گزارش هفتگی بده', false, false, 7], ['گزارش ۳۰ روز گذشته رو نشون بده', false, false, 30], ['گزارش کامل بنویس', false, true], ['ریپورت Example رو رفرش کن', true, false],
  ['update the report', true, false], ['show my performance report', false, false], ['refresh the numbers', true, false], ['Write the full report', false, true], ['Write a report on this month', false, true, 30], ['show me the last 90 days report', false, false, 90],
] as const) assert.deepEqual(reportRequest(text, ['Example']), { refresh, written, ...(period ? { days: period } : {}) }, text);
for (const text of ['چرا گزارش اشتباهه؟', 'گزارش رقبا رو بده', 'هر هفته گزارش بده', 'report this bug', 'delete the report', 'گزارش ۱۴ روز بده', 'سلام', 'update the campaign', 'گزارش سئو بده', 'امروز چه خبر', 'Show latest reports', 'آخرین گزارش‌ها رو نشون بده'])
  assert.equal(reportRequest(text), null, text);
assert.equal(timedDeskRequest('هر هفته ساعت ۹ ریپورت بده')?.pipelineId, 'business-report');
assert.equal(timedDeskRequest('هر روز ساعت ۹ تبلیغات متا را چک کن و گزارش بده')?.pipelineId, 'meta-pulse');
ok('Plain report requests in Persian and English are recognised and specific ones go to the Director');

// ── the panel itself, from the chat
{
  const looks = (list: string[], want: object | null) => { for (const text of list) assert.deepEqual(appearanceRequest(text), want, text); };
  looks(['dark mode', 'Switch to dark mode', 'turn on dark mode please', 'دارک کن', 'حالت تیره', 'پنل را تیره کن'], { theme: 'dark' });
  looks(['light mode', 'change the panel to light', 'حالت روشن', 'تم رو لایت کن'], { theme: 'light' });
  looks(['Switch the panel to English', 'زبان پنل را انگلیسی کن', 'پنل را به انگلیسی تغییر بده'], { language: 'en' });
  looks(['change the language to Persian', 'زبان رو فارسی کن'], { language: 'fa' });
  // Work on the ads and plain answers are not display settings.
  looks(['کمپین را روشن کن', 'روشن کن', 'turn it on', 'in English', 'فارسی', 'write the ad in English', 'change it to english', 'تبلیغ را انگلیسی کن', 'use dark images in the ad', 'light'], null);
  assert.ok(asksToStop('همهٔ کارها را متوقف کن') && asksToStop('Stop the running work') && !asksToStop('What is running now?'));

  const before = workspace(quiet)!;
  const change = (value: object) => preparePanelChange(quiet, panelChange({ type: 'settings', values: value }));
  const staged = change({ max_daily_budget: 150, target_cpl: 12, market: 'Tehran', report_target: { metric: 'leads', target: 200, days: 30 } });
  assert.equal(workspace(quiet)!.settings.market, before.settings.market); // preparing changes nothing
  staged.apply();
  const saved = workspace(quiet)!.settings;
  assert.deepEqual([saved.guardrails.max_daily_budget, saved.target_cpl, saved.market, saved.report_profile.target], [150, 12, 'Tehran', 200]);
  change({ report_target: { metric: 'leads', target: 220, days: 7 }, target_cpl: null, market: '' }).apply();
  const cleared = workspace(quiet)!.settings;
  assert.deepEqual([cleared.report_profile.days, 'target_cpl' in cleared, 'market' in cleared, cleared.guardrails.max_daily_budget], [7, false, false, 150]);
  assert.equal((panelState(quiet, 'workspace') as any).settings.max_daily_budget, 150);
  for (const bad of [{ currency: 'euro' }, { site_url: 'javascript:alert(1)' }, { max_daily_budget: -5 }, { guardrails: {} }, { meta_account_id: '1' }, {}]) assert.throws(() => panelChange({ type: 'settings', values: bad }), JSON.stringify(bad));
  assert.throws(() => change({ max_daily_budget: 150 }), /already in place/);
  exec('UPDATE workspaces SET settings=? WHERE id=?', JSON.stringify(before.settings), quiet);
}
ok('The chat answers display requests itself and changes business settings only through a prepared, checked change');
