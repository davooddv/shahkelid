// Meta Ads sign-in from chat, on any computer. The project's Meta connector is Meta's own MCP server reached through
// mcp-remote, whose OAuth only returns to this computer (http://localhost:<port>/oauth/callback). Here the panel runs
// the same OAuth itself: it hands out the sign-in link, the owner opens it wherever Meta is logged in, and pastes back
// the address the browser lands on. The tokens are written where mcp-remote reads them, so every agent run and check
// that starts the connector is signed in. No browser is opened on this computer.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { auth, type OAuthClientProvider } from '@modelcontextprotocol/sdk/client/auth.js';
import type { OAuthClientInformationFull, OAuthClientMetadata, OAuthTokens } from '@modelcontextprotocol/sdk/shared/auth.js';
import { pfetch, proxyUrl } from './google.ts';
import { metaConnector } from './project-connectors.ts';

export const META_MCP_URL = 'https://mcp.facebook.com/ads';
const MCP_REMOTE_VERSION = '0.1.37';
// mcp-remote names its sign-in folder after the version before its own (0.1.37 keeps mcp-remote-0.1.36), so a
// connector reads the sign-ins of the folder below, not of its own number.
const FOLDER_OF: Record<string, string> = { '0.1.37': '0.1.36', '0.1.36': '0.1.35' };
const folderOf = (version: string) => FOLDER_OF[version] ?? version;
const packageFor = (folder: string) => Object.keys(FOLDER_OF).find(v => FOLDER_OF[v] === folder) ?? folder;
const LINK_MINUTES = 30;

type Project = { id: string; name?: string; cwd: string; settings?: Record<string, any> };
type Bridge = { serverUrl: string; host: string; port: number; configBase: string; configDir: string; resource?: string;
  headers?: Record<string, string>; metadata: Record<string, unknown>; proxy: string };
/** A Meta client registration mcp-remote saved: Meta only lets approved clients register, so these are reused. */
type Registration = { version: string; host: string; port: number; info: OAuthClientInformationFull; signedIn: boolean };

/** The mcp-remote settings of the project's Meta connector, or null when it is not one this flow can sign in. */
export function metaBridge(ws: Project): Bridge | null {
  const c = metaConnector(ws);
  const args: string[] = Array.isArray(c?.args) ? c.args.map(String) : [];
  const at = args.findIndex(a => a === 'mcp-remote');
  const serverUrl = at >= 0 ? args[at + 1] : undefined;
  if (!c?.command || !serverUrl || !/^https:\/\//.test(serverUrl)) return null;
  const port = Number(args[at + 2]);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) return null; // without a fixed port the callback address is not knowable
  const flag = (name: string) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
  const headers: Record<string, string> = {};
  args.forEach((a, i) => { if (a === '--header' && args[i + 1]?.includes(':')) { const [k, ...v] = args[i + 1].split(':'); headers[k.trim()] = v.join(':').trim(); } });
  let metadata: Record<string, unknown> = {};
  try { metadata = JSON.parse(flag('--static-oauth-client-metadata') ?? '{}'); } catch { /* mcp-remote would refuse it too */ }
  const base = c.env?.MCP_REMOTE_CONFIG_DIR || join(process.env.USERPROFILE || process.env.HOME || '', '.mcp-auth');
  // mcp-remote keeps sign-ins per version (mcp-remote-<version>), so use the version the connector actually runs.
  const version = args.map(a => /^mcp-remote@(\d+\.\d+\.\d+)$/.exec(a)?.[1]).find(Boolean) ?? MCP_REMOTE_VERSION;
  return { serverUrl, host: flag('--host') === '127.0.0.1' ? '127.0.0.1' : 'localhost', port, configBase: base,
    configDir: join(base, `mcp-remote-${folderOf(version)}`), resource: flag('--resource'), headers: Object.keys(headers).length ? headers : undefined, metadata,
    proxy: c.env?.HTTPS_PROXY || c.env?.HTTP_PROXY || proxyUrl() };
}

/** Meta registrations saved under one mcp-remote config folder, signed-in and newest first. */
function registrations(base: string): Registration[] {
  let folders: string[] = [];
  try { folders = readdirSync(base).filter(name => /^mcp-remote-\d+\.\d+\.\d+$/.test(name)); } catch { return []; }
  const hash = createHash('md5').update(META_MCP_URL).digest('hex');
  return folders.flatMap(folder => {
    const info = readJson<OAuthClientInformationFull>(join(base, folder, `${hash}_client_info.json`));
    const back = URL.parse(info?.redirect_uris?.[0] ?? '');
    if (!info?.client_id || !back || !['localhost', '127.0.0.1'].includes(back.hostname) || !back.port) return [];
    return [{ version: folder.slice('mcp-remote-'.length), host: back.hostname, port: Number(back.port), info,
      signedIn: tokensFresh(join(base, folder, `${hash}_tokens.json`)) }];
  }).sort((a, b) => Number(b.signedIn) - Number(a.signedIn) || b.version.localeCompare(a.version, undefined, { numeric: true }));
}

/** Another project's registration and proxy, for a project that has never signed in to Meta. */
function shared(ws: Project, others: Project[]) {
  let registration: Registration | undefined, proxy = '';
  for (const other of others) {
    const bridge = other.id === ws.id ? null : metaBridge(other);
    if (!bridge || bridge.serverUrl !== META_MCP_URL || bridge.resource || bridge.headers) continue;
    proxy ||= bridge.proxy;
    registration ??= registrations(bridge.configBase).find(r => r.port === bridge.port && r.host === bridge.host);
  }
  return { registration, proxy };
}

/** Adds Meta's own connector to a project that has none. It reuses the project's own earlier Meta registration (and so
 *  its sign-in), or else shares another project's registration, since Meta refuses new ones from this panel. */
export function addMetaConnector(ws: Project, others: Project[] = []) {
  if (metaConnector(ws)) return false;
  const dir = join(ws.cwd, 'secrets', 'mcp-auth');
  const other = shared(ws, others);
  const own = registrations(dir)[0];
  const use = own ?? other.registration;
  if (!use) throw new Error('no-client');
  const proxy = proxyUrl() || other.proxy;
  const file = join(ws.cwd, '.mcp.json');
  const json = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {};
  json.mcpServers ??= {};
  json.mcpServers['meta-ads'] = {
    type: 'stdio', command: 'npx',
    args: ['-y', '-p', `mcp-remote@${packageFor(use.version)}`, 'mcp-remote', META_MCP_URL, String(use.port), ...(use.host === '127.0.0.1' ? ['--host', use.host] : []),
      ...(proxy ? ['--enable-proxy'] : []), '--auth-timeout', '1800', '--static-oauth-client-metadata', JSON.stringify({ client_name: use.info.client_name ?? 'MCP CLI Client' })],
    env: { MCP_REMOTE_CONFIG_DIR: dir, ...(proxy ? { HTTPS_PROXY: proxy, HTTP_PROXY: proxy, NO_PROXY: 'localhost,127.0.0.1,::1' } : {}) },
  };
  if (!own) writePrivate(join(dir, `mcp-remote-${use.version}`, `${createHash('md5').update(META_MCP_URL).digest('hex')}_client_info.json`), JSON.stringify(use.info, null, 2));
  writeFileSync(file, JSON.stringify(json, null, 2) + '\n');
  return true;
}

// mcp-remote's own file names: <configDir>/<md5(url|resource|headers)>_<name>.
const hashOf = (b: Bridge) => {
  const parts = [b.serverUrl];
  if (b.resource) parts.push(b.resource);
  if (b.headers) parts.push(JSON.stringify(b.headers, Object.keys(b.headers).sort()));
  return createHash('md5').update(parts.join('|')).digest('hex');
};
const fileOf = (b: Bridge, name: string) => join(b.configDir, `${hashOf(b)}_${name}`);
const readJson = <T>(path: string): T | undefined => { try { return JSON.parse(readFileSync(path, 'utf8')); } catch { return undefined; } };
const writePrivate = (path: string, text: string) => { mkdirSync(join(path, '..'), { recursive: true }); writeFileSync(path, text, { mode: 0o600 }); };
/** Saved Meta tokens that are not about to run out. Meta gives no refresh token, only a 60-day access token. */
function tokensFresh(path: string) {
  const tokens = readJson<OAuthTokens>(path);
  if (!tokens?.access_token) return false;
  if (tokens.refresh_token || !tokens.expires_in) return true;
  try { return statSync(path).mtimeMs + tokens.expires_in * 1000 > Date.now() + 86_400_000; } catch { return false; }
}

/** Whether Meta accepts the project's saved sign-in, asked directly so a stale one never starts mcp-remote, which
 *  would open a sign-in page in this computer's browser and wait there. */
export async function metaSignInWorks(ws: Project) {
  const b = metaBridge(ws);
  const token = b && readJson<OAuthTokens>(fileOf(b, 'tokens.json'))?.access_token;
  if (!b || !token) return false;
  const r = await pfetch(b.serverUrl, { method: 'POST', proxy: b.proxy, timeoutMs: 30_000, headers: { Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', 'User-Agent': 'agency-os (mcp-remote)' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'agency-os', version: '1' } } }) });
  if (r.status === 401 || r.status === 403) return false;
  if (r.status >= 400) throw new Error(`Meta answered ${r.status} to the sign-in check.`);
  return true;
}

/** Whether the project holds a Meta sign-in that has not run out. Whether it still works is for checkMetaConnection. */
export function metaSignedIn(ws: Project) {
  const b = metaBridge(ws);
  return !!b && tokensFresh(fileOf(b, 'tokens.json'));
}

type Pending = { state: string; url: string; expires: number; bridge: Bridge };
const pending = new Map<string, Pending>();

function provider(b: Bridge, state: string, onLink: (url: URL) => void): OAuthClientProvider {
  const redirectUrl = `http://${b.host}:${b.port}/oauth/callback`;
  return {
    redirectUrl,
    get clientMetadata(): OAuthClientMetadata {
      return { redirect_uris: [redirectUrl], token_endpoint_auth_method: 'none', grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'], client_name: 'MCP CLI Client', ...b.metadata } as OAuthClientMetadata;
    },
    state: () => state,
    // Meta publishes its resource as https://mcp.facebook.com:80/ads. Use it as published, on the same host only.
    validateResourceURL: async (server, resource) => {
      const own = new URL(String(server));
      if (!resource) return undefined;
      const stated = new URL(resource);
      if (stated.hostname !== own.hostname || stated.protocol !== own.protocol) throw new Error(`Meta named another resource: ${stated.host}`);
      return stated;
    },
    clientInformation: () => {
      const info = readJson<OAuthClientInformationFull>(fileOf(b, 'client_info.json'));
      return info?.redirect_uris?.includes(redirectUrl) ? info : undefined; // a registration for another port cannot finish here
    },
    tokens: () => readJson<OAuthTokens>(fileOf(b, 'tokens.json')),
    saveTokens: tokens => writePrivate(fileOf(b, 'tokens.json'), JSON.stringify(tokens, null, 2)),
    redirectToAuthorization: url => onLink(url),
    saveCodeVerifier: verifier => writePrivate(fileOf(b, 'code_verifier.txt'), verifier),
    codeVerifier: () => readFileSync(fileOf(b, 'code_verifier.txt'), 'utf8'),
  };
}

/** fetch for the SDK through the connector's proxy, where Meta is not reachable directly. */
const proxiedFetch = (proxy: string) => async (input: string | URL, init?: RequestInit) => {
  // Facebook answers a request without a user agent with its HTML home page instead of the OAuth metadata.
  const headers = { 'user-agent': 'agency-os (mcp-remote)', ...Object.fromEntries(new Headers(init?.headers)) };
  const body = init?.body == null ? undefined : typeof init.body === 'string' ? init.body : String(init.body);
  const r = await pfetch(String(input), { method: init?.method ?? 'GET', headers, body, timeoutMs: 30_000, proxy });
  const out = new Headers();
  for (const [k, v] of Object.entries(r.headers)) if (v != null) out.set(k, Array.isArray(v) ? v.join(', ') : String(v));
  return new Response(r.status === 204 || r.status === 304 ? null : new Uint8Array(r.body), { status: r.status, headers: out });
};

/** A Meta sign-in link for this project, adding the connector first when there is none. With an unexpired sign-in
 *  already saved it returns already: true unless force is set, so the caller can check it before asking for a new one. */
export async function startMetaSignIn(ws: Project, others: Project[] = [], force = false) {
  const added = addMetaConnector(ws, others);
  const bridge = metaBridge(ws);
  if (!bridge) throw new Error('The Meta connector of this project is not set up through mcp-remote with a fixed callback port, so a sign-in link cannot be made here. Use Meta Ads → Connection.');
  if (!force && tokensFresh(fileOf(bridge, 'tokens.json'))) return { already: true as const, added };
  // Meta accepts new client registrations only from approved clients, so the panel never registers one itself:
  // it uses this project's registration, or one another project has for the same callback address.
  const redirect = `http://${bridge.host}:${bridge.port}/oauth/callback`;
  if (!readJson<OAuthClientInformationFull>(fileOf(bridge, 'client_info.json'))?.redirect_uris?.includes(redirect)) {
    const fits = [...registrations(bridge.configBase), ...(shared(ws, others).registration ? [shared(ws, others).registration!] : [])]
      .find(r => r.port === bridge.port && r.host === bridge.host && !bridge.resource && !bridge.headers);
    if (!fits) throw new Error('no-client');
    writePrivate(fileOf(bridge, 'client_info.json'), JSON.stringify(fits.info, null, 2));
  }
  const state = createHash('sha256').update(`${ws.id}:${Date.now()}:${Math.random()}`).digest('hex').slice(0, 32);
  let link: URL | undefined;
  const result = await auth(provider(bridge, state, url => { link = url; }), { serverUrl: bridge.serverUrl, fetchFn: proxiedFetch(bridge.proxy) });
  if (result === 'AUTHORIZED') return { already: true as const, added };
  if (!link) throw new Error('Meta did not return a sign-in link.');
  if (!link.searchParams.has('state')) link.searchParams.set('state', state);
  pending.set(ws.id, { state, url: link.href, expires: Date.now() + LINK_MINUTES * 60_000, bridge });
  return { already: false as const, added, url: link.href, minutes: LINK_MINUTES };
}

/** The address the browser landed on after sign-in, pasted into chat; null when the text is not one. */
export function signInReturn(text: string) {
  const raw = text.match(/https?:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?\/oauth\/callback\?[^\s<>"']+/i)?.[0];
  if (!raw) return null;
  const url = URL.parse(raw);
  return url && (url.searchParams.has('code') || url.searchParams.has('error')) ? url : null;
}

export function hasPendingMetaSignIn(wsId: string) {
  const p = pending.get(wsId);
  return !!p && p.expires > Date.now();
}

/** Finishes the sign-in with the pasted address. Tokens land where the connector reads them. */
export async function finishMetaSignIn(ws: Project, returned: URL) {
  const p = pending.get(ws.id);
  if (!p || p.expires < Date.now()) throw new Error('expired');
  if (returned.searchParams.get('error')) throw new Error(`denied:${returned.searchParams.get('error_description') || returned.searchParams.get('error')}`);
  if (Number(returned.port || 80) !== p.bridge.port) throw new Error('mismatch');
  if (returned.searchParams.get('state') && returned.searchParams.get('state') !== p.state) throw new Error('mismatch');
  const code = returned.searchParams.get('code')!;
  const result = await auth(provider(p.bridge, p.state, () => {}), { serverUrl: p.bridge.serverUrl, authorizationCode: code, fetchFn: proxiedFetch(p.bridge.proxy) });
  if (result !== 'AUTHORIZED') throw new Error('Meta did not accept the sign-in.');
  pending.delete(ws.id);
}
