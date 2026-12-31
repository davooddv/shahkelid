// Read-only inventory shared by Settings and the Ubuntu staging command.
// No db.ts import here: inspecting a database must never create or migrate it.
import type { DatabaseSync } from 'node:sqlite';
import { existsSync, lstatSync, realpathSync, statSync } from 'node:fs';
import { isAbsolute, join, posix, relative, resolve, sep } from 'node:path';

export const ubuntuData = '/var/lib/agency-os/data';
export const ubuntuProjects = '/srv/agency-os/projects';

function below(base: string, file: string) {
  const part = relative(base, file);
  return !!part && part !== '..' && !part.startsWith('..' + sep) && !isAbsolute(part);
}
function directory(path: string) {
  try { return isAbsolute(path) && statSync(path).isDirectory(); } catch { return false; }
}

export function requireProject(root: string, folder: string) {
  if (!directory(folder) || !below(root,folder) || !below(realpathSync(root), realpathSync(folder))
      || lstatSync(folder).isSymbolicLink() || resolve(realpathSync(folder)) !== resolve(realpathSync(root),relative(root,folder))) {
    throw new Error('VPS project missing or outside AGENCY_PROJECTS_DIR. Restore the project folders and check the migration paths.');
  }
}

export function inventory(db: DatabaseSync, data: string, w: { id: string; cwd: string }) {
  if (!/^[a-zA-Z0-9_-]+$/.test(w.id)) throw new Error('Unsupported workspace identifier.');
  const project = posix.join(ubuntuProjects,w.id);
  const files = db.prepare("SELECT id,local_path FROM assets WHERE workspace_id=? AND local_path IS NOT NULL AND local_path<>''").all(w.id).map(a => {
    const file = resolve(w.cwd,String(a.local_path));
    const base = below(w.cwd,file) ? w.cwd : below(data,file) ? data : null;
    let present = false, target = null;
    try {
      present = statSync(file).isFile();
      const parts = base ? relative(base,file).split(sep) : [];
      if (base && present && realpathSync(file) === resolve(realpathSync(base),...parts)
          && !parts.some(p => /^(?:\.env(?:\..*)?|secrets|\.ssh|agency\.db(?:-.*)?)$/i.test(p))) {
        target = posix.join(base === w.cwd ? project : ubuntuData, ...parts);
      }
    } catch { /* Missing or inaccessible. */ }
    return { id: String(a.id), file, present, target, external: base !== w.cwd };
  });
  const count = (sql: string) => Number(db.prepare(sql).get(w.id)?.n ?? 0);
  return { id: w.id, folder: w.cwd, present: directory(w.cwd), database: resolve(data,'agency.db'), project,
    privateFiles: ['.env','secrets','.mcp.json'].some(p => existsSync(join(w.cwd,p))),
    reports: count('SELECT count(*) n FROM reports WHERE workspace_id=?'),
    schedules: count('SELECT count(*) n FROM schedules WHERE workspace_id=? AND enabled=1'),
    external: files.filter(f => f.external).length, unresolved: files.filter(f => !f.target).length, files };
}
