import { googleAccess, googleCustomer, setGoogleEdits } from './google-execution.ts';
import { exec, one, workspace } from './db.ts';
import { legacyMetaLock } from './policy.ts';
import { metaConnectionStatus } from './meta-connection.ts';
import type { AgentTools } from './registry.ts';

const project = '';
type Saved = { can_read: number | null; can_write: number | null };
export type MetaAccessPatch = { read?: boolean; write?: boolean };

function saved(wsId: string, agentId: string): Saved | undefined {
  return one('SELECT can_read, can_write FROM meta_access WHERE workspace_id = ? AND agent_id = ?', wsId, agentId);
}

export function saveMetaAccess(wsId: string, agentId: string | null, patch: MetaAccessPatch) {
  exec(`INSERT INTO meta_access (workspace_id, agent_id, can_read, can_write) VALUES (?, ?, ?, ?)
    ON CONFLICT(workspace_id, agent_id) DO UPDATE SET
    can_read = COALESCE(excluded.can_read, meta_access.can_read), can_write = COALESCE(excluded.can_write, meta_access.can_write)`,
  wsId, agentId ?? project, patch.read == null ? null : Number(patch.read), patch.write == null ? null : Number(patch.write));
}

export function agentMetaAccess(wsId: string, agentId: string, defaults: AgentTools) {
  const row = saved(wsId, agentId);
  return { read: row?.can_read == null ? defaults.connectors.includes('meta-ads') : !!row.can_read,
    write: row?.can_write !== 0 };
}

export function projectMetaAccess(wsId: string, cwd: string) {
  const row = saved(wsId, project);
  const legacy = legacyMetaLock(cwd);
  return { read: row?.can_read !== 0, write: row?.can_write == null ? !legacy.exact && !legacy.broad : !!row.can_write,
    panelManaged: row?.can_write === 1, writeConfigured: row?.can_write != null, legacy };
}

export function metaReadEnabled(wsId: string, agentId?: string, defaults?: AgentTools) {
  return saved(wsId, project)?.can_read !== 0 && (!agentId || !defaults || agentMetaAccess(wsId, agentId, defaults).read);
}

export function withMetaAccess(tools: AgentTools, enabled: boolean): AgentTools {
  const connectors = tools.connectors.filter(name => name !== 'meta-ads');
  if (enabled) connectors.push('meta-ads');
  return { ...tools, connectors };
}

export function writeLocks(wsId: string, cwd: string) {
  const settings = projectMetaAccess(wsId, cwd);
  const operator = saved(wsId, 'executor');
  const enabled = one('SELECT enabled FROM agent_config WHERE workspace_id = ? AND agent_id = ?', wsId, 'executor')?.enabled !== 0;
  const metaReason = !settings.read ? 'Meta Ads reading is off in this project. The operator needs it to verify the result.'
    : settings.legacy.broad ? 'A broad or conditional Meta rule in the project still blocks approved writes.'
      : !settings.write ? settings.legacy.exact && !settings.writeConfigured
        ? 'Legacy project rules block Meta writes. Enable approved writes in Meta Ads → Connection.'
        : 'Approved writes are off in Meta Ads → Connection.'
      : !enabled || operator?.can_read === 0 || operator?.can_write === 0 ? 'Enable the Execution Operator and its Meta read and write permissions in Team and schedules.'
        : null;
  const google=googleAccess(workspace(wsId)??{id:wsId});
  return { meta: !!metaReason, google_ads: !!google.reason, metaReason, detail: [
    ...(metaReason ? [metaReason] : []),
    ...(google.reason ? [google.reason] : []),
  ] };
}

export function metaAccountId(value: unknown): string | null {
  const text = String(value ?? '').trim();
  return /^(?:act_)?\d+$/.test(text) ? text : null;
}

export function metaReadiness(ws: { id: string; cwd: string; settings?: Record<string, any> }) {
  const accountId = metaAccountId(ws.settings?.meta_account_id);
  const connection = metaConnectionStatus(ws);
  const connectorConfigured = connection.status !== 'not_configured';
  const locks = writeLocks(ws.id, ws.cwd);
  const selected = accountId && connection.status === 'connected'
    ? connection.accounts?.find(a => a.id.replace(/^act_/, '') === accountId.replace(/^act_/, '')) : undefined;
  const accountVerified = !!selected;
  const reason = !connectorConfigured ? 'Set up the Meta Ads connection for this workspace in Meta Ads → Connection.'
    : connection.status === 'needs-auth' ? 'Meta Ads authorization is required for this project.'
      : connection.status === 'failed' ? 'The last Meta Ads check failed. Run Check connection in Meta Ads → Connection.'
        : !accountId ? 'Save the Meta ad account ID in Meta Ads → Connection.'
          : locks.metaReason ?? (!accountVerified ? 'Check the Meta connection and select an eligible ad account before applying changes.' : null);
  return { accountId, accountVerified, currency: selected?.currency, connectorConfigured, connection, readEnabled: metaReadEnabled(ws.id), canApply: !reason, reason };
}

export function metaApplyLocks(ws: Parameters<typeof metaReadiness>[0]) {
  const access = metaReadiness(ws);
  const google=googleAccess(ws), meta=projectMetaAccess(ws.id,ws.cwd);
  return { meta: !access.canApply, metaReason: access.reason, google_ads: !!google.reason, googleReason:google.reason,
    metaOn:meta.write&&!meta.legacy.broad, googleOn:google.on, metaBroad:meta.legacy.broad,
    metaSetUp:access.connectorConfigured&&!!access.accountId, googleSetUp:!!googleCustomer(ws) };
}

/** The owner's edit switch for one business: both ad platforms, or one of them. Every change still needs its own approval.
 * Turning it on also turns on what applying depends on inside the panel, so no second switch keeps it locked. */
export function setEditAccess(ws: Parameters<typeof metaReadiness>[0], write: boolean, platform?: 'meta' | 'google_ads') {
  const broad = legacyMetaLock(ws.cwd).broad;
  if (write && broad && platform === 'meta')
    throw Object.assign(new Error('A broad or conditional Meta rule in the project still blocks approved writes.'), { status: 423 });
  // A project rule can block Meta alone. The shared switch still works for Google and reports Meta as blocked.
  const meta = platform !== 'google_ads' && !(write && broad);
  if (meta) saveMetaAccess(ws.id, null, write ? { read: true, write: true } : { write: false });
  if (platform !== 'meta') setGoogleEdits(ws, write);
  if (write) {
    exec(`INSERT INTO agent_config (workspace_id, agent_id, enabled) VALUES (?, 'executor', 1)
      ON CONFLICT(workspace_id, agent_id) DO UPDATE SET enabled = 1`, ws.id);
    if (meta) saveMetaAccess(ws.id, 'executor', { read: true, write: true });
  }
  return metaApplyLocks(ws);
}

// Account lists and connector details never travel with a chat message.
export function metaChatState(ws: Parameters<typeof metaReadiness>[0]) {
  const m = metaReadiness(ws);
  const access = projectMetaAccess(ws.id, ws.cwd);
  const active = one(`SELECT r.agent_id, r.status, p.revision_done FROM pipeline_runs p
    JOIN runs r ON r.pipeline_run_id=p.id AND r.workspace_id=p.workspace_id
    WHERE p.workspace_id=? AND p.pipeline_id IN ('meta-clone','meta-build') AND p.status='running'
      AND r.mode='work' AND r.status IN ('queued','running') ORDER BY r.rowid DESC LIMIT 1`, ws.id);
  return {
    build: active ? active.status === 'queued' ? 'queued' : active.agent_id === 'meta-manager' ? 'review'
      : active.revision_done ? 'revision' : 'preparing' : null,
    account: m.accountId, checked: m.connection.checked_at, status: m.connection.status,
    readable: m.readEnabled, verified: m.accountVerified && m.readEnabled,
    write: access.write && !access.legacy.broad, broad: access.legacy.broad, canApply: m.canApply,
    decisions: one("SELECT COUNT(*) n FROM actions WHERE workspace_id=? AND status IN ('proposed','approved','executing','failed')", ws.id).n,
  };
}

export function setMetaChatWrite(ws: Parameters<typeof metaReadiness>[0], input: unknown) {
  const state = metaChatState(ws);
  const value = input as Partial<typeof state> & { confirmed?: boolean };
  if (value?.confirmed !== true || typeof value.write !== 'boolean' || value.account !== state.account ||
      value.checked !== state.checked || value.write === state.write)
    throw Object.assign(new Error('Refresh the Meta permission preview for this account.'), { status: 409 });
  if (value.write && (state.broad || !state.verified))
    throw Object.assign(new Error('Verify read access and check the project rules first.'), { status: 423 });
  saveMetaAccess(ws.id, null, { write: value.write });
  return metaChatState(ws);
}
