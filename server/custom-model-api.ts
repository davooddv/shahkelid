import { randomUUID } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { request } from 'node:https';
import { z } from 'zod';
import { publicIPv4, publicPageUrl } from './local-browser.ts';
import { modelKey, storeModelKey } from './model-credentials.ts';
import { publishedTokenRate, type ApiModel } from './model-api.ts';

export const customModelId = z.string().trim().max(200).regex(/^[a-z0-9][a-z0-9._:-]*(?:\/[a-z0-9][a-z0-9._:-]*)*$/i);
const customKey = z.string().trim().regex(/^[\x21-\x7e]{1,2048}$/, 'Enter a valid API key.');
const connectionInput = z.object({ baseUrl: z.string().trim().max(1000), key: customKey, model: customModelId.optional() });
type Connection = { id: string; baseUrl: string; key: string; model?: string };
type Route = 'models' | 'chat/completions';
type Gateway = (connection: Connection, route: Route, signal: AbortSignal, body?: unknown) => Promise<any>;

export function customBaseUrl(raw: string) {
  const url = publicPageUrl(raw);
  if (!url || url.protocol !== 'https:' || url.href.includes('?') || url.href.includes('#')) {
    throw new Error('Enter a public HTTPS API base URL without credentials, a query or a fragment.');
  }
  const base = url.href.replace(/\/+$/, '');
  if (/\/(chat\/completions|models)$/i.test(base)) throw new Error('Enter the API base URL, such as https://api.provider.com/v1.');
  return base;
}

export function customConnection(wsId: string): Connection | null {
  const stored = modelKey(wsId, 'custom');
  return stored ? JSON.parse(stored) as Connection : null;
}

export function customConnectionStatus(wsId: string) {
  const stored = customConnection(wsId);
  return stored ? { baseUrl: stored.baseUrl, model: stored.model } : null;
}

// Pin the validated address for the TLS connection while preserving the original host and certificate checks.
export const customRequest: Gateway = async (connection, route, signal, body) => {
  const url = new URL(`${customBaseUrl(connection.baseUrl)}/${route}`);
  const addresses = await lookup(url.hostname, { family: 4, all: true }).catch(() => []);
  signal.throwIfAborted();
  if (!addresses.length || !addresses.every(row => publicIPv4(row.address))) {
    throw new Error('The Custom API host must resolve to a public IPv4 address.');
  }
  return new Promise((resolve, reject) => {
    const input = body === undefined ? undefined : JSON.stringify(body);
    const req = request(url, {
      family: 4, agent: false, signal, method: input === undefined ? 'GET' : 'POST',
      lookup: (_name, _options, finish) => finish(null, addresses[0].address, 4),
      headers: { Authorization: `Bearer ${connection.key}`, Accept: 'application/json',
        ...(input === undefined ? {} : { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(input) }) },
    }, response => {
      const code = response.statusCode ?? 502;
      if (code < 200 || code >= 300) {
        response.destroy();
        reject(new Error(`Custom API returned HTTP ${code}. Check the base URL, key, model access and billing.`));
        return;
      }
      let size = 0;
      const chunks: Buffer[] = [];
      response.on('data', (chunk: Buffer) => {
        size += chunk.length;
        if (size > 8 * 1024 * 1024) {
          reject(new Error('The Custom API response exceeded 8 MB.'));
          response.destroy();
        } else chunks.push(chunk);
      });
      response.on('error', () => reject(new Error('The Custom API response was interrupted.')));
      response.on('end', () => {
        try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
        catch { reject(new Error('The Custom API did not return valid JSON.')); }
      });
    });
    req.on('error', () => reject(signal.aborted ? signal.reason : new Error('Could not reach the Custom API over HTTPS.')));
    req.end(input);
  });
};

function modalities(value: unknown): string[] | undefined {
  return Array.isArray(value) && value.every(item => typeof item === 'string') ? value : undefined;
}

export function customCatalogue(value: any): ApiModel[] {
  if (!Array.isArray(value?.data)) throw new Error('The Custom API did not return a compatible model catalogue.');
  const models = new Map<string, ApiModel>();
  for (const row of value.data) {
    const id = customModelId.safeParse(row?.id);
    if (!id.success || /(?:^|[-_/])(?:embeddings?|rerank(?:er)?|moderation|tts|whisper|transcri(?:be|ption)|text-to-image|image-gen)(?:$|[-_/:])/i.test(id.data)) continue;
    const input = modalities(row.architecture?.input_modalities ?? row.input_modalities);
    const output = modalities(row.architecture?.output_modalities ?? row.output_modalities);
    const parameters = modalities(row.supported_parameters);
    if (input && !input.includes('text') || output && !output.includes('text') || parameters && !parameters.includes('tools')) continue;
    models.set(id.data, { model: id.data, displayName: typeof row.name === 'string' ? row.name.slice(0, 200) : id.data,
      inputModalities: input, cost: publishedTokenRate(row.pricing) });
  }
  return [...models.values()];
}

export async function connectCustomApi(wsId: string, value: unknown, gateway = customRequest, beforeSave?: () => void) {
  const parsed = connectionInput.safeParse(value);
  if (!parsed.success) throw new Error('Enter the API base URL, a valid key and a valid model ID if required.');
  const input = parsed.data;
  const baseUrl = customBaseUrl(input.baseUrl);
  const previous = modelKey(wsId, 'custom');
  const connection = { ...input, baseUrl, id: randomUUID() };
  const signal = AbortSignal.timeout(20_000);
  let models: ApiModel[];
  if (input.model) {
    const result = await gateway(connection, 'chat/completions', signal, {
      model: input.model, messages: [{ role:'user', content:'Call read_sample once with period "week".' }],
      tools:[{type:'function',function:{name:'read_sample',description:'Read fictional sample data.',
        parameters:{type:'object',properties:{period:{type:'string'}},required:['period']}}}],
    });
    const calls = result?.choices?.[0]?.message?.tool_calls;
    const call = Array.isArray(calls) && calls.length===1 && calls[0];
    let valid = false;
    try {
      valid = call?.type==='function' && typeof call.id==='string' && !!call.id.trim()
        && call.function?.name==='read_sample' && JSON.parse(call.function.arguments)?.period==='week';
    } catch { /* invalid tool arguments */ }
    if (!valid) throw new Error('The Custom API did not return a valid function call. Check the model ID and tool support.');
    models = [{ model: input.model, displayName: input.model }];
  } else {
    models = customCatalogue(await gateway(connection, 'models', signal));
    if (!models.length) throw new Error('No eligible chat models were listed. Enter a manual model ID if your gateway supports one.');
  }
  beforeSave?.();
  if (modelKey(wsId, 'custom') !== previous) throw new Error('The Custom API connection changed. Try again.');
  storeModelKey(wsId, 'custom', JSON.stringify(connection));
  customCatalogues.set(wsId, { id: connection.id, until: Date.now() + 300_000, request: Promise.resolve(models) });
  return { baseUrl, model: input.model, models: models.length };
}

const customCatalogues = new Map<string, { id: string; until: number; request: Promise<ApiModel[]> }>();
export function listCustomModels(wsId: string, connection: Connection) {
  if (connection.model) return Promise.resolve([{ model: connection.model, displayName: connection.model }]);
  const cached = customCatalogues.get(wsId);
  if (cached?.id === connection.id && cached.until > Date.now()) return cached.request;
  const pending = customRequest(connection, 'models', AbortSignal.timeout(12_000)).then(customCatalogue).catch(error => {
    if (customCatalogues.get(wsId)?.request === pending) customCatalogues.delete(wsId);
    throw error;
  });
  customCatalogues.set(wsId, { id: connection.id, until: Date.now() + 300_000, request: pending });
  return pending;
}

export const forgetCustomCatalogue = (wsId: string) => customCatalogues.delete(wsId);
