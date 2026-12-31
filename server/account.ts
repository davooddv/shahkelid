// The Claude account the agent engine runs on. The engine starts Claude Code as its own process, so it uses the
// command-line sign-in on this computer (or a token kept only for this panel), never the desktop app's sign-in.
import { execFile } from 'node:child_process';
import { query } from '@anthropic-ai/claude-agent-sdk';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DATA_DIR, SECRETS_DIR, now } from './db.ts';
import { createInterface } from 'node:readline';
import { proxyUrl } from './google.ts';
import { modelKey } from './model-credentials.ts';
import type { ModelSettings } from './agency-models.ts';

const TOKEN_FILE = join(SECRETS_DIR, 'claude-token.json');

/** A long-lived token from `claude setup-token`, used by this panel only. Never returned to the browser. */
export function panelToken(): string {
  try { return String(JSON.parse(readFileSync(TOKEN_FILE, 'utf8')).token ?? ''); } catch { return ''; }
}
export function setPanelToken(token: string) {
  const t = token.trim();
  if (!/^sk-ant-oat\d{2}-[\w-]{40,}$/.test(t)) throw new Error('That does not look like a token from "claude setup-token" (it starts with sk-ant-oat).');
  mkdirSync(SECRETS_DIR, { recursive: true });
  writeFileSync(TOKEN_FILE, JSON.stringify({ token: t, saved_at: now() }), { mode: 0o600 });
}
export function clearPanelToken() { rmSync(TOKEN_FILE, { force: true }); }

export const hasClaudeEnvironment = () => !!(panelToken() || process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN ||
  process.env.CLAUDE_CODE_OAUTH_TOKEN || ['CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX', 'CLAUDE_CODE_USE_FOUNDRY'].some(key => process.env[key] === '1'));

/** Environment for a Claude Code process started by the panel: proxy, plus the panel-only token when one is saved. */
export function claudeEnv(base: Record<string, string | undefined> = process.env, usePanelToken = true): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(base)) if (v !== undefined && k.toUpperCase() !== 'COMPOSIO_API_KEY') env[k] = v;
  const p = proxyUrl();
  if (p) { env.HTTPS_PROXY = p; env.HTTP_PROXY = env.HTTP_PROXY || p; env.NO_PROXY = env.NO_PROXY || 'localhost,127.0.0.1'; }
  const t = usePanelToken ? panelToken() : '';
  if (t) env.CLAUDE_CODE_OAUTH_TOKEN = t;
  return env;
}

const nativeClaudeEnv = () => claudeEnv(Object.fromEntries(Object.entries(process.env).filter(([name]) =>
  !/^(?:ANTHROPIC_|CLAUDE_CODE_(?:OAUTH_TOKEN|USE_|API_KEY_HELPER)|CLAUDECODE$)/i.test(name))), false);

export function workspaceClaudeEnv(wsId: string, settings: ModelSettings) {
  if (settings.provider !== 'claude') return claudeEnv();
  const env = nativeClaudeEnv();
  if (settings.auth === 'api') {
    const key = modelKey(wsId, 'claude');
    if (!key) throw new Error('Connect the Claude API under Connections → Agency models.');
    env.ANTHROPIC_API_KEY = key;
  }
  return env;
}

const PLAN: Record<string, string> = { pro: 'Claude Pro', max: 'Claude Max', team: 'Claude Team', enterprise: 'Claude Enterprise', free: 'Free' };

/** Who the engine is signed in as, read from Claude Code itself. Uses no model usage. */
export function claudeAccount(exe: string | undefined, native = false): Promise<Record<string, any>> {
  const source = !native && panelToken() ? 'panel_token' : 'cli_login';
  if (!exe || !existsSync(exe)) return Promise.resolve({ known: false, source, reason: 'The panel is using the Claude Code copy bundled with the SDK, which cannot report its account.' });
  return new Promise((done) => {
    execFile(exe, ['auth', 'status'], { env: native ? nativeClaudeEnv() : claudeEnv(), timeout: 25_000, windowsHide: true }, (error, stdout) => {
      try {
        const s = JSON.parse(String(stdout));
        done({ known: true, source, logged_in: !!s.loggedIn, email: s.email ?? null, org_name: s.orgName ?? null, org_id: s.orgId ?? null,
          plan: PLAN[String(s.subscriptionType ?? s.planTier ?? '').toLowerCase()] ?? s.subscriptionType ?? null, method: s.authMethod ?? null,
          login_expires_at: s.loginExpiresAt ?? null, checked_at: now() });
      } catch { done({ known: false, source, reason: error ? `Claude Code did not answer: ${error.message.slice(0, 160)}` : 'Claude Code gave no account details.' }); }
    });
  });
}

type ClaudeModel = { value: string; label: string; model: string };
let claudeList: { expires: number; exe: string; request: Promise<ClaudeModel[]> } | undefined;
/** The models this Claude sign-in may use, read from Claude Code without sending a message. */
export function claudeAccountModels(exe: string | undefined, refresh = false): Promise<ClaudeModel[]> {
  if (!exe || !existsSync(exe)) return Promise.resolve([]);
  if (!refresh && claudeList?.exe === exe && claudeList.expires > Date.now()) return claudeList.request;
  const request = (async () => {
    const stop = new AbortController();
    const timer = setTimeout(() => stop.abort(), 20_000);
    // The channel stays silent: the list arrives when the session opens.
    async function* silence(): AsyncGenerator<never> { await new Promise<void>(resolve => stop.signal.addEventListener('abort', () => resolve(), { once: true })); }
    try {
      const session = query({ prompt: silence(), options: { cwd: DATA_DIR, settingSources: [], tools: [], mcpServers: {}, strictMcpConfig: true,
        abortController: stop, env: nativeClaudeEnv(), stderr: () => {}, pathToClaudeCodeExecutable: exe } as any });
      return claudeModelRows(await session.supportedModels());
    } finally { clearTimeout(timer); stop.abort(); }
  })();
  claudeList = { exe, request, expires: Date.now() + 30 * 60_000 };
  request.catch(() => { if (claudeList?.request === request) claudeList = undefined; });
  return request;
}
/** One row per real model. "Default" is only another name for one of them, and the long-context spellings are left out. */
export function claudeModelRows(models: { value: string; resolvedModel?: string; displayName: string }[]): ClaudeModel[] {
  const rows = new Map<string, ClaudeModel>();
  for (const m of [...models].sort((a, b) => Number(a.value === 'default') - Number(b.value === 'default'))) {
    const model = (m.resolvedModel ?? m.value).replace(/\[.*$/, '');
    const value = m.value === 'default' ? model : m.value;
    if (model === 'default' || rows.has(model) || !/^[a-zA-Z0-9][a-zA-Z0-9._:-]*$/.test(value)) continue;
    const named = model.match(/^claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?(?=$|-\d{8})/);
    rows.set(model, { value, model, label: named ? `Claude ${named[1][0].toUpperCase()}${named[1].slice(1)} ${named[2]}${named[3] ? `.${named[3]}` : ''}` : m.displayName });
  }
  return [...rows.values()];
}

/** How long a sign-in link stays usable. Signing in to the provider first, or in another browser, takes longer than a few minutes. */
export const LOGIN_WAIT_MS = 15 * 60_000;
/** Use the native binary's browser flow and local credential store. */
type ClaudeLoginAttempt = { ready: Promise<void>; url?: string; failed?: boolean; problem?: string; done: Promise<boolean>; type: (code: string) => void };
let claudeLogin: ClaudeLoginAttempt | undefined;
let disconnecting = false;
export async function disconnectClaude(exe: string | undefined) {
  if (!exe || !existsSync(exe)) throw new Error('Claude Code was not found on this computer.');
  if (claudeLogin || disconnecting) throw new Error('Wait for the current Claude sign-in operation to finish.');
  disconnecting = true;
  try {
    const account = await claudeAccount(exe, true);
    if (account.logged_in && account.method === 'claude.ai') {
      await new Promise<void>((done, fail) => execFile(exe, ['auth', 'logout'], { cwd: DATA_DIR, env: nativeClaudeEnv(), windowsHide: true, timeout: 15_000 },
        error => error ? fail(new Error('Claude Code could not sign out.')) : done()));
    }
    const status = await claudeAccount(exe, true);
    if (!status.known || (status.logged_in && status.method === 'claude.ai')) throw new Error('Could not confirm Claude sign-out.');
    return status;
  } finally { disconnecting = false; }
}
export const claudeSigningIn = () => !!claudeLogin;
let loginProblem: string | null = null;
/** Why the last sign-in ended without an account, for the page that is still waiting. */
export const claudeLoginProblem = () => loginProblem;
/** Claude Code's own reason in the panel's words. Its raw output can hold links and codes, so it is never passed on. */
export function claudeLoginReason(output: string, timedOut = false) {
  if (timedOut) return LOGIN_EXPIRED;
  if (/status code 403|request not allowed/i.test(output)) return 'Claude refused the connection from this computer (403). Your code is fine. Claude usually answers this way when it is not offered at the internet location the panel connects from.';
  if (/code wasn't accepted|invalid authorization code/i.test(output)) return 'Claude did not accept this code. It may belong to an earlier link. Press Connect again and use the code from the new link.';
  if (/ECONN|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|network error|timed? ?out|socket|certificate/i.test(output)) return 'The panel could not reach Claude from this computer. Check the internet connection and connect again.';
  return 'Claude ended the sign-in without an account. Connect again and use the new link.';
}
export const LOGIN_EXPIRED = 'This sign-in link has expired. Press Connect again and use the new link.';
/** The local address a browser ends on after consent, or null. Nothing else is ever forwarded. */
export function localCallback(text: unknown, path: string): URL | null {
  const url = URL.parse(String(text ?? '').replace(/\s+/g, ''));
  return url && url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname) && Number(url.port) >= 1024 && url.pathname === path &&
    !url.username && !url.password && url.searchParams.get('code') && url.searchParams.get('state') ? url : null;
}
/** Hands that address to the sign-in waiting on this computer, for a browser that could not reach it itself. */
export async function forwardCallback(url: URL, send: typeof fetch = fetch) {
  const get = (address: URL) => send(`http://127.0.0.1:${address.port}${address.pathname}${address.search}`, { redirect: 'manual', signal: AbortSignal.timeout(30_000) });
  try {
    const next = URL.parse((await get(url)).headers.get('location') ?? '', url);
    // Codex ends its sign-in only after its own local success page is opened.
    if (next && next.protocol === 'http:' && next.hostname === url.hostname && next.port === url.port && next.pathname !== url.pathname) await get(next).catch(() => {});
  } catch { throw new Error(LOGIN_EXPIRED); }
}
/** The code Claude shows after consent (code#state), with line breaks from copying removed. */
export function claudeCode(text: unknown): string | null {
  const code = String(text ?? '').replace(/\s+/g, '');
  return /^[\w.~-]{10,500}#[\w.~-]{10,500}$/.test(code) ? code : null;
}
/** Finishes the waiting sign-in with what the browser showed: the code, or the localhost address. */
export async function finishClaudeLogin(text: unknown, attempt: Pick<ClaudeLoginAttempt, 'done' | 'type' | 'problem'> | undefined = claudeLogin, send: typeof fetch = fetch) {
  const code = claudeCode(text), url = localCallback(text, '/callback');
  if (!code && !url) throw new Error('Paste the whole code from the Claude page, or the full address that starts with http://localhost.');
  if (!attempt) throw new Error(LOGIN_EXPIRED);
  if (code) attempt.type(code); else await forwardCallback(url!, send);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const signedIn = await Promise.race([attempt.done, new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), 45_000); })]).finally(() => clearTimeout(timer));
  if (signedIn === false) throw new Error(attempt.problem ?? claudeLoginReason(''));
  if (signedIn === null) throw new Error('Claude has not confirmed the sign-in yet. Wait a moment, or connect again.');
  return { connected: true };
}
export async function startClaudeLogin(exe: string | undefined, email?: string, onFinish?: () => void) {
  if (!exe || !existsSync(exe)) throw new Error('Claude Code was not found on this computer.');
  if (disconnecting) throw new Error('Wait for Claude to disconnect.');
  const mail = String(email ?? '').trim();
  if (mail && (mail.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(mail))) throw new Error('Enter a valid email address, or leave it empty.');
  if (!claudeLogin) {
    let publish!: () => void;
    let ended!: (ok: boolean) => void;
    const attempt: ClaudeLoginAttempt = { ready: new Promise(resolve => { publish = resolve; }), done: new Promise(resolve => { ended = resolve; }),
      type: code => { child.stdin?.write(code + '\n'); } };
    claudeLogin = attempt;
    loginProblem = null;
    const child = execFile(exe, ['auth', 'login', '--claudeai', ...(mail ? ['--email', mail] : [])], {
      cwd: DATA_DIR, env: nativeClaudeEnv(), windowsHide: true, timeout: LOGIN_WAIT_MS, maxBuffer: 256_000,
    }, (error, stdout, stderr) => {
      if (error) loginProblem = attempt.problem = claudeLoginReason(`${stdout}\n${stderr}`, !!error.killed);
      attempt.failed = !!error; claudeLogin = undefined; publish(); ended(!error); onFinish?.();
    });
    child.stdin?.on('error', () => {}); // The code may arrive just after the process has ended.
    for (const stream of [child.stdout, child.stderr]) {
      if (!stream) continue;
      createInterface({ input: stream, crlfDelay: Infinity }).on('line', line => {
        const urls = line.match(/https:\/\/[^\s\u001b]+/g) ?? [];
        const url = urls.map(value => URL.parse(value)).find(value => value && ['claude.ai', 'console.anthropic.com', 'platform.claude.com', 'auth.anthropic.com'].includes(value.hostname) &&
          !value.username && !value.password && !value.port && /\/oauth\/authorize(?:\/|$)/.test(value.pathname));
        if (url) { attempt.url = url.href; publish(); }
      });
    }
  }
  const attempt = claudeLogin;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try { await Promise.race([attempt.ready, new Promise<void>(resolve => { timer = setTimeout(resolve, 2500); })]); }
  finally { clearTimeout(timer); }
  if (attempt.failed && !attempt.url) throw new Error('Claude Code could not start browser sign-in. Check the local Claude installation.');
  return { started: true, url: attempt.url };
}
