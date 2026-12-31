import { one, J } from './db.ts';

type Source = { platform: string; workspace_id: string; run_id?: string | null };

// Resume only a missing final report. Never replace a verdict requesting revisions.
export function interruptedMetaReview(ws: string, id: string, hash: string) {
  if (!hash) return;
  return one(`SELECT p.id, m.step_index, m.brief FROM actions a
    JOIN runs r ON r.id=a.run_id AND r.workspace_id=a.workspace_id
    JOIN pipeline_runs p ON p.id=r.pipeline_run_id AND p.workspace_id=a.workspace_id
    JOIN runs m ON m.rowid=(SELECT MAX(rowid) FROM runs WHERE pipeline_run_id=p.id)
    WHERE a.workspace_id=? AND a.id=? AND a.hash=? AND a.status='proposed' AND a.exec_run_id IS NULL
      AND a.platform='meta' AND a.type IN ('duplicate_structure','create_campaign_structure')
      AND r.agent_id='meta-builder' AND r.status='succeeded' AND r.mode='work'
      AND p.pipeline_id IN ('meta-clone','meta-build') AND p.status='partial'
      AND m.workspace_id=a.workspace_id AND m.agent_id='meta-manager' AND m.mode='work'
      AND m.status='failed' AND m.step_index=p.current_step
      AND m.error='The agent ended without saving a report for the next step.'
      AND NOT EXISTS (SELECT 1 FROM pipeline_runs x WHERE x.workspace_id=a.workspace_id
        AND x.pipeline_id IN ('meta-clone','meta-build') AND x.status='running')
      AND NOT EXISTS (SELECT 1 FROM actions b JOIN runs br ON br.id=b.run_id
        JOIN pipeline_runs bp ON bp.id=br.pipeline_run_id WHERE b.workspace_id=a.workspace_id AND b.id<>a.id
        AND b.platform='meta' AND b.type=a.type AND b.status IN ('proposed','approved','executing')
        AND json_extract(bp.params,'$.campaign_id') IS json_extract(p.params,'$.campaign_id'))`, ws, id, hash);
}
export type ApprovalHold = 'pending' | 'incomplete' | null;

// Proposals can be visible while their author is still working or a manager has requested a revision.
// The pipeline only succeeds once any required final review and revision have completed.
export function approvalHold(a: Source, cache?: Map<string, ApprovalHold>): ApprovalHold {
  if (!a.run_id) return null;
  const key = JSON.stringify([a.workspace_id, a.run_id]);
  if (cache?.has(key)) return cache.get(key)!;
  const r = one(`SELECT r.status, r.pipeline_run_id, p.status AS cycle_status FROM runs r
    LEFT JOIN pipeline_runs p ON p.id = r.pipeline_run_id AND p.workspace_id = r.workspace_id
    WHERE r.id = ? AND r.workspace_id = ?`, a.run_id, a.workspace_id);
  const states = r?.pipeline_run_id ? [r.status, r.cycle_status] : [r?.status];
  const hold = states.every(s => s === 'succeeded') ? null
    : states.every(s => ['succeeded', 'queued', 'running'].includes(s)) ? 'pending' : 'incomplete';
  cache?.set(key, hold);
  return hold;
}

export function requireCompletedReview(a: Source) {
  const hold = approvalHold(a);
  if (hold) throw Object.assign(new Error(hold === 'pending'
    ? 'Wait for the team to finish this proposal and its review.'
    : 'The work or review did not complete successfully. Request a fresh proposal.'), { status: 409 });
}

export function planOnly(a: any) {
  const p = J<Record<string, any>>(a.payload, {});
  // Older manual plans recorded the restriction in their notes.
  return p.execution === 'manual' && (p.review_only === true ||
    /هیچ مرحله در این تصمیم اجرا نشود|فقط برای بازبینی پنل|for plan review only|do not execute any steps/i.test([p.notes, a.rationale].join(' ')));
}
