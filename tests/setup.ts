import assert from 'node:assert/strict';
import { dirname, join } from 'node:path';

const { AGENCY_DATA_DIR: data, AGENCY_SECRETS_DIR: secrets, AGENCY_STARTUP_DIR: startup } = process.env;
assert.ok(data && secrets && startup && dirname(data) === dirname(secrets) && dirname(data) === dirname(startup), 'Run tests with npm test.');

const { exec } = await import('../server/db.ts');
const insert = 'INSERT INTO workspaces (id, name, cwd, created_at) VALUES (?, ?, ?, ?)';
exec(insert, 'ws_test', 'Example workspace', dirname(data), '2026-01-01T00:00:00.000Z');
exec(insert, 'ws_quiet', 'Quiet workspace', join(dirname(data), 'quiet'), '2026-01-02T00:00:00.000Z');
