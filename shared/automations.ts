// What the Automations page shows. Shared by the server and the interface.
export type AutomationRun = { id: string; at: string; finished_at: string | null; trigger: string; status: string; summary: string | null;
  report_id: string | null; pipeline_run_id: string | null; thread_id: string | null; waiting: number };
export type Automation = { id: string; kind: 'cycle' | 'custom'; workspace_id: string; business: string; title: string; dept: string; pipeline_id: string | null;
  description: string | null; instruction: string | null; every_days: number; at_time: string; weekday: number | null; enabled: boolean; next_run_at: string | null;
  running: boolean; recent: AutomationRun[]; missing: { service: string; path: string } | null };
/** Reading jobs of the panel itself. They use no AI model and change nothing in any account. */
export type PanelJob = { id: string; kind: 'figures' | 'search' | 'watch' | 'telegram' | 'health'; workspace_id: string | null; business: string | null; service: string;
  enabled: boolean; last_at: string | null; next_at: string | null; problem: 'signed-out' | 'access' | 'unsupported' | 'failed' | null };
export type Automations = { now: string; items: Automation[]; panel: PanelJob[];
  runs: (AutomationRun & { workspace_id: string; title: string; dept: string; kind: 'cycle' | 'custom'; pipeline_id: string | null })[];
  left: { workspace_id: string; title: string; planned_for: string }[]; started_at: string | null; woke_at: string | null; autostart: boolean | null; windows: boolean };
