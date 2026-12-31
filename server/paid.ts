// Read-only provider snapshots are independent of briefs and approval records.
import { randomUUID } from 'node:crypto';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { all, db, exec, J, now, one, workspace } from './db.ts';
import { composioRead, composioReads, composioSetupStatus, COMPOSIO_TOOLS, refreshComposioAccounts } from './connection-setup.ts';
import { metaConnectionStatus } from './meta-connection.ts';
import { metaEntities } from './meta-entities.ts';
import { metaReadEnabled } from './meta-access.ts';
import { connectorTransport } from './connector-transport.ts';
import { metaConnector, projectConnectors } from './project-connectors.ts';
import type { Platform } from './fields.ts';

db.exec('CREATE TABLE IF NOT EXISTS paid_snapshots (workspace_id TEXT NOT NULL, platform TEXT NOT NULL, account TEXT NOT NULL, captured_at TEXT NOT NULL, data TEXT NOT NULL, PRIMARY KEY(workspace_id, platform, account))');
db.exec('CREATE TABLE IF NOT EXISTS paid_watches (workspace_id TEXT NOT NULL, platform TEXT NOT NULL, account TEXT NOT NULL, next_at TEXT NOT NULL, last_error TEXT, PRIMARY KEY(workspace_id, platform))');

type CampaignRow = {
  id: string; name: string; state: string; spend: number | null; results: number | null;
  impressions: number | null; clicks: number | null; currency: string | null; result_type?: string;
};
type Account = NonNullable<ReturnType<typeof workspace>>;
const number = (v: unknown) => {
  if (typeof v === 'string' && !/^\d+(\.\d+)?$/.test(v.trim())) return null;
  return (typeof v === 'string' || typeof v === 'number') && Number.isFinite(+v) && +v >= 0 ? +v : null;
};
export const accountId = (w: Account, platform: Platform) => {
  const raw = String(platform === 'meta' ? w.settings?.meta_account_id ?? '' : w.settings?.google_ads_customer_id ?? '');
  const id = platform === 'meta' ? raw.replace(/^act_/, '') : raw.replace(/[- ]/g, '');
  return (platform === 'meta' ? /^\d+$/ : /^\d{10}$/).test(id) ? id : '';
};
const moneyCode = (value: any) => typeof value === 'string' && /^[A-Z]{3}$/.test(value) ? value : null;
const mismatch = 'Account mismatch. The previous snapshot was kept.';
const unexpected = 'The provider did not return a complete campaign list. The previous snapshot was kept.';

export function metaResult(result: any) {
  if (!Array.isArray(result?.values)) return number(result?.value ?? result);
  // Attribution windows overlap. Never add them together or choose an arbitrary window.
  const rows = result.values.length === 1 ? result.values
    : result.values.filter((r: any) => Array.isArray(r?.attribution_windows) && r.attribution_windows.includes('default'));
  return rows.length === 1 ? number(rows[0]?.value) : null;
}

export function normalizeCampaigns(rows: any[], platform: Platform, account: string): CampaignRow[] {
  if (!Array.isArray(rows) || rows.length > 10000) throw new Error(unexpected);
  const seen = new Set<string>();
  const result = rows.map(r => {
    const meta = platform === 'meta';
    const entity = meta ? r : r?.campaign;
    const owner = meta ? r?.ad_account_id ?? r?.account_id : r?.customer?.id;
    if ((!meta || owner != null) && String(owner).replace(/^act_/, '') !== account) throw new Error(mismatch);
    const id = String(entity?.id ?? '');
    if (!/^\d+$/.test(id) || typeof entity?.id === 'number' && !Number.isSafeInteger(entity.id) ||
        seen.has(id) || !entity?.name || typeof entity.name !== 'string') throw new Error(unexpected);
    seen.add(id);
    const metrics = meta ? r.metrics ?? r.insights ?? r : r.metrics;
    const micros = number(metrics?.costMicros ?? metrics?.cost_micros);
    const amount = metrics?.amount_spent ?? metrics?.spend;
    const unit = moneyCode(amount?.unit);
    if (meta && unit && moneyCode(r.account_currency) && r.account_currency !== unit) throw new Error(unexpected);
    const indicator = metrics?.results?.indicator;
    return { id, name: entity.name.slice(0, 300), state: String(entity.effective_status ?? entity.status ?? 'UNKNOWN').toUpperCase().slice(0, 60),
      spend: meta ? number(amount?.value ?? amount) : micros === null ? null : micros / 1e6,
      results: meta ? metaResult(metrics?.results) : number(metrics?.conversions), impressions: number(metrics?.impressions),
      ...(meta && typeof indicator === 'string' && indicator ? { result_type: indicator.slice(0,120) } : {}),
      clicks: number(meta ? metrics?.link_click : metrics?.clicks),
      currency: meta ? moneyCode(r.account_currency) ?? unit : moneyCode(r.customer.currencyCode ?? r.customer.currency_code) };
  });
  return result.sort((a,b) => (b.spend ?? -1) - (a.spend ?? -1));
}

export function googleConnector(w: Account) {
  const configured = w.settings?.connectors?.find((c: any) => c.name === 'google-ads') ?? projectConnectors(w.cwd)['google-ads'];
  return configured && configured.enabled !== false && (configured.command || configured.url) ? configured : null;
}
export function source(w: Account, platform: Platform) {
  if (platform === 'meta') {
    if (!metaReadEnabled(w.id)) return null;
    const c = metaConnectionStatus(w);
    const id = accountId(w,platform);
    if (c.status === 'not_configured' || c.status === 'needs-auth' || c.status === 'failed' ||
        (id && c.accounts && !c.accounts.some(a => a.id.replace(/^act_/,'') === id))) return null;
    return 'Meta Ads';
  }
  const c = composioSetupStatus(w.id);
  if (!c.needsSignIn && (c.connected.includes('googleads') || c.legacy)) return 'Composio';
  if (googleConnector(w)) return 'Google Ads';
  return null;
}

const gaql = 'SELECT customer.id, customer.currency_code, campaign.id, campaign.name, campaign.status, metrics.cost_micros, metrics.impressions, metrics.clicks, metrics.conversions FROM campaign WHERE campaign.status != REMOVED AND segments.date DURING LAST_7_DAYS ORDER BY metrics.cost_micros DESC';
async function connectorRead(w: Account, platform: Platform, account: string, query?: Record<string, unknown>) {
  const isMeta = platform === 'meta';
  const client = new Client({ name: 'agency-os', version: '1.0.0' });
  const request = { signal: AbortSignal.timeout(35_000) };
  try {
    await client.connect(connectorTransport(isMeta ? metaConnector(w) : googleConnector(w), w.cwd), request);
    const name = isMeta ? 'ads_get_ad_entities' : 'search_search';
    let cursor: string | undefined;
    let tool;
    do {
      const page = await client.listTools({ cursor }, request);
      tool = page.tools.find(t => t.name === name);
      cursor = page.nextCursor;
    } while (!tool && cursor);
    if (!tool) throw new Error('Unsupported connector');
    const args = isMeta ? {
      ad_account_id: account, level: 'campaign', date_preset: 'last_7d',
      fields: ['id','name','effective_status','amount_spent','impressions','link_click','results'],
      advertiser_request: 'Read this account’s campaign performance for the past 7 days', client_model: 'agency-os',
      advertiser_job: 'assess_and_optimize_performance', client_conversation_id: randomUUID(),
    } : { customer_id: account, query: gaql };
    if (query) Object.assign(args, query);
    if (isMeta && !metaReadEnabled(w.id)) throw new Error('Reading disabled');
    const r = await client.callTool({ name, arguments: args }, undefined, request);
    if (r.isError) throw new Error('Provider refused the read');
    const text = Array.isArray(r.content) && r.content.find(x => x.type === 'text')?.text;
    return r.structuredContent ?? J(text, null);
  } finally { await client.close().catch(() => {}); }
}

export const AD_LEVELS = ['campaign', 'adset', 'ad'] as const;
export const AD_PERIODS = ['today', 'yesterday', 'last_3d', 'last_7d', 'last_14d', 'last_28d', 'last_30d', 'last_90d', 'this_month', 'last_month'] as const;
type AdsQuery = { level: typeof AD_LEVELS[number]; period: typeof AD_PERIODS[number]; campaign_ids?: string[] };
const answers = new Map<string, { at: number; value: Promise<unknown> }>();

/** One live, read-only look at the selected Meta account, for a question asked in chat. Nothing is stored. */
export function readMetaAds(w: Account, q: AdsQuery) {
  const account = accountId(w, 'meta');
  if (!account || !source(w, 'meta')) throw new Error('Set up a read connection and select the ad account first.');
  const key = JSON.stringify([w.id, account, q]);
  const recent = answers.get(key);
  if (recent && Date.now() - recent.at < 120_000) return recent.value;
  for (const [k, v] of answers) if (Date.now() - v.at > 120_000) answers.delete(k);
  const value = (async () => {
    const payload: any = await connectorRead(w, 'meta', account, { level: q.level, date_preset: q.period,
      fields: ['id', 'name', 'effective_status', 'amount_spent', 'impressions', 'link_click', 'frequency', 'results', 'cost_per_result',
        ...(q.level === 'ad' ? [] : ['daily_budget'])],
      ...(q.campaign_ids?.length ? { filtering: [{ field: 'campaign.id', operator: 'IN', value: q.campaign_ids }] } : {}),
      advertiser_request: `Read this account’s ${q.level} performance` });
    const body = payload?.data ?? payload;
    const rows = metaEntities(body?.ad_entities ?? body?.campaigns ?? body?.entities ?? body?.results ?? body);
    if (!Array.isArray(rows) || payload?.error || body?.error) throw new Error('Meta did not return a usable list.');
    if (rows.some((x: any) => (x.ad_account_id ?? x.account_id) != null && String(x.ad_account_id ?? x.account_id).replace(/^act_/, '') !== account)) throw new Error(mismatch);
    const plain = (v: any) => number(v?.value ?? v) ?? undefined;
    const list = rows.map((x: any) => { const m = x.metrics ?? x.insights ?? x; return {
      id: String(x.id), name: String(x.name ?? '').slice(0, 160), status: String(x.effective_status ?? x.status ?? 'UNKNOWN').toUpperCase(),
      currency: moneyCode(x.account_currency) ?? moneyCode(m.amount_spent?.unit) ?? undefined, spend: plain(m.amount_spent), impressions: plain(m.impressions), link_clicks: plain(m.link_click),
      frequency: plain(m.frequency), results: metaResult(m.results) ?? undefined, result_type: m.results?.indicator, cost_per_result: metaResult(m.cost_per_result) ?? undefined,
      daily_budget: x.daily_budget ?? undefined }; })
      .sort((a, b) => Number(b.status === 'ACTIVE') - Number(a.status === 'ACTIVE') || (b.spend ?? 0) - (a.spend ?? 0));
    const count = (status: string) => list.filter(x => x.status === status).length;
    return { read_at: now(), period: q.period, level: q.level, note: 'For a reach result, cost_per_result is per 1,000 people.', total: list.length, active: count('ACTIVE'), paused: count('PAUSED'),
      more_pages: !!(body?.pagination?.next_cursor ?? payload?.pagination?.next_cursor), rows: list.slice(0, 40) };
  })();
  answers.set(key, { at: Date.now(), value });
  value.catch(() => answers.delete(key));
  return value;
}

/** A live GAQL SELECT read to its end, for a question asked in chat. */
export async function readGoogleAds(w: Account, query: string) {
  const rows: any[] = [];
  let token: string | undefined;
  for (let page = 0; page < 10; page++) {
    const part = await googlePage(w, query, token);
    rows.push(...part.rows);
    if (!part.next) return { read_at: now(), total: rows.length, rows };
    token = part.next;
  }
  throw new Error('This report is too long. Narrow the dates or add a WHERE condition.');
}

/** Google refuses a filter on a field that is not selected. Adding it changes no row, so the panel does it instead of returning an error. */
export function selectFilters(query: string) {
  const m = /^(\s*SELECT\s+)([\s\S]+?)(\s+FROM\s+[a-z_]+\s+WHERE\s+)([\s\S]+)$/i.exec(query);
  if (!m) return query;
  const chosen = new Set(m[2].split(',').map(f => f.trim()));
  const used = m[4].replace(/'[^']*'|"[^"]*"/g, "''").match(/\b[a-z_]+(?:\.[a-z_0-9]+)+/g) ?? [];
  const missing = [...new Set(used)].filter(f => !chosen.has(f) && !/^(?:metrics\.|segments\.(?:date|week|month|quarter|year)$)/.test(f));
  return missing.length ? m[1] + m[2] + ', ' + missing.join(', ') + m[3] + m[4] : query;
}

/** One page of a GAQL SELECT on the project's own customer. */
export async function googlePage(w: Account, query: string, token?: string): Promise<{ rows: any[]; next?: string }> {
  const account = accountId(w, 'google_ads'); const via = source(w, 'google_ads');
  if (!account || !via) throw new Error('Set up a read connection and select the ad account first.');
  if (!/^\s*SELECT\s/i.test(query) || query.includes(';')) throw new Error('Use one GAQL SELECT query.');
  const args = { query: selectFilters(query), ...(token ? { page_token: token } : {}) };
  const payload: any = via === 'Composio' ? await composioRead(w.id, COMPOSIO_TOOLS.ads, { customer_id: account, ...args })
    : await connectorRead(w, 'google_ads', account, args);
  return checkedPage(w, account, payload);
}
function checkedPage(w: Account, account: string, payload: any): { rows: any[]; next?: string } {
  const body = payload?.data ?? payload; const rows = Array.isArray(body) ? body : body?.results;
  if (!Array.isArray(rows)) throw new Error('Google Ads did not return a usable list.');
  const current = workspace(w.id);
  if (!current || accountId(current, 'google_ads') !== account || rows.some((r: any) => r.customer?.id != null && String(r.customer.id) !== account)) throw new Error(mismatch);
  const next = [payload, body].map(p => p?.next_page_token ?? p?.nextPageToken).find(Boolean);
  if (!next && [payload, body].some(p => p?.truncated || p?.has_more || p?.hasMore || p?.paging?.next)) throw new Error('Google Ads returned an incomplete list.');
  return { rows, next: next ? String(next) : undefined };
}

/** The first page of several reports in one request, or null when the connection reads them one at a time. */
export async function googleFirstPages(w: Account, queries: string[]): Promise<({ rows: any[]; next?: string } | Error)[] | null> {
  const account = accountId(w, 'google_ads');
  if (!account || source(w, 'google_ads') !== 'Composio' || queries.some(q => !/^\s*SELECT\s/i.test(q) || q.includes(';'))) return null;
  const list = await composioReads(w.id, COMPOSIO_TOOLS.ads, queries.map(query => ({ customer_id: account, query: selectFilters(query) })));
  return list && list.map(p => { if (p instanceof Error) return p; try { return checkedPage(w, account, p); } catch (e) { return e as Error; } });
}

const reads = new Map<string, Promise<void>>();
async function readOnce(w: Account, platform: Platform, account: string, via: string) {
  let payload;
  try {
    if (via === 'Composio') {
      if (composioSetupStatus(w.id).oauthConnected) await refreshComposioAccounts(w.id);
      payload = await composioRead(w.id, COMPOSIO_TOOLS.ads, { customer_id: account, query: gaql });
    } else payload = await connectorRead(w, platform, account);
  } catch { throw new Error('Could not read campaigns. Check access to the selected account. The previous snapshot was kept.'); }
  const body = payload?.data ?? payload;
  if (!body || [payload, body].some(p => p.error || p.success === false || p.successful === false ||
    p.paging?.next || p.nextPageToken || p.next_page_token || p.has_more || p.hasMore || p.truncated)) throw new Error(unexpected);
  const records = Array.isArray(body) ? body : platform === 'meta'
    ? metaEntities(body.ad_entities ?? body.campaigns ?? body.entities ?? body.results) : body.results;
  if (!Array.isArray(records)) throw new Error(unexpected);
  const rows = normalizeCampaigns(records, platform, account);
  const owner = payload?.ad_account_id ?? body?.ad_account_id ?? payload?.account_id ?? body?.account_id;
  if (owner && String(owner).replace(/^act_/, '') !== account) throw new Error(mismatch);
  const current = workspace(w.id);
  if (!current || accountId(current, platform) !== account || source(current, platform) !== via || current.cwd !== w.cwd)
    throw new Error(mismatch);
  exec('INSERT OR REPLACE INTO paid_snapshots (workspace_id,platform,account,captured_at,data) VALUES (?,?,?,?,?)',
    w.id, platform, account, now(), JSON.stringify({ via, rows }));
}

export async function syncPaid(w: Account, platform: Platform) {
  const account = accountId(w, platform);
  const via = source(w, platform);
  if (!account || !via) throw new Error('Set up a read connection and select the ad account first.');
  const key = JSON.stringify([w.id, platform, account]);
  if (!reads.has(key)) reads.set(key, readOnce(w, platform, account, via).finally(() => reads.delete(key)));
  await reads.get(key);
}

export function paidBoard(w: Account, platform: Platform) {
  const account = accountId(w, platform);
  const off = platform === 'meta' && !metaReadEnabled(w.id);
  const record = !off && account && one('SELECT captured_at,data FROM paid_snapshots WHERE workspace_id=? AND platform=? AND account=?', w.id, platform, account);
  const snapshot = J<{ rows: CampaignRow[]; via: string } | null>(record?.data, null);
  const prefix = platform === 'meta' ? 'meta' : 'gads';
  const monitoring = all('SELECT pipeline_id,at_time,every_days,next_run_at FROM schedules WHERE workspace_id=? AND enabled=1 AND pipeline_id IN (?,?) ORDER BY next_run_at', w.id, prefix+'-pulse', prefix+'-review');
  const decisions = all("SELECT id,status,title,rationale,expected_impact,created_at FROM actions WHERE workspace_id=? AND platform=? AND status IN ('failed','proposed','approved','executing') ORDER BY created_at DESC", w.id, platform);
  const latest = one('SELECT max(date) day FROM metric_daily WHERE workspace_id=? AND source=?', w.id, platform)?.day;
  const watch = one('SELECT next_at,last_error FROM paid_watches WHERE workspace_id=? AND platform=? AND account=?', w.id, platform, account) ?? null;
  return { watch, account: account ? '…' + account.slice(-4) : null, via: source(w, platform), off, monitoring, decisions, latest,
    drafts: one('SELECT count(*) n FROM campaigns WHERE workspace_id=? AND platform=? AND archived_at IS NULL', w.id, platform).n,
    snapshot: snapshot ? { ...snapshot, at: record.captured_at } : null };
}

export function paidContext(w: Account, platform: Platform, question = '') {
  const b = paidBoard(w, platform);
  return { platform, account: b.account, connector: b.via, drafts: b.drafts, decisions: b.decisions.length,
    monitors: b.monitoring.length + Number(!!b.watch), account_metrics_through: b.latest, checked_at: b.snapshot?.at ?? null,
    period: 'provider last 7 days at time of check', total_campaigns_returned: b.snapshot?.rows.length ?? null,
    mentioned_campaigns: b.snapshot?.rows.filter(r => question.includes(r.id)).slice(0,4) ?? [],
    top_campaigns_by_spend: b.snapshot?.rows.slice(0, 6) ?? [] };
}

export function setPaidWatch(w: Account, platform: Platform, enabled: boolean) {
  if (!enabled) return exec('DELETE FROM paid_watches WHERE workspace_id=? AND platform=?', w.id, platform);
  const b = paidBoard(w, platform);
  if (!b.via || !b.snapshot || Date.now() - Date.parse(b.snapshot.at) > 86400000)
    throw new Error('Refresh campaigns successfully before turning on daily checks.');
  return exec('INSERT OR IGNORE INTO paid_watches (workspace_id,platform,account,next_at) VALUES (?,?,?,?)',
    w.id, platform, accountId(w, platform), new Date(Date.now()+86400000).toISOString());
}

// Claim the next read before doing network I/O. A reboot or slow provider must not replay all missed days.
export async function duePaidReads(report: (id: string, platform: Platform, failed: boolean) => void) {
  for (const row of all('SELECT * FROM paid_watches WHERE next_at<=? ORDER BY next_at LIMIT 3', now())) {
    const { workspace_id: id, platform, account } = row;
    const w = workspace(id);
    if (!w || accountId(w, platform) !== account) {
      exec('DELETE FROM paid_watches WHERE workspace_id=? AND platform=? AND account=?',id,platform,account);
      continue;
    }
    const next = new Date(Date.now()+86400000).toISOString();
    if (!exec('UPDATE paid_watches SET next_at=? WHERE workspace_id=? AND platform=? AND account=? AND next_at=?',
      next,id,platform,account,row.next_at).changes) continue;
    let failed = false;
    try { await syncPaid(w, platform); } catch { failed = true; }
    if (!exec('UPDATE paid_watches SET last_error=? WHERE workspace_id=? AND platform=? AND account=? AND next_at=?',
      failed ? now() : null,id,platform,account,next).changes) continue;
    report(id,platform,failed);
  }
}

export function paidSummary(w: Account, platform: Platform, fa: boolean) {
  const b = paidBoard(w, platform);
  const label = platform === 'meta' ? 'Meta Ads' : 'Google Ads';
  const date = b.snapshot?.at.slice(0,10);
  const rows = b.snapshot?.rows;
  const count = rows?.filter(r => (r.spend ?? 0) > 0 && r.results === 0).length ?? 0;
  const link = '[' + (fa ? 'مشاهدهٔ کمپین‌ها' : 'View campaigns') + '](#/' + (platform === 'meta' ? 'meta' : 'google') + '/campaigns/' + w.id + ')';
  const old = b.snapshot && Date.now()-Date.parse(b.snapshot.at) >= 86400000;
  const summary = fa
    ? [rows ? 'بررسی ' + date + ' (UTC) · ' + rows.length + ' کمپین در گزارش هفت‌روزه' : 'هنوز فهرست حساب دریافت نشده است.',
       old ? 'پیش از تصمیم دوباره بررسی کن.' : '',
       count ? count + ' کمپین با هزینه و صفر نتیجهٔ ثبت‌شده. رویداد تبدیل و تأخیر گزارش را بررسی کن.' : '',
       b.decisions.length + ' تصمیم باز · ' + b.drafts + ' پیش‌نویس محلی',
       !b.via || !b.account ? 'اتصال و حساب انتخاب‌شده را بررسی کن.' : !rows ? 'از صفحهٔ کمپین‌ها داده‌ها را دریافت کن.' : '']
    : [rows ? 'Checked ' + date + ' (UTC) · ' + rows.length + ' campaigns in the 7-day report' : 'No account snapshot yet.',
       old ? 'Refresh before deciding.' : '',
       count ? count + ' with spend and zero reported results. Check tracking and reporting delay.' : '',
       b.decisions.length + ' open decisions · ' + b.drafts + ' local briefs',
       !b.via || !b.account ? 'Check the connection and account selection.' : !rows ? 'Refresh from Campaigns.' : ''];
  return '**' + label + '** · ' + summary.filter(Boolean).join(' · ') + ' · ' + link;
}
