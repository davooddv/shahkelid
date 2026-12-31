// Measured usage for the model plan card: what a cycle cost on average and which kind of role the cost went to.
// Read from runs.cost_usd only. Nothing here is a forecast, and a run with no recorded cost is counted as unknown, not as zero.
import { all } from './db.ts';
import { RETIRED_AGENTS, agentById } from './registry.ts';
import { COST_GROUPS, costGroupOf } from './capabilities.ts';

export function planCosts(wsId: string, nowMs: number = Date.now()) {
  const from = new Date(nowMs - 30 * 86_400_000).toISOString(); const to = new Date(nowMs).toISOString();
  const cycles = all("SELECT id FROM pipeline_runs WHERE workspace_id = ? AND status != 'running' AND finished_at >= ? AND finished_at <= ?", wsId, from, to);
  const ids = new Set(cycles.map((c) => c.id as string));
  const runs = all("SELECT id, agent_id, pipeline_run_id, parent_run_id, cost_usd FROM runs WHERE workspace_id = ? AND status NOT IN ('running', 'queued') AND created_at >= ?", wsId, new Date(nowMs - 45 * 86_400_000).toISOString());
  const cycleOf = new Map<string, string>(runs.filter((r) => r.pipeline_run_id && ids.has(r.pipeline_run_id)).map((r) => [r.id, r.pipeline_run_id]));
  // A consultation belongs to the cycle of the run that asked.
  for (const r of runs) if (r.parent_run_id && cycleOf.has(r.parent_run_id)) cycleOf.set(r.id, cycleOf.get(r.parent_run_id)!);
  const perCycle = new Map<string, number>(); const perGroup = new Map<string, number>(); let unknown = 0;
  for (const r of runs) {
    const cycle = cycleOf.get(r.id); if (!cycle) continue;
    if (r.cost_usd == null) { unknown++; continue; }
    perCycle.set(cycle, (perCycle.get(cycle) ?? 0) + r.cost_usd);
    const a = agentById(RETIRED_AGENTS[r.agent_id]?.now ?? r.agent_id);
    const g = a ? costGroupOf(a.kind) : 'other';
    perGroup.set(g, (perGroup.get(g) ?? 0) + r.cost_usd);
  }
  const total = [...perCycle.values()].reduce((s, v) => s + v, 0);
  return {
    from, to, cycles: perCycle.size, cycles_without_cost: cycles.length - perCycle.size, runs_without_cost: unknown,
    avg_cycle_usd: perCycle.size ? total / perCycle.size : null, total_usd: total,
    groups: [...COST_GROUPS.map((g) => ({ id: g.id, label: g.label })), { id: 'other', label: 'Roles no longer on the team' }]
      .map((g) => ({ ...g, usd: perGroup.get(g.id) ?? 0, share: total > 0 ? (perGroup.get(g.id) ?? 0) / total : null })).filter((g) => g.usd > 0),
  };
}
