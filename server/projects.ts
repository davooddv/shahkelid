// Projects: the folders Claude Code already knows on this computer (so a client can be added in one click),
// and where each campaign stands in its journey from brief to review.
import { existsSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { planOnly } from './approval-hold.ts';
import { all, exec, one, J } from './db.ts';
import { removeComposio } from './connection-setup.ts';
import { forgetJobs } from './custom-jobs.ts';
import { forgetCollected } from './report-refresh.ts';

const norm = (p: string) => resolve(p).replace(/[\\/]+$/, '').toLowerCase();

function claudeProjects() {
  let keys: string[] = [];
  try { keys = Object.keys(JSON.parse(readFileSync(join(homedir(), '.claude.json'), 'utf8')).projects ?? {}); } catch { /* Claude Code has no project list here */ }
  const added = new Map(all('SELECT id, name, cwd FROM workspaces').map((w) => [norm(w.cwd), w]));
  const seen = new Set<string>(); const out: any[] = [];
  for (const k of keys) {
    const path = resolve(k); const n = norm(path);
    if (seen.has(n)) continue; seen.add(n);
    let ok = false; try { ok = statSync(path).isDirectory(); } catch { /* folder no longer exists */ }
    if (!ok || n === norm(homedir())) continue;
    out.push({ path, name: basename(path), has_claude_md: existsSync(join(path, 'CLAUDE.md')), has_knowledge: existsSync(join(path, 'knowledge')),
      has_skills: existsSync(join(path, '.claude', 'skills')), workspace_id: added.get(n)?.id ?? null });
  }
  return out.sort((a, b) => Number(b.has_claude_md) - Number(a.has_claude_md) || a.name.localeCompare(b.name));
}

/** Where a campaign is: brief → build → approval → applied → review. */
export function campaignFlow(id: string) {
  const build = one(`SELECT p.id, p.status FROM pipeline_runs p JOIN campaigns c ON c.workspace_id = p.workspace_id
    WHERE c.id = ? AND json_extract(p.params, '$.campaign_id') = c.id
      AND p.pipeline_id IN ('meta-build', 'meta-clone', 'gads-build', 'gads-clone')
    ORDER BY p.started_at DESC, p.rowid DESC LIMIT 1`, id);
  const action = build ? campaignBuildAction(build.id) : null;
  return { build: build?.status ?? null, action: action ?? null };
}

export function campaignBuildAction(pipelineRunId: string) {
  const row = one(`SELECT a.id, a.status, a.type, a.title, a.decision_note, a.payload, a.rationale FROM actions a JOIN runs r ON r.id = a.run_id AND a.workspace_id = r.workspace_id
    WHERE r.pipeline_run_id = ? AND a.type IN ('create_campaign_structure', 'duplicate_structure') AND a.status != 'superseded'
    ORDER BY a.created_at DESC, a.rowid DESC LIMIT 1`, pipelineRunId);
  if (!row) return row;
  const { payload, rationale, ...action } = row;
  return { ...action, plan_only: planOnly(row), draft_only: J<any>(payload,{}).draft_only===true };
}

export function mountProjects(app: any, h: (fn: (req: any, res: any) => any) => any, err: (status: number, message: string) => Error) {
  app.get('/api/claude-projects', h(() => claudeProjects()));
  app.delete('/api/workspaces/:id', h((req: any) => {
    if (one('SELECT COUNT(*) AS n FROM workspaces').n <= 1) throw err(409, 'Keep at least one project.');
    if (one("SELECT id FROM runs WHERE workspace_id = ? AND status IN ('running','queued') LIMIT 1", req.params.id)) throw err(409, 'Agents are working in this project. Stop them first.');
    // Only the panel's record goes; the folder and everything in it stay untouched.
    exec('DELETE FROM workspaces WHERE id = ?', req.params.id);
    exec('DELETE FROM schedules WHERE workspace_id = ?', req.params.id);
    exec('DELETE FROM paid_watches WHERE workspace_id = ?', req.params.id);
    forgetCollected(req.params.id);
    forgetJobs(req.params.id);
    // Its Google sign-in goes too, unless another business relies on it.
    removeComposio(req.params.id);
    return { ok: true };
  }));
}
