import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { all, kvGet, kvSet, SECRETS_DIR, workspace } from './db.ts';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { callComposioConnect, connectAuthorization, connectBorrowers, connectOwners, removeConnectAuthorization, providerMessage, runComposioReads, runComposioTool, saveConnectAccounts, shareConnectAuthorization } from './composio-connect.ts';

export const SETUP_TARGETS = ['google-ads', 'meta-ads', 'ga4', 'gsc', 'composio', 'crm', 'tracking', 'chatgpt', 'claude',
  'openai', 'gemini', 'openrouter', 'custom', 'models', 'schedule', 'workspace', 'check', 'directory', 'approvals', 'reports', 'activity', 'phone', 'other', 'profile'] as const;
export type SetupTarget = typeof SETUP_TARGETS[number];
const setupNames: [SetupTarget, RegExp, string, string][] = [
  ['google-ads', /google\s*ads|گوگل\s*اد[زس]/i, 'Google Ads', 'گوگل ادز'],
  ['meta-ads', /\bmeta(?:\s*ads)?\b|facebook\s*ads|متا/i, 'Meta Ads', 'متا ادز'],
  ['ga4', /\bga4\b|google analytics|گوگل\s*آنالیتیکس|آنالیتیکس/i, 'GA4', 'GA4'],
  ['gsc', /\bgsc\b|search console|سرچ\s*کنسول/i, 'Search Console', 'سرچ کنسول'],
  ['composio', /composio|ک(?:ا)?مپوزیو|کامپوسیو|google\s*(?:drive|sheets)|گوگل\s*(?:درایو|شیت)|شیت\s*گوگل/i, 'Composio', 'Composio'],
  ['tracking', /event tracking|conversion tracking|tag assistant|ایونت\s*ترکینگ|ردیابی\s*رویداد/i, 'browser event tracking', 'ردیابی رویدادهای مرورگر'],
  ['chatgpt', /chat\s*gpt|چت\s*جی\s*پی\s*تی/i, 'ChatGPT', 'ChatGPT'],
  ['claude', /\bclaude\b|(?:کلاد|کلود)/i, 'Claude', 'Claude'],
  ['openai', /\bopen\s*ai\b|اوپن\s*(?:ای|اِی|آی)/i, 'OpenAI', 'OpenAI'],
  ['gemini', /\bgemini\b|ج[یي]?م[یي]?ن(?:ای|ی)/i, 'Gemini', 'Gemini'],
  ['openrouter', /\bopen\s*router\b|اوپن\s*روتر/i, 'OpenRouter', 'OpenRouter'],
  ['custom', /\b(?:custom api|api gateway|compatible api)\b|(?:ای پی آی|api)\s*سفارشی|کاستوم/i, 'Custom API', 'API سفارشی'],
  ['models', /\b(?:agency model|model provider|AI model)\b|مدل\s*(?:آژانس|هوش مصنوعی)/i, 'the agency model', 'مدل آژانس'],
  ['phone', /\b(?:telegram|phone notifications?)\b|تلگرام|اعلان.{0,12}تلفن/i, 'phone notifications', 'اعلان‌های تلفن'],
  ['other', /\b(?:MCP connector|data source)\b|کانکتور\s*MCP|منبع\s*داده/i, 'an additional data source', 'منبع داده'],
];

/** Words about the advertising itself. A message with one of these asks for work, not for a connection. */
const AD_WORK = /\b(?:campaigns?|ad ?sets?|ad ?groups?|landing|keywords?|search terms?|leads?|conversions?|budget|cpa|roas)\b|کمپین|اد\s*ست|اد\s*گروپ|لندینگ|صفحه.{0,3}فرود|کلمه|عبارت|لید|بودجه|آگهی/i;

export function credentialSetup(text: string): SetupTarget | null {
  if (/\bsk-or-v1-[\w-]{16,}/.test(text)) return 'openrouter';
  if (/\bsk-ant-[\w-]{16,}/.test(text)) return 'claude';
  if (/\bsk-(?:proj-|svcacct-)?[\w-]{24,}/.test(text)) return 'openai';
  if (/\bAIza[\w-]{30,}/.test(text)) return /maps|analytics|search console|درایو|سرچ کنسول/i.test(text) ? 'directory' : 'gemini';
  if (!/(?:(?:\b(?:api[_ -]?key|client[_ -]?secret|access[_ -]?token|password|authorization)|کلید\s*(?:API|ای\s*پی\s*آی)|رمز\s*عبور|توکن\s*دسترسی)\s*[:=]\s*["']?[^\s"']{12,}|\bbearer\s+[\w.~-]{20,}|-----BEGIN (?:[A-Z]+ )?PRIVATE KEY-----|:\/\/[^\s/:]+:[^\s/@]+@|[?&](?:access_token|api_key|client_secret)=[^\s&]{12,})/i.test(text)) return null;
  return quickSetup(text)?.target ?? 'directory';
}

export function quickSetup(message: string): { target: SetupTarget; message: string; toolkit?: ComposioToolkit; crm?: string } | null {
  const text = message.replaceAll('\u200c', ' ');
  if (text.length > 260 || /and then|after that|و بعد|بعدش/i.test(text)) return null;
  const command = text.trim().replace(/\p{M}/gu, '').replace(/[.!?؟]+$/, '');
  const crm = /\b(?:go\s*)?high\s*level\b|\bghl\b|های\s*لول/i.test(command) ? 'highlevel_mcp'
    : /hub\s*spot|هاب\s*اسپات/i.test(command) ? 'hubspot'
    : /sales\s*force|سیلز\s*فورس/i.test(command) ? 'salesforce' : '';
  if ((crm || /\bcrm\b|سی\s*آر\s*ام|سی\s*ار\s*ام/i.test(command)) &&
    /\b(?:connect|reconnect|link|setup|set up|authorize|sign in|connections?|status|crm only)\b|اتصال|وصل|متصل|کانکت|راه\s*اندازی|دسترسی|وضعیت/i.test(command))
    return {target:'crm',crm,message:/[\u0600-\u06ff]/.test(command) ? 'حساب CRM این کسب‌وکار را انتخاب و بررسی کن. اطلاعات ورود را فقط در صفحهٔ سرویس وارد کن.' : 'Verify the CRM account for this business. Enter credentials only on the provider’s page.'};
  if(/(?:راه[‌ ]?اندازی|آماده سازی|شروع|آن‌بورد|تنظیم).{0,14}(?:بیزینس|کسب[‌ ]?و[‌ ]?کار|پروژه)|مدیریت (?:مستقل )?شبانه[‌ ]?روزی|۲۴ ساعته|24\/7|onboard|set ?up (?:my |this |our |the |a |new )*(?:business|company)\b|^(?:این |همین )?(?:بیزینس|کسب ?و ?کار|پروژه)(?:م| من| ما)?(?: رو| را)? (?:راه ?اندازی|آماده) کن$/i.test(command))
    return {target:'directory',message:/[\u0600-\u06ff]/.test(command)?'با وضعیت همین پروژه شروع کنیم. مدل، منبع داده و هدف را بررسی کن و بعد پایش را زمان‌بندی کن.':'Start with this project’s model, data sources and goal. Then schedule monitoring.'};
  const cards = [
    ['approvals', /^(?:pending approvals|(?:show|review|open) (?:my |the )?(?:pending |advertising )?(?:approvals|decisions)|what(?:'s| is) (?:waiting for my approval|pending approval)|چه چیزی منتظر تأیید (?:من )?است|چه چیزی منتظر تاییده|چه (?:چیزی|کارهایی) باید تایید کنم|(?:تأیید|تایید) ?ها را نشان بده|تصمیم های تبلیغاتی را نشان بده)$/i, 'Review this business’s decisions here.', 'تصمیم‌های این کسب‌وکار را همین‌جا بررسی کن.'],
    ['reports', /^(?:(?:show|open|list) (?:the |my )?(?:latest |recent )?reports?|(?:latest|recent) reports|آخرین گزارش ?ها(?:ی من)?(?: (?:را|رو) (?:نشان بده|نشون بده|باز کن))?|گزارش(?: های)? (?:اخیر|آخر|جدید)(?: (?:را|رو) (?:نشان بده|باز کن))?|گزارش ها (?:رو|را) نشان بده)$/i, 'Here are the latest reports for this business.', 'آخرین گزارش‌های این کسب‌وکار را همین‌جا ببین.'],
    ['activity', /^(?:(?:show|open|list) (?:the |my )?(?:active |recent )?(?:jobs|runs|activity)|کارهای (?:در حال اجرا|فعال)(?: (?:را|رو) نشان بده)?|فعالیت ها (?:را|رو) نشان بده)$/i, 'Here are the latest runs for this business.', 'اجرای کارهای این کسب‌وکار را همین‌جا دنبال کن.'],
    ['check', /^(?:check(?: my| the| all)? connections|(?:run|verify) (?:live |account )?checks|آزمایش (?:همه )?اتصال ها|اتصال ها (?:را|رو) (?:چک|بررسی|آزمایش) کن|اتصالها (?:را|رو) چک کن)$/i, 'Run a read-only account check from this chat.', 'بررسی خواندنی اتصال‌ها را از همین گفت‌وگو اجرا کن.'],
    ['directory', /^(?:show (?:my |the )?connections|open connections|(?:manage|configure|set up) (?:my |the )?connections|اتصال ها (?:رو|را) (?:باز کن|نشان بده)|تنظیمات اتصال ها)$/i, 'Choose an account or service to set up here.', 'حساب یا سرویسی را انتخاب کن تا همین‌جا تنظیمش کنی.'],
  ] as const;
  const card = cards.find(([, pattern]) => pattern.test(command));
  if (card) return { target: card[0], message: /[\u0600-\u06ff]/.test(text) ? card[3] : card[2] };
  if (!/\b(connect|reconnect|link|set\s*up|configure|sign\s*in|authorize)\b|وصل|راه\s*اندازی|متصل|کانکت|دسترسی\s*بده/i.test(text)) return null;
  const matches = setupNames.filter(([, pattern]) => pattern.test(text));
  if (matches.some(([target]) => target === 'meta-ads' || target === 'google-ads') &&
      AD_WORK.test(text)) return null;
  if (!matches.length && /^(?:(?:which|what) accounts? should I connect|چه حساب(?: هایی)? (?:را |رو )?(?:باید )?وصل کنم)[؟?]?$/i.test(text.trim())) return {
    target: 'directory',
    message: /[\u0600-\u06ff]/.test(text)
      ? 'برای شروع یک مدل هوش مصنوعی وصل کنید. بعد، حساب‌هایی را اضافه کنید که برای کارتان لازم‌اند. مثلاً برای سئو، نشانی سایت و سرچ کنسول را ثبت کنید. اگر می‌خواهید از همین چت ادامه بدهید، نام سرویس را بگویید.'
      : 'Connect an agency model first. Add the accounts your work needs. For SEO, start with the website and Search Console. To continue here, tell me which service you want to connect.',
  };
  if (matches.length > 1 && matches.every(([target]) => ['google-ads', 'gsc', 'ga4', 'composio'].includes(target))) return {
    target: 'composio', message: /[\u0600-\u06ff]/.test(text) ? 'حساب‌های گوگل این پروژه را از کارت Composio وصل کنید.' : 'Connect this project’s Google accounts through Composio.',
  };
  if (matches.length === 2 && matches.every(([target]) => target === 'chatgpt' || target === 'claude')) return {
    target: 'models', message: /[\u0600-\u06ff]/.test(text) ? 'برای اتصال هر حساب، دکمهٔ ورود همان سرویس را بزنید.' : 'Use the sign-in button for each account.',
  };
  if (matches.length > 1 && matches.every(([target]) => ['chatgpt', 'openai', 'claude', 'gemini', 'openrouter', 'custom', 'models'].includes(target))) return {
    target: 'models', message: /[\u0600-\u06ff]/.test(text) ? 'اتصال مدل‌ها را از همین کارت تنظیم کن.' : 'Set up the model connections here.',
  };
  if (matches.length > 1) return {
    target: 'directory',
    message: /[\u0600-\u06ff]/.test(text) ? 'سرویس‌ها را از همین کارت یکی‌یکی وصل کن.' : 'Connect each service using the controls below.',
  };
  if(!matches.length && /^(?:please )?(?:connect|link|set up|configure)\s+[\p{L}\d _-]{2,46}$|^[\p{L}\d ‌_-]{2,55}(?:وصل کن|متصل کن|کانکت کن)$/iu.test(command)
    && !/campaign|کمپین|بودجه|budget|tracking|conversion|publish|فعال کن/i.test(command))
    return {target:'directory', message:/[\u0600-\u06ff]/.test(command)?'اتصال اختصاصی این سرویس را نمی‌شناسم. سرویس‌های موجود را بررسی کن. اگر سرویس تو MCP دارد، گزینهٔ اتصال‌های دیگر را انتخاب کن. رمز یا کلید را در چت نفرست.':'Check the available services first. For a service with a supported MCP connector choose Additional connectors. Keep credentials out of chat.'};
  if (matches.length !== 1) return null;
  const [target, , english, persian] = matches[0];
  const drive = /google\s*drive|گوگل\s*درایو/i.test(text);
  const sheets = /google\s*sheets|(?:گوگل\s*شیت|شیت\s*گوگل)/i.test(text);
  return {
    target,
    toolkit: target === 'composio' ? (drive !== sheets ? (drive ? 'googledrive' : 'googlesheets') : undefined)
      : isComposioTarget(target) ? targetToolkits[target] : undefined,
    message: /[\u0600-\u06ff]/.test(text)
      ? `از همین کارت می‌توانید راه‌اندازی ${persian} را شروع کنید. اگر سرویس اجازه بخواهد، آن را در صفحهٔ رسمی خودش تأیید کنید.`
      : `Start setting up ${english} below. If the provider asks for permission, review it on its sign-in page.`,
  };
}

type ComposioEndpoint = { url: string; headers: Record<string, string> };
type SavedComposio = ComposioEndpoint & { sessionId?: string; connected?: ComposioToolkit[] };
const composioFile = (wsId: string) => join(SECRETS_DIR, `composio-${encodeURIComponent(wsId)}.json`);

function savedComposio(wsId: string): SavedComposio | null {
  const file = composioFile(wsId);
  return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : null;
}

export function composioEndpoint(wsId: string): ComposioEndpoint | null {
  const saved = savedComposio(wsId);
  if (!saved || (saved.sessionId && !saved.connected?.length)) return null;
  return { url: saved.url, headers: saved.sessionId ? { 'x-api-key': composioKey() } : saved.headers };
}

function mcpUrl(rawUrl: string) {
  let url: URL;
  try { url = new URL(rawUrl); } catch { throw new Error('Composio returned an invalid session URL.'); }
  if (url.protocol !== 'https:' || !['app.composio.dev', 'backend.composio.dev', 'mcp.composio.dev'].includes(url.hostname) || url.username || url.password || url.port) {
    throw new Error('Use the HTTPS MCP URL issued by Composio.');
  }
  if (!/\/(?:mcp|mcp\/[^/]+)(?:\/|$)/.test(url.pathname)) throw new Error('Use the session’s MCP URL.');
  return url.href;
}

function writeComposio(wsId: string, saved: SavedComposio) {
  const file = composioFile(wsId);
  mkdirSync(SECRETS_DIR, { recursive: true });
  const temporary = `${file}.tmp`;
  writeFileSync(temporary, JSON.stringify(saved), { mode: 0o600 });
  renameSync(temporary, file);
}

export function saveComposio(wsId: string, rawUrl: string, headerName: string, headerValue: string) {
  if (Boolean(headerName) !== Boolean(headerValue) || (headerName && !/^(x-api-key|authorization|x-composio-[a-z0-9-]+)$/i.test(headerName)) || /[\r\n]/.test(headerValue)) {
    throw new Error('Enter the optional header name and value supplied with your session.');
  }
  writeComposio(wsId, { url: mcpUrl(rawUrl), headers: headerName ? { [headerName]: headerValue } : {} });
}

export const removeComposio = (wsId: string) => {
  rmSync(composioFile(wsId), { force: true });
  removeConnectAuthorization(wsId);
};

export function includeComposio(wsId: string) {
  const connection = composioEndpoint(wsId);
  return connection ? { composio: { type: 'http' as const, ...connection } } : {};
}

export const COMPOSIO_TOOLS = {
  sites: 'GOOGLE_SEARCH_CONSOLE_LIST_SITES', search: 'GOOGLE_SEARCH_CONSOLE_SEARCH_ANALYTICS_QUERY',
  inspect: 'GOOGLE_SEARCH_CONSOLE_INSPECT_URL', sitemaps: 'GOOGLE_SEARCH_CONSOLE_LIST_SITEMAPS',
  driveMeta: 'GOOGLEDRIVE_GET_FILE_METADATA', driveList: 'GOOGLEDRIVE_FIND_FILE', driveDownload: 'GOOGLEDRIVE_DOWNLOAD_FILE',
  sheetsInfo: 'GOOGLESHEETS_GET_SPREADSHEET_INFO',
  analytics: 'GOOGLE_ANALYTICS_RUN_REPORT', ads: 'GOOGLEADS_SEARCH_GAQL',
} as const;

const toolkitTools = {
  googledrive: [COMPOSIO_TOOLS.driveMeta, COMPOSIO_TOOLS.driveList, COMPOSIO_TOOLS.driveDownload],
  googlesheets: [COMPOSIO_TOOLS.sheetsInfo],
  googleads: ['GOOGLEADS_LIST_ACCESSIBLE_CUSTOMERS', 'GOOGLEADS_LIST_SUB_ACCOUNTS', COMPOSIO_TOOLS.ads],
  google_search_console: [COMPOSIO_TOOLS.sites, COMPOSIO_TOOLS.search, COMPOSIO_TOOLS.inspect, COMPOSIO_TOOLS.sitemaps],
  google_analytics: ['GOOGLE_ANALYTICS_LIST_ACCOUNT_SUMMARIES', 'GOOGLE_ANALYTICS_LIST_PROPERTIES_FILTERED', COMPOSIO_TOOLS.analytics],
};
export type ComposioToolkit = keyof typeof toolkitTools;
export const COMPOSIO_TARGETS = ['composio', 'google-ads', 'gsc', 'ga4'] as const;
export const isComposioTarget = (value: unknown): value is typeof COMPOSIO_TARGETS[number] =>
  COMPOSIO_TARGETS.some(target => target === value);
export const targetToolkits = { 'google-ads': 'googleads', gsc: 'google_search_console', ga4: 'google_analytics' } as const;
export const toolkitNames: Record<ComposioToolkit, string> = {
  googledrive: 'Google Drive', googlesheets: 'Google Sheets', googleads: 'Google Ads',
  google_search_console: 'Search Console', google_analytics: 'Google Analytics 4',
};
export const isComposioToolkit = (value: unknown): value is ComposioToolkit =>
  typeof value === 'string' && Object.hasOwn(toolkitTools, value);

function composioKey() {
  const fromEnv = process.env.COMPOSIO_API_KEY?.trim();
  const file = join(SECRETS_DIR, 'composio-api-key');
  return fromEnv || (existsSync(file) ? readFileSync(file, 'utf8').trim() : '');
}

type Logins = Partial<Record<string, { active: number; expired: number }>>;
/** How many sign-ins Composio listed for each service at the last look, so the panel can say why a service is not usable. */
const loginsKey = (wsId: string) => `google_logins_${wsId}`;
export const googleLogins = (wsId: string, toolkit: string) => kvGet<Logins>(loginsKey(wsId), {})[toolkit] ?? { active: 0, expired: 0 };
/** A provider that refuses is an answer. Anything else, such as a timeout, says nothing about the account. */
const refusal = (error: unknown) => /permission|denied|forbidden|not.?enabled|not.?found|unauthori[sz]ed|invalid|revoked|expired|deactivated/i.test(String((error as Error)?.message ?? error));
/** The Google Ads customer chosen for this business, or an empty text. */
const adsCustomer = (wsId: string) => {
  const id = String(workspace(wsId)?.settings?.google_ads_customer_id ?? '').replace(/[- ]/g, '');
  return /^\d{10}$/.test(id) ? id : '';
};

export function composioSetupStatus(wsId: string) {
  const saved = savedComposio(wsId);
  const oauth = connectAuthorization(wsId);
  const name = (id: string) => workspace(id)?.name as string | undefined;
  const chooseAds = !!oauth && !adsCustomer(wsId) && googleLogins(wsId, 'googleads').active > 0;
  return { needsSignIn: !oauth && (!saved || (!!saved.sessionId && !composioKey())), oauthConnected: !!oauth,
    sharedFrom: oauth?.from ? name(oauth.from) ?? '' : null,
    available: oauth ? [] : connectOwners().filter(id => id !== wsId && name(id)).map(id => ({ id, name: name(id)! })),
    legacy: !!saved && !saved.sessionId && !oauth,
    /** Google Ads is signed in, and only the choice of this business's account is missing. A new sign-in link would not help. */
    chooseAds,
    connected: oauth ? Object.keys(oauth.accounts).filter(isComposioToolkit) : saved?.connected ?? [] };
}

export function composioGuidance(wsId: string, fa: boolean, toolkit?: ComposioToolkit) {
  const { needsSignIn, legacy, connected } = composioSetupStatus(wsId);
  if (legacy) return fa ? 'این پروژه از اتصال قبلی Composio استفاده می‌کند. با «بررسی اتصال» وضعیتش را همین‌جا بررسی کن.'
    : 'This project uses an existing Composio session. Use Check connection here to verify it.';
  if (needsSignIn) return fa
    ? '«ورود به Composio» را بزن و در مرورگر همان حسابی را تأیید کن که Drive را به آن وصل کردی. پنل بعد از برگشت، اتصال‌های همان حساب را بررسی می‌کند.'
    : 'Open Sign in to Composio below and approve the account you connected to Google Drive. The panel checks your existing connections when you return.';
  const name = toolkit ? toolkitNames[toolkit] : '';
  if (toolkit && connected.includes(toolkit)) return fa
    ? `حساب ${name} برای این پروژه متصل است. اگر فایلی باز نمی‌شود، حساب متصل باید اجازهٔ دیدن همان فایل را داشته باشد.`
    : `${name} is connected for this project. For a file that fails to open, check that this account can view it.`;
  return fa ? `از کارت همین پیام ${name || 'سرویس گوگل'} را انتخاب کن، لینک ورود را باز کن و حساب را تأیید کن. وضعیت اتصال همین‌جا به‌روز می‌شود.`
    : `Choose ${name || 'a Google service'} below, open the sign-in link and approve the account. The card updates here after authorization.`;
}

export function composioHelpRequest(message: string, previous?: { setup?: unknown; toolkit?: unknown }) {
  const text = message.replaceAll('\u200c', ' ');
  const support = /مدیر\s*پنل|سمت\s*سرور|روی\s*سرور|\b(?:administrator|project key|server setup)\b/i.test(text);
  const question = /چرا|یعنی\s*(?:چی|چه)|چطوری|چگونه|چ[یه]\s*کار\s*کنم|چیکار\s*کنم|راهنمایی|خودت\s*(?:انجام|حل)|وصله|فعال\s*شده|\b(?:why|how|what does|troubleshoot|status|help|is .*connected|fix)\b/i.test(text);
  const google = setupNames.find(([target, pattern]) => isComposioTarget(target) && pattern.test(text));
  const followUp = isComposioTarget(previous?.setup) && /^(?:(?:خب|حالا|الان)\s+)*(?:یعنی\s*(?:چی|چه)|چرا[؟?\s]*$|چ[هی]?\s*کار\s*کنم|چیکار\s*کنم|خودت\s*(?:انجام|حل)|what does that mean|why[?\s]*$|fix it|how do i (?:do|fix) (?:it|that))/i.test(text);
  // "What should we do" about spend or searches is work for the team. Only a question about access is about the connection.
  const access = google?.[0] === 'composio' || !AD_WORK.test(text) && /وصل|متصل|اتصال|کانکت|دسترسی|ورود|لاگین|فعال|باز ?نمی|\b(?:connect\w*|access|sign(?:ed)?[ -]?in|log[ -]?in|permission|authori[sz]\w*|link|set ?up|enable\w*|troubleshoot|api|token|error)\b/i.test(text);
  if (!(google && (support || question && access)) && !(isComposioTarget(previous?.setup) && (support || followUp))) return null;
  const target = google?.[0] ?? previous?.setup;
  const toolkit = isComposioTarget(target) && target !== 'composio' ? targetToolkits[target]
    : /google\s*sheets|گوگل\s*شیت|شیت\s*گوگل/i.test(text) ? 'googlesheets'
    : /google\s*drive|گوگل\s*درایو/i.test(text) ? 'googledrive'
    : isComposioToolkit(previous?.toolkit) ? previous.toolkit : undefined;
  return { target: 'composio' as const, toolkit };
}

export function composioToolkitReady(wsId: string, toolkit: ComposioToolkit) {
  const oauth = connectAuthorization(wsId);
  if (oauth) return !!oauth.accounts[toolkit];
  const saved = savedComposio(wsId);
  return saved?.sessionId ? !!composioKey() && saved.connected?.includes(toolkit) === true : null;
}

type SessionResponse = { session_id: string; mcp: { url: string } };
type ToolkitsResponse = { items: { slug: string; connected_account?: { status: string } }[] };
type LinkResponse = { redirect_url: string };
const routerPath = '/tool_router/session';

async function composioRequest<T>(path: string, body?: unknown): Promise<T> {
  const key = composioKey();
  if (!key) throw new Error('The panel administrator needs to configure the Composio integration.');
  const response = await fetch(`https://backend.composio.dev/api/v3.1${path}`, {
    method: body ? 'POST' : 'GET',
    headers: { 'x-api-key': key, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    redirect: 'error',
    signal: AbortSignal.timeout(15_000),
  }).catch(() => { throw new Error('The panel could not reach Composio. Try again.'); });
  if (!response.ok) throw new Error(`Composio could not complete the request (HTTP ${response.status}).`);
  return response.json();
}

const accountRefreshes = new Map<string, Promise<boolean>>();

export function refreshComposioAccounts(wsId: string) {
  const pending = accountRefreshes.get(wsId);
  if (pending) return pending;
  const refresh = readComposioAccounts(wsId).finally(() => accountRefreshes.delete(wsId));
  accountRefreshes.set(wsId, refresh);
  return refresh;
}

async function readComposioAccounts(wsId: string) {
  const oauth = connectAuthorization(wsId);
  if (oauth) {
    const data = await callComposioConnect(wsId, 'COMPOSIO_MANAGE_CONNECTIONS', {
      toolkits: Object.keys(toolkitTools).map(name => ({ name, action: 'list' })),
    });
    if (!data.results || typeof data.results !== 'object') throw new Error('Composio did not return account status.');
    const accounts: Record<string, string> = {}, logins: Logins = {};
    for (const slug of Object.keys(toolkitTools)) {
      const entries: { id?: string; status?: string; is_default?: boolean }[] = data.results[slug]?.accounts ?? [];
      const active = entries.filter(account => account.status?.toLowerCase() === 'active' && account.id);
      logins[slug] = { active: active.length, expired: entries.filter(a => /expired|failed|inactive|revoked/i.test(a.status ?? '')).length };
      const before = oauth.accounts[slug];
      // A shared Google Ads default may belong to a different business. Match the exact project customer.
      if (slug === 'googleads' && (active.length > 1 || (oauth.from && active.length))) {
        const customer = () => String(workspace(wsId)?.settings?.google_ads_customer_id ?? '').replace(/[- ]/g, '');
        const expected = customer();
        if (!/^\d{10}$/.test(expected)) continue;
        const matches: string[] = [];
        let unsure = false;
        for (const candidate of active) {
          if (connectAuthorization(wsId)?.id !== oauth.id || customer() !== expected) return false;
          const data = await runComposioTool(wsId, { tool_slug: COMPOSIO_TOOLS.ads, account: candidate.id!,
            arguments: { customer_id: expected, query: 'SELECT customer.id, campaign.id FROM campaign LIMIT 1' } }).catch(error => { if (candidate.id === before && !refusal(error)) unsure = true; return null; });
          const result = data?.results?.[0];
          const response = result?.response ?? result;
          if (!response || result.error || result.successful === false || response.error || response.successful === false) continue;
          const row=(response.data??response)?.results?.[0];
          // An account without campaigns answers with no rows. Its own record then proves the access; a manager account does not count.
          if (row ? row.campaign?.id && String(row.customer?.id) === expected
            : (await readAdsCustomers(wsId, [{ login: candidate.id!, id: expected }]).catch(() => [])).length) matches.push(candidate.id!);
        }
        if (customer() !== expected) return false;
        // A passing failure must not turn a working account into a missing one.
        if (unsure) matches.push(before!);
        if (matches.length === 1) accounts[slug] = matches[0];
        else if(matches.length>1){
          // Only a previously selected or explicit default login that proved this exact customer.
          const fallback=active.find(a=>a.is_default&&matches.includes(a.id!))?.id;
          const preferred=matches.includes(oauth.accounts[slug])?oauth.accounts[slug]:fallback;
          if(preferred) accounts[slug]=preferred;
        }
        continue;
      }
      // With another business's sign-in, a service is used only when it reaches the exact property chosen here.
      if (oauth.from) {
        for (const account of active.sort((a, b) => Number(!!b.is_default) - Number(!!a.is_default))) {
          if (!await reachesProperty(wsId, slug, account.id!)) continue;
          accounts[slug] = account.id!;
          break;
        }
        continue;
      }
      const chosen = active.find(account => account.is_default) ?? active[0];
      let selected = chosen;
      // Several sign-ins: the one that opens the property chosen here, not simply the default.
      if (active.length > 1) for (const account of [...active].sort((a, b) => Number(b.id === before) - Number(a.id === before) || Number(b === chosen) - Number(a === chosen))) {
        if (await reachesProperty(wsId, slug, account.id!)) { selected = account; break; }
      }
      if (selected?.id) accounts[slug] = selected.id;
    }
    kvSet(loginsKey(wsId), logins);
    return saveConnectAccounts(wsId, oauth.id, accounts);
  }
  const saved = savedComposio(wsId);
  if (!saved?.sessionId) return false;
  const { items } = await composioRequest<ToolkitsResponse>(`${routerPath}/${saved.sessionId}/toolkits?limit=50`);
  const connected = Object.keys(toolkitTools).filter((slug): slug is ComposioToolkit =>
    isComposioToolkit(slug) && items.some(item => item.slug === slug && item.connected_account?.status === 'ACTIVE'));
  const latest = savedComposio(wsId);
  if (latest?.sessionId !== saved.sessionId || JSON.stringify(latest.connected) === JSON.stringify(connected)) return false;
  writeComposio(wsId, { ...latest, connected });
  return true;
}

type AdsCustomer = { id: string; login: string; name: string };
/** Which of these customers each sign-in really opens. Google also lists customers a sign-in is then refused, so each one is read. */
async function readAdsCustomers(via: string, wanted: { login: string; id: string }[]): Promise<AdsCustomer[]> {
  const read = async (list: { login: string; id: string }[], query: string) => {
    const answers: any[] = [];
    for (let i = 0; i < list.length; i += 20) answers.push(...await runComposioReads(via, list.slice(i, i + 20).map(c => ({ tool_slug: COMPOSIO_TOOLS.ads, account: c.login, arguments: { customer_id: c.id, query } }))));
    return answers.map(a => a instanceof Error ? null : a?.results?.[0] ?? null);
  };
  const rows = await read(wanted, 'SELECT customer.id, customer.descriptive_name, customer.manager FROM customer LIMIT 1');
  const open = wanted.flatMap((c, i) => String(rows[i]?.customer?.id) === c.id && !rows[i].customer.manager
    ? [{ ...c, name: String(rows[i].customer.descriptiveName ?? '').trim() }] : []);
  // Many accounts were never given a name. The website their ads open tells the owner which business it is.
  const unnamed = open.filter(c => !c.name);
  if (unnamed.length) {
    const ads = await read(unnamed, 'SELECT ad_group_ad.ad.final_urls FROM ad_group_ad LIMIT 1').catch(() => []);
    unnamed.forEach((c, i) => { c.name = URL.parse(ads[i]?.adGroupAd?.ad?.finalUrls?.[0] ?? '')?.hostname.replace(/^www\./, '') ?? ''; });
  }
  return open;
}

export type AdsAccount = { id: string; name: string; alias: string; login: string; taken: boolean };
const MAX_ADS_ACCOUNTS = 60;
/** Google Ads accounts the existing sign-ins can open, those no other business uses first. Empty when one is already chosen. */
export async function googleAdsAccounts(wsId: string, via = wsId): Promise<AdsAccount[]> {
  if (!connectAuthorization(via) || adsCustomer(wsId)) return [];
  const data = await callComposioConnect(via, 'COMPOSIO_MANAGE_CONNECTIONS', { toolkits: [{ name: 'googleads', action: 'list' }] });
  const logins = ((data.results?.googleads?.accounts ?? []) as { id?: string; alias?: string; status?: string; is_default?: boolean }[])
    .filter(a => a.id && a.status?.toLowerCase() === 'active').sort((a, b) => Number(!!b.is_default) - Number(!!a.is_default));
  if (!logins.length) return [];
  const each = async (tool_slug: string, list: { login: string; id?: string }[]) => list.length
    ? await runComposioReads(via, list.slice(0, 40).map(c => ({ tool_slug, account: c.login, arguments: c.id ? { customer_id: c.id } : {} }))) : [];
  const listed = await each('GOOGLEADS_LIST_ACCESSIBLE_CUSTOMERS', logins.map(l => ({ login: l.id! })));
  const direct = logins.flatMap((l, i) => ((listed[i] instanceof Error ? [] : listed[i]?.resourceNames ?? []) as string[])
    .flatMap(name => /^customers\/(\d{10})$/.exec(name)?.[1] ?? []).map(id => ({ login: l.id!, id })));
  // Accounts under a manager account are only found through it.
  const children = await each('GOOGLEADS_LIST_SUB_ACCOUNTS', direct).catch(() => []);
  const wanted = [...direct, ...children.flatMap((c, i) => c instanceof Error ? [] : ((c?.sub_accounts ?? []) as any[])
    .filter(s => !s.manager && /^\d{10}$/.test(String(s.customer_id))).map(s => ({ login: direct[i].login, id: String(s.customer_id) })))]
    .filter((c, i, list) => list.findIndex(x => x.id === c.id && x.login === c.login) === i).slice(0, MAX_ADS_ACCOUNTS);
  const taken = new Set((all('SELECT id FROM workspaces WHERE id <> ?', wsId) as { id: string }[]).map(row => adsCustomer(row.id)).filter(Boolean));
  const open = await readAdsCustomers(via, wanted);
  const alias = (login: string) => logins.find(l => l.id === login)?.alias?.trim() ?? '';
  return open.filter((c, i) => open.findIndex(x => x.id === c.id) === i)
    .map(c => ({ ...c, name: c.name || alias(c.login) || 'Google Ads', alias: alias(c.login), taken: taken.has(c.id) }))
    .sort((a, b) => Number(a.taken) - Number(b.taken));
}

/** The same accounts through the sign-in of another business of this owner, when this one has none of its own. */
export async function borrowedAdsAccounts(wsId: string) {
  for (const { id } of composioSetupStatus(wsId).available) {
    const accounts = await googleAdsAccounts(wsId, id).catch(() => []);
    // Only accounts nobody uses yet: the other business's own account is no reason to skip the sign-in.
    const free = accounts.filter(a => !a.taken);
    if (free.length) return { from: id, accounts: free };
  }
  return null;
}

/** Keeps the sign-in that opened the chosen account, so several sign-ins that reach it cause no doubt. */
export function useAdsLogin(wsId: string, login: string) {
  const current = connectAuthorization(wsId);
  if (current) saveConnectAccounts(wsId, current.id, { ...current.accounts, googleads: login });
}

async function reachesProperty(wsId: string, slug: string, account: string) {
  const settings = workspace(wsId)?.settings ?? {};
  const site = String(settings.gsc_site ?? ''), property = String(settings.ga4_property ?? '').replace(/^properties\//, '');
  const read = async (tool_slug: string, args: Record<string, unknown>) => {
    const result = (await runComposioTool(wsId, { tool_slug, account, arguments: args }).catch(() => null))?.results?.[0];
    const response = result?.response ?? result;
    return !response || result.error || result.successful === false || response.error || response.successful === false ? null : response.data ?? response;
  };
  if (slug === 'google_search_console' && site) return !!(await read(COMPOSIO_TOOLS.sites, {}))?.siteEntry?.some((s: any) => s.siteUrl === site);
  if (slug === 'google_analytics' && /^\d+$/.test(property)) {
    const data = await read(COMPOSIO_TOOLS.analytics, { property: `properties/${property}`, dateRanges: [{ startDate: '7daysAgo', endDate: 'yesterday' }], metrics: [{ name: 'sessions' }], limit: 1 });
    return Array.isArray(data?.metricHeaders) || Array.isArray(data?.rows);
  }
  return false;
}

/** Uses a sign-in made for another business, only if it reaches an account chosen for this one. */
export async function shareComposio(wsId: string, from: string) {
  if (!composioSetupStatus(wsId).available.some(owner => owner.id === from)) throw new Error('That sign-in is not available for this business.');
  const { google_ads_customer_id, gsc_site, ga4_property } = workspace(wsId)?.settings ?? {};
  if (!google_ads_customer_id && !gsc_site && !ga4_property) throw new Error('Choose this business’s Google Ads customer, Search Console site or GA4 property first.');
  shareConnectAuthorization(wsId, from);
  const id = connectAuthorization(wsId)?.id;
  let failure: unknown;
  try {
    await refreshComposioAccounts(wsId);
    if (Object.keys(connectAuthorization(wsId)?.accounts ?? {}).length) return composioSetupStatus(wsId);
  } catch (error) { failure = error; }
  if (id && connectAuthorization(wsId)?.id === id) removeConnectAuthorization(wsId);
  throw failure ?? new Error('That sign-in does not reach the Google account chosen for this business.');
}

/** After a new sign-in, checks the accounts of the business and of every business that relies on it. */
export async function refreshSignedIn(wsId: string) {
  const checked = await refreshComposioAccounts(wsId).then(() => true, () => false);
  const others = connectBorrowers(wsId).filter(id => workspace(id));
  for (const id of others) await refreshComposioAccounts(id).catch(() => false);
  return { checked, changed: [wsId, ...others] };
}

const linking = new Set<string>();

export async function beginComposioLink(wsId: string, toolkit: ComposioToolkit) {
  if (linking.has(wsId)) throw new Error('This project is already preparing a connection link.');
  linking.add(wsId);
  try {
    if (connectAuthorization(wsId)) {
      const changed = await refreshComposioAccounts(wsId);
      // Signed in already, only the account is not chosen: another link would lead back to the same place.
      const accounts = toolkit === 'googleads' ? await googleAdsAccounts(wsId) : [];
      if (accounts.length) return { connected: false as const, accounts, changed };
      if (connectAuthorization(wsId)?.accounts[toolkit]) return { connected: true as const, changed };
      if (connectAuthorization(wsId)?.from) throw new Error('The shared sign-in does not reach this business’s account for this service. Choose the account, or sign in to Composio for this business.');
      const data = await callComposioConnect(wsId, 'COMPOSIO_MANAGE_CONNECTIONS', { toolkits: [{ name: toolkit, action: 'add' }] });
      return { connected: false as const, url: appLink(data.results?.[toolkit]?.redirect_url), changed };
    }
    let saved = savedComposio(wsId);
    if (saved && !saved.sessionId) throw new Error('This project uses an existing Composio session.');
    if (!saved?.sessionId) {
      const { session_id, mcp } = await composioRequest<SessionResponse>(routerPath, {
        user_id: `agency-os-${wsId}-${randomUUID()}`,
        toolkits: { enable: Object.keys(toolkitTools) },
        tools: Object.fromEntries(Object.entries(toolkitTools).map(([slug, enable]) => [slug, { enable }])),
        preload: { tools: Object.values(toolkitTools).flat() },
        instant: false,
        manage_connections: { enable: false },
        workbench: { enable: false },
        proxy_execute: { enable: false },
      });
      if (!/^trs_[\w-]+$/.test(session_id) || savedComposio(wsId)) throw new Error('The Composio session changed. Try again.');
      saved = { sessionId: session_id, url: mcpUrl(mcp.url), headers: {}, connected: [] };
      writeComposio(wsId, saved);
    }
    const changed = await refreshComposioAccounts(wsId);
    const latest = savedComposio(wsId);
    if (!latest?.sessionId || latest.sessionId !== saved.sessionId) throw new Error('The Composio session changed. Try again.');
    if (latest.connected?.includes(toolkit)) return { connected: true as const, changed };
    const { redirect_url } = await composioRequest<LinkResponse>(`${routerPath}/${latest.sessionId}/link`, { toolkit });
    const url = appLink(redirect_url);
    if (savedComposio(wsId)?.sessionId !== latest.sessionId) throw new Error('The Composio session changed. Try again.');
    return { connected: false as const, url, changed };
  } finally { linking.delete(wsId); }
}

function appLink(value: string) {
  const url = URL.parse(value);
  if (!url || url.protocol !== 'https:' || !['app.composio.dev', 'connect.composio.dev', 'dashboard.composio.dev'].includes(url.host) || url.username || url.password) {
    throw new Error('Composio returned an invalid authorization link.');
  }
  return url.href;
}

async function withComposio<T>(wsId: string, operation: (client: Client, signal: AbortSignal) => Promise<T>) {
  const endpoint = composioEndpoint(wsId);
  if (!endpoint) throw new Error('Add the workspace Composio session from the home page.');
  const signal = AbortSignal.timeout(45_000);
  const client = new Client({ name: 'agency-os', version: '1.0.0' });
  const transport = new StreamableHTTPClientTransport(new URL(endpoint.url), { requestInit: { headers: endpoint.headers, redirect: 'error' } });
  try {
    await client.connect(transport, { signal });
    return await operation(client, signal);
  } catch (error) {
    if (error instanceof Error && error.message.startsWith('Composio could not run ')) throw error;
    throw new Error('The Composio session could not be reached. Check the URL, headers and toolkit access.');
  } finally { await client.close().catch(() => {}); }
}

export async function listComposioTools(wsId: string) {
  if (connectAuthorization(wsId)) {
    await refreshComposioAccounts(wsId);
    return Object.entries(toolkitTools).filter(([slug]) => isComposioToolkit(slug) && composioToolkitReady(wsId, slug)).flatMap(([, tools]) => tools);
  }
  return withComposio(wsId, async (client, signal) => {
    const names: string[] = [];
    let cursor: string | undefined;
    do {
      const page = await client.listTools({ cursor }, { signal });
      names.push(...page.tools.map(tool => tool.name.toUpperCase()));
      cursor = page.nextCursor;
    } while (cursor);
    return names;
  });
}

/** Independent reads of one service in a single request; null when this connection has no grouped requests. */
export async function composioReads(wsId: string, tool: typeof COMPOSIO_TOOLS[keyof typeof COMPOSIO_TOOLS], list: Record<string, unknown>[]) {
  const toolkit = Object.entries(toolkitTools).find(([, names]) => names.some(name => name === tool))?.[0];
  const account = toolkit && connectAuthorization(wsId)?.accounts[toolkit];
  return account ? runComposioReads(wsId, list.map(args => ({ tool_slug: tool, account, arguments: args }))) : null;
}
export async function composioRead(wsId: string, tool: typeof COMPOSIO_TOOLS[keyof typeof COMPOSIO_TOOLS], args: Record<string, unknown> = {}) {
  const oauth = connectAuthorization(wsId);
  if (oauth) {
    const toolkit = Object.entries(toolkitTools).find(([, names]) => names.some(name => name === tool))?.[0];
    const account = toolkit && oauth.accounts[toolkit];
    if (!account) throw new Error('Authorize this Google service in the project.');
    const data = await runComposioTool(wsId, { tool_slug: tool, arguments: args, account }, undefined, true);
    const result = data.results?.[0];
    const response = result?.response ?? result;
    if (!response || result?.error || result?.successful === false || response.successful === false || response.error) {
      const why = providerMessage(result?.error ?? response);
      throw new Error(`Composio could not run ${tool} for the connected account.${why ? ' ' + why : ''}`);
    }
    return response.data ?? response;
  }
  return withComposio(wsId, async (client, signal) => {
    const failed = () => new Error(`Composio could not run ${tool}. Check that the session exposes this tool and that its account is connected.`);
    let result;
    try { result = await client.callTool({ name: tool, arguments: args }, undefined, { signal }); }
    catch { throw failed(); }
    if (result.isError) throw failed();
    let body: any = result.structuredContent;
    if (!body && Array.isArray(result.content)) {
      const text = result.content.find(item => item.type === 'text')?.text;
      if (typeof text === 'string') {
        try { body = JSON.parse(text); } catch { throw failed(); }
      }
    }
    if (!body || typeof body !== 'object' || body.successful === false || body.error) throw failed();
    return body.data ?? body;
  });
}
