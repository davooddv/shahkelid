import { join } from 'node:path';

// Keep automatic model discovery inside the fixture. Even a read of a CLI's login
// status can start a real process or bring the developer's subscription into a test.
export function isolatedEnv(dir) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (/^(?:AGENCY_|ANTHROPIC_|CLAUDE_|CODEX_|GOOGLE_|GEMINI_|OPENAI_|OPENROUTER_|COMPOSIO_|TREG_|BRAVE_SEARCH_)/i.test(key)) delete env[key];
  }
  return { ...env, AGENCY_DATA_DIR: join(dir, 'data'), AGENCY_SECRETS_DIR: join(dir, 'secrets'),
    AGENCY_STARTUP_DIR: join(dir, 'startup'), AGENCY_CLAUDE_PATH: join(dir, 'no-claude'),
    AGENCY_CODEX_PATH: join(dir, 'no-codex'), HOME: dir, USERPROFILE: dir };
}
