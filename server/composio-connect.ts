import { randomBytes } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { auth, type OAuthClientProvider } from '@modelcontextprotocol/sdk/client/auth.js';
import type { OAuthClientInformationMixed, OAuthTokens } from '@modelcontextprotocol/sdk/shared/auth.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { ErrorCode, McpError } from '@modelcontextprotocol/sdk/types.js';
import { SECRETS_DIR } from './db.ts';

const serverUrl = 'https://connect.composio.dev/mcp';
const metadataUrl = new URL('https://connect.composio.dev/.well-known/oauth-protected-resource');
const scope = 'openid profile email offline_access';
const filename = (wsId: string) => join(SECRETS_DIR, `composio-connect-${encodeURIComponent(wsId)}.json`);

type Authorization = {
  id: string;
  redirectUri: string;
  client: OAuthClientInformationMixed;
  tokens: OAuthTokens;
  accounts: Record<string, string>;
  /** The business whose sign-in this one uses. */
  from?: string;
};
/** A business that uses the sign-in of another keeps its own account choice and never a copy of the tokens. */
type Shared = { id: string; from: string; grant: string; accounts: Record<string, string> };
type Pending = { wsId: string; redirectUri: string; expires: number; client?: OAuthClientInformationMixed; verifier?: string };
const pending = new Map<string, Pending>();

const stored = (wsId: string): Authorization | Shared | null => {
  const file = filename(wsId);
  return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : null;
};
const isShared = (value: Authorization | Shared): value is Shared => 'grant' in value;

export function connectAuthorization(wsId: string): Authorization | null {
  const value = stored(wsId);
  if (!value || !isShared(value)) return value;
  const owner = stored(value.from);
  if (!owner || isShared(owner)) return null;
  // A new sign-in at the owner may be another identity: the accounts found with the old one no longer count.
  return { ...owner, id: `${value.id}.${owner.id}`, accounts: value.grant === owner.id ? value.accounts : {}, from: value.from };
}

const files = () => existsSync(SECRETS_DIR) ? readdirSync(SECRETS_DIR).flatMap(name => {
  const id = /^composio-connect-(.+)\.json$/.exec(name)?.[1];
  return id ? [decodeURIComponent(id)] : [];
}) : [];
/** Businesses that signed in themselves. Their sign-in can serve another business of the same owner. */
export const connectOwners = () => files().filter(id => { const value = stored(id); return !!value && !isShared(value); });
export const connectBorrowers = (wsId: string) => files().filter(id => { const value = stored(id); return !!value && isShared(value) && value.from === wsId; });

export function shareConnectAuthorization(wsId: string, from: string) {
  const owner = stored(from);
  if (wsId === from || stored(wsId) || !owner || isShared(owner)) throw new Error('That sign-in is not available for this business.');
  saveAuthorization(wsId, { id: randomBytes(16).toString('base64url'), from, grant: owner.id, accounts: {} });
}

function saveAuthorization(wsId: string, value: Authorization | Shared) {
  const file = filename(wsId);
  writeFileSync(`${file}.tmp`, JSON.stringify(value), { mode: 0o600 });
  renameSync(`${file}.tmp`, file);
}

export function removeConnectAuthorization(wsId: string) {
  const value = stored(wsId), borrowers = connectBorrowers(wsId);
  // Disconnecting one business must not cut off the others that rely on the same sign-in: one of them takes it over.
  if (value && !isShared(value) && borrowers.length) {
    const [next, ...rest] = borrowers, heir = stored(next) as Shared;
    saveAuthorization(next, { ...value, accounts: heir.grant === value.id ? heir.accounts : {} });
    for (const id of rest) saveAuthorization(id, { ...stored(id) as Shared, from: next });
  }
  rmSync(filename(wsId), { force: true });
  dropWarm(wsId);
  for (const [state, flow] of pending) {
    if (flow.wsId === wsId) pending.delete(state);
  }
}

function officialUrl(value: string | URL) {
  const url = new URL(value);
  if (url.protocol !== 'https:' || !['connect.composio.dev', 'login.composio.dev'].includes(url.host) || url.username || url.password) {
    throw new Error('Composio returned an unexpected authorization endpoint.');
  }
  return url;
}

// A refresh token works once. Reads that find the access token expired at the same moment share one renewal.
const REFRESH_KEPT_MS = 60_000;
const refreshes = new Map<string, { at: number; reply: Promise<{ status: number; body: string }> }>();
const officialFetch: typeof fetch = async (input, init) => {
  officialUrl(input instanceof Request ? input.url : input);
  const send = () => fetch(input, { ...init, redirect: 'error', signal: init?.signal ?? AbortSignal.timeout(15_000) });
  const token = init?.body instanceof URLSearchParams && init.body.get('grant_type') === 'refresh_token' ? init.body.get('refresh_token') : null;
  if (!token) return send();
  for (const [key, value] of refreshes) if (Date.now() - value.at > REFRESH_KEPT_MS) refreshes.delete(key);
  let shared = refreshes.get(token);
  if (!shared) {
    const reply = send().then(async r => ({ status: r.status, body: await r.text() }));
    shared = { at: Date.now(), reply };
    refreshes.set(token, shared);
    // Only a renewal that worked is remembered. A failed one may be tried again.
    reply.then(r => { if (r.status !== 200) refreshes.delete(token); }, () => refreshes.delete(token));
  }
  const { status, body } = await shared.reply;
  return new Response(body, { status, headers: { 'Content-Type': 'application/json' } });
};

function metadata(redirectUri: string): OAuthClientProvider['clientMetadata'] {
  return { client_name: 'Shahkelid', redirect_uris: [redirectUri], token_endpoint_auth_method: 'none',
    grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], scope };
}

function pendingProvider(flow: Pending, state: string, redirect: (url: URL) => void, saveTokens: (tokens: OAuthTokens) => void): OAuthClientProvider {
  return {
    redirectUrl: flow.redirectUri,
    clientMetadata: metadata(flow.redirectUri),
    state: () => state,
    clientInformation: () => flow.client,
    saveClientInformation: client => { flow.client = client; },
    tokens: () => undefined,
    saveTokens,
    redirectToAuthorization: redirect,
    saveCodeVerifier: verifier => { flow.verifier = verifier; },
    codeVerifier: () => {
      if (!flow.verifier) throw new Error('This sign-in link has expired.');
      return flow.verifier;
    },
  };
}

/** Long enough to carry the link to the computer where the owner is signed in to Google. */
export const CONNECT_LINK_MINUTES = 30;
/** The project a pending sign-in belongs to, from the state in the address it returned to. */
export const connectAuthorizationProject = (state: string) => pending.get(state)?.wsId ?? null;

export async function beginConnectAuthorization(wsId: string, redirectUri: string) {
  const state = randomBytes(32).toString('base64url');
  for (const [key, flow] of pending) {
    if (flow.expires < Date.now() || flow.wsId === wsId) pending.delete(key);
  }
  const flow = { wsId, redirectUri, expires: Date.now() + CONNECT_LINK_MINUTES * 60_000 };
  pending.set(state, flow);
  let url: string | undefined;
  try {
    await auth(pendingProvider(flow, state, value => { url = officialUrl(value).href; }, () => {}),
      { serverUrl, resourceMetadataUrl: metadataUrl, scope, fetchFn: officialFetch });
    if (!url || !pending.has(state)) throw new Error('No current sign-in link.');
    return url;
  } catch (cause) {
    pending.delete(state);
    throw new Error('The panel could not start Composio sign-in. Try again.', { cause });
  }
}

export async function finishConnectAuthorization(state: string, code: string, workspaceExists: (id: string) => boolean) {
  const flow = pending.get(state);
  pending.delete(state);
  if (!flow || flow.expires < Date.now() || !code || !workspaceExists(flow.wsId)) throw new Error('Start a new Composio sign-in from the panel.');
  let tokens: OAuthTokens | undefined;
  const provider = pendingProvider(flow, state, () => {}, value => { tokens = value; });
  const result = await auth(provider, { serverUrl, resourceMetadataUrl: metadataUrl, scope, authorizationCode: code, fetchFn: officialFetch });
  if (result !== 'AUTHORIZED' || !tokens || !flow.client) throw new Error('Composio did not authorize this panel.');
  saveAuthorization(flow.wsId, { id: state, redirectUri: flow.redirectUri, client: flow.client, tokens, accounts: {} });
  return flow.wsId;
}

function activeProvider(wsId: string, initial: Authorization): OAuthClientProvider {
  return {
    redirectUrl: initial.redirectUri,
    clientMetadata: metadata(initial.redirectUri),
    clientInformation: () => initial.client,
    tokens: () => {
      const current = connectAuthorization(wsId);
      return current?.id === initial.id ? current.tokens : undefined;
    },
    saveTokens: tokens => {
      const current = connectAuthorization(wsId);
      if (current?.id === initial.id) saveAuthorization(wsId, { ...current, tokens: { ...tokens, refresh_token: tokens.refresh_token ?? current.tokens.refresh_token } });
    },
    redirectToAuthorization: () => { throw new Error('Sign in to Composio again from this project.'); },
    saveCodeVerifier: () => {},
    codeVerifier: () => { throw new Error('Start a new Composio sign-in from the panel.'); },
  };
}

// Changes and account management run one after another per sign-in, each on its own connection.
const calls = new Map<string, Promise<unknown>>();

// Opening a connection costs more than most reads. Reads of one sign-in share an open one, a few at a time.
const WARM_IDLE_MS = 90_000, READS_AT_ONCE = 6;
type Warm = { grant: string; client: Client; ready: Promise<void>; timer?: NodeJS.Timeout };
const warm = new Map<string, Warm>();
const reading = new Map<string, { running: number; waiting: (() => void)[] }>();

function dropWarm(owner: string, only?: Warm) {
  const held = warm.get(owner);
  if (!held || (only && held !== only)) return;
  warm.delete(owner);
  clearTimeout(held.timer);
  // Other reads may still be waiting for an answer on it, so it closes once they have had their time.
  const close = () => { void held.client.close().catch(() => {}); };
  if (reading.has(owner)) setTimeout(close, 30_000).unref(); else close();
}
function openClient(owner: string, grant: Authorization, signal: AbortSignal) {
  const client = new Client({ name: 'agency-os', version: '1.0.0' });
  const transport = new StreamableHTTPClientTransport(new URL(serverUrl), { authProvider: activeProvider(owner, grant), fetch: officialFetch });
  return { client, ready: client.connect(transport, { signal }) };
}
function warmClient(owner: string, grant: Authorization): { held: Warm; reused: boolean } {
  const had = warm.get(owner);
  if (had?.grant === grant.id) return { held: had, reused: true };
  dropWarm(owner);
  const held: Warm = { grant: grant.id, ...openClient(owner, grant, AbortSignal.timeout(30_000)) };
  warm.set(owner, held);
  held.ready.catch(() => dropWarm(owner, held));
  return { held, reused: false };
}
/** A few reads at a time per sign-in, so a business with many reports does not flood the service. */
async function readPlace<T>(owner: string, work: () => Promise<T>): Promise<T> {
  const line = reading.get(owner) ?? { running: 0, waiting: [] };
  reading.set(owner, line);
  if (line.running >= READS_AT_ONCE) await new Promise<void>(go => line.waiting.push(go));
  else line.running++;
  try { return await work(); }
  finally {
    const next = line.waiting.shift();
    if (next) next();
    else if (!--line.running) {
      reading.delete(owner);
      const held = warm.get(owner);
      if (held) { clearTimeout(held.timer); held.timer = setTimeout(() => { if (!reading.has(owner)) dropWarm(owner, held); }, WARM_IDLE_MS).unref(); }
    }
  }
}
/** The connection itself failed, not the request: a refusal or a timeout is an answer and is not asked again. */
const connectionLost = (error: any) => error?.name !== 'TimeoutError' && error?.name !== 'AbortError' && (!(error instanceof McpError) || error.code === ErrorCode.ConnectionClosed);

/** What the service itself said went wrong, so a wrong field name can be corrected. Addresses, tokens and long codes are left out. */
export function providerMessage(body: any): string {
  const found: string[] = [];
  const look = (v: any, depth: number) => {
    if (depth > 16 || found.length > 2 || v == null) return;
    if (typeof v === 'string') {
      const start = v.search(/[{[]/);
      if (start >= 0) { try { const before = found.length; look(JSON.parse(v.slice(start)), depth + 1); if (found.length > before) return; } catch { /* plain text */ } }
      const line = v.replace(/https?:\/\/\S+/g, '').replace(/\b[A-Za-z0-9_\-+/=.]{32,}\b/g, '…').replace(/\s+/g, ' ').trim().slice(0, 300);
      if (line && !found.includes(line)) found.push(line);
    } else if (Array.isArray(v)) v.slice(0, 5).forEach(x => look(x, depth + 1));
    else if (typeof v === 'object') for (const key of ['results', 'response', 'data', 'details', 'errors', 'error', 'message']) if (key in v) { look(v[key], depth + 1); if (found.length) break; }
  };
  look(body, 0);
  return found.join(' ').slice(0, 500);
}
const refused = (body: any) => { const why = providerMessage(body); return new Error('Composio could not complete the request.' + (why ? ' ' + why : '')); };

function answerOf(result: any, partial: boolean) {
  const content = result.content as { type: string; text?: string }[] | undefined;
  const text = content?.find(item => item.type === 'text')?.text;
  if (partial) {
    // In a group one refused read marks the whole reply as failed, while the others are in it.
    let all: any = result.structuredContent;
    try { all ??= JSON.parse(text ?? ''); } catch { /* plain text is a refusal */ }
    all = all?.data ?? all;
    if (Array.isArray(all?.results)) return all;
  }
  if (result.isError) throw refused(result.structuredContent ?? text);
  const body = result.structuredContent ?? (text ? JSON.parse(text) : null);
  if (!body || body.successful === false || body.error) throw refused(body);
  return body.data ?? body;
}
function signedIn(wsId: string, owner: string) {
  const saved = connectAuthorization(wsId), grant = stored(owner);
  if (!saved || !grant || isShared(grant)) throw new Error('Sign in to Composio from this project.');
  return { saved, grant };
}
const ownerOf = (wsId: string) => { const own = stored(wsId); return own && isShared(own) ? own.from : wsId; };

export async function callComposioConnect(wsId: string, name: string, args: Record<string, unknown>, beforeCall?: () => void) {
  const owner = ownerOf(wsId);
  const call = (calls.get(owner) ?? Promise.resolve()).catch(() => {}).then(async () => {
    const { saved, grant } = signedIn(wsId, owner), signal = AbortSignal.timeout(30_000);
    const { client, ready } = openClient(owner, grant, signal);
    try {
      await ready;
      if (connectAuthorization(wsId)?.id !== saved.id) throw new Error('The Composio account changed.');
      beforeCall?.();
      return answerOf(await client.callTool({ name, arguments: args }, undefined, { signal }), false);
    } finally { await client.close().catch(() => {}); }
  });
  calls.set(owner, call);
  try { return await call; }
  finally { if (calls.get(owner) === call) calls.delete(owner); }
}

/** For reads only: shares one open connection and, when that connection has died, asks once more on a new one. */
async function readComposioConnect(wsId: string, name: string, args: Record<string, unknown>, partial = false) {
  const owner = ownerOf(wsId);
  return readPlace(owner, async () => {
    for (let tries = 1; ; tries++) {
      const { saved, grant } = signedIn(wsId, owner), { held, reused } = warmClient(owner, grant);
      let result: unknown;
      try {
        await held.ready;
        if (connectAuthorization(wsId)?.id !== saved.id) throw new Error('The Composio account changed.');
        result = await held.client.callTool({ name, arguments: args }, undefined, { signal: AbortSignal.timeout(30_000) });
      } catch (error) {
        if (!connectionLost(error)) throw error;
        dropWarm(owner, held);
        if (!reused || tries > 2) throw error;
        continue;
      }
      return answerOf(result, partial);
    }
  });
}

export function saveConnectAccounts(wsId: string, id: string, accounts: Record<string, string>) {
  const current = connectAuthorization(wsId);
  if (current?.id !== id || JSON.stringify(current.accounts) === JSON.stringify(accounts)) return false;
  const value = stored(wsId)!;
  if (isShared(value)) {
    const owner = stored(value.from);
    if (!owner || isShared(owner)) return false;
    saveAuthorization(wsId, { ...value, grant: owner.id, accounts });
  } else saveAuthorization(wsId, { ...value, accounts });
  return true;
}

/** Part of a saved reply as compressed text. Printed output is cut by Composio, so a reply is fetched in pieces. */
const PIECE = 16_000, MAX_PIECES = 250;
const pieceScript = 'import json,gzip,base64,sys;d=json.load(open(sys.argv[1]))["results"][int(sys.argv[2])];'
  + 's=json.dumps((d.get("response") or d).get("data"),separators=(",",":")).encode();t=base64.b64encode(gzip.compress(s,9,mtime=0)).decode();'
  + 'o=int(sys.argv[3]);print(str(len(t))+":"+t[o:o+' + PIECE + '])';
const groupScript = pieceScript.replace('["results"][int(sys.argv[2])]', '["results"]').replace('(d.get("response") or d).get("data")', '[(r.get("response") or r).get("data") for r in d]');

/** The whole of a long reply from Composio's sandbox: one result, or every result of a group with -1. */
async function savedReply(wsId: string, envelope: any, index: number) {
  const path = envelope.remote_file_info?.file_path, session = envelope.session?.id;
  if (typeof path !== 'string' || !/^\/mnt\/files\/(?:[\w-]+\/)*[\w-]+\.json$/.test(path)) throw new Error('Composio returned only part of the answer.');
  const read = async (offset: number, size?: number) => {
    const part = await readComposioConnect(wsId, 'COMPOSIO_REMOTE_BASH_TOOL', {
      command: `python3 -c '${index < 0 ? groupScript : pieceScript}' ${path} ${Math.max(0, index)} ${offset}`, ...(session ? { session_id: session } : {}),
    });
    const [, total, chunk] = /^(\d+):([\w+/=]+)\s*$/.exec(String(part?.stdout ?? '')) ?? [];
    if (!chunk || (size !== undefined && Number(total) !== size) || chunk.length !== Math.min(PIECE, Number(total) - offset)) throw new Error('Composio returned only part of the answer.');
    return { size: Number(total), chunk };
  };
  // The first piece tells how long the reply is. The others are fetched together.
  const { size, chunk } = await read(0), count = Math.ceil(size / PIECE);
  if (count > MAX_PIECES) throw new Error('The answer from Composio is too large.');
  const others = await Promise.all(Array.from({ length: count - 1 }, (_, i) => read((i + 1) * PIECE, size)));
  const text = chunk + others.map(p => p.chunk).join('');
  return JSON.parse(gunzipSync(Buffer.from(text, 'base64'), { maxOutputLength: 200_000_000 }).toString('utf8'));
}

/**
 * Runs one tool on one connected account. Composio returns only a sample of a long reply and keeps the whole in its sandbox,
 * so the whole is fetched from there. A sample is never passed on as the answer. Pass read only for a tool that changes nothing.
 */
export async function runComposioTool(wsId: string, request: { tool_slug: string; account: string; arguments: Record<string, unknown> }, beforeCall?: () => void, read = false) {
  const args = { tools: [request], sync_response_to_workbench: false };
  const envelope = read && !beforeCall ? await readComposioConnect(wsId, 'COMPOSIO_MULTI_EXECUTE_TOOL', args) : await callComposioConnect(wsId, 'COMPOSIO_MULTI_EXECUTE_TOOL', args, beforeCall);
  const result = envelope?.results?.[0], response = result?.response ?? result;
  if (envelope?.results?.length !== 1 || !response || response.data !== undefined || response.data_preview === undefined) return envelope;
  if ([result, response].some(x => x.error || x.successful === false)) return envelope;
  const data = await savedReply(wsId, envelope, 0);
  const { data_preview: _, ...rest } = response;
  return { ...envelope, results: [{ ...result, response: { ...rest, data } }] };
}

/** Several independent reads in one request. Each answer is its data or its own error, in the order asked. */
export async function runComposioReads(wsId: string, requests: { tool_slug: string; account: string; arguments: Record<string, unknown> }[]): Promise<(any | Error)[]> {
  const envelope = await readComposioConnect(wsId, 'COMPOSIO_MULTI_EXECUTE_TOOL', { tools: requests, sync_response_to_workbench: false }, true);
  const results = envelope?.results;
  if (!Array.isArray(results) || results.length !== requests.length || results.some((r: any, i: number) => (r.index ?? i) !== i)) throw new Error('Composio did not answer every read.');
  const bad = (r: any) => r.error || r.successful === false || r.response?.error || r.response?.successful === false;
  const cut = results.some((r: any) => !bad(r) && (r.response ?? r).data === undefined);
  const whole = cut ? await savedReply(wsId, envelope, -1) : null;
  if (whole && whole.length !== results.length) throw new Error('Composio returned only part of the answer.');
  return results.map((r: any, i: number) => bad(r) ? refused(r.error ?? r.response) : (whole ? whole[i] : (r.response ?? r).data) ?? new Error('Composio returned only part of the answer.'));
}
