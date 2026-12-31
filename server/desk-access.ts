import { crmStatus } from './crm.ts';
import { workspace } from './db.ts';
import { projectConnectors } from './project-connectors.ts';
import { composioSetupStatus, refreshComposioAccounts, composioRead, COMPOSIO_TOOLS } from './connection-setup.ts';
import { googleReadStatus, googleStatus, gscQuery, ga4Report } from './google.ts';
import { metaReadiness } from './meta-access.ts';
import { checkMetaConnection } from './meta-connection.ts';

// Keep identifiers, account lists and provider errors out of the Director's context.
export function metaDeskAccess(ws: Parameters<typeof metaReadiness>[0]) {
  const m = metaReadiness(ws);
  return {
    connector_configured: m.connectorConfigured, connection_status: m.connection.status, checked_at: m.connection.checked_at,
    account_selected: !!m.accountId, account_verified: m.accountVerified, project_read_enabled: m.readEnabled,
    read_verified: m.readEnabled && m.accountVerified, approved_apply_enabled: m.canApply, apply_block_reason: m.reason,
  };
}

export function accessRequest(input: string) {
  const q = input.trim().replaceAll('\u200c', ' ').replace(/[?.!؟،]+$/, '').trim().replace(/\s+/g, ' ');
  return /^(?:check (?:my )?(?:connections|access)|what (?:access|connections) do you have|(?:show |list )?(?:connections|access)|چه دسترسی ?هایی داری|به چی دسترسی داری|دسترسی ?ها(?:ی من)?(?: را| رو)?(?: بررسی کن| چک کن| نشون بده)?|(?:وضعیت )?اتصال ?ها(?: رو| را)?(?: بررسی کن| چک کن)?|(?:کمپوزیو|کامپوزیو|composio) چه دسترسی ?هایی داره)$/i.test(q);
}

export function accessSnapshot(ws: any) {
  const c = composioSetupStatus(ws.id);
  const meta = metaDeskAccess(ws);
  const g = googleReadStatus(ws.id);
  const shared = Object.entries<any>(projectConnectors(ws.cwd)).some(([name, v]) =>
    /composio/i.test(name) && v?.enabled !== false && (v?.url || v?.command));
  return {
    crm: crmStatus(ws.id).binding,
    composio: c.oauthConnected || !c.needsSignIn ? 'project' : shared ? 'connector_seen' : 'unknown',
    tools: c.connected, meta: meta.connection_status, metaAccount: meta.account_selected, metaRead: meta.project_read_enabled,
    metaReadVerified: meta.read_verified, metaCheckedAt: meta.checked_at, metaApplyEnabled: meta.approved_apply_enabled,
    google: g.connected ? g.via : null, ads: !!ws.settings?.google_ads_customer_id,
    gsc: !!ws.settings?.gsc_site, ga4: !!ws.settings?.ga4_property,
  };
}

type Outcome = 'verified' | 'unverified' | 'missing' | 'unknown' | 'disabled';
type Project = NonNullable<ReturnType<typeof workspace>>;

async function read(target: unknown, connected: boolean, probe: () => Promise<boolean>): Promise<Outcome> {
  if (!target) return 'missing';
  if (!connected) return 'unknown';
  try { return await probe() ? 'verified' : 'unverified'; } catch { return 'unverified'; }
}

/** One read of the Google account a project selected. */
const googleProbes = {
  googleads: async (id: string, customer: string) => {
    if (!/^\d{10}$/.test(customer)) return false;
    const data = await composioRead(id, COMPOSIO_TOOLS.ads, { customer_id: customer, query: 'SELECT customer.id FROM customer LIMIT 1' });
    return String(data?.results?.[0]?.customer?.id) === customer;
  },
  google_search_console: async (id: string, site: string) => {
    const date = new Date(Date.now() - 4 * 86400000).toISOString().slice(0, 10);
    return Array.isArray(await gscQuery(id, site, { startDate: date, endDate: date, rowLimit: 1 }));
  },
  google_analytics: async (id: string, property: string) => {
    if (!/^\d+$/.test(property)) return false;
    const date = new Date(Date.now() - 4 * 86400000).toISOString().slice(0, 10);
    const data = await ga4Report(id, property, { dateRanges: [{ startDate: date, endDate: date }], metrics: [{ name: 'sessions' }], limit: '1' });
    return Array.isArray(data?.metricHeaders) || Array.isArray(data?.rows);
  },
};
const googleTargets = (settings: Record<string, any>) => ({
  googleads: String(settings.google_ads_customer_id ?? '').replace(/[- ]/g, ''),
  google_search_console: String(settings.gsc_site ?? ''),
  google_analytics: String(settings.ga4_property ?? '').replace(/^properties\//, ''),
});
/** Checks a Google service right after it was connected, without touching any other connection. */
export const verifyGoogle = (ws: Project, toolkit: string): Promise<Outcome> => Object.hasOwn(googleProbes, toolkit)
  ? read(googleTargets(ws.settings ?? {})[toolkit as keyof typeof googleProbes], true,
    () => googleProbes[toolkit as keyof typeof googleProbes](ws.id, googleTargets(ws.settings ?? {})[toolkit as keyof typeof googleProbes]))
  : Promise.resolve('verified');

// Only configured targets are queried. Never expose raw account lists, query results, tokens or provider errors to the model.
export async function verifyAccess(ws: Project, signal: AbortSignal) {
  const { id } = ws;
  const c = composioSetupStatus(id);
  const meta = metaReadiness(ws);
  const settings = ws.settings ?? {};
  const { googleads: customer, google_search_console: site, google_analytics: property } = googleTargets(settings);
  signal.throwIfAborted();
  const metaCheck = !meta.readEnabled ? Promise.resolve('disabled' as const)
    : read(meta.accountId, meta.connectorConfigured, async () => {
      const current = await checkMetaConnection(ws, () => workspace(id)!, true);
      const account = (s?: string | null) => s?.replace(/^act_/, '');
      return current.status === 'connected' && !!current.accounts?.some(a => account(a.id) === account(meta.accountId));
    });
  const refreshed = !c.needsSignIn && !c.legacy
    ? await refreshComposioAccounts(id).then(() => true, () => false) : null;
  signal.throwIfAborted();
  const googleRead = googleReadStatus(id);
  const google = googleStatus(id).connected;
  const connected = composioSetupStatus(id).connected;
  const googleTool = (slug: string) => refreshed !== false && (connected.includes(slug as any) || c.legacy);
  const [metaResult, ads, gsc, ga4] = await Promise.all([
    metaCheck,
    read(customer, googleTool('googleads'), () => googleProbes.googleads(id, customer)),
    read(site, googleRead.connected && googleRead.via === 'google' ? google : googleTool('google_search_console'), () => googleProbes.google_search_console(id, site)),
    read(property, googleTool('google_analytics') || google, () => googleProbes.google_analytics(id, property)),
  ]);
  signal.throwIfAborted();
  const current = workspace(id);
  const keys = ['google_ads_customer_id', 'gsc_site', 'ga4_property', 'meta_account_id'];
  if (!current || keys.some(k => current.settings?.[k] !== settings[k])) throw new Error('Project selection changed.');
  // Capture the snapshot after the asynchronous probes. A prior check may have had a different result.
  const snapshot = accessSnapshot(current);
  const outcome = !snapshot.metaRead ? 'disabled' : metaResult === 'verified' && !snapshot.metaReadVerified ? 'unverified' : metaResult;
  return { meta: outcome, ads, gsc, ga4, refreshed, snapshot };
}

export async function accessReply(businesses: { id: string; name: string }[], fa: boolean, signal: AbortSignal) {
  const toolkitNames: Record<string, string> = { googleads: 'Google Ads', google_search_console: 'Search Console', google_analytics: 'GA4', googledrive: 'Drive', googlesheets: 'Sheets' };
  const labels: Record<Outcome, string> = fa ? {
    verified: 'بررسی موفق', unverified: 'تأیید نشد', missing: 'حساب یا سایت انتخاب نشده', unknown: 'دسترسی پروژه نامشخص', disabled: 'خواندن غیرفعال است',
  } : {
    verified: 'check passed', unverified: 'could not verify', missing: 'no target selected', unknown: 'project access unknown', disabled: 'reading disabled',
  };
  const lines: string[] = [];
  for (let i=0; i<businesses.length; i+=3) {
    signal.throwIfAborted();
    lines.push(...await Promise.all(businesses.slice(i,i+3).map(async b => {
      const title = '**' + b.name.replace(/[\\`*_\[\]<>#!]/g, '\\$&') + '**';
      const result = await verifyAccess(workspace(b.id)!, signal).catch(() => null);
      if (!result) return title + ' · ' + labels.unverified;
      const s = result.snapshot;
      const connector = result.refreshed === false ? labels.unverified : s.composio === 'project'
        ? (result.refreshed ? fa ? 'فهرست حساب‌ها بررسی شد' : 'accounts checked' : fa ? 'در پروژه ثبت شده' : 'saved in project')
        : s.composio === 'connector_seen' ? (fa ? 'کانکتور پیدا شد، دسترسی پروژه تأیید نشده' : 'connector found, project access unverified')
        : (fa ? 'اتصالی در پروژه پیدا نشد' : 'no project connection found');
      return [title,
        '- Composio · ' + connector + (s.tools.length && result.refreshed ? ' · ' + s.tools.map(k => toolkitNames[k]).join(', ') : ''),
        '- Google Ads · ' + labels[result.ads],
        '- Search Console · ' + labels[result.gsc],
        '- GA4 · ' + labels[result.ga4],
        '- CRM · ' + (s.crm ? s.crm.provider+' · '+(fa?'آخرین تأیید هویت حساب ':'identity checked ')+s.crm.checkedAt.slice(0,10) : (fa?'اتصال تأیید نشده':'no verified account')),
        '- Meta Ads · ' + (s.meta === 'not_configured' ? (fa ? 'اتصال ثبت نشده' : 'no connector') : labels[result.meta]),
      ].join('\n');
    })));
  }
  return [fa ? 'وضعیت دسترسی خواندن در پنل' : 'Read access in this panel', ...lines].join('\n\n');
}
