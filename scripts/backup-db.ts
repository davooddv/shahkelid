import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { chmod, mkdir, rename, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { backup, DatabaseSync } from 'node:sqlite';

if (!process.env.AGENCY_DATA_DIR || !process.argv[2]) throw new Error('Set AGENCY_DATA_DIR and pass the backup directory.');
const source = join(resolve(process.env.AGENCY_DATA_DIR), 'agency.db');
if (!existsSync(source)) throw new Error('Agency database not found in AGENCY_DATA_DIR.');
const destination = resolve(process.argv[2]);
await mkdir(destination, { recursive: true, mode: 0o700 });
const filename = `agency-${new Date().toISOString().replaceAll(':', '-')}-${randomBytes(4).toString('hex')}.sqlite`;
const file = join(destination, filename);
const partial = file + '.partial';
const db = new DatabaseSync(source, { readOnly: true });
try {
  await backup(db, partial);
  const copy = new DatabaseSync(partial, { readOnly: true });
  try {
    if (copy.prepare('PRAGMA quick_check').get()?.quick_check !== 'ok') throw new Error('SQLite backup did not pass its integrity check.');
  } finally { copy.close(); }
  await chmod(partial, 0o600);
  await rename(partial, file);
  console.log(file);
} finally {
  db.close();
  await rm(partial, { force: true });
}
