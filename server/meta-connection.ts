import { createHash, randomBytes } from 'node:crypto';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { UnauthorizedError } from '@modelcontextprotocol/sdk/client/auth.js';
import { connectorTransport } from './connector-transport.ts';
import { kvGet, kvSet, now } from './db.ts';
import { metaConnector } from './project-connectors.ts';

type Project = Parameters<typeof metaConnector>[0] & { id: string };
type CheckedStatus = 'connected' | 'needs-auth' | 'failed';
type Account = { id: string; name: string; currency?: string;timezone?:string };
type Check = { key: string; status: CheckedStatus; checked_at: string; accounts: Account[] | null };
export type MetaConnection = {
  status: CheckedStatus | 'unchecked' | 'not_configured';
  checked_at: string | null;
  accounts: Account[] | null;
};
const keyFor = (ws: Project) => `meta_connector_check_${ws.id}`;
const fingerprint = (ws: Project, connector: NonNullable<ReturnType<typeof metaConnector>>) =>
  createHash('sha256').update(JSON.stringify([ws.cwd, connector])).digest('hex');

export function metaConnectionStatus(ws: Project): MetaConnection {
  const connector = metaConnector(ws);
  if (!connector) return { status: 'not_configured' as const, checked_at: null, accounts: null };
  const check = kvGet<Check | null>(keyFor(ws), null);
  if (check?.key === fingerprint(ws, connector)) return { status: check.status, checked_at: check.checked_at, accounts: check.accounts ?? null };
  return { status: 'unchecked' as const, checked_at: null, accounts: null };
}

const pendingChecks = new Map<string, { key: string; accounts: boolean; result: Promise<MetaConnection> }>();

export async function checkMetaConnection(ws: Project, current: () => Project, accountLookup: boolean): Promise<MetaConnection> {
  const connector = metaConnector(ws);
  if (!connector) return metaConnectionStatus(ws);
  const key = fingerprint(ws, connector);
  const pending = pendingChecks.get(ws.id);
  if (pending?.key === key && pending.accounts === accountLookup) return pending.result;
  const result = runCheck(ws, connector, accountLookup).then(check => {
    const updated = current();
    const active = metaConnector(updated);
    if (pendingChecks.get(ws.id)?.result === result && active && fingerprint(updated, active) === key)
      kvSet(keyFor(ws), { key, ...check, checked_at: now() } satisfies Check);
    return metaConnectionStatus(updated);
  }).finally(() => {
    if (pendingChecks.get(ws.id)?.result === result) pendingChecks.delete(ws.id);
  });
  pendingChecks.set(ws.id, { key, accounts: accountLookup, result });
  return result;
}

function requiresAuth(error: unknown) {
  if (error instanceof UnauthorizedError) return true;
  if (!error || typeof error !== 'object') return false;
  return ('code' in error && [401, 190, '401', '190'].includes(error.code as number | string))
    || ('status' in error && error.status === 401);
}

async function runCheck(ws: Project, connector: NonNullable<ReturnType<typeof metaConnector>>, accountLookup: boolean) {
  const client = new Client({ name: 'agency-os', version: '1.0.0' });
  const request = { signal: AbortSignal.timeout(45_000) };
  let status: CheckedStatus;
  let accounts: Account[] | null = null;
  try {
    await client.connect(connectorTransport(connector, ws.cwd), request);
    const tools = new Set<string>();
    let cursor: string | undefined;
    do {
      const page = await client.listTools({ cursor }, request);
      for (const tool of page.tools) tools.add(tool.name);
      cursor = page.nextCursor;
    } while (cursor);
    status = tools.size ? 'connected' : 'failed';
    if (accountLookup && tools.has('ads_get_ad_accounts')) {
      const result = await client.callTool({ name: 'ads_get_ad_accounts', arguments: {
        advertiser_request: 'Check connection', advertiser_job: 'set_up_and_fix_ad_account', client_conversation_id: randomBytes(10).toString('hex'),
      } }, undefined, request);
      const content = Array.isArray(result.content) ? result.content : [];
      const payloads = [result.structuredContent, ...content.flatMap(item => {
        if (item.type !== 'text') return [];
        try { return [JSON.parse(item.text)]; } catch { return []; }
      })];
      if (payloads.some(item => requiresAuth(item) || requiresAuth(item?.error))) status = 'needs-auth';
      else if (result.isError || payloads.some(item => item?.error || item?.success === false)) status = 'failed';
      else {
        const payload = payloads.find(item => Array.isArray(item?.ad_accounts));
        if (Array.isArray(payload?.ad_accounts)) {
          accounts = payload.ad_accounts.flatMap((row: any) => {
            const id = typeof row?.ad_account_id === 'string' ? row.ad_account_id.replace(/^act_/, '') : '';
            if (!/^\d+$/.test(id) || row.is_queryable === false || row.is_ads_mcp_enabled === false) return [];
            const currency = String(row.currency ?? row.currency_code ?? '').trim().toUpperCase();
            const zone=row.timezone_name??row.timezone;
            return [{ id, ...(typeof zone==='string'&&zone.length<=64?{timezone:zone}:{}), name: typeof row.ad_account_name === 'string' ? row.ad_account_name.slice(0, 150) : id,
              ...(/^[A-Z]{3}$/.test(currency) ? { currency } : {}) }];
          });
        }
      }
    }
  } catch (error) {
    status = requiresAuth(error) ? 'needs-auth' : 'failed';
  } finally { await client.close().catch(() => {}); }
  return { status, accounts };
}
