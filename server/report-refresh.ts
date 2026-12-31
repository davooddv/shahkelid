// Collects each business's daily figures straight from its connected accounts, with no model involved.
// The report page, the Reporting agent and the Director all read what is stored here, so none of them depends on an
// agent deciding to record numbers. Every read is scoped to the account selected for that business and is read-only.
import { randomUUID } from 'node:crypto';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { all, db, exec, J, now, one, workspace } from './db.ts';
import { accountId, googleConnector, source } from './paid.ts';
import { channelReport, googleCounted, googleGoal, googleTargets, normalizeDelivery, transientReportError } from './live-ads.ts';
import { metaConnector } from './project-connectors.ts';
import { checkMetaConnection, metaConnectionStatus } from './meta-connection.ts';
import { metaReadEnabled } from './meta-access.ts';
import { metaEntities } from './meta-entities.ts';
import { connectorTransport } from './connector-transport.ts';
import { composioRead, COMPOSIO_TOOLS } from './connection-setup.ts';
import { googleReadStatus } from './google.ts';
import { refreshSearchConsole } from './search-refresh.ts';
import { shift, span } from './performance.ts';
import type { AdChannel, Delivery } from '../shared/ads-audit.ts';
import type { RefreshProblem, RefreshSource, RefreshStatus } from '../shared/report.ts';

db.exec(`CREATE TABLE IF NOT EXISTS ad_daily(
  workspace_id TEXT NOT NULL, platform TEXT NOT NULL, account TEXT NOT NULL, day TEXT NOT NULL, campaign TEXT NOT NULL,
  name TEXT NOT NULL, state TEXT NOT NULL, goal TEXT NOT NULL, event TEXT NOT NULL, currency TEXT,
  spend REAL, impressions REAL, clicks REAL, results REAL, value REAL,
  PRIMARY KEY(workspace_id, platform, day, campaign)
);
CREATE TABLE IF NOT EXISTS ad_item_daily(
  workspace_id TEXT NOT NULL, platform TEXT NOT NULL, account TEXT NOT NULL, day TEXT NOT NULL, ad TEXT NOT NULL,
  name TEXT NOT NULL, state TEXT NOT NULL, campaign TEXT NOT NULL, campaign_name TEXT NOT NULL, ad_group TEXT NOT NULL, goal TEXT NOT NULL, event TEXT NOT NULL, currency TEXT,
  spend REAL, impressions REAL, clicks REAL, results REAL,
  PRIMARY KEY(workspace_id, platform, day, ad)
);
CREATE TABLE IF NOT EXISTS ad_item_refresh(
  workspace_id TEXT NOT NULL, platform TEXT NOT NULL, account TEXT NOT NULL, from_day TEXT NOT NULL, to_day TEXT NOT NULL, PRIMARY KEY(workspace_id, platform)
);
CREATE TABLE IF NOT EXISTS report_refresh(
  workspace_id TEXT NOT NULL, source TEXT NOT NULL, account TEXT NOT NULL, tried_at TEXT NOT NULL, ok_at TEXT,
  from_day TEXT, to_day TEXT, currency TEXT, problem TEXT, PRIMARY KEY(workspace_id, source)
);`);

type Business = NonNullable<ReturnType<typeof workspace>>;
export type Range = { since: string; until: string };
type Call = (args: Record<string, unknown>) => Promise<any>;
export type DailyRow = Delivery & { day: string };
export type DailyRead = { rows: DailyRow[]; range: Range };

/** The first read fills three months. Later reads repeat a month, because platforms keep crediting results to earlier days. */
const FIRST_DAYS = 90, REPEAT_DAYS = 30, WINDOW_DAYS = 30, MAX_PAGES = 25;
const FRESH_MS = 20 * 3600_000, RETRY_MS = 3 * 3600_000;
const DAILY_KEYS = ['spend', 'cost', 'results', 'conversions', 'impressions', 'clicks', 'cost_per_result', 'cost_per_conversion'];

export const dayIn = (zone: string, at = Date.now()) =>
  new Intl.DateTimeFormat('sv-SE', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(at));
export function windows(range: Range, size = WINDOW_DAYS): Range[] {
  const out: Range[] = [];
  for (let since = range.since; since <= range.until; since = shift(since, size)) {
    const end = shift(since, size - 1);
    out.push({ since, until: end < range.until ? end : range.until });
  }
  return out;
}
const isDay = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d\d-\d\d$/.test(v);
class Unsupported extends Error {}

function ownedBy(body: any, account: string) {
  if (!body || body.error || body.success === false || body.successful === false || body.truncated ||
    [body.account_id, body.ad_account_id].some(v => v != null && String(v).replace(/^act_/, '') !== account)) throw Error('Unconfirmed provider response');
  return body;
}

/** Campaign (or ad) rows per day from Meta. Each day is normalised on its own, so a repeated campaign is an error only within one day. */
export async function metaDaily(w: Business, account: string, range: Range, call: Call, props: any, level: 'campaign' | 'ad' = 'campaign'): Promise<DailyRow[]> {
  if (!props?.time_range || !props?.time_increment) throw new Unsupported('Daily figures are not available from this connection.');
  const allowed = props.fields?.items?.enum;
  const optional = (level === 'ad' ? ['campaign_id', 'adset_name'] : ['objective', 'attribution_setting', 'omni_purchase_values']).filter(f => !Array.isArray(allowed) || allowed.includes(f));
  let extras = optional;
  const byDay = new Map<string, any[]>();
  for (const part of windows(range)) {
    let cursor: string | undefined;
    for (let page = 0; ; page++) {
      if (page >= MAX_PAGES) throw Error('Too many pages');
      if (!metaReadEnabled(w.id)) throw Error('Meta disabled');
      const args = (): Record<string, unknown> => ({ ad_account_id: account, level,
        advertiser_request: `Read daily ${level} results for this account`, client_model: 'agency-os',
        advertiser_job: 'assess_and_optimize_performance', client_conversation_id: randomUUID(),
        time_range: props.time_range.type === 'string' ? JSON.stringify(part) : part,
        time_increment: props.time_increment.type === 'integer' || props.time_increment.type === 'number' ? 1 : '1',
        fields: ['id', 'name', 'effective_status', 'amount_spent', 'impressions', 'link_click', 'results', ...extras],
        ...(props.limit ? { limit: Math.min(500, props.limit.maximum ?? 500) } : {}), ...(cursor ? { cursor } : {}) });
      const reply = await call(args()).catch(error => {
        if (cursor || !extras.length || transientReportError(error)) throw error;
        extras = []; // an older connector refuses an unknown field: the core figures are enough
        return call(args());
      });
      const body = ownedBy(ownedBy(reply, account).data ?? reply, account);
      const rows = metaEntities(body.ad_entities ?? (level === 'ad' ? body.ads : body.campaigns) ?? body.entities ?? body.results);
      if (!Array.isArray(rows)) throw Error('Unrecognized fields');
      for (const row of rows) {
        const day = row?.date_start;
        if (!isDay(day) || (row.date_stop != null && row.date_stop !== day) || day < part.since || day > part.until)
          throw new Unsupported('The connection did not split results by day.');
        const list = byDay.get(day) ?? [];
        list.push(row); byDay.set(day, list);
      }
      const raw = body.pagination ?? reply.pagination;
      const paging = typeof raw === 'string' ? J<any>(raw, null) : raw;
      if (raw != null && (!paging || typeof paging !== 'object')) throw Error('Invalid pagination');
      const next = paging?.next_cursor ?? body.next_cursor ?? reply.next_cursor;
      if (!next) {
        if (paging?.has_more || paging?.has_next_page || body.has_more || body.paging?.next) throw Error('Incomplete page');
        break;
      }
      if (typeof next !== 'string' || next === cursor) throw Error('Incomplete page');
      cursor = next;
    }
  }
  return [...byDay].flatMap(([day, rows]) => normalizeDelivery(w, 'meta', level, rows).map(r => ({ ...r, day })));
}

/** The same rows from Google Ads. The account's own timezone decides which day is the last complete one. */
export async function googleDaily(w: Business, account: string, days: number, call: Call, level: 'campaign' | 'ad' = 'campaign'): Promise<DailyRead> {
  async function query(sql: string) {
    const rows: any[] = [];
    let page_token: string | undefined;
    for (let page = 0; page < MAX_PAGES; page++) {
      const reply = ownedBy(await call({ customer_id: account, query: sql, ...(page_token ? { page_token } : {}) }), account);
      const body = ownedBy(reply.data ?? reply, account);
      if (!Array.isArray(body.results)) throw Error('Unrecognized fields');
      rows.push(...body.results);
      page_token = body.next_page_token ?? body.nextPageToken ?? reply.next_page_token ?? reply.nextPageToken;
      if (!page_token) {
        if ([reply, body].some(v => v.has_more || v.hasMore || v.paging?.next)) throw Error('Incomplete page');
        return rows;
      }
    }
    throw Error('Too many pages');
  }
  const customer = (await query('SELECT customer.id, customer.currency_code, customer.time_zone FROM customer LIMIT 1'))[0]?.customer;
  const zone = customer?.timeZone ?? customer?.time_zone;
  if (String(customer?.id) !== account || !zone) throw Error('No selected customer');
  const until = shift(dayIn(zone), -1), range = { since: shift(until, 1 - days), until };
  // Wording is long and the same every day, so it is read once per ad instead of on every daily row.
  const wording = new Map<string, any>();
  if (level === 'ad') for (const row of await query('SELECT customer.id, ad_group.id, ad_group_ad.ad.id, ad_group_ad.ad.name, ad_group_ad.ad.responsive_search_ad.headlines, metrics.impressions FROM ad_group_ad ' +
    `WHERE segments.date BETWEEN '${range.since}' AND '${range.until}'`)) {
    const group = row.adGroup ?? row.ad_group, ad = (row.adGroupAd ?? row.ad_group_ad)?.ad;
    if (group?.id && ad?.id) wording.set(group.id + '~' + ad.id, ad);
  }
  const found = await query('SELECT customer.id, customer.currency_code, segments.date, campaign.id, campaign.name, campaign.status, ' +
    (level === 'ad' ? 'ad_group.id, ad_group.name, ad_group_ad.ad.id, ad_group_ad.status, ' : '') +
    `metrics.impressions, metrics.clicks, metrics.cost_micros, metrics.conversions, metrics.conversions_value FROM ${level === 'ad' ? 'ad_group_ad' : 'campaign'} ` +
    `WHERE segments.date BETWEEN '${range.since}' AND '${range.until}'`);
  // Google says what each conversion is. The figures stay usable when only this extra read fails.
  const none = new Map<string, Set<string>>();
  const [counted, targets] = level === 'ad' ? [none, none] : await Promise.all([
    query(`SELECT customer.id, campaign.id, segments.conversion_action_category, metrics.conversions FROM campaign ` +
      `WHERE segments.date BETWEEN '${range.since}' AND '${range.until}' AND metrics.conversions > 0`).then(googleCounted, () => none),
    query('SELECT customer.id, campaign.id, campaign_conversion_goal.category, campaign_conversion_goal.biddable FROM campaign_conversion_goal WHERE campaign_conversion_goal.biddable = TRUE').then(rows => googleTargets(rows, account), () => none),
  ]);
  const byDay = new Map<string, any[]>();
  for (const row of found) {
    const day = row?.segments?.date;
    if (!isDay(day) || day < range.since || day > range.until) throw Error('Unexpected date');
    const entry = row.adGroupAd ?? row.ad_group_ad, words = entry && wording.get((row.adGroup ?? row.ad_group)?.id + '~' + entry.ad?.id);
    if (words) entry.ad = { ...words, ...entry.ad };
    const list = byDay.get(day) ?? [];
    list.push(row); byDay.set(day, list);
  }
  return { range, rows: [...byDay].flatMap(([day, rows]) =>
    normalizeDelivery(w, 'google_ads', level, rows, customer.currencyCode ?? customer.currency_code).map(r => {
      const set = targets.get(r.campaign), real = counted.get(r.campaign);
      return { ...r, day, ...(set || real ? { goal: googleGoal(set, real), goalSource: 'campaign' as const } : {}) };
    })) };
}

/** Older versions could name Google conversions clicks and leave them out of the totals. Such days are read again once. */
const misnamed = (table: 'ad_daily' | 'ad_item_daily', wsId: string, platform: AdChannel) => platform === 'google_ads' &&
  !!one(`SELECT 1 FROM ${table} WHERE workspace_id=? AND platform=? AND goal IN ('traffic','awareness') AND day>=?`, wsId, platform, shift(dayIn('UTC'), 2 - FIRST_DAYS));

const outcome = (r: Delivery) => !['awareness', 'traffic'].includes(r.goal);
/**
 * One line per day for the dashboards. Results count business outcomes only: reach and link clicks are never added to leads.
 * Platforms leave the result out on a day without one, so a campaign that reports an outcome elsewhere in the read counts as
 * zero that day. A campaign that never reports one stays unknown and is left out.
 */
export function dailyTotals(read: DailyRead, known: Iterable<string> = []): { day: string; spend: number; impressions: number; clicks: number; results: number | null }[] {
  const before = new Set(known);
  const reporting = new Set(read.rows.filter(r => outcome(r) && (r.results != null || before.has(r.id))).map(r => r.id));
  const byDay = new Map<string, DailyRow[]>();
  for (const r of read.rows) byDay.set(r.day, [...byDay.get(r.day) ?? [], r]);
  if (!byDay.size) return [];
  const first = [...byDay.keys()].sort()[0];
  const add = (rows: DailyRow[], key: 'spend' | 'impressions' | 'clicks') => rows.reduce((n, r) => n + (r[key] ?? 0), 0);
  // A complete read without a row for a day means nothing ran that day. Days before the first delivery stay blank.
  return Array.from({ length: span(first, read.range.until) }, (_, i) => shift(first, i)).map(day => {
    const rows = byDay.get(day) ?? [];
    return { day, spend: Math.round(add(rows, 'spend') * 100) / 100, impressions: add(rows, 'impressions'), clicks: add(rows, 'clicks'),
      results: reporting.size ? rows.filter(r => reporting.has(r.id) && outcome(r)).reduce((n, r) => n + (r.results ?? 0), 0) : null };
  });
}

export function storeDaily(wsId: string, platform: AdChannel, account: string, read: DailyRead) {
  const currencies = new Set(read.rows.map(r => r.currency).filter(Boolean));
  if (currencies.size > 1) throw Error('More than one currency in the account.');
  const currency = [...currencies][0] ?? null, { since, until } = read.range;
  const meta = platform === 'meta';
  const reported = all('SELECT DISTINCT campaign FROM ad_daily WHERE workspace_id=? AND platform=? AND account=? AND results IS NOT NULL', wsId, platform, account).map(r => r.campaign as string);
  db.exec('BEGIN IMMEDIATE');
  try {
    // Figures of a previously selected account must never be added to this one.
    exec('DELETE FROM ad_daily WHERE workspace_id=? AND platform=? AND (account<>? OR day BETWEEN ? AND ?)', wsId, platform, account, since, until);
    const before = one('SELECT account FROM report_refresh WHERE workspace_id=? AND source=?', wsId, platform)?.account;
    if (before && before !== account) exec('DELETE FROM metric_daily WHERE workspace_id=? AND source=?', wsId, platform);
    for (const r of read.rows) exec(`INSERT INTO ad_daily(workspace_id,platform,account,day,campaign,name,state,goal,event,currency,spend,impressions,clicks,results,value)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, wsId, platform, account, r.day, r.id, r.name, r.state, r.goal, r.event, r.currency, r.spend, r.impressions, r.clicks, r.results, r.value);
    const days = dailyTotals(read, reported);
    if (days.length) exec(`DELETE FROM metric_daily WHERE workspace_id=? AND source=? AND date BETWEEN ? AND ? AND key IN (${DAILY_KEYS.map(() => '?').join(',')})`,
      wsId, platform, since, until, ...DAILY_KEYS);
    for (const d of days) for (const [key, value] of [[meta ? 'spend' : 'cost', d.spend], ['impressions', d.impressions], ['clicks', d.clicks], [meta ? 'results' : 'conversions', d.results]] as const)
      if (value != null) exec('INSERT INTO metric_daily(workspace_id,source,date,key,value) VALUES(?,?,?,?,?)', wsId, platform, d.day, key, value);
    exec(`INSERT INTO report_refresh(workspace_id,source,account,tried_at,ok_at,from_day,to_day,currency,problem) VALUES(?,?,?,?,?,?,?,?,NULL)
      ON CONFLICT DO UPDATE SET account=excluded.account,tried_at=excluded.tried_at,ok_at=excluded.ok_at,from_day=excluded.from_day,to_day=excluded.to_day,
      currency=COALESCE(excluded.currency,CASE WHEN account=excluded.account THEN currency END),problem=NULL`, wsId, platform, account, now(), now(), since, until, currency);
    // A new business has no reporting currency yet. The ad account states it, so nobody has to type it.
    if (currency) exec("UPDATE workspaces SET settings=json_set(settings,'$.currency',?) WHERE id=? AND COALESCE(json_extract(settings,'$.currency'),'')=''", currency, wsId);
    db.exec('COMMIT');
  } catch (error) { db.exec('ROLLBACK'); throw error; }
}

/**
 * One line per ad and day, so the ads in a report follow the chosen dates. It is an extra on top of the campaign figures:
 * totals never come from here, because some campaign types (Performance Max, for one) do not report single ads.
 */
export function storeAdDays(wsId: string, platform: AdChannel, account: string, read: DailyRead) {
  const { since, until } = read.range;
  const parents = new Map(all('SELECT campaign,name,goal,event FROM ad_daily WHERE workspace_id=? AND platform=? AND account=? ORDER BY day', wsId, platform, account).map(r => [r.campaign, r]));
  db.exec('BEGIN IMMEDIATE');
  try {
    const before = one('SELECT * FROM ad_item_refresh WHERE workspace_id=? AND platform=?', wsId, platform);
    // Only an unbroken stretch counts as covered. After a long gap the older days are dropped instead of leaving a hole nobody sees.
    const joined = before?.account === account && before.to_day >= shift(since, -1) && before.from_day <= until;
    if (joined) exec('DELETE FROM ad_item_daily WHERE workspace_id=? AND platform=? AND day BETWEEN ? AND ?', wsId, platform, since, until);
    else exec('DELETE FROM ad_item_daily WHERE workspace_id=? AND platform=?', wsId, platform);
    for (const r of read.rows) {
      if (!r.spend && !r.impressions && !r.results) continue;
      const parent = parents.get(r.campaign), own = r.goalSource === 'event' || !parent;
      exec(`INSERT INTO ad_item_daily(workspace_id,platform,account,day,ad,name,state,campaign,campaign_name,ad_group,goal,event,currency,spend,impressions,clicks,results)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, wsId, platform, account, r.day, r.id, r.name, r.state, r.campaign, parent?.name || r.campaignName, r.group ?? '',
        own ? r.goal : parent!.goal, r.event || parent?.event || '', r.currency, r.spend, r.impressions, r.clicks, r.results);
    }
    // Meta answers "Not available" both for no result and for no figure. When the other ads of a campaign already add up to
    // the campaign's own count for that day, the rest brought in nothing, and the report can say zero instead of a dash.
    exec(`UPDATE ad_item_daily AS a SET results=0 WHERE workspace_id=? AND platform=? AND results IS NULL
      AND EXISTS(SELECT 1 FROM ad_daily c WHERE c.workspace_id=a.workspace_id AND c.platform=a.platform AND c.campaign=a.campaign AND c.results IS NOT NULL)
      AND ABS((SELECT COALESCE(c.results,0) FROM ad_daily c WHERE c.workspace_id=a.workspace_id AND c.platform=a.platform AND c.campaign=a.campaign AND c.day=a.day)
        -(SELECT COALESCE(SUM(b.results),0) FROM ad_item_daily b WHERE b.workspace_id=a.workspace_id AND b.platform=a.platform AND b.campaign=a.campaign AND b.day=a.day))<0.01`, wsId, platform);
    exec('INSERT OR REPLACE INTO ad_item_refresh(workspace_id,platform,account,from_day,to_day) VALUES(?,?,?,?,?)', wsId, platform, account,
      joined && before!.from_day < since ? before!.from_day : since, joined && before!.to_day > until ? before!.to_day : until);
    db.exec('COMMIT');
  } catch (error) { db.exec('ROLLBACK'); throw error; }
}
async function refreshAdDays(w: Business, platform: AdChannel, read: Reader) {
  const account = accountId(w, platform);
  // The campaign figures come first. Without them this account is not readable right now.
  if (one('SELECT problem FROM report_refresh WHERE workspace_id=? AND source=? AND account=?', w.id, platform, account)?.problem !== null) return;
  const known = one('SELECT to_day FROM ad_item_refresh WHERE workspace_id=? AND platform=? AND account=?', w.id, platform, account);
  const recent = known && Date.now() - Date.parse(known.to_day) < (REPEAT_DAYS - 2) * 86400_000;
  const result = await read(w, platform, account, recent && !misnamed('ad_item_daily', w.id, platform) ? REPEAT_DAYS : FIRST_DAYS, 'ad');
  const current = workspace(w.id);
  if (current && accountId(current, platform) === account) storeAdDays(w.id, platform, account, result);
}

export function refreshProblem(error: unknown): RefreshProblem {
  const text = error instanceof Error ? error.message : '';
  if (error instanceof Unsupported) return 'unsupported';
  if (/unauthori[sz]ed|forbidden|permission|authenticat|sign.?in|\b401\b|\b403\b|Meta disabled|no selected customer/i.test(text)) return 'access';
  if (/\b429\b|rate limit|too many requests|quota/i.test(text)) return 'busy';
  if (transientReportError(error)) return 'network';
  return 'unreadable';
}

async function readAccount(w: Business, platform: AdChannel, account: string, days: number, level: 'campaign' | 'ad' = 'campaign'): Promise<DailyRead> {
  const via = source(w, platform);
  if (via === 'Composio') return googleDaily(w, account, days, args => composioRead(w.id, COMPOSIO_TOOLS.ads, args), level);
  const meta = platform === 'meta', config: any = meta ? metaConnector(w) : googleConnector(w);
  const client = new Client({ name: 'agency-os', version: '1.0.0' });
  const request = { signal: AbortSignal.timeout(180_000), timeout: 85_000 };
  try {
    const bridge = config?.command ? { ...config, env: { npm_config_prefer_offline: 'true', npm_config_update_notifier: 'false', ...config.env } } : config;
    await client.connect(connectorTransport(bridge, w.cwd), request);
    const name = meta ? 'ads_get_ad_entities' : 'search_search';
    let cursor: string | undefined, spec: any;
    do {
      const page = await client.listTools({ cursor }, request);
      spec = page.tools.find(t => t.name === name);
      cursor = page.nextCursor;
    } while (cursor && !spec);
    if (!spec) throw new Unsupported('Read tool unavailable');
    const call: Call = async args => {
      const reply = await client.callTool({ name, arguments: args }, undefined, request);
      const text = Array.isArray(reply.content) ? reply.content.find(t => t.type === 'text')?.text : '';
      if (reply.isError) throw Error(String(text ?? 'Read rejected').slice(0, 300));
      return reply.structuredContent ?? J(text, null);
    };
    if (!meta) return await googleDaily(w, account, days, call, level);
    const known = metaConnectionStatus(w).accounts?.find(a => a.id.replace(/^act_/, '') === account)?.timezone;
    const until = shift(dayIn(known || w.settings.ads_timezone || w.settings.timezone || 'UTC'), -1), range = { since: shift(until, 1 - days), until };
    return { range, rows: await metaDaily(w, account, range, call, spec.inputSchema.properties, level) };
  } finally { await client.close().catch(() => {}); }
}

const sources: RefreshSource[] = ['meta', 'google_ads', 'gsc'];
const flights = new Map<string, Promise<void>>();
const adFlights = new Set<string>();
const flightKey = (wsId: string, s: RefreshSource) => wsId + '/' + s;
const selected = (w: Business, s: RefreshSource) => s === 'gsc' ? String(w.settings.gsc_site ?? '') : accountId(w, s);
const connected = (w: Business, s: RefreshSource) => s === 'gsc' ? !!googleReadStatus(w.id).connected : !!source(w, s);

type Reader = (w: Business, platform: AdChannel, account: string, days: number, level?: 'campaign' | 'ad') => Promise<DailyRead>;
async function refreshSource(w: Business, s: RefreshSource, read: Reader) {
  const account = selected(w, s);
  try {
    if (s === 'meta' && read === readAccount && metaConnectionStatus(w).status !== 'connected') await checkMetaConnection(w, () => workspace(w.id) ?? w, true);
    if (s === 'meta' && metaConnectionStatus(w).status === 'needs-auth') throw Error('Sign in required');
    if (s !== 'gsc' && !source(w, s)) throw Error('Connection unavailable');
    if (s === 'gsc') {
      const done = await refreshSearchConsole(w.id);
      exec(`INSERT INTO report_refresh(workspace_id,source,account,tried_at,ok_at,to_day,problem) VALUES(?,?,?,?,?,?,NULL)
        ON CONFLICT DO UPDATE SET account=excluded.account,tried_at=excluded.tried_at,ok_at=excluded.ok_at,to_day=excluded.to_day,problem=NULL`, w.id, s, account, now(), now(), done.synced_to);
      return;
    }
    const known = one('SELECT 1 FROM report_refresh WHERE workspace_id=? AND source=? AND account=? AND ok_at IS NOT NULL', w.id, s, account);
    const days = known && !misnamed('ad_daily', w.id, s) ? REPEAT_DAYS : FIRST_DAYS;
    const result = await read(w, s, account, days).catch(async error => {
      if (!transientReportError(error)) throw error;
      await new Promise(resolve => setTimeout(resolve, 900));
      return read(w, s, account, days);
    });
    const current = workspace(w.id);
    if (!current || accountId(current, s) !== account || !source(current, s)) throw Error('Account changed');
    storeDaily(w.id, s, account, result);
  } catch (error) {
    const current = workspace(w.id);
    if (!current || selected(current, s) !== account) return; // the owner picked another account meanwhile: this result belongs to nobody
    exec(`INSERT INTO report_refresh(workspace_id,source,account,tried_at,problem) VALUES(?,?,?,?,?)
      ON CONFLICT DO UPDATE SET tried_at=excluded.tried_at,problem=excluded.problem,
      ok_at=CASE WHEN account=excluded.account THEN ok_at END,to_day=CASE WHEN account=excluded.account THEN to_day END,account=excluded.account`,
      w.id, s, account, now(), refreshProblem(error));
  }
}

/** Refreshes every connected source of one business. Sources run side by side and one failure never blocks another. */
export async function refreshReport(wsId: string, o: { only?: RefreshSource[]; read?: Reader; ads?: Reader; changed?: () => void; unattended?: boolean } = {}) {
  const w = workspace(wsId);
  if (!w) throw Error('Business not found.');
  // An unattended read must never open a sign-in window, so Meta is read only after its connection was checked.
  // When the owner asks, a connection whose last check failed is checked again first.
  const meta = metaConnectionStatus(w).status;
  const due = (o.only ?? sources).filter(s => selected(w, s) &&
    (s === 'meta' && !o.unattended ? metaReadEnabled(w.id) && meta !== 'not_configured' : connected(w, s) && (s !== 'meta' || meta === 'connected')));
  const work = due.map(s => {
    const key = flightKey(wsId, s);
    if (!flights.has(key)) flights.set(key, refreshSource(w, s, o.read ?? readAccount).finally(() => { flights.delete(key); o.changed?.(); }));
    return flights.get(key)!;
  });
  if (due.length) o.changed?.();
  await Promise.all(work);
  // The ads are a second read, so the daily figures are already on screen when they arrive. The live report brings their pictures.
  if (!o.read || o.ads) await Promise.all(due.filter((s): s is AdChannel => s !== 'gsc').map(async s => {
    const fresh = workspace(wsId), key = flightKey(wsId, s);
    if (!fresh || adFlights.has(key)) return;
    adFlights.add(key); o.changed?.();
    try {
      await Promise.all([o.read ? null : channelReport(fresh, s, 30, 'refresh').catch(() => null), refreshAdDays(fresh, s, o.ads ?? readAccount).catch(() => null)]);
    } finally { adFlights.delete(key); }
  }));
  if (due.length) o.changed?.();
  return refreshStatus(wsId);
}

export function refreshStatus(wsId: string): RefreshStatus {
  const w = workspace(wsId)!;
  const rows = new Map(all('SELECT * FROM report_refresh WHERE workspace_id=?', wsId).map(r => [r.source, r]));
  return { auto: w.settings.report_auto !== false, sources: sources.map(s => {
    const account = selected(w, s), row = rows.get(s), mine = row?.account === account ? row : null;
    const key = s === 'gsc' ? 'gsc' : s;
    const through = one('SELECT MAX(date) day FROM metric_daily WHERE workspace_id=? AND source=?', wsId, key)?.day ?? null;
    return { source: s, connected: !!account && connected(w, s), selected: !!account, running: flights.has(flightKey(wsId, s)), ads_running: adFlights.has(flightKey(wsId, s)),
      ok_at: mine?.ok_at ?? null, tried_at: mine?.tried_at ?? null, through, problem: mine?.problem ?? null,
      currency: mine?.currency ?? null };
  }) };
}

/**
 * Keeps every connected business current once a day. No model is used and nothing on the platforms changes.
 * One business at a time, and a failed source waits a few hours, so a broken sign-in is not hammered.
 */
let sweeping = false;
export async function dueReportRefresh(changed: (wsId: string) => void, refresh: typeof refreshReport = refreshReport) {
  if (sweeping) return;
  sweeping = true;
  try {
    for (const { id } of all('SELECT id FROM workspaces')) {
      const status = refreshStatus(id);
      if (!status.auto) continue;
      const w = workspace(id)!, checked = metaConnectionStatus(w);
      const age = (at: string | null) => at ? Date.now() - Date.parse(at) : Infinity;
      // Search Console already has its own daily sync in scheduler.ts.
      const only = status.sources.filter(s => {
        if (s.source === 'gsc' || !s.connected || s.running || age(s.ok_at) < FRESH_MS) return false;
        if (s.source === 'meta' && checked.status !== 'connected') return false;
        if (s.problem === 'unsupported') return age(s.tried_at) > 7 * FRESH_MS;
        if (s.problem === 'access') return age(s.tried_at) > FRESH_MS || s.source === 'meta' && String(checked.checked_at) > String(s.tried_at);
        return !s.problem || age(s.tried_at) > RETRY_MS;
      }).map(s => s.source);
      if (only.length) await refresh(id, { only, unattended: true, changed: () => changed(id) }).catch(() => null);
    }
  } finally { sweeping = false; }
}

/** Forget a business's collected figures when it is deleted or its ad account changes. */
export function forgetCollected(wsId: string, platform?: AdChannel) {
  exec(`DELETE FROM ad_daily WHERE workspace_id=? ${platform ? 'AND platform=?' : ''}`, ...[wsId, platform].filter(Boolean));
  for (const table of ['ad_item_daily', 'ad_item_refresh']) exec(`DELETE FROM ${table} WHERE workspace_id=? ${platform ? 'AND platform=?' : ''}`, ...[wsId, platform].filter(Boolean));
  exec(`DELETE FROM report_refresh WHERE workspace_id=? ${platform ? 'AND source=?' : ''}`, ...[wsId, platform].filter(Boolean));
  if (platform) exec('DELETE FROM metric_daily WHERE workspace_id=? AND source=?', wsId, platform);
}
