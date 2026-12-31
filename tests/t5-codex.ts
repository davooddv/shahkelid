// This module runs in its own process. Intercept the CLI boundary before importing the runner.
import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';

const original = childProcess.execFile;
const bridge = 'http://127.0.0.1:12345/fixture';
const prompt = 'Divide 120 by 6';
const dirs: string[] = [];
const calls: string[][] = [];
childProcess.execFile = (file, args, options, done) => {
  assert.equal(file, process.env.AGENCY_CODEX_PATH);
  if (args[0] === 'login') {
    assert.deepEqual(args, ['login', 'status']);
    queueMicrotask(() => done(null, 'Logged in using ChatGPT', ''));
    return {};
  }
  calls.push(args);
  dirs.push(options.cwd);
  const flag = name => args[args.indexOf(name) + 1];
  assert.equal(flag('--sandbox'), 'read-only');
  assert.equal(flag('--model'), 'fixture');
  assert.equal(flag('--disable'), 'shell_tool');
  for (const arg of ['--ignore-user-config', '--ephemeral', 'skills.include_instructions=false',
    'features.apps=false', 'features.plugins=false', 'features.multi_agent=false', 'web_search="disabled"']) assert.ok(args.includes(arg), arg);
  const path = JSON.parse(args.find(a => a.startsWith('model_instructions_file=')).split('=').slice(1).join('='));
  assert.ok(path.endsWith(join('server', 'agency-codex.md')));
  assert.match(readFileSync(path, 'utf8'), /single approved action/);
  assert.ok(JSON.parse(readFileSync(flag('--output-schema'), 'utf8')).properties.answer);
  assert.ok(!args.includes(prompt));
  writeFileSync(flag('--output-last-message'), JSON.stringify({ answer: calls.length === 1 ? 20 : 'invalid' }));
  return { stdin: { on() {}, end(input) {
    assert.equal(input, prompt);
    queueMicrotask(() => done(null, JSON.stringify({ type: 'turn.completed', usage: { input_tokens: 100, output_tokens: 8 } }), ''));
  } } };
};
syncBuiltinESMExports();
try {
  const { codexStructured } = await import('../server/codex-desk.ts');
  const invoke = (toolsUrl?: string) => codexStructured(z.object({ answer: z.number() }), prompt, new AbortController().signal,
    { model: 'fixture', toolsUrl });
  const result = await invoke(bridge);
  assert.equal(result.value.answer, 20);
  assert.equal(result.usage.input_tokens, 100);
  assert.ok(calls[0].includes('mcp_servers.agency.url=' + JSON.stringify(bridge)));
  assert.ok(calls[0].includes('mcp_servers.agency.required=true'));
  await assert.rejects(invoke(), z.ZodError);
  assert.ok(!calls[1].some(a => a.startsWith('mcp_servers.')));
  assert.ok(dirs.every(dir => !existsSync(dir)));
  console.log('Offline Codex CLI fixture passed. Scoped tools, minimal instructions, usage, validation and cleanup checked.');
} finally {
  childProcess.execFile = original;
  syncBuiltinESMExports();
}
