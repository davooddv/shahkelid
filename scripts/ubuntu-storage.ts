// Run with npm run storage [-- --stage <new private directory>].
import { chmodSync, mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { backup, DatabaseSync } from 'node:sqlite';
import { inventory, ubuntuData, ubuntuProjects } from '../server/storage.ts';

const args = process.argv.slice(2);
if (args.length && (args.length !== 2 || args[0] !== '--stage' || !args[1].trim())) throw new Error('Usage: npm run storage [-- --stage NEW_DIRECTORY]');
const data = resolve(process.env.AGENCY_DATA_DIR || 'data');
const source = new DatabaseSync(join(data,'agency.db'),{readOnly:true});
const inspect = (db: DatabaseSync) => {
  const has = (table:string) => !!db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name=?").get(table);
  const projects = db.prepare('SELECT id,cwd FROM workspaces ORDER BY created_at').all().map(row =>
    inventory(db,data,{id:String(row.id),cwd:String(row.cwd)}));
  const blockers: string[] = [];
  if (!projects.length || projects.some(p => !p.present || p.unresolved)) blockers.push('Missing workspace or unmapped asset. Check the inventory.');
  if (db.prepare("SELECT id FROM runs WHERE status IN ('queued','running') UNION ALL SELECT id FROM actions WHERE status='executing' UNION ALL SELECT id FROM pipeline_runs WHERE status IN ('queued','running') LIMIT 1").get())
    blockers.push('Wait for active jobs and ad changes to finish.');
  if (db.prepare('SELECT id FROM assets WHERE local_path IS NOT NULL AND workspace_id NOT IN (SELECT id FROM workspaces) LIMIT 1').get())
    blockers.push('Local assets belong to a removed workspace. Review those records before staging.');
  if (db.prepare('PRAGMA quick_check').get()?.quick_check !== 'ok') blockers.push('SQLite integrity check failed.');
  const watches = has('paid_watches') ? db.prepare('SELECT count(*) n FROM paid_watches').get()?.n : 0;
  return {ubuntuData,ubuntuProjects,projects,watches,blockers};
};

try {
  if (!args.length) console.log(JSON.stringify(inspect(source),null,2));
  else {
    const target = resolve(args[1]);
    // Never overwrite an existing backup or open the live database for updates.
    mkdirSync(target,{mode:0o700});
    const partial = join(target,'agency.db.partial');
    await backup(source,partial);
    chmodSync(partial,0o600);
    const copy = new DatabaseSync(partial);
    try {
      copy.exec('PRAGMA journal_mode=DELETE');
      const plan = inspect(copy);
      if (plan.blockers.length) throw new Error(plan.blockers.join(' '));
      copy.exec('BEGIN IMMEDIATE');
      for (const w of plan.projects) {
        copy.prepare('UPDATE workspaces SET cwd=? WHERE id=?').run(w.project,w.id);
        for (const f of w.files) copy.prepare('UPDATE assets SET local_path=? WHERE id=? AND workspace_id=?').run(f.target,f.id,w.id);
      }
      copy.exec("UPDATE schedules SET enabled=0,next_run_at=NULL; DELETE FROM connections; DELETE FROM kv WHERE key GLOB 'meta_connector_check_*' OR key GLOB 'composio_check_*' OR key GLOB 'probe_*' OR key GLOB 'approved_google_writes_*' OR key GLOB 'crm_link_*';");
      if(copy.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='meta_access'").get())
        copy.exec("INSERT INTO meta_access(workspace_id,agent_id,can_write) SELECT id,'',0 FROM workspaces WHERE true ON CONFLICT(workspace_id,agent_id) DO UPDATE SET can_write=0");
      if (plan.watches) copy.exec('DELETE FROM paid_watches');
      copy.exec('COMMIT');
      if (copy.prepare('PRAGMA quick_check').get()?.quick_check !== 'ok') throw new Error('Staged SQLite integrity check failed.');
      writeFileSync(join(target,'transfer.json'),JSON.stringify(plan,null,2),{flag:'wx',mode:0o600});
    } finally { copy.close(); }
    renameSync(partial,join(target,'agency.db'));
    console.log('Database copy ready. Schedules and account checks are off in the copy. Transfer the files in transfer.json separately. Treat this directory as confidential.');
  }
} finally { source.close(); }
