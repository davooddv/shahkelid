import { LOGIN_EXPIRED, forwardCallback, localCallback } from './account.ts';
import { execFile, spawn } from 'node:child_process';
import { existsSync, readdirSync, statSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { z } from 'zod';
import { DATA_DIR, ROOT } from './db.ts';
import { SETUP_TARGETS } from './connection-setup.ts';
import { redact } from './telegram.ts';

const codexEnv = () => ({ ...process.env, CODEX_HOME: process.env.CODEX_HOME || join(homedir(), '.codex') });

function runCodex(args: string[], options: { cwd?: string; input?: string; signal?: AbortSignal; timeout: number; onLine?: (line: string) => void }) {
  const executable = process.env.AGENCY_CODEX_PATH || installedCodex();
  const { input, onLine, ...runOptions } = options;
  return new Promise<string>((resolve, reject) => {
    const child = execFile(executable, args, { ...runOptions, env: codexEnv(), windowsHide: true, maxBuffer: 24 * 1024 * 1024 }, (error, stdout, stderr) => {
      if (error) console.warn(`Codex stopped (${error.killed ? 'time limit' : error.code ?? 'unknown'}): ${redact(`${stdout}\n${stderr}`.split(/\r?\n/).filter(l => /error|fail|denied|disconnect|timed out/i.test(l) && !/"type":"item\./.test(l)).slice(-3).join(' ').trim(), 400)}`);
      if (error) reject(Object.assign(new Error('Codex CLI did not complete.'), { code: error.code, statusText: `${stdout}\n${stderr}` }));
      else resolve(`${stdout}\n${stderr}`);
    });
    if (onLine && child.stdout) createInterface({ input: child.stdout, crlfDelay: Infinity }).on('line', onLine);
    if (onLine && child.stderr) createInterface({ input: child.stderr, crlfDelay: Infinity }).on('line', onLine);
    child.stdin?.on('error', () => {});
    child.stdin?.end(input);
  });
}

export type CodexActivity = { text: string; detail?: string; key: string };

export function codexActivity(event: any): CodexActivity | null {
  if (event.type === 'thread.started') return { key: 'session', text: 'OpenAI session connected' };
  if (event.type === 'turn.started') return { key: 'turn', text: 'OpenAI is processing this stage' };
  if (event.type === 'turn.completed') return { key: 'response', text: 'OpenAI returned a result' };
  if (event.type !== 'item.started' && event.type !== 'item.completed') return null;
  const item = event.item;
  if (!item) return null;
  const done = event.type === 'item.completed';
  if (item.type === 'web_search') {
    const query = item.query || item.action?.query || item.action?.url;
    const detail = typeof query === 'string' ? query.replace(/\s+/g, ' ').trim().slice(0, 220) : undefined;
    return { key: `search:${item.id ?? detail ?? ''}:${done}`, text: done ? 'Web search completed' : 'Searching the web', detail };
  }
  if (item.type === 'image_generation' || item.type === 'image_gen.generation' || item.kind === 'image_gen.generation') {
    return { key: `image:${item.id ?? ''}:${done}`, text: done ? 'Image tool returned a result' : 'GPT Image started generating' };
  }
  return null;
}

function installedCodex() {
  if (process.platform !== 'win32') return 'codex';
  const local = process.env.LOCALAPPDATA;
  if (!local) return 'codex.exe';
  const bin = join(local, 'OpenAI', 'Codex', 'bin');
  if (!existsSync(bin)) return 'codex.exe';
  try {
    const candidates = readdirSync(bin).map((folder) => join(bin, folder, 'codex.exe')).filter(existsSync);
    return candidates.sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)[0] ?? 'codex.exe';
  } catch { return 'codex.exe'; }
}

let checkingLogin: ReturnType<typeof readLoginStatus> | undefined;
export function codexStatus() {
  // Several agents can start together. Share just the in-flight CLI probe.
  return checkingLogin ??= readLoginStatus().finally(() => { checkingLogin = undefined; });
}
async function readLoginStatus(): Promise<{ status: 'connected' | 'signin' | 'missing' | 'unavailable' }> {
  try {
    const output = await runCodex(['login', 'status'], { timeout: 8000 });
    return { status: /logged in using chatgpt/i.test(output) ? 'connected' : 'signin' };
  } catch (error) {
    const e = error as { code?: string; statusText?: string };
    if (e.code === 'ENOENT') return { status: 'missing' };
    if (/not logged in|no credentials/i.test(e.statusText ?? '')) return { status: 'signin' };
    return { status: 'unavailable' };
  }
}

type LoginAttempt = { url?: string; link: Promise<void> };
let login: LoginAttempt | null = null;
let disconnecting = false;
export async function disconnectCodex() {
  if (login || disconnecting) throw new Error('Wait for the current ChatGPT sign-in operation to finish.');
  disconnecting = true;
  try {
    if ((await codexStatus()).status === 'connected') await runCodex(['logout'], { cwd: DATA_DIR, timeout: 15_000 });
    const status = await readLoginStatus();
    if (status.status !== 'signin') throw new Error('Could not confirm ChatGPT sign-out.');
    return status;
  } finally { disconnecting = false; }
}
export async function beginCodexLogin(onFinish?: () => void) {
  if (disconnecting) throw new Error('Wait for ChatGPT to disconnect.');
  const { status } = await codexStatus();
  if (disconnecting) throw new Error('Wait for ChatGPT to disconnect.');
  if (status === 'connected') return { started: false, connected: true };
  if (status !== 'signin') throw new Error('The Codex CLI could not start sign-in on this computer. Check the installation first.');
  if (!login) {
    let ready!: () => void;
    const attempt: LoginAttempt = { link: new Promise<void>(resolve => { ready = resolve; }) };
    login = attempt;
    void runCodex(['-c', 'forced_login_method="chatgpt"', 'login'], { cwd: DATA_DIR, timeout: 15 * 60_000, onLine: line => {
      const match = line.match(/https:\/\/auth\.openai\.com\/(?:oauth\/authorize|codex\/device)[^\s\u001b]*/);
      if (match) { attempt.url = match[0]; ready(); }
    } }).catch(() => {}).finally(() => { login = null; ready(); onFinish?.(); });
  }
  const attempt = login;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try { await Promise.race([attempt.link, new Promise<void>(resolve => { timer = setTimeout(resolve, 2500); })]); }
  finally { clearTimeout(timer); }
  if (!login && (await codexStatus()).status === 'connected') return { started: true, connected: true };
  if (!login && !attempt.url) throw new Error('Codex did not open a sign-in session. Check the Codex installation and try again.');
  return { started: true, connected: false, url: attempt.url };
}

/** Finishes ChatGPT sign-in when the browser stopped on its localhost address. */
export async function finishCodexLogin(text: unknown, waiting = !!login, send: typeof fetch = fetch) {
  const url = localCallback(text, '/auth/callback');
  if (!url) throw new Error('Paste the full address that starts with http://localhost from the ChatGPT sign-in page.');
  if (!waiting) throw new Error(LOGIN_EXPIRED);
  await forwardCallback(url, send);
  return { received: true };
}

export type CodexModel = { model: string; displayName: string; description: string; isDefault: boolean; hidden?: boolean; inputModalities?: string[] };

export async function listCodexModels(): Promise<CodexModel[]> {
  const account = await codexStatus();
  if (account.status !== 'connected') throw new Error('ChatGPT sign-in is unavailable. Check Connections → ChatGPT.');
  return new Promise((resolve, reject) => {
    const child = spawn(process.env.AGENCY_CODEX_PATH || installedCodex(),
      ['app-server', '-c', 'forced_login_method="chatgpt"', '-c', 'model_provider="openai"', '--listen', 'stdio://'],
      { cwd: DATA_DIR, env: codexEnv(), windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    const lines = createInterface({ input: child.stdout });
    const models: CodexModel[] = [];
    let id = 1;
    let settled = false;
    let diagnostics = '';
    child.stderr.on('data', chunk => { diagnostics = (diagnostics + String(chunk)).slice(-6000); });
    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      lines.close();
      child.kill();
      if (error) reject(error); else resolve(models);
    };
    const fail = () => finish(new Error(/access is denied|permission denied|unable to open database file|readonly database/i.test(diagnostics)
      ? 'ChatGPT is signed in, but this panel process cannot write Codex’s local state. Start Shahkelid from Windows with your usual account.'
      : 'ChatGPT is signed in, but Codex could not load its models. Check the local Codex installation and try again.'));
    const send = (payload: object) => child.stdin.write(JSON.stringify(payload) + '\n');
    const list = (cursor?: string) => send({ id: ++id, method: 'model/list', params: { limit: 100, includeHidden: false, ...(cursor ? { cursor } : {}) } });
    const timer = setTimeout(fail, 15_000);
    child.once('error', fail);
    child.once('close', fail);
    child.stdin.on('error', fail);
    lines.on('line', (line) => {
      let event: any;
      try { event = JSON.parse(line); } catch { return; }
      if (event.id !== id) return;
      if (event.error) return fail();
      if (id === 1) {
        send({ method: 'initialized' });
        list();
        return;
      }
      if (!Array.isArray(event.result?.data)) return fail();
      models.push(...event.result.data.filter((m: CodexModel) => typeof m?.model === 'string' && !m.hidden));
      if (event.result.nextCursor) list(event.result.nextCursor);
      else finish();
    });
    send({ id, method: 'initialize', params: { clientInfo: { name: 'agency_os', version: '1.0.0' }, capabilities: null } });
  });
}

export const deskReplySchema = z.object({
  message: z.string(), choices: z.array(z.string()), setup: z.enum(SETUP_TARGETS).nullable(),
  // Saved by the panel itself, so "I saved your goal" is always true.
  save_goal: z.string().max(300).nullable().default(null), save_market: z.string().max(160).nullable().default(null),
  save_rule: z.object({ rule: z.string().max(500), area: z.string().max(30) }).nullable().default(null),
  pipeline_id: z.string().nullable(), campaign_id: z.string().nullable(), brief_json: z.string().nullable(), params_json: z.string().nullable(), instruction: z.string().nullable(),
  jobs: z.array(z.object({
    pipeline_id: z.string(), owner_request: z.string().max(1500), instruction: z.string().max(600).nullable(),
    summary: z.string().max(300), campaign_id: z.string().nullable(), brief_json: z.string().nullable(), params_json: z.string().nullable(),
  })).max(3).nullable(),
});

export async function codexStructured<T>(schemaDefinition: z.ZodType<T>, prompt: string, signal: AbortSignal,
  options: { web?: boolean; image?: boolean; images?: readonly string[]; effort?: 'low' | 'medium' | 'high'; model?: string; toolsUrl?: string; timeoutMs?: number; onActivity?: (activity: CodexActivity) => void } = {}) {
  const account = await codexStatus();
  if (account.status !== 'connected') throw new Error('ChatGPT sign-in is unavailable to the panel. Check the ChatGPT card in Connections.');
  signal.throwIfAborted();
  const directory = await mkdtemp(join(DATA_DIR, 'desk-codex-'));
  const schema = join(directory, 'reply.schema.json');
  const result = join(directory, 'reply.json');
  const seen = new Set<string>();
  const onLine = options.onActivity ? (line: string) => {
    if (seen.size >= 60 || !line.startsWith('{')) return;
    let event: unknown;
    try { event = JSON.parse(line); } catch { return; }
    const activity = codexActivity(event);
    if (!activity || seen.has(activity.key)) return;
    seen.add(activity.key);
    options.onActivity?.(activity);
  } : undefined;
  try {
    await writeFile(schema, JSON.stringify(z.toJSONSchema(schemaDefinition)));
    // The panel supplies the role, playbooks and a single scoped bridge. Keep unrelated
    // personal apps, coding tools and skill catalogues out of these ephemeral sessions.
    const output = await runCodex(['-a', 'never', 'exec', '--json', '--ephemeral', '--ignore-user-config', '--skip-git-repo-check', '--sandbox', 'read-only',
      '-c', `model_instructions_file=${JSON.stringify(join(ROOT, 'server', 'agency-codex.md'))}`,
      // Room for one full project read of 48 KiB, so a long answer is not cut in the middle and asked for again.
      '-c', 'tool_output_token_limit=16000', '-c', 'skills.include_instructions=false', '-c', 'features.apps=false', '-c', 'features.plugins=false', '-c', 'features.multi_agent=false',
      '--disable', 'shell_tool', '--disable', 'view_image', options.image ? '--enable' : '--disable', 'image_generation',
      '-c', `web_search="${options.web ? 'live' : 'disabled'}"`, ...(options.effort ? ['-c', `model_reasoning_effort="${options.effort}"`] : []), '-c', 'forced_login_method="chatgpt"', '-c', 'model_provider="openai"',
      // Only the run's private bridge gets automatic calls. The panel still scopes the tools and enforces all platform approvals.
      ...(options.toolsUrl ? ['-c', `mcp_servers.agency.url=${JSON.stringify(options.toolsUrl)}`, '-c', 'mcp_servers.agency.required=true',
        '-c', 'mcp_servers.agency.default_tools_approval_mode="approve"', '-c', 'mcp_servers.agency.tool_timeout_sec=600'] : []),
      ...(options.model ? ['--model', options.model] : []), '--output-schema', schema, '--output-last-message', result,
      ...(options.images ?? []).flatMap(path => ['--image', path]), '--', '-'],
    { cwd: directory, input: prompt, signal, timeout: options.timeoutMs ?? (options.web || options.image ? 360_000 : 240_000), onLine });
    const events = output.split(/\r?\n/).flatMap((line) => {
      if (!line.startsWith('{')) return [];
      try { return [JSON.parse(line)]; } catch { return []; }
    });
    const usage = events.filter((event) => event.type === 'turn.completed').at(-1)?.usage;
    const threadId = events.find((event) => event.type === 'thread.started')?.thread_id as string | undefined;
    const searched = events.some((event) => event.type === 'item.completed' && event.item?.type === 'web_search');
    // How many steps of each kind the model took, to explain what a run cost.
    const steps: Record<string, number> = {};
    for (const event of events) if (event.type === 'item.completed' && event.item?.type) steps[event.item.type] = (steps[event.item.type] ?? 0) + 1;
    return { value: schemaDefinition.parse(JSON.parse(await readFile(result, 'utf8'))), usage, threadId, searched, steps: steps as Record<string, number> | undefined };
  } catch (error) {
    const details = (error as { statusText?: string }).statusText ?? '';
    if (/usage limit|rate limit|quota exceeded/i.test(details)) throw new Error('ChatGPT usage limit reached. Check Connections → ChatGPT.');
    if (options.model && /model.*(?:unsupported|not supported|not available|not found|does not exist)/i.test(details)) {
      throw new Error(`ChatGPT could not use ${options.model}. Check the model in Settings → Agency models.`);
    }
    throw error;
  } finally {
    // A just-exited Windows child can briefly keep the working directory open.
    await rm(directory, { force: true, recursive: true, maxRetries: 5, retryDelay: 200 }).catch(() => {});
  }
}

export async function codexReply(prompt: string, signal: AbortSignal, model?: string) {
  return (await codexStructured(deskReplySchema, prompt, signal, { model })).value;
}
