// The owner's decision on one waiting action. The panel's decide route and the Telegram buttons both call this, so a
// decision made on the phone is checked, recorded and learned from exactly like one made in the panel.
// Approving never applies anything: the action moves to "approved", and applying it stays a separate step in the panel.
import { J, exec, now, one } from './db.ts';
import { ownerLesson } from './tools-extra.ts';
import { requireCompletedReview } from './approval-hold.ts';

const err = (status: number, message: string) => Object.assign(new Error(message), { status });

export function decideAction(id: string, o: { decision: unknown; note?: unknown; learn?: boolean; via?: 'panel' | 'phone'; hash?: unknown }) {
  const a = one('SELECT * FROM actions WHERE id = ?', id); if (!a) throw err(404, 'Action not found.');
  if (a.status !== 'proposed') throw err(409, 'This action has already been decided.');
  const decision = o.decision === 'approve' ? 'approved' : o.decision === 'reject' ? 'rejected' : null;
  if (!decision) throw err(400, 'Decision must be approve or reject.');
  if (decision === 'approved' && ((o.via === 'panel' && o.hash !== a.hash) || (o.via === 'phone' && a.edited_at)))
    throw err(409, 'This proposal was edited. Review the current version in the panel before approving.');
  if (decision === 'approved') requireCompletedReview(a);
  const note = String(o.note ?? '').trim();
  const saved = exec("UPDATE actions SET status = ?, decided_at = ?, decision_note = ?, decided_via = ? WHERE id = ? AND status = 'proposed' AND hash = ?", decision, now(), o.note ?? null, o.via === 'phone' ? 'phone' : null, a.id, a.hash);
  if (!saved.changes) throw err(409, 'This action has already been decided.');
  // An approval given with a note is a standing instruction too (bulk approvals pass learn: false, because their note is written by the panel).
  if (decision === 'approved' && note && o.learn !== false) ownerLesson(a.workspace_id, a.department, `The owner approved "${a.title}" with this note: ${note}. Apply the note to similar proposals from now on.`);
  // Wording the owner rewrote before approving is the clearest lesson there is. It is kept at approval, when the edit becomes final.
  const trim = (v: unknown) => { const t = String(v ?? '').replace(/\s+/g, ' ').trim(); return t.length > 160 ? `${t.slice(0, 159)}…` : t; };
  if (decision === 'approved') for (const f of J<any[]>(a.edited_fields, []).filter((x) => x.copy && x.kind === 'text').slice(0, 6))
    ownerLesson(a.workspace_id, a.department, `The owner changed ${String(f.label).toLowerCase()} from "${trim(f.was)}" to "${trim(f.now)}" before approving "${a.title}".`, 600);
  if (decision === 'rejected') ownerLesson(a.workspace_id, a.department, `The owner rejected "${a.title}"${note ? `, saying: ${note}` : ' (no reason given)'}. Do not propose it again unless the evidence has materially changed, and say what changed.`);
  return one('SELECT * FROM actions WHERE id = ?', a.id);
}
