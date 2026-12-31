// Host-side Google connection (OAuth granted inside the panel). Tokens never enter an agent's context:
// agents call mcp__agency__gsc_* / drive_* tools and this module makes the API call.
import http from 'node:http';
import https from 'node:https';
import tls from 'node:tls';
import { existsSync, readFileSync, writeFileSync, readdirSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { SECRETS_DIR, DATA_DIR, all, exec, kvGet, now, workspace, db } from './db.ts';
import { COMPOSIO_TOOLS, composioEndpoint, composioRead, composioToolkitReady } from './connection-setup.ts';
import { downloadDriveBrowser, googleBrowserEnabled, readDriveBrowser, readSheetsBrowser } from './google-browser.ts';

const SECRET_FILE = join(SECRETS_DIR, 'google.json');
const GOOGLE_SCOPES = [
  'https://www.googleapis.com/auth/webmasters.readonly',
  'https://www.googleapis.com/auth/drive.readonly',
  'https://www.googleapis.com/auth/analytics.readonly',
  'openid', 'email',
];

type GeminiToken = { refresh_token: string; access_token: string; expiry: number; client_id: string };
type DesktopOauthClient = { client_id: string; client_secret: string };
type Store = { client_id?: string; client_secret?: string; tokens: Record<string, any>;
  geminiTokens?: Record<string, GeminiToken>; geminiClients?: Record<string, DesktopOauthClient> };
const load = (): Store => (existsSync(SECRET_FILE) ? { tokens: {}, ...JSON.parse(readFileSync(SECRET_FILE, 'utf8')) } : { tokens: {} });
const save = (s: Store) => writeFileSync(SECRET_FILE, JSON.stringify(s, null, 2), { mode: 0o600 });

export const proxyUrl = (): string => kvGet<any>('app_settings', {}).proxy ?? process.env.HTTPS_PROXY ?? process.env.https_proxy ?? '';

/** fetch that tunnels through the configured HTTP proxy (needed where Google/Meta are not directly reachable). Also used by telegram.ts. */
export async function pfetch(url: string, opts: { method?: string; headers?: Record<string, string>; body?: string; redirects?: number; timeoutMs?: number; proxy?: string } = {}):
  Promise<{ status: number; headers: Record<string, any>; body: Buffer }> {
  const { method = 'GET', headers = {}, body, redirects = 5, timeoutMs } = opts;
  const proxy = opts.proxy || proxyUrl();
  if (!proxy) {
    const r = await fetch(url, { method, headers, body, redirect: 'follow', ...(timeoutMs ? { signal: AbortSignal.timeout(timeoutMs) } : {}) });
    return { status: r.status, headers: Object.fromEntries(r.headers), body: Buffer.from(await r.arrayBuffer()) };
  }
  const u = new URL(url); const p = new URL(proxy);
  const target = `${u.hostname}:${u.port || 443}`;
  const socket: any = await new Promise((resolve, reject) => {
    const req = http.request({ host: p.hostname, port: Number(p.port) || 80, method: 'CONNECT', path: target, headers: { Host: target } });
    req.once('connect', (res, s) => (res.statusCode === 200 ? resolve(s) : reject(new Error(`Proxy refused the connection (${res.statusCode})`))));
    req.once('error', (e) => reject(new Error(`Proxy ${proxy} unreachable: ${e.message}`)));
    req.setTimeout(20000, () => req.destroy(new Error('Proxy connection timed out')));
    req.end();
  });
  const res: any = await new Promise((resolve, reject) => {
    const h: Record<string, any> = { ...headers };
    if (body) h['Content-Length'] = Buffer.byteLength(body);
    // No agent option: with agent:false, Node 25 opens its own direct connection and ignores createConnection, so the
    // request would bypass the proxy tunnel. Connection: close keeps the tunnelled socket out of any pool.
    const req = https.request({ host: u.hostname, path: u.pathname + u.search, method, headers: { ...h, Connection: 'close' },
      createConnection: () => tls.connect({ socket, servername: u.hostname }) } as any, (r) => {
      const chunks: Buffer[] = [];
      r.on('data', (c) => chunks.push(c));
      r.on('end', () => resolve({ status: r.statusCode ?? 0, headers: r.headers, body: Buffer.concat(chunks) }));
    });
    req.once('error', reject);
    req.setTimeout(timeoutMs ?? 120000, () => req.destroy(new Error('Request timed out')));
    if (body) req.write(body);
    req.end();
  });
  if (res.status >= 300 && res.status < 400 && res.headers.location && redirects > 0) {
    return pfetch(new URL(res.headers.location, url).toString(), { method: 'GET', headers: {}, redirects: redirects - 1, proxy: opts.proxy });
  }
  return res;
}

// ── OAuth client: entered in the panel, or discovered in the workspace's own secrets folder.
export function oauthClient(wsId?: string): { client_id: string; client_secret: string; source: string } | null {
  const s = load();
  if (s.client_id && s.client_secret) return { client_id: s.client_id, client_secret: s.client_secret, source: 'panel' };
  const ws = wsId ? workspace(wsId) : null;
  const dir = ws ? join(ws.cwd, 'secrets') : '';
  if (dir && existsSync(dir)) {
    const f = readdirSync(dir).find((n) => /^client_secret.*\.json$/i.test(n));
    if (f) {
      try {
        const j = JSON.parse(readFileSync(join(dir, f), 'utf8'));
        const c = j.installed ?? j.web;
        if (c?.client_id && c?.client_secret) return { client_id: c.client_id, client_secret: c.client_secret, source: 'workspace secrets folder' };
      } catch { /* unreadable client file */ }
    }
  }
  return null;
}
export function setOauthClient(client_id: string, client_secret: string) { const s = load(); s.client_id = client_id.trim(); s.client_secret = client_secret.trim(); save(s); }

const pending = new Map<string, { wsId: string; redirect: string; at: number }>();
export function authUrl(wsId: string, redirect: string): string {
  const c = oauthClient(wsId);
  if (!c) throw new Error('No Google OAuth client configured. Add a client ID and secret in Connections first.');
  const state = randomBytes(12).toString('hex');
  pending.set(state, { wsId, redirect, at: Date.now() });
  const q = new URLSearchParams({ client_id: c.client_id, redirect_uri: redirect, response_type: 'code', scope: GOOGLE_SCOPES.join(' '),
    access_type: 'offline', prompt: 'consent', include_granted_scopes: 'true', state });
  return `https://accounts.google.com/o/oauth2/v2/auth?${q}`;
}
async function tokenCall(params: Record<string, string>) {
  const r = await pfetch('https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(params).toString() });
  const j = JSON.parse(r.body.toString() || '{}');
  if (r.status !== 200) throw new Error(`${j.error ?? 'token_error'}: ${j.error_description ?? r.status}`);
  return j;
}

const cloudScope = 'https://www.googleapis.com/auth/cloud-platform';
const geminiPending = new Map<string, { wsId: string; redirect: string; verifier: string; expires: number; clientId: string }>();
const geminiClient = (wsId: string) => load().geminiClients?.[wsId] ?? oauthClient(wsId);

export function setGeminiClient(wsId: string, value: unknown) {
  const installed = (value as { installed?: Partial<DesktopOauthClient> } | null)?.installed;
  const { client_id, client_secret } = installed ?? {};
  if (typeof client_id !== 'string' || !/^[a-zA-Z0-9._-]{8,180}\.apps\.googleusercontent\.com$/.test(client_id)
    || typeof client_secret !== 'string' || !/^[a-zA-Z0-9_-]{8,200}$/.test(client_secret)) {
    throw new Error('Choose the Google OAuth JSON file for a Desktop app.');
  }
  const store = load();
  (store.geminiClients ??= {})[wsId] = { client_id, client_secret };
  if (store.geminiTokens?.[wsId]?.client_id !== client_id) delete store.geminiTokens?.[wsId];
  save(store);
  for (const [state, request] of geminiPending) if (request.wsId === wsId) geminiPending.delete(state);
}

export function geminiAuthUrl(wsId: string, redirect: string) {
  const client = geminiClient(wsId);
  if (!client) throw new Error('Add a Google Desktop OAuth client ID and secret first.');
  for (const [state, request] of geminiPending) {
    if (request.expires <= Date.now() || request.wsId === wsId) geminiPending.delete(state);
  }
  const state = randomBytes(24).toString('base64url');
  const verifier = randomBytes(32).toString('base64url');
  geminiPending.set(state, { wsId, redirect, verifier, expires: Date.now() + 15 * 60_000, clientId: client.client_id });
  const query = new URLSearchParams({ client_id: client.client_id, redirect_uri: redirect, response_type: 'code',
    scope: cloudScope, access_type: 'offline', prompt: 'consent', state, code_challenge_method: 'S256',
    code_challenge: createHash('sha256').update(verifier).digest('base64url') });
  return `https://accounts.google.com/o/oauth2/v2/auth?${query}`;
}

export async function finishGeminiAuth(state: string, code: string) {
  const request = geminiPending.get(state);
  geminiPending.delete(state);
  if (!request || request.expires <= Date.now() || !code) throw new Error('Start a new Gemini sign-in from Connections.');
  const client = geminiClient(request.wsId);
  if (!client || client.client_id !== request.clientId) throw new Error('The Google OAuth client changed. Start sign-in again.');
  const token = await tokenCall({ client_id: client.client_id, client_secret: client.client_secret, code,
    code_verifier: request.verifier, redirect_uri: request.redirect, grant_type: 'authorization_code' });
  if (!token.refresh_token || !token.access_token || !String(token.scope).split(' ').includes(cloudScope)) {
    throw new Error('Google Cloud access was not approved. Start sign-in again and grant the requested access.');
  }
  if (geminiClient(request.wsId)?.client_id !== client.client_id) throw new Error('The Google OAuth client changed. Start sign-in again.');
  const store = load();
  (store.geminiTokens ??= {})[request.wsId] = { refresh_token: token.refresh_token, access_token: token.access_token,
    expiry: Date.now() + token.expires_in * 1000, client_id: client.client_id };
  save(store);
  return request.wsId;
}

export function geminiAuthStatus(wsId: string) {
  const client = geminiClient(wsId);
  return { client: !!client, connected: !!client && load().geminiTokens?.[wsId]?.client_id === client.client_id };
}

export function disconnectGemini(wsId: string) {
  for (const [state, request] of geminiPending) if (request.wsId === wsId) geminiPending.delete(state);
  const store = load();
  if (!store.geminiTokens?.[wsId]) return;
  delete store.geminiTokens[wsId];
  save(store);
}

export async function geminiAccessToken(wsId: string) {
  const token = load().geminiTokens?.[wsId];
  const client = geminiClient(wsId);
  if (!token || !client || token.client_id !== client.client_id) throw new Error('Sign in to Google Cloud under Connections → Agency models.');
  if (token.expiry > Date.now() + 60_000) return token.access_token;
  const refreshed = await tokenCall({ client_id: client.client_id, client_secret: client.client_secret,
    refresh_token: token.refresh_token, grant_type: 'refresh_token' }).catch(() => {
    throw new Error('Google Cloud could not renew the session. Check the connection or sign in again.');
  });
  const store = load();
  if (store.geminiTokens?.[wsId]?.refresh_token !== token.refresh_token) throw new Error('The Google Cloud connection changed. Retry this job.');
  store.geminiTokens[wsId] = { ...token, access_token: refreshed.access_token, expiry: Date.now() + refreshed.expires_in * 1000 };
  save(store);
  return refreshed.access_token as string;
}
export async function finishAuth(state: string, code: string): Promise<string> {
  const p = pending.get(state);
  if (!p || Date.now() - p.at > 15 * 60_000) throw new Error('This sign-in link expired. Start the connection again from the panel.');
  pending.delete(state);
  const c = oauthClient(p.wsId)!;
  const t = await tokenCall({ code, client_id: c.client_id, client_secret: c.client_secret, redirect_uri: p.redirect, grant_type: 'authorization_code' });
  let email = '';
  try { email = JSON.parse(Buffer.from(String(t.id_token).split('.')[1], 'base64url').toString()).email ?? ''; } catch { /* no id token */ }
  const s = load();
  s.tokens[p.wsId] = { refresh_token: t.refresh_token ?? s.tokens[p.wsId]?.refresh_token, access_token: t.access_token,
    expiry: Date.now() + (t.expires_in ?? 3600) * 1000, scope: t.scope, email, connected_at: now() };
  save(s);
  return p.wsId;
}
export function googleStatus(wsId: string) {
  const t = load().tokens[wsId];
  const c = oauthClient(wsId);
  return { client: c ? { source: c.source, id_hint: c.client_id.slice(0, 12) + '…' } : null, connected: !!t?.refresh_token, email: t?.email ?? null,
    scopes: t?.scope ? String(t.scope).split(' ').filter((x: string) => x.includes('auth/')).map((x: string) => x.split('/auth/')[1]) : [], connected_at: t?.connected_at ?? null };
}
export function disconnectGoogle(wsId: string) { const s = load(); delete s.tokens[wsId]; save(s); }

async function accessToken(wsId: string): Promise<string> {
  const s = load(); const t = s.tokens[wsId];
  if (!t?.refresh_token) throw new Error('Google is not connected for this workspace. Connect it in the panel under Connections.');
  if (t.access_token && t.expiry > Date.now() + 60_000) return t.access_token;
  const c = oauthClient(wsId);
  if (!c) throw new Error('Google OAuth client is missing.');
  try {
    const j = await tokenCall({ client_id: c.client_id, client_secret: c.client_secret, refresh_token: t.refresh_token, grant_type: 'refresh_token' });
    t.access_token = j.access_token; t.expiry = Date.now() + (j.expires_in ?? 3600) * 1000; save(s);
    return t.access_token;
  } catch (e: any) {
    if (String(e.message).includes('invalid_grant')) throw new Error('Google sign-in has expired or was revoked (OAuth apps in "Testing" expire every 7 days). Reconnect Google in Connections.');
    throw e;
  }
}
async function gapi(wsId: string, url: string, body?: unknown): Promise<any> {
  const token = await accessToken(wsId);
  const r = await pfetch(url, { method: body ? 'POST' : 'GET', headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = r.body.toString();
  let j: any; try { j = JSON.parse(text); } catch { j = { raw: text.slice(0, 500) }; }
  if (r.status >= 400) throw new Error(`Google API ${r.status}: ${j?.error?.message ?? text.slice(0, 300)}`);
  return j;
}

// ── Search Console
const composioGoogleToolkits = { gsc: 'google_search_console', drive: 'googledrive', ga4: 'google_analytics' } as const;
function useComposio(wsId: string, toolkit: keyof typeof composioGoogleToolkits) {
  const ready = composioToolkitReady(wsId, composioGoogleToolkits[toolkit]);
  if (ready !== null) return ready;
  return !!composioEndpoint(wsId) && (kvGet<Partial<Record<typeof toolkit, boolean>> | null>(`composio_check_${wsId}`, null)?.[toolkit] !== false || !googleStatus(wsId).connected);
}

export const googleReadStatus = (wsId: string) => useComposio(wsId, 'gsc')
  ? { connected: true, via: 'composio' as const }
  : { ...googleStatus(wsId), via: 'google' as const };

export const gscSites = async (wsId: string) => (await (useComposio(wsId, 'gsc')
  ? composioRead(wsId, COMPOSIO_TOOLS.sites)
  : gapi(wsId, 'https://www.googleapis.com/webmasters/v3/sites'))).siteEntry ?? [];
export const gscQuery = async (wsId: string, siteUrl: string, body: Record<string, unknown>) => (await (useComposio(wsId, 'gsc')
  ? composioRead(wsId, COMPOSIO_TOOLS.search, { site_url: siteUrl, start_date: body.startDate, end_date: body.endDate,
    dimensions: body.dimensions ?? [], row_limit: body.rowLimit, start_row: body.startRow, search_type: body.type,
    data_state: body.dataState, aggregation_type: body.aggregationType, dimension_filter_groups: body.dimensionFilterGroups })
  : gapi(wsId, `https://www.googleapis.com/webmasters/v3/sites/${encodeURIComponent(siteUrl)}/searchAnalytics/query`, body))).rows ?? [];
export const gscInspect = (wsId: string, siteUrl: string, inspectionUrl: string) => useComposio(wsId, 'gsc')
  ? composioRead(wsId, COMPOSIO_TOOLS.inspect, { site_url: siteUrl, inspection_url: inspectionUrl })
  : gapi(wsId, 'https://searchconsole.googleapis.com/v1/urlInspection/index:inspect', { inspectionUrl, siteUrl });
export const gscSitemaps = async (wsId: string, siteUrl: string) => (await (useComposio(wsId, 'gsc')
  ? composioRead(wsId, COMPOSIO_TOOLS.sitemaps, { site_url: siteUrl })
  : gapi(wsId, `https://www.googleapis.com/webmasters/v3/sites/${encodeURIComponent(siteUrl)}/sitemaps`))).sitemap ?? [];

const day = (offset: number) => new Date(Date.now() + offset * 86400_000).toISOString().slice(0, 10);

/** Deterministic sync (no model involved): 90 days of daily totals + top queries/pages for the last and previous 28 days. */
export async function syncGsc(wsId: string) {
  const ws = workspace(wsId);
  const site = ws?.settings?.gsc_site;
  if (!site) throw new Error('No Search Console property selected for this workspace.');
  const end = day(-3);
  const daily = await gscQuery(wsId, site, { startDate: day(-92), endDate: end, dimensions: ['date'], rowLimit: 1000 });
  const periods = { last28: [day(-30), end], prev28: [day(-58), day(-31)] } as const;
  const slices = [];
  for (const [period, [startDate, endDate]] of Object.entries(periods)) {
    for (const dim of ['query', 'page']) {
      const rows = await gscQuery(wsId, site, { startDate, endDate, dimensions: [dim], rowLimit: 1000 });
      slices.push({ period, dim, rows });
    }
  }
  if (workspace(wsId)?.settings?.gsc_site !== site) throw new Error('The Search Console property changed during the sync. Run the sync for the new property.');
  db.exec('BEGIN');
  try {
    for (const r of daily) {
      for (const [k, v] of [['clicks', r.clicks], ['impressions', r.impressions], ['ctr', r.ctr], ['position', r.position]] as const) {
        exec('INSERT INTO metric_daily (workspace_id, source, date, key, value) VALUES (?,?,?,?,?) ON CONFLICT DO UPDATE SET value = excluded.value', wsId, 'gsc', r.keys[0], k, v ?? 0);
      }
    }
    for (const { period, dim, rows } of slices) {
      exec('DELETE FROM gsc_rows WHERE workspace_id = ? AND period = ? AND dim = ?', wsId, period, dim);
      for (const r of rows) exec('INSERT OR REPLACE INTO gsc_rows VALUES (?,?,?,?,?,?,?,?)', wsId, period, dim, r.keys[0], r.clicks, r.impressions, r.ctr, r.position);
    }
    exec("INSERT INTO connections (workspace_id, key, status, detail, checked_at) VALUES (?, 'search_console', 'connected', ?, ?) ON CONFLICT DO UPDATE SET status = excluded.status, detail = excluded.detail, checked_at = excluded.checked_at",
      wsId, JSON.stringify({ site, synced_to: end, days: daily.length }), now());
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
  return { site, days: daily.length, synced_to: end };
}

// ── Drive
function driveId(urlOrId: string): { id: string; kind: 'folder' | 'file' | 'unknown' } {
  const s = urlOrId.trim();
  let m = s.match(/\/folders\/([\w-]{10,})/); if (m) return { id: m[1], kind: 'folder' };
  m = s.match(/\/file\/d\/([\w-]{10,})/); if (m) return { id: m[1], kind: 'file' };
  m = s.match(/[?&]id=([\w-]{10,})/); if (m) return { id: m[1], kind: 'unknown' };
  if (/^[\w-]{10,}$/.test(s)) return { id: s, kind: 'unknown' };
  throw new Error('That does not look like a Google Drive file or folder link.');
}
const DRIVE_FIELDS = 'id,name,mimeType,size,modifiedTime,imageMediaMetadata(width,height),videoMediaMetadata(width,height,durationMillis)';

export function publicDriveMediaUrl(link: string) {
  const url = URL.parse(link.trim());
  if (!url || url.protocol !== 'https:' || url.hostname !== 'drive.google.com' || url.username || url.password || url.port) return null;
  const file = /^\/file\/d\/([\w-]{10,100})(?:\/|$)/.exec(url.pathname)?.[1];
  const id = file ?? (['/open', '/uc'].includes(url.pathname) ? url.searchParams.get('id') : null);
  if (!id || !/^[\w-]{10,100}$/.test(id)) return null;
  const download = new URL('https://drive.usercontent.google.com/download');
  download.search = new URLSearchParams({ id, export: 'download', confirm: 't' }).toString();
  const key = url.searchParams.get('resourcekey');
  if (key && /^[\w-]{1,120}$/.test(key)) download.searchParams.set('resourcekey', key);
  return download;
}

type GoogleSource = { raw: string; kind: 'sheet' | 'asset'; id: string };
export function googleSourceLinks(text: string): GoogleSource[] {
  return (text.match(/https?:\/\/[^\s<>"'`]+/gi) ?? []).flatMap<GoogleSource>(raw => {
    raw = raw.replace(/[)\].,،؛!?؟]+$/, '');
    const url = URL.parse(raw);
    if (!url || url.username || url.password) return [];
    const sheet = url.origin === 'https://docs.google.com' && /^\/spreadsheets\/(?:u\/\d+\/)?d\/([\w-]{10,})(?:\/|$)/.exec(url.pathname);
    if (sheet) return [{ raw, kind: 'sheet', id: sheet[1] }] as const;
    if (url.origin === 'https://drive.google.com' && (publicDriveMediaUrl(raw) || /^(?:\/drive(?:\/u\/\d+)?)?\/folders\/[\w-]{10,}(?:\/|$)/.test(url.pathname)))
      return [{ raw, kind: 'asset', id: driveId(raw).id }] as const;
    return [];
  });
}

const CREATIVE_MIME = /^(?:image\/(?:jpeg|png)|video\/(?:mp4|quicktime))$/;

export async function inspectGoogleSource(wsId: string, source: GoogleSource, signal?: AbortSignal): Promise<{
  assetLinks: string[]; mediaCount: number | null; publicRead: boolean; browserRead?: boolean;
}> {
  if (source.kind === 'asset') {
    const files = await driveList(wsId, source.raw, signal);
    const mediaCount = files.filter(file => CREATIVE_MIME.test(file.mimeType)).length;
    return { assetLinks: mediaCount ? [source.raw] : [], mediaCount, publicRead: false, ...(files.some(file => !!file.browserLink) ? { browserRead: true } : {}) };
  }
  const { rows: _rows, ...read } = await readSheet(wsId, source, signal);
  return read;
}

export function csvRows(text: string): string[][] {
  const rows: string[][] = [[]];
  let cell = '', quoted = false;
  const endCell = () => { rows.at(-1)!.push(cell); cell = ''; };
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (quoted) {
      if (char !== '"') cell += char;
      else if (text[i + 1] === '"') { cell += '"'; i++; }
      else quoted = false;
    } else if (char === '"') quoted = true;
    else if (char === ',') endCell();
    else if (char === '\n') { endCell(); rows.push([]); }
    else if (char !== '\r') cell += char;
  }
  endCell();
  return rows;
}

/** Row numbers named in a request, in Persian or English: "rows 33 and 34", «ردیف ۵ تا ۸». */
export function askedRows(text: string): number[] {
  const plain = text.replace(/https?:\/\/\S+/g, ' ').replace(/[۰-۹]/g, d => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d))).replace(/[٠-٩]/g, d => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)));
  const rows = new Set<number>();
  for (const [, list] of plain.matchAll(/(?:ردیف|سطر|\brows?\b)(?:[\s\u200c]*(?:های|ها))?[\s:#]*((?:\d+|تا|and|to|[\s,،و&\u200c–-])+)/gi))
    for (const [, from, to] of list.matchAll(/(\d+)(?:\s*(?:تا|to|[–-])\s*(\d+))?/gi))
      for (let row = Number(from); row <= Number(to ?? from) && rows.size < 40; row++) if (row > 0 && row <= 1000) rows.add(row);
  return [...rows];
}

/** The rows of one tab for a person or an agent: headings from the first filled row, row numbers as Google shows them. */
export async function sheetRows(wsId: string, link: string, wanted?: number[], signal?: AbortSignal) {
  const source = googleSourceLinks(link).find(item => item.kind === 'sheet');
  if (!source) throw new Error('Pass the full Google Sheets link.');
  const { rows } = await readSheet(wsId, source, signal);
  const top = rows.findIndex(row => row.some(cell => cell.trim()));
  if (top < 0) throw new Error('This tab is empty.');
  const seen = new Set<string>();
  const headings = Array.from({ length: Math.max(...rows.map(row => row.length)) }, (_, i) => {
    const letter = String.fromCharCode(65 + i), title = (rows[top][i] ?? '').replace(/\s+/g, ' ').trim().slice(0, 80);
    const name = !title ? `Column ${letter}` : seen.has(title) ? `${title} (${letter})` : title;
    seen.add(name);
    return name;
  });
  const filled = rows.flatMap((cells, i) => i > top && cells.some(cell => cell.trim()) ? [{ row: i + 1, cells }] : []);
  const chosen = wanted?.length ? filled.filter(item => wanted.includes(item.row)) : filled.slice(0, 150);
  const table = chosen.map(({ row, cells }) => ({ row, ...Object.fromEntries(cells.flatMap((cell, i) => {
    const value = cell.trim();
    return value ? [[headings[i], wanted?.length || value.length <= 120 ? value : value.slice(0, 120) + '…']] : [];
  })) }));
  return { headings, last_row: filled.at(-1)?.row ?? top + 1, filled_rows: filled.length, rows: table,
    ...(wanted?.length ? { empty_or_missing: wanted.filter(n => !filled.some(item => item.row === n)) }
      : { note: 'Overview only: long cells are shortened. Ask for the exact rows before using their text.' }) };
}

async function readSheet(wsId: string, source: GoogleSource, signal?: AbortSignal): Promise<{
  rows: string[][]; assetLinks: string[]; mediaCount: null; publicRead: boolean; browserRead?: boolean;
}> {
  const url = new URL(source.raw);
  const gid = url.searchParams.get('gid') ?? new URLSearchParams(url.hash.slice(1)).get('gid');
  if (gid !== null && !/^\d+$/.test(gid)) throw new Error('The selected Google Sheets tab was not found.');
  const assetLinks = (values: string[]) => [...new Set(values.flatMap(googleSourceLinks).filter(link => link.kind === 'asset').map(link => link.raw))];
  const read = async (via: 'composio' | 'google') => {
    const get = (fields: string, range?: string) => via === 'composio'
      ? composioRead(wsId, COMPOSIO_TOOLS.sheetsInfo, { spreadsheet_id: source.id, fields, ...(range ? { ranges: [range] } : {}) })
      : gapi(wsId, `https://sheets.googleapis.com/v4/spreadsheets/${source.id}?${new URLSearchParams({ fields, ...(range ? { ranges: range } : {}) })}`);
    const metadata = await get('sheets.properties(sheetId,title,hidden,gridProperties)');
    const tabs = (metadata.sheets ?? []).map((sheet: any) => sheet.properties);
    const tab = tabs.find((item: any) => gid === null ? !item.hidden && item.gridProperties : String(item.sheetId) === gid);
    if (!tab?.gridProperties) throw new Error('The selected Google Sheets tab was not found.');
    const lastColumn = String.fromCharCode(64 + Math.min(tab.gridProperties.columnCount, 26));
    const lastRow = Math.min(tab.gridProperties.rowCount, 1000);
    const range = `'${tab.title.replaceAll("'", "''")}'!A1:${lastColumn}${lastRow}`;
    const data = await get('sheets.data.rowData.values(formattedValue,hyperlink,userEnteredValue,textFormatRuns.format.link,chipRuns.chip.richLinkProperties)', range);
    const values: string[] = [], rows: string[][] = [];
    for (const sheet of data.sheets ?? []) for (const grid of sheet.data ?? []) {
      for (const row of grid.rowData ?? []) { const cells: string[] = []; rows.push(cells); for (const cell of row.values ?? []) {
        const shown = String(cell.formattedValue ?? cell.userEnteredValue?.stringValue ?? '');
        const links = [cell.hyperlink, ...(cell.textFormatRuns ?? []).map((run: any) => run.format?.link?.uri),
          ...(cell.chipRuns ?? []).map((run: any) => run.chip?.richLinkProperties?.uri)].filter(link => typeof link === 'string' && !shown.includes(link));
        cells.push([shown, ...new Set(links)].filter(Boolean).join('\n'));
        for (const value of [cell.hyperlink, cell.userEnteredValue?.stringValue, cell.userEnteredValue?.formulaValue,
          ...(cell.textFormatRuns ?? []).map((run: any) => run.format?.link?.uri),
          ...(cell.chipRuns ?? []).map((run: any) => run.chip?.richLinkProperties?.uri)]) {
          if (typeof value === 'string') values.push(value);
        }
      } }
    }
    return { rows, assetLinks: assetLinks(values), mediaCount: null, publicRead: false };
  };

  let connectionError: unknown;
  for (const via of ['composio', 'google'] as const) {
    if (via === 'composio'
      ? !(composioToolkitReady(wsId, 'googlesheets') ?? composioEndpoint(wsId))
      : !googleStatus(wsId).connected) continue;
    try { return await read(via); }
    catch (error) {
      if (error instanceof Error && error.message === 'The selected Google Sheets tab was not found.') throw error;
      connectionError = error;
    }
  }

  const query = new URLSearchParams({ tqx: 'out:csv', headers: '0', range: 'A1:Z1000', ...(gid !== null ? { gid } : {}) });
  try {
    const response = await fetch(`https://docs.google.com/spreadsheets/d/${source.id}/gviz/tq?${query}`, {
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(15_000)]) : AbortSignal.timeout(15_000), redirect: 'manual',
    });
    if (response.ok && response.body && /^text\/csv(?:;|$)/i.test(response.headers.get('content-type') ?? '')) {
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of response.body) {
        size += chunk.byteLength;
        if (size > 2 * 1024 * 1024) throw new Error('The public Google Sheets response exceeds 2 MiB.');
        chunks.push(Buffer.from(chunk));
      }
      const text = Buffer.concat(chunks).toString('utf8');
      return { rows: csvRows(text), assetLinks: assetLinks([text]), mediaCount: null, publicRead: true };
    }
    await response.body?.cancel();
    throw connectionError ?? new Error('This Google Sheet requires viewer access through the workspace connection.');
  } catch (error) {
    if (!googleBrowserEnabled(wsId)) throw error;
    const text = await readSheetsBrowser(wsId, source.id, gid, signal);
    return { rows: csvRows(text), assetLinks: assetLinks([text]), mediaCount: null, publicRead: false, browserRead: true };
  }
}

const publicMedia = { 'image/jpeg': '.jpg', 'image/png': '.png', 'video/mp4': '.mp4', 'video/quicktime': '.mov' } as const;
async function openPublicDriveMedia(link: string) {
  let url = publicDriveMediaUrl(link);
  if (!url) throw new Error('Use a public Google Drive file link, or connect Google Drive to open a folder.');
  const signal = AbortSignal.timeout(90_000);
  for (let i = 0; i < 4; i++) {
    if (!url || url.protocol !== 'https:' || url.username || url.password || url.port ||
        !/^(?:drive\.google\.com|(?:[a-z0-9-]+\.)*googleusercontent\.com|drive\.usercontent\.google\.com)$/i.test(url.hostname)) break;
    const result = await fetch(url, { signal, redirect: 'manual' });
    if (result.status >= 300 && result.status < 400) {
      await result.body?.cancel();
      url = URL.parse(result.headers.get('location') ?? '', url);
      continue;
    }
    const mimeType = result.headers.get('content-type')?.split(';')[0].trim().toLowerCase() as keyof typeof publicMedia;
    if (result.ok && result.body && Object.hasOwn(publicMedia, mimeType)) {
      return { result, mimeType, name: `drive-${driveId(link).id}${publicMedia[mimeType]}` };
    }
    await result.body?.cancel();
    break;
  }
  throw new Error('Drive did not expose a public JPEG, PNG, MP4 or MOV download. Check link sharing or connect Drive in Composio.');
}

export async function driveList(wsId: string, urlOrId: string, signal?: AbortSignal) {
  try { return await driveListApi(wsId, urlOrId); }
  catch (error) {
    const source = googleSourceLinks(urlOrId)[0];
    if (source?.kind !== 'asset' || !googleBrowserEnabled(wsId)) throw error;
    return readDriveBrowser(wsId, source.raw, source.id, signal);
  }
}

async function driveListApi(wsId: string, urlOrId: string) {
  const { id } = driveId(urlOrId);
  const composio = useComposio(wsId, 'drive');
  if (publicDriveMediaUrl(urlOrId)) {
    try {
      const { result, mimeType, name } = await openPublicDriveMedia(urlOrId);
      await result.body?.cancel();
      return [{ id, mimeType, name, size: result.headers.get('content-length'), publicLink: urlOrId }];
    } catch (e) {
      if (!composio && !googleStatus(wsId).connected) throw e;
    }
  }
  if (composio) {
    const meta = await composioRead(wsId, COMPOSIO_TOOLS.driveMeta, { fileId: id, fields: DRIVE_FIELDS });
    if (meta.mimeType !== 'application/vnd.google-apps.folder') return [meta];
    const files: any[] = [];
    let pageToken: string | undefined;
    do {
      const page = await composioRead(wsId, COMPOSIO_TOOLS.driveList, { folder_id: id, q: 'trashed = false',
        fields: `nextPageToken,files(${DRIVE_FIELDS})`, pageSize: 200, pageToken });
      files.push(...(page.files ?? []));
      pageToken = page.nextPageToken;
    } while (pageToken && files.length < 1000);
    return files.slice(0, 1000);
  }
  const meta = await gapi(wsId, `https://www.googleapis.com/drive/v3/files/${id}?fields=${encodeURIComponent(DRIVE_FIELDS)}&supportsAllDrives=true`);
  if (meta.mimeType !== 'application/vnd.google-apps.folder') return [meta];
  const out: any[] = []; let pageToken = '';
  do {
    const q = new URLSearchParams({ q: `'${id}' in parents and trashed = false`, fields: `nextPageToken,files(${DRIVE_FIELDS})`, pageSize: '200', supportsAllDrives: 'true', includeItemsFromAllDrives: 'true' });
    if (pageToken) q.set('pageToken', pageToken);
    const j = await gapi(wsId, `https://www.googleapis.com/drive/v3/files?${q}`);
    out.push(...(j.files ?? [])); pageToken = j.nextPageToken ?? '';
  } while (pageToken && out.length < 1000);
  return out;
}
export async function driveDownload(wsId: string, fileId: string, name: string, subdir: string, publicLink?: string, browserLink?: string) {
  let bytes: Buffer;
  if (browserLink) {
    ({ bytes, name } = await downloadDriveBrowser(wsId, browserLink, fileId));
  } else if (publicLink) {
    if (driveId(publicLink).id !== fileId) throw new Error('The file ID must match the Drive link.');
    const media = await openPublicDriveMedia(publicLink);
    name = media.name;
    const chunks: Buffer[] = [];
    let total = 0;
    for await (const chunk of media.result.body!) {
      total += chunk.byteLength;
      if (total > 100 * 1024 * 1024) throw new Error('Public Drive media is limited to 100 MiB.');
      chunks.push(Buffer.from(chunk));
    }
    bytes = Buffer.concat(chunks, total);
  } else if (useComposio(wsId, 'drive')) {
    const { downloaded_file_content } = await composioRead(wsId, COMPOSIO_TOOLS.driveDownload, { fileId });
    const url = URL.parse(downloaded_file_content?.s3url ?? '');
    if (!url || url.protocol !== 'https:' || url.username || url.password || url.port ||
      !/^(?:[a-z0-9.-]+\.)?s3(?:[.-][a-z0-9-]+)*\.amazonaws\.com$/i.test(url.hostname)) {
      throw new Error('Composio did not return a supported Drive download URL.');
    }
    const response = await fetch(url, { signal: AbortSignal.timeout(90_000), redirect: 'error' });
    if (!response.ok || !response.body) throw new Error(`Composio Drive download failed (${response.status}).`);
    const chunks: Buffer[] = [];
    let total = 0;
    for await (const chunk of response.body) {
      total += chunk.byteLength;
      if (total > 100 * 1024 * 1024) throw new Error('Drive files downloaded through Composio are limited to 100 MiB.');
      chunks.push(Buffer.from(chunk));
    }
    bytes = Buffer.concat(chunks, total);
  } else {
    const token = await accessToken(wsId);
    const r = await pfetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media&supportsAllDrives=true`, { headers: { Authorization: `Bearer ${token}` } });
    if (r.status !== 200) throw new Error(`Drive download failed (${r.status}): ${r.body.toString().slice(0, 200)}`);
    bytes = r.body;
  }
  const dir = join(DATA_DIR, 'creatives', wsId, subdir.replace(/[^\w-]/g, '_'));
  mkdirSync(dir, { recursive: true });
  const path = join(dir, name.replace(/[^\w.\- ]/g, '_'));
  writeFileSync(path, bytes);
  return { path, bytes: bytes.length };
}

export const ga4Report = (wsId: string, property: string, body: Record<string, unknown>) =>
  useComposio(wsId, 'ga4')
    ? composioRead(wsId, COMPOSIO_TOOLS.analytics, { ...body, property: `properties/${property}` })
    : gapi(wsId, `https://analyticsdata.googleapis.com/v1beta/properties/${property}:runReport`, body);

export const gscData = (wsId: string) => ({
  daily: all("SELECT date, key, value FROM metric_daily WHERE workspace_id = ? AND source = 'gsc' ORDER BY date", wsId),
  rows: all('SELECT period, dim, key, clicks, impressions, ctr, position FROM gsc_rows WHERE workspace_id = ?', wsId),
});
