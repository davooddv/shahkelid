import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { extname } from 'node:path';
import { z } from 'zod';
import type { ApiModels } from './agency-models.ts';
import type { RunTools } from './codex-tools.ts';
import { geminiAccessToken } from './google.ts';
import { modelKey, type ApiProvider, type DirectApiProvider } from './model-credentials.ts';
import { customConnection, customRequest, listCustomModels } from './custom-model-api.ts';

const openAi = 'https://api.openai.com/v1';
const gemini = 'https://generativelanguage.googleapis.com/v1beta';
const openRouter = 'https://openrouter.ai/api/v1';
const names = { openai: 'OpenAI', claude: 'Claude', gemini: 'Gemini', openrouter: 'OpenRouter', custom: 'Custom API' };
const vertexModel = (project: string, model: string) =>
  `https://aiplatform.googleapis.com/v1/projects/${encodeURIComponent(project)}/locations/global/publishers/google/models/${encodeURIComponent(model)}`;
const vertexHeaders = async (wsId: string, project: string) => ({
  Authorization: `Bearer ${await geminiAccessToken(wsId)}`, 'x-goog-user-project': project,
});

function apiHeaders(provider: ApiProvider, key: string): Record<string, string> {
  if (provider === 'claude') return { 'x-api-key': key, 'anthropic-version': '2023-06-01' };
  return provider === 'gemini' ? { 'x-goog-api-key': key } : { Authorization: `Bearer ${key}` };
}

async function request(url: string, headers: Record<string, string>, signal: AbortSignal, provider: ApiProvider, body?: unknown) {
  let response: Response;
  try {
    response = await fetch(url, { method: body === undefined ? 'GET' : 'POST', redirect: 'error', signal,
      headers: { ...headers, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  } catch (error) {
    if (signal.aborted) throw error;
    throw new Error(`Could not reach ${names[provider]}. Check the panel's internet connection.`);
  }
  if (!response.ok) throw new Error(`${names[provider]} returned HTTP ${response.status}. Check the connection, model access and billing.`);
  return response.json();
}

export async function verifyModelKey(provider: DirectApiProvider, key: string) {
  if (!/^\S{16,512}$/.test(key) || !/^[\x21-\x7e]+$/.test(key)) throw new Error('Enter a valid API key.');
  const urls = { openai: `${openAi}/models`, gemini: `${gemini}/models?pageSize=1`, claude: 'https://api.anthropic.com/v1/models?limit=1', openrouter: `${openRouter}/key` };
  const result = await request(urls[provider], apiHeaders(provider, key), AbortSignal.timeout(15_000), provider);
  if (provider === 'openrouter' && (result.data?.is_management_key || result.data?.is_provisioning_key)) {
    throw new Error('Use an OpenRouter inference API key.');
  }
}

export async function verifyGeminiProject(wsId: string, project: string, model: string) {
  const headers = await vertexHeaders(wsId, project);
  const response = await request(vertexModel(project, model) + ':countTokens', headers, AbortSignal.timeout(15_000), 'gemini', {
    contents: [{ role: 'user', parts: [{ text: 'Shahkelid connection check.' }] }],
  }).catch((error: Error) => {
    throw new Error(`${error.message} Check the Google Cloud project ID, Vertex AI access and model availability.`);
  });
  if (!Number.isFinite(response.totalTokens)) throw new Error('Google Cloud did not confirm access to this Gemini model.');
}

export type ApiModel = { model: string; displayName: string; inputModalities?: string[]; cost?: number };
export function publishedTokenRate(pricing: { prompt?: unknown; completion?: unknown } | undefined) {
  const rate = (value: unknown) => /^\d+(?:\.\d+)?(?:e[+-]?\d+)?$/i.test(String(value ?? '')) ? Number(value) : NaN;
  const combined = rate(pricing?.prompt) * 3 + rate(pricing?.completion);
  return Number.isFinite(combined) ? combined : undefined;
}
const catalogues = new Map<string, { fingerprint: string; expires: number; request: Promise<ApiModel[]> }>();

export async function listApiModels(wsId: string, provider: ApiProvider): Promise<ApiModel[]> {
  if (provider === 'custom') {
    const connection = customConnection(wsId);
    if (!connection) throw new Error('Connect a Custom API endpoint.');
    return listCustomModels(wsId, connection);
  }
  const key = modelKey(wsId, provider);
  if (!key) throw new Error(`Connect the ${names[provider]} API under Connections → Agency models.`);
  const id = `${wsId}:${provider}`;
  const fingerprint = createHash('sha256').update(key).digest('hex');
  const cached = catalogues.get(id);
  if (cached?.fingerprint === fingerprint && cached.expires > Date.now()) return cached.request;
  const pending = loadApiModels(provider, key).catch(error => {
    if (catalogues.get(id)?.request === pending) catalogues.delete(id);
    throw error;
  });
  catalogues.set(id, { fingerprint, expires: Date.now() + 5 * 60_000, request: pending });
  return pending;
}

export const clearApiModels = (wsId: string, provider: ApiProvider) => catalogues.delete(`${wsId}:${provider}`);

async function loadApiModels(provider: DirectApiProvider, key: string): Promise<ApiModel[]> {
  const headers = apiHeaders(provider, key);
  const signal = AbortSignal.timeout(12_000);
  if (provider === 'openai') {
    const result = await request(`${openAi}/models`, headers, signal, provider);
    return (result.data ?? []).filter((row: any) => typeof row.id === 'string').map((row: any) => ({ model: row.id, displayName: row.id }));
  }
  if (provider === 'openrouter') {
    const result = await request(`${openRouter}/models?supported_parameters=tools`, headers, signal, provider);
    return (result.data ?? []).filter((row: any) => typeof row.id === 'string'
      && row.supported_parameters?.includes('tools') && row.architecture?.output_modalities?.includes('text'))
      .map((row: any) => ({ model: row.id, displayName: row.name || row.id, inputModalities: row.architecture.input_modalities,
        cost: publishedTokenRate(row.pricing) }));
  }
  const models: ApiModel[] = [];
  let pageToken: string | undefined;
  for (let page = 0; page < 10; page++) {
    if (provider === 'claude') {
      const url = new URL('https://api.anthropic.com/v1/models?limit=100');
      if (pageToken) url.searchParams.set('after_id', pageToken);
      const result = await request(url.href, headers, signal, provider);
      for (const row of result.data ?? []) {
        if (typeof row.id === 'string') models.push({ model: row.id, displayName: row.display_name || row.id });
      }
      pageToken = result.has_more ? result.last_id : undefined;
    } else {
      const url = new URL(`${gemini}/models?pageSize=100`);
      if (pageToken) url.searchParams.set('pageToken', pageToken);
      const result = await request(url.href, headers, signal, provider);
      for (const row of result.models ?? []) {
        if (typeof row.name === 'string' && row.supportedGenerationMethods?.includes('generateContent')) {
          const model = row.name.replace(/^models\//, '');
          models.push({ model, displayName: row.displayName || model });
        }
      }
      pageToken = result.nextPageToken;
    }
    if (!pageToken) break;
  }
  return models;
}

type Options = { tools?: RunTools; images?: readonly string[]; web?: boolean; maxTurns?: number; timeoutMs?: number;
  groupReads?: boolean;
  customGateway?: typeof customRequest };
type Usage = { input_tokens: number; output_tokens: number };

// Only adjacent independent reads can overlap. All other calls are ordering barriers.
const independentReads = new Set(['read_report','list_reports','read_project_file','list_project_files','gsc_query','ga4_report','list_cycle_actions',
  'list_assets','list_content','read_content','list_keywords','list_lessons','campaign_fields','find_in_conversation','panel_state']);

// A successful, single text block is already the tool output. Do not quote
// its JSON again on every turn. Preserve errors, media, annotations and metadata.
export function toolEvidence(result: unknown) {
  if (!result || typeof result !== 'object' || !('content' in result) ||
      Object.keys(result).some(key => key !== 'content' && key !== 'isError') ||
      ('isError' in result && result.isError !== false)) return result;
  const block = Array.isArray(result.content) && result.content.length === 1 && result.content[0];
  return block?.type === 'text' && typeof block.text === 'string' && block.text.length &&
    Object.keys(block).length === 2 ? block.text : result;
}
function toolText(result: unknown) {
  const evidence = toolEvidence(result);
  return typeof evidence === 'string' ? evidence : JSON.stringify(evidence);
}
export async function orderedTools<T extends { name: string }, R>(calls: T[], signal: AbortSignal, invoke: (call: T) => Promise<R>) {
  const results: R[] = [];
  for (let i = 0; i < calls.length;) {
    signal.throwIfAborted();
    const start = i++;
    if (independentReads.has(calls[start].name)) {
      while (i < calls.length && i - start < 3 && independentReads.has(calls[i].name)) i++;
    }
    results.push(...await Promise.all(calls.slice(start, i).map(call => invoke(call))));
  }
  return results;
}

export async function apiStructured<T>(wsId: string, settings: ApiModels, schema: z.ZodType<T>, prompt: string, signal: AbortSignal, options: Options = {}) {
  const { provider, model } = settings;
  const credentials = settings.auth === 'api' && provider !== 'custom' ? modelKey(wsId, provider) : '';
  if (settings.auth === 'api' && provider !== 'custom' && !credentials) throw new Error(`Connect the ${names[provider]} API under Connections → Agency models.`);
  signal = AbortSignal.any([signal, AbortSignal.timeout(options.timeoutMs ?? 240_000)]);
  const { $schema: _dialect, ...format } = z.toJSONSchema(schema);
  const userText = `${prompt}\n\nReturn a JSON object following this schema when ready to finish.\n${JSON.stringify(format)}`;
  const images = await Promise.all((options.images ?? []).map(async path => {
    const ext = extname(path).toLowerCase();
    return { data: (await readFile(path)).toString('base64'), mimeType: /\.jpe?g$/.test(ext) ? 'image/jpeg' : ext === '.webp' ? 'image/webp' : 'image/png' };
  }));
  const tools = options.tools?.list() ?? [];
  // Validate the entire turn before dispatch. A malformed later call must not
  // leave a partially applied batch. Gemini may omit call IDs.
  const seen = new Set<string>();
  function checkCalls(calls: { name:string; id?:string; args:unknown }[], optionalId = false) {
    signal.throwIfAborted();
    for (const {name,id,args} of calls) {
      if (!tools.some(t => t.name === name) || !args || typeof args !== 'object' || Array.isArray(args))
        throw Error(`${names[provider]} returned an invalid tool name or arguments.`);
      if (optionalId && id == null) continue;
      if (typeof id !== 'string' || !id.trim() || seen.has(id)) throw Error(`${names[provider]} returned a missing or repeated tool call ID.`);
      seen.add(id);
    }
  }
  function checkConnection() {
    signal.throwIfAborted();
    if (settings.auth === 'api' && provider !== 'custom' && modelKey(wsId,provider) !== credentials)
      throw Error('The API connection changed. Start a new run.');
  }
  const usage: Usage = { input_tokens: 0, output_tokens: 0 };
  const complete = (text: string, searched: boolean, reported = true) => ({
    value: schema.parse(JSON.parse(text.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, ''))), usage: reported ? usage : undefined, searched, threadId: undefined, steps: undefined as Record<string, number> | undefined,
  });

  if (provider === 'custom') {
    const history: unknown[] = [{ role: 'user', content: images.length ? [{ type: 'text', text: userText },
      ...images.map(({ data, mimeType }) => ({ type: 'image_url', image_url: { url: `data:${mimeType};base64,${data}` } }))] : userText }];
    const declarations = tools.map(t => ({ type: 'function', function: { name: t.name, description: t.description ?? '', parameters: t.inputSchema } }));
    let reported = true;
    for (let turn = 0; turn < (options.maxTurns ?? 1); turn++) {
      const connection = customConnection(wsId);
      if (!connection || connection.id !== settings.connectionId) throw new Error('The Custom API connection changed. Start a new run.');
      const result = await (options.customGateway ?? customRequest)(connection, 'chat/completions', signal, {
        model, messages: history, ...(declarations.length ? { tools: declarations } : {}),
      });
      signal.throwIfAborted();
      if (customConnection(wsId)?.id !== settings.connectionId) throw new Error('The Custom API connection changed. Start a new run.');
      const counters = result?.usage;
      if (Number.isSafeInteger(counters?.prompt_tokens) && counters.prompt_tokens >= 0 &&
          Number.isSafeInteger(counters?.completion_tokens) && counters.completion_tokens >= 0) {
        usage.input_tokens += counters.prompt_tokens;
        usage.output_tokens += counters.completion_tokens;
      } else reported = false;
      const choice = result?.choices?.[0];
      if (['length','content_filter','error'].includes(choice?.finish_reason)) throw Error('The Custom API returned an incomplete response.');
      const message = choice?.message;
      if (!message) throw new Error('The Custom API did not return a compatible chat response.');
      if (!Array.isArray(message.tool_calls) || !message.tool_calls.length) {
        if (typeof message.content !== 'string') throw new Error('The Custom API did not return a text answer.');
        try { return complete(message.content, false, reported); }
        catch { throw new Error('The Custom API did not return the requested JSON answer.'); }
      }
      const calls = message.tool_calls.map((call: any) => {
        const name = call?.function?.name;
        if (call?.type !== 'function' || typeof call.id !== 'string' ||
            !tools.some(t => t.name === name) || typeof call.function.arguments !== 'string') {
          throw new Error('The Custom API returned an invalid tool call.');
        }
        try { return { id: call.id, name, args: JSON.parse(call.function.arguments) }; }
        catch { throw new Error('The Custom API returned invalid tool arguments.'); }
      });
      checkCalls(calls);
      history.push({ role: 'assistant', content: message.content ?? null, tool_calls: message.tool_calls,
        ...(typeof message.reasoning_content === 'string' ? { reasoning_content: message.reasoning_content } : {}) });
      history.push(...await orderedTools(calls, signal, async (call: any) => {
        signal.throwIfAborted();
        if (customConnection(wsId)?.id !== settings.connectionId) throw new Error('The Custom API connection changed. Start a new run.');
        const output = await options.tools!.call(call.name, call.args);
        return { role: 'tool', tool_call_id: call.id, content: toolText(output ?? null) };
      }));
    }
  } else if (provider === 'openai' || provider === 'openrouter') {
    const router = provider === 'openrouter';
    const history: unknown[] = [{ role: 'user', content: [{ type: 'input_text', text: userText },
      ...images.map(({ data, mimeType }) => ({ type: 'input_image', detail: 'auto', image_url: `data:${mimeType};base64,${data}` }))] }];
    const declarations = tools.map(t => ({ type: 'function', name: t.name, description: t.description ?? '', parameters: t.inputSchema, strict: false }));
    let searched = false;
    for (let turn = 0; turn < (options.maxTurns ?? 1); turn++) {
      checkConnection();
      const result = await request(`${router ? openRouter : openAi}/responses`, apiHeaders(provider, credentials), signal, provider, {
        model, input: history, parallel_tool_calls: !!options.groupReads && !options.web && tools.some(t => independentReads.has(t.name)),
        ...(router ? { provider: { data_collection: 'deny', require_parameters: true } }
          : { store: false, include: ['reasoning.encrypted_content'], text: { format: { type: 'json_object' } } }),
        tools: [...declarations, ...(options.web ? [{ type: router ? 'openrouter:web_search' : 'web_search' }] : [])],
      });
      checkConnection();
      if (result.status && result.status !== 'completed') throw Error(`${names[provider]} did not complete the response.`);
      usage.input_tokens += result.usage?.input_tokens ?? 0;
      usage.output_tokens += result.usage?.output_tokens ?? 0;
      const output: any[] = result.output ?? [];
      searched ||= output.some(item => item.type === 'web_search_call' ||
        item.content?.some((part: any) => part.annotations?.some((annotation: any) => annotation.type === 'url_citation')));
      const calls = output.filter(item => item.type === 'function_call').map(call => {
        if (call.status && call.status !== 'completed') throw Error('Incomplete tool call.');
        return {name:call.name, id:call.call_id, args:JSON.parse(call.arguments)};
      });
      checkCalls(calls);
      if (!calls.length) return complete(output.flatMap(item => item.content ?? []).filter(item => item.type === 'output_text').map(item => item.text).join(''), searched);
      history.push(...output);
      history.push(...await orderedTools(calls, signal, async (call: any) => {
        checkConnection();
        const result = await options.tools?.call(call.name, call.args);
        return { type: 'function_call_output', call_id: call.id, output: toolText(result ?? { error: 'Tool unavailable' }) };
      }));
    }
  } else {
    const project = settings.project;
    const cloud = settings.auth === 'oauth';
    const url = cloud ? vertexModel(project!, model) + ':generateContent'
      : `${gemini}/models/${encodeURIComponent(model)}:generateContent`;
    const contents: unknown[] = [{ role: 'user', parts: [{ text: userText }, ...images.map(inlineData => ({ inlineData }))] }];
    const declarations = tools.map(t => ({ name: t.name, description: t.description ?? '', parametersJsonSchema: t.inputSchema }));
    // Older Gemini models reject combining grounding and custom function declarations in a single request.
    const config = declarations.length ? [{ functionDeclarations: declarations }] : options.web ? [{ googleSearch: {} }] : [];
    for (let turn = 0; turn < (options.maxTurns ?? 1); turn++) {
      checkConnection();
      const headers = cloud ? await vertexHeaders(wsId, project!) : apiHeaders(provider, credentials);
      const result = await request(url, headers, signal, provider, { contents, tools: config,
        ...(config.length ? {} : { generationConfig: { responseMimeType: 'application/json' } }) });
      checkConnection();
      usage.input_tokens += result.usageMetadata?.promptTokenCount ?? 0;
      usage.output_tokens += (result.usageMetadata?.candidatesTokenCount ?? 0) + (result.usageMetadata?.thoughtsTokenCount ?? 0);
      const candidate = result.candidates?.[0];
      if (!candidate || (candidate.finishReason && candidate.finishReason !== 'STOP')) throw Error('Gemini did not complete the response.');
      const parts: any[] = candidate?.content?.parts ?? [];
      const calls = parts.filter(part => part.functionCall).map(({functionCall:c}) => ({name:c.name,id:c.id,args:c.args ?? {}}));
      checkCalls(calls,true);
      if (!calls.length) return complete(parts.filter(part => !part.thought && typeof part.text === 'string').map(part => part.text).join(''), !!candidate?.groundingMetadata);
      contents.push(candidate.content);
      const responses = await orderedTools(calls, signal, async (call: any) => {
        checkConnection();
        const output = await options.tools?.call(call.name, call.args);
        return { functionResponse: { name: call.name, ...(call.id ? { id: call.id } : {}), response: { output: toolEvidence(output ?? { error: 'Tool unavailable' }) } } };
      });
      contents.push({ role: 'user', parts: responses });
    }
  }
  throw new Error(`${names[provider]} reached the run's tool-turn limit.`);
}
