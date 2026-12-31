// Lets an agent calculate over whole ad reports instead of reading raw pages: Google Ads queries are read to the last row,
// loaded as tables next to the panel's saved daily figures, and answered with one SQL SELECT.
import { spawn } from 'node:child_process';
import { z } from 'zod';
import { all } from './db.ts';
import { accountId, googleFirstPages, googlePage } from './paid.ts';

type Business = { id: string; cwd: string; settings: any };
type Cell = string | number | null;
export type Table = { name: string; rows: Record<string, Cell>[]; columns?: string[] };
/** The columns a report has even when it returns no rows, so a question about an empty report answers zero instead of failing. */
export const selected = (query: string) => (/^\s*SELECT\s+([\s\S]+?)\s+FROM\s/i.exec(query)?.[1] ?? '').split(',').map(f => f.trim().replaceAll('.', '_')).filter(f => /^\w+$/.test(f))
  .flatMap(f => f.endsWith('_micros') ? [f, f.slice(0, -7)] : [f]);

const MAX_PAGES = 30, MAX_ROWS = 100_000, SHOWN_ROWS = 200, SHOWN_CHARS = 12_000, KEEP_MS = 10 * 60_000, KEPT_REPORTS = 400, KEPT_ROWS = 400_000, LIMIT_MS = 15_000;
const SAVED = ['campaign_days', 'ad_days', 'crm_days'];
const snake = (key: string) => key.replace(/([a-z0-9])([A-Z])/g, '$1_$2').replace(/[^a-zA-Z0-9]+/g, '_').toLowerCase();

/** One flat row: metrics.costMicros becomes metrics_cost_micros, with metrics_cost beside it in account currency. */
export function flat(value: any, prefix = '', out: Record<string, Cell> = {}): Record<string, Cell> {
  for (const [key, v] of Object.entries(value ?? {})) {
    const name = prefix ? prefix + '_' + snake(key) : snake(key);
    if (name.endsWith('resource_name') && prefix) continue;
    if (v && typeof v === 'object' && !Array.isArray(v)) { flat(v, name, out); continue; }
    // Metrics arrive as text when they are large. IDs stay text, so none loses a digit.
    const number = typeof v === 'string' && /^-?\d+(\.\d+)?$/.test(v) && (prefix.startsWith('metrics') || name.endsWith('_micros'));
    out[name] = v == null ? null : Array.isArray(v) ? JSON.stringify(v) : typeof v === 'boolean' ? Number(v) : number ? Number(v) : v as Cell;
    if (name.endsWith('_micros') && out[name] != null) out[name.slice(0, -7)] = Number(out[name]) / 1e6;
  }
  return out;
}

/** Rows as one header and one line each. Repeating every column name in every row costs three times the reading. */
export function compactTable(rows: Record<string, any>[]) {
  const columns = [...new Set(rows.flatMap(r => Object.keys(r)))].filter(k => rows.some(r => r[k] != null && r[k] !== '') && !(k.endsWith('_micros') && rows.some(r => k.slice(0, -7) in r)));
  const cell = (v: any) => v == null ? '' : typeof v === 'number' ? String(Math.round(v * 1e4) / 1e4) : String(v).replace(/[\r\n|]+/g, ' ');
  return [columns.join('|'), ...rows.map(r => columns.map(k => cell(r[k])).join('|'))].join('\n');
}
/** As many first rows as can be read cheaply. */
function readable(rows: Record<string, Cell>[]) {
  let shown = rows;
  while (shown.length > 1 && compactTable(shown).length > SHOWN_CHARS) shown = shown.slice(0, Math.floor(shown.length * .75));
  return shown;
}

/** One page for direct reading, without repeated resource names, and cut openly when it is too long to read. */
export function compactPage(results: any[]) {
  const rows = results.map(r => flat(r)), total = rows.length, shown = readable(rows);
  return { rows_on_page: total, ...(shown.length < total ? { shown: shown.length, note: 'Only the first rows of this page are shown. Use analyse_ads_data with the same query to calculate over all of them.' } : {}), results: compactTable(shown) };
}

const kept = new Map<string, { at: number; size: number; rows: Promise<Record<string, Cell>[]> }>();
/** Every row of one query, not only its first page. A repeated question in the same ten minutes is not read again. */
export function googleRows(w: Business, query: string, first?: Promise<{ rows: any[]; next?: string }>): Promise<Record<string, Cell>[]> {
  const account = accountId(w, 'google_ads'), key = JSON.stringify([w.id, account, query.trim()]);
  for (const [k, v] of kept) if (Date.now() - v.at > KEEP_MS) kept.delete(k);
  const found = kept.get(key);
  if (found) return found.rows;
  const rows = (async () => {
    const list: Record<string, Cell>[] = [];
    let token: string | undefined;
    for (let page = 0; page < MAX_PAGES; page++) {
      const part = page === 0 && first ? await first : await googlePage(w, query, token);
      for (const r of part.rows) list.push(flat(r));
      if (list.length > MAX_ROWS) break;
      if (!part.next) return list;
      if (part.next === token) throw Error('Google Ads repeated a page. Narrow the query.');
      token = part.next;
    }
    throw Error(`This report is larger than ${MAX_ROWS} rows or ${MAX_PAGES} pages. Narrow the dates or add a WHERE condition.`);
  })();
  const entry = { at: Date.now(), size: 0, rows };
  kept.set(key, entry);
  rows.then(list => { entry.size = list.length; trim(); }, () => { if (kept.get(key) === entry) kept.delete(key); });
  return rows;
}
/** The oldest reports go first. A review reads some twenty reports, and its second step uses the same ones. */
function trim() {
  let total = 0;
  for (const v of kept.values()) total += v.size;
  for (const [k, v] of kept) {
    if (kept.size <= KEPT_REPORTS && total <= KEPT_ROWS) return;
    if (!v.size && kept.size <= KEPT_REPORTS) continue;
    kept.delete(k); total -= v.size;
  }
}
/** When the oldest of these reports was read, for a text that states the time of its figures. */
export function readAt(w: Business, queries: string[]) {
  const account = accountId(w, 'google_ads'), times = queries.flatMap(q => kept.get(JSON.stringify([w.id, account, q.trim()]))?.at ?? []);
  return times.length ? new Date(Math.min(...times)) : new Date();
}

/** Several reports together. One grouped request replaces a connection per report. Each settles on its own. */
export async function googleReports(w: Business, queries: string[]): Promise<PromiseSettledResult<Record<string, Cell>[]>[]> {
  const account = accountId(w, 'google_ads'), fresh = [...new Set(queries)].filter(q => { const had = kept.get(JSON.stringify([w.id, account, q.trim()])); return !had || Date.now() - had.at > KEEP_MS; });
  // A group that cannot be sent at all is read one by one.
  const group = fresh.length > 1 ? googleFirstPages(w, fresh).catch(() => null) : null;
  const first = (q: string) => group && fresh.includes(q) ? group.then(list => { const page = list?.[fresh.indexOf(q)]; if (page instanceof Error) throw page; return page ?? googlePage(w, q); }) : undefined;
  return Promise.allSettled(queries.map(q => googleRows(w, q, first(q))));
}

/** The daily figures the panel already keeps for this business's selected accounts, for both platforms. */
export function savedTables(w: Business): Table[] {
  const mine = (rows: any[]) => rows.filter(r => r.account === accountId(w, r.platform)).map(({ account: _account, ...r }) => ({ ...r }));
  return [
    { name: 'campaign_days', rows: mine(all('SELECT platform,account,day,campaign AS campaign_id,name AS campaign,state,goal,event,currency,spend,impressions,clicks,results,value FROM ad_daily WHERE workspace_id=?', w.id)) },
    { name: 'ad_days', rows: mine(all('SELECT platform,account,day,ad AS ad_id,name AS ad,state,campaign AS campaign_id,campaign_name AS campaign,ad_group,goal,event,currency,spend,impressions,clicks,results FROM ad_item_daily WHERE workspace_id=?', w.id)) },
    { name: 'crm_days', rows: all('SELECT day,channel,leads,sales,revenue,currency FROM crm_daily WHERE workspace_id=?', w.id).map(r => ({ ...r })) },
  ];
}

// Runs in its own process without file, network or environment access, so a heavy or hostile query can be stopped and reach nothing.
const CHILD = `
const { DatabaseSync, constants: c } = require('node:sqlite');
let text = ''; process.stdin.setEncoding('utf8'); process.stdin.on('data', d => text += d).on('end', () => {
  try {
    const { tables, sql, limit } = JSON.parse(text), db = new DatabaseSync(':memory:');
    for (const t of tables) {
      const cols = [...new Set([...t.rows.flatMap(r => Object.keys(r)), ...(t.columns ?? [])])];
      if (!cols.length) cols.push('empty');
      db.exec('CREATE TABLE "' + t.name + '"(' + cols.map(k => '"' + k + '"').join(',') + ');BEGIN');
      const add = db.prepare('INSERT INTO "' + t.name + '" VALUES(' + cols.map(() => '?').join(',') + ')');
      for (const r of t.rows) add.run(...cols.map(k => r[k] ?? null));
      db.exec('COMMIT');
    }
    const fine = new Set([c.SQLITE_SELECT, c.SQLITE_READ, c.SQLITE_FUNCTION, c.SQLITE_RECURSIVE]);
    db.setAuthorizer(code => fine.has(code) ? c.SQLITE_OK : c.SQLITE_DENY);
    const rows = []; let total = 0;
    for (const r of db.prepare(sql).iterate()) if (++total <= limit) rows.push(r); else if (total > 100000) break;
    process.stdout.write(JSON.stringify({ rows, total }));
  } catch (e) { process.stdout.write(JSON.stringify({ error: String(e.message).slice(0, 400) })); }
});`;
export async function calculate(tables: Table[], sql: string, limitMs = LIMIT_MS): Promise<{ rows: Record<string, Cell>[]; total: number }> {
  if (!/^\s*(SELECT|WITH)\s/i.test(sql)) throw Error('Use one SQL SELECT (or WITH … SELECT).');
  const child = spawn(process.execPath, ['--permission', '--no-warnings', '--max-old-space-size=768', '-e', CHILD],
    { env: process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}, stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
  let text = '', late = false;
  const timer = setTimeout(() => { late = true; child.kill('SIGKILL'); }, limitMs);
  try {
    child.stdin.on('error', () => {});
    child.stdin.end(JSON.stringify({ tables, sql, limit: SHOWN_ROWS }));
    child.stdout.setEncoding('utf8').on('data', d => { text += d; });
    await new Promise<void>((done, reject) => { child.once('error', reject); child.once('close', () => done()); });
  } finally { clearTimeout(timer); }
  if (late) throw Error('The calculation took too long. Aggregate first or join on fewer rows.');
  let answer: any;
  try { answer = JSON.parse(text); } catch { throw Error('The calculation could not finish. Use fewer rows or columns.'); }
  if (answer.error) throw Error('SQL: ' + answer.error);
  return answer;
}

export const analyseInputs = {
  datasets: z.array(z.object({
    name: z.string().regex(/^[a-z][a-z0-9_]{0,30}$/).describe('Table name to use in the SQL.'),
    query: z.string().trim().min(10).max(12000).describe('One GAQL SELECT without LIMIT. Every page is read.'),
  })).max(8).default([]).describe('Live Google Ads reports to load. Leave empty to use only the saved tables.'),
  sql: z.union([z.string().trim().min(8).max(12000), z.array(z.string().trim().min(8).max(12000)).min(1).max(8)]).describe('One SQLite SELECT over the loaded tables, or a list of up to 8 answered in one call. Send related questions together.'),
};
export const ANALYSE_DESCRIPTION = 'Calculate over complete ad reports with SQL, the way an analyst works in a spreadsheet. Give each Google Ads report a table name and its GAQL; every row is loaded, not one page. '
  + 'Columns are the GAQL fields with underscores (campaign.name → campaign_name, segments.search_term_match_type → segments_search_term_match_type, metrics.cost_micros → metrics_cost_micros and metrics_cost in account currency); IDs are text. '
  + 'Always available for the selected Meta and Google accounts: campaign_days(platform, day, campaign_id, campaign, state, goal, event, currency, spend, impressions, clicks, results, value), ad_days(the same per ad, with ad_id, ad, ad_group) and crm_days(day, channel, leads, sales, revenue, currency); platform is meta or google_ads, day is YYYY-MM-DD. '
  + 'Join reports, compare periods, rank waste, split words of search terms, test one negative against every converting search. The same report is not read twice within ten minutes, so ask again with other SQL. Returns at most 200 rows with the true total. Read only.';

export async function analyseAds(w: Business, input: { datasets?: { name: string; query: string }[]; sql: string | string[] }, google = true) {
  const datasets = input.datasets ?? [];
  if (datasets.length && !google) throw Error('Live Google Ads reports are not part of this role. Use the saved tables.');
  const names = datasets.map(d => d.name);
  if (new Set([...names, ...SAVED]).size !== names.length + SAVED.length) throw Error('Give every dataset its own name, different from ' + SAVED.join(', ') + '.');
  const live = (await googleReports(w, datasets.map(d => d.query))).map((r, i) => {
    if (r.status === 'rejected') throw Error(`${datasets[i].name}: ${(r.reason as Error).message}`);
    return { name: datasets[i].name, rows: r.value, columns: selected(datasets[i].query) };
  });
  const saved = savedTables(w), loaded = Object.fromEntries(live.map(t => [t.name, { rows: t.rows.length, columns: (t.rows.length ? Object.keys(t.rows[0]) : t.columns).join(' ') }]));
  const answer = async (sql: string) => {
    const { rows, total } = await calculate([...saved.filter(t => new RegExp('\\b' + t.name + '\\b', 'i').test(sql)), ...live.filter(t => new RegExp('\\b' + t.name + '\\b', 'i').test(sql))], sql);
    const shown = readable(rows);
    return { total, ...(shown.length < total ? { shown: shown.length, note: 'More rows match. Aggregate, filter or sort in the SQL instead of paging.' } : {}), rows: compactTable(shown) };
  };
  if (!Array.isArray(input.sql)) return { loaded, ...await answer(input.sql) };
  // One wrong question does not throw away the others.
  return { loaded, answers: await Promise.all(input.sql.map(sql => answer(sql).catch(e => ({ error: (e as Error).message })))) };
}
