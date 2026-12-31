import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { SECRETS_DIR } from './db.ts';

export const directApiProviders = ['openai', 'claude', 'gemini', 'openrouter'] as const;
export type DirectApiProvider = typeof directApiProviders[number];
export const apiProviders = [...directApiProviders, 'custom'] as const;
export type ApiProvider = typeof apiProviders[number];
const environmentKeys = { openai: 'OPENAI_API_KEY', claude: 'ANTHROPIC_API_KEY', gemini: 'GEMINI_API_KEY', openrouter: 'OPENROUTER_API_KEY' } as const;
const keyFile = (wsId: string, provider: ApiProvider) => join(SECRETS_DIR, `model-${encodeURIComponent(wsId)}-${provider}.key`);

function savedKey(wsId: string, provider: ApiProvider) {
  try { return readFileSync(keyFile(wsId, provider), 'utf8').trim(); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; return ''; }
}

const environmentKey = (provider: ApiProvider) => provider === 'custom' ? '' :
  process.env[environmentKeys[provider]]?.trim() || (provider === 'gemini' ? process.env.GOOGLE_API_KEY?.trim() : '') || '';

export const modelKey = (wsId: string, provider: ApiProvider) => savedKey(wsId, provider) || environmentKey(provider);

export function credentialStatus(wsId: string, provider: ApiProvider) {
  return { source: savedKey(wsId, provider) ? 'workspace' : environmentKey(provider) ? 'environment' : null };
}

export function storeModelKey(wsId: string, provider: ApiProvider, key: string) {
  const file = keyFile(wsId, provider);
  const temporary = `${file}.${randomUUID()}.tmp`;
  mkdirSync(SECRETS_DIR, { recursive: true });
  try {
    writeFileSync(temporary, key, { flag: 'wx', mode: 0o600 });
    renameSync(temporary, file);
  } finally { rmSync(temporary, { force: true }); }
}

export const removeModelKey = (wsId: string, provider: ApiProvider) => rmSync(keyFile(wsId, provider), { force: true });
