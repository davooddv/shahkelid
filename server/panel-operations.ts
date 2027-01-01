import { z } from 'zod';
import { all, exec, J, now, one, workspace } from './db.ts';
import { decideAction } from './decisions.ts';
import { AGENTS, agentById, pipelineById } from './registry.ts';
import { scheduleSettings, updateSchedule } from './scheduler.ts';
import { businessSkillDraft, readBusinessSkill, skillFile, writeBusinessSkill } from './business-skills.ts';
import { deleteJob, job, jobFields, prepareJob, saveJob } from './custom-jobs.ts';
import { planOf } from './capabilities.ts';
import { reportProfile } from './reporting.ts';

export const panelMap = 'Director chat handles context, delegation, confirmed settings and individual ad approvals. Connections manages accounts and models. Automations shows everything that runs by itself, its last results and its timetable. Team manages agents. Activity shows runs. Reports holds deliverables. Only the operator applies one approved live change and verifies it. The language and the light or dark look change at the top of the panel, or when the owner writes “dark mode” or “switch the panel to English” here.';

export const panelSection = z.enum(['workspace', 'schedules', 'automations', 'team', 'decisions', 'navigation']);
const profilePatch = z.strictObject({
  name: z.string().trim().min(1).max(120).optional(),
  goal: z.string().trim().max(400).optional(),
  focus: z.string().trim().max(400).optional(),
  notes: z.string().trim().max(1800).optional(),
  aliases: z.array(z.string().trim().min(2).max(80)).max(10).optional(),
});
// The same limits as the Settings and Report pages. null empties a field.
const amount = z.number().positive().max(1e9).nullable();
const settingsPatch = z.strictObject({
  site_url: z.union([z.literal(''), z.url({ protocol: /^https?$/ }).max(300)]).optional(),
  market: z.string().trim().max(200).optional(),
  currency: z.string().regex(/^[A-Z]{3}$/).optional(),
  locale: z.string().regex(/^[a-z]{2}(?:-[A-Z]{2})?$/).optional(),
  target_cpl: amount.optional(),
  max_daily_budget: amount.optional(),
  max_budget_change_pct: z.number().positive().max(1000).nullable().optional(),
  alert_spend_pct: z.number().min(1).max(500).nullable().optional(),
  alert_cost_pct: z.number().min(1).max(1000).nullable().optional(),
  alert_min_results: z.number().int().min(0).max(10000).nullable().optional(),
  ads_spend_plan: z.string().trim().max(1200).optional(),
  ads_conversion_event: z.string().trim().max(1200).optional(),
  ads_lead_quality: z.string().trim().max(1200).optional(),
  target_postcodes: z.string().max(5000).refine(v => v.split(/[,،\n]+/).every(c => !c.trim() || /^[a-z0-9 -]{2,10}$/i.test(c.trim())), 'Use postal codes separated by commas.').optional(),
  report_target: z.strictObject({ metric: reportProfile.shape.metric, target: reportProfile.shape.target, days: reportProfile.shape.days }).optional(),
});
const LIMITS = ['max_daily_budget', 'max_budget_change_pct'];
const changeSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('profile'), values: profilePatch.refine(value => Object.keys(value).length > 0) }),
  z.strictObject({ type: z.literal('settings'), values: settingsPatch.refine(value => Object.keys(value).length > 0) }),
  z.strictObject({ type: z.literal('schedule'), id: z.string().min(1), values: scheduleSettings.partial().strict().refine(value => Object.keys(value).length > 0) }),
  z.strictObject({ type: z.literal('agent'), agent_id: z.string().min(1), enabled: z.boolean() }),
  z.strictObject({ type: z.literal('model'), mode: z.enum(['auto', 'balanced', 'best', 'saver']) }),
  z.strictObject({ type: z.literal('decision'), id: z.string().min(1), outcome: z.enum(['approve', 'reject']) }),
  // A task of the owner's own that repeats. Without id it is new; with id only the sent values change; remove deletes it.
  z.strictObject({ type: z.literal('automation'), id: z.string().min(1).optional(), remove: z.literal(true).optional(), values: jobFields.partial().strict().optional() })
    .refine(v => v.remove ? !!v.id : !!v.values && Object.keys(v.values).length > 0, 'Send values for the automation, or its id with remove.'),
  // A playbook for this business only, saved in its project folder. General know-how belongs in the shared agency skills.
  z.strictObject({ type: z.literal('skill'), name: z.string().trim().min(2).max(63), description: z.string().trim().min(20).max(240),
    instructions: z.string().trim().min(80).max(12000) }),
]);
export const panelChange = (value: unknown) => changeSchema.parse(value);
type Change = z.infer<typeof changeSchema>;
type ReviewField = { field: string; before: unknown; after: unknown };

export function panelState(wsId: string, section: z.infer<typeof panelSection>) {
  const ws = workspace(wsId);
  if (!ws) throw new Error('Business not found.');
  switch (section) {
    case 'workspace': {
      const { goal, focus, notes, desk_aliases: aliases, agency_model, model_plan } = ws.settings;
      return { name: ws.name, site: ws.site_url, goal, focus, notes, aliases, settings: settingValues(ws), model_provider: agency_model?.provider ?? 'auto', model_plan };
    }
    case 'schedules': return all('SELECT id, pipeline_id, enabled, every_days, at_time, weekday, next_run_at FROM schedules WHERE workspace_id = ?', wsId)
      .map(row => ({ ...row, name: pipelineById(row.pipeline_id)?.name ?? row.pipeline_id }));
    case 'team': {
      const config = new Map(all('SELECT agent_id, enabled FROM agent_config WHERE workspace_id = ?', wsId).map(row => [row.agent_id, !!row.enabled]));
      return AGENTS.map(agent => ({ id: agent.id, name: agent.name, role: agent.role, enabled: config.get(agent.id) ?? true }));
    }
    case 'decisions': return all(`SELECT id, title, status, risk, platform FROM actions WHERE workspace_id = ?
      AND status IN ('proposed', 'approved') ORDER BY created_at DESC LIMIT 20`, wsId);
    // The chat reads these from automations.ts, with the last result of each.
    case 'automations': return [];
    case 'navigation': return { overview: panelMap, paths: ['#/desk', '#/connections/models', '#/settings', '#/team', '#/team/activity', '#/automations', '#/reports', '#/approvals'] };
  }
}

/** The settings the owner can change from the chat, as they are now. */
function settingValues(ws: any): Record<string, unknown> {
  const profile = reportProfile.safeParse(ws.settings.report_profile).data;
  return Object.fromEntries(Object.keys(settingsPatch.shape).map(key => [key, key === 'site_url' ? ws.site_url || null
    : key === 'report_target' ? profile ? { metric: profile.metric, target: profile.target, days: profile.days } : null
    : (LIMITS.includes(key) ? ws.settings.guardrails?.[key] : ws.settings[key]) ?? null]));
}

export function preparePanelChange(wsId: string, change: Change) {
  const ws = workspace(wsId);
  if (!ws) throw new Error('Business not found.');
  const result = (title: string, fields: ReviewField[], apply: () => unknown, event: 'workspace' | 'schedule' | 'agent_model' | 'action', version: unknown = fields) => {
    if (fields.every(field => JSON.stringify(field.before) === JSON.stringify(field.after))) throw new Error('This change is already in place.');
    return { title, fields, apply, event, version: JSON.stringify(version) };
  };
  switch (change.type) {
    case 'profile': {
      const { values } = change;
      const fields = Object.entries(values).map(([field, after]) => ({
        field, before: field === 'name' ? ws.name : ws.settings[field === 'aliases' ? 'desk_aliases' : field] ?? null, after,
      }));
      return result('Business profile', fields, () => {
        const { name, aliases, ...settings } = values;
        const next = { ...ws.settings, ...settings, ...(aliases ? { desk_aliases: [...new Set(aliases)] } : {}) };
        if (values.focus !== undefined && values.focus !== ws.settings.focus) next.focus_set_at = values.focus ? now() : null;
        exec('UPDATE workspaces SET name = ?, settings = ? WHERE id = ?', name ?? ws.name, JSON.stringify(next), wsId);
      }, 'workspace');
    }
    case 'settings': {
      const { values } = change;
      const before = settingValues(ws);
      const fields = Object.entries(values).map(([field, after]) => ({ field, before: before[field] ?? null, after: after === '' ? null : after }));
      return result('Business settings', fields, () => {
        const { site_url, report_target, ...rest } = values;
        const next = { ...ws.settings, guardrails: { ...(ws.settings.guardrails ?? {}) } };
        for (const [key, value] of Object.entries(rest)) {
          const empty = value === null || value === '';
          if (LIMITS.includes(key)) next.guardrails[key] = value;
          else if (empty) delete next[key];
          else next[key] = value;
        }
        if (report_target) next.report_profile = reportProfile.parse({ ...(reportProfile.safeParse(ws.settings.report_profile).data ?? {}), ...report_target });
        exec('UPDATE workspaces SET site_url = ?, settings = ? WHERE id = ?', site_url ?? ws.site_url, JSON.stringify(next), wsId);
      }, 'workspace');
    }
    case 'schedule': {
      const row = one('SELECT * FROM schedules WHERE id = ? AND workspace_id = ?', change.id, wsId);
      if (!row) throw new Error('Schedule not found in this business.');
      const before = { every_days: row.every_days, at_time: row.at_time, enabled: !!row.enabled, weekday: row.weekday ?? null };
      const after = scheduleSettings.parse({ ...before, ...change.values });
      const pipeline = pipelineById(row.pipeline_id);
      const channel = pipeline?.dept === 'google' ? 'Google Ads · ' : pipeline?.dept === 'meta' ? 'Meta Ads · ' : '';
      return result(channel + (pipeline?.name ?? row.pipeline_id),
        Object.entries(after.every_days % 7 ? { ...after, weekday: null } : after).map(([field, value]) => ({ field, before: before[field as keyof typeof before], after: value })),
        () => { updateSchedule(row, after); }, 'schedule');
    }
    case 'automation': {
      if (change.remove) {
        const old = job(change.id!);
        if (old?.workspace_id !== wsId) throw new Error('Automation not found in this business.');
        return result(`Delete automation: ${old.title}`, [{ field: 'title', before: old.title, after: null }], () => { deleteJob(wsId, old.id); }, 'schedule', old);
      }
      const { old, next } = prepareJob(wsId, change.values, change.id);
      const before = old && { ...old, enabled: !!old.enabled } as Record<string, unknown>;
      return result(old ? `Automation: ${old.title}` : 'New automation', (['title', 'instruction', 'every_days', 'weekday', 'at_time', 'enabled'] as const)
        .filter(field => old || next[field] != null).map(field => ({ field, before: before?.[field] ?? null, after: next[field] ?? null })),
        () => saveJob(wsId, change.values, change.id), 'schedule');
    }
    case 'agent': {
      const agent = agentById(change.agent_id);
      if (!agent || agent.id === 'executor') throw new Error('Choose a specialist from the Team list.');
      const row = one('SELECT enabled FROM agent_config WHERE workspace_id = ? AND agent_id = ?', wsId, agent.id);
      return result(agent.name, [{ field: 'enabled', before: row ? !!row.enabled : true, after: change.enabled }], () => {
        exec(`INSERT INTO agent_config (workspace_id, agent_id, enabled) VALUES (?, ?, ?)
          ON CONFLICT(workspace_id, agent_id) DO UPDATE SET enabled = excluded.enabled`, wsId, agent.id, Number(change.enabled));
      }, 'agent_model');
    }
    case 'model': {
      const automatic = change.mode === 'auto';
      const field = automatic ? 'agency_model' : 'model_plan';
      const current = ws.settings[field];
      const next = automatic ? current?.provider === 'auto' ? current : null : change.mode;
      const before = automatic ? current?.provider ?? 'auto' : planOf(current);
      return result('Model routing', [{ field, before, after: change.mode }], () => {
        exec('UPDATE workspaces SET settings = ? WHERE id = ?', JSON.stringify({ ...ws.settings, [field]: next }), wsId);
      }, 'workspace', current ?? null);
    }
    case 'skill': {
      if (!ws.cwd) throw new Error('Set this business’s project folder before saving a skill.');
      const name = businessSkillDraft.name(change.name);
      const content = skillFile(name, change.description, change.instructions);
      const existing = readBusinessSkill(ws.cwd, name);
      const preview = (text: string | null) => text == null ? null : text.length > 900 ? `${text.slice(0, 900)}…` : text;
      const body = (text: string | null) => text?.replace(/^---[\s\S]*?---\s*/, '') ?? null;
      const oldDescription = existing ? /^description:\s*(.+)$/m.exec(existing)?.[1] ?? null : null;
      return result(existing ? `Update business skill: ${name}` : `New business skill: ${name}`, [
        { field: 'skill_name', before: existing ? name : null, after: name },
        { field: 'description', before: oldDescription, after: change.description.replace(/\s+/g, ' ') },
        { field: 'instructions', before: preview(body(existing)), after: preview(body(content)) },
      ], () => { writeBusinessSkill(ws.cwd, name, content); }, 'workspace', { name, before: existing, content });
    }
    case 'decision': {
      const row = one("SELECT title, status, hash, payload FROM actions WHERE id = ? AND workspace_id = ? AND status = 'proposed'", change.id, wsId);
      if (!row) throw new Error('Pending decision not found in this business.');
      const payload = J<Record<string, any>>(row.payload, {});
      const changes = (payload.changes ?? []).map((item: any) => ({
        field: [payload.entity?.name ?? payload.entity?.id, item.field, /budget/i.test(item.field) && payload.currency].filter(Boolean).join(' · '),
        before: item.from, after: item.to,
      }));
      return result(row.title, [...changes, { field: 'status', before: row.status, after: change.outcome === 'approve' ? 'approved' : 'rejected' }],
        () => { decideAction(change.id, { decision: change.outcome, via: 'panel', hash: row.hash }); }, 'action', row.hash);
    }
  }
}
