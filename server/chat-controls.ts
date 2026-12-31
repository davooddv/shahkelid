// What the owner can do from the chat besides handing over work: look at any slice of the report, stop work,
// change how the panel looks, and tidy the list of conversations.
import { z } from 'zod';
import { all, one, workspace } from './db.ts';
import { cancelRun } from './engine.ts';
import { campaignTotals, filterCampaigns, shift, type CampaignDay } from './performance.ts';
import { campaignDays } from './reporting.ts';

export type Appearance = { language?: 'fa' | 'en'; theme?: 'dark' | 'light' | 'system' };

const plain = (text: string) => text.replace(/[‌‎‏]/g, ' ').replace(/ي/g, 'ی').replace(/ك/g, 'ک').replace(/[.!؟?،,]+/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase();
// Whole-message matches only: “write the ad in English” is work, “switch the panel to English” is a display setting.
const PANEL = '(?:(?:the )?(?:panel|interface|app|platform|پنل|برنامه|پلتفرم|صفحه|محیط|محیط پنل) ?(?:language |زبان )?(?:to |را |رو )?)?';
const LEAD = '(?:(?:please|can you|لطفا|لطفاً|خب|حالا|الان) )*';
const TAIL = '(?: (?:please|mode|theme|کن|کنش|بکن|تغییر بده|عوض کن|شود|بشه|بذار|بزار|بگذار|فعال کن|روشن کن|لطفا|لطفاً))*';
const VERB = '(?:(?:switch|change|set|turn|use|go|make|put)(?: on)?(?: it)? )?(?:to |the |back to )*';
const OBJECT = '(?:(?:theme|colou?rs?|mode|تم|حالت|پوسته|رنگ|رنگ پنل|تم پنل|حالت پنل) (?:to |را |رو |به )?)?';
const full = (words: string) => new RegExp(`^${LEAD}${VERB}${PANEL}${OBJECT}(?:${words})${TAIL}$`, 'i');
const LOOKS: [RegExp, Appearance][] = [
  [full('dark|night|دارک|دارکش|دارک مود|تاریک|تیره|شب'), { theme: 'dark' }],
  [full('light|day|لایت|لایت مود|روشن|روز'), { theme: 'light' }],
  [full('system|match my system|سیستم|مثل سیستم'), { theme: 'system' }],
];
const TONGUE = (words: string) => new RegExp(`^${LEAD}(?:${VERB}(?:the )?(?:panel|interface|app|platform)?(?: ?language)? ?(?:to |in )?(?:${words})|(?:زبان|پنل|زبان پنل|زبان برنامه|برنامه|پلتفرم|زبان پلتفرم)(?: را| رو)?(?: به)? (?:${words}))${TAIL}$`, 'i');
const ENGLISH = TONGUE('english|انگلیسی'), PERSIAN = TONGUE('persian|farsi|فارسی');

/** A message that only asks for another language or colour. Answered at once, without a model. */
export function appearanceRequest(raw: string): Appearance | null {
  const text = plain(raw);
  if (!text || text.length > 70) return null;
  // One bare word is an answer to a question, not a command.
  if (!text.includes(' ') && !/^(?:دارک|لایت)$/.test(text)) return null;
  // “روشن کن” switches something on and “in English” answers a question. Both need the panel or the look named.
  const panel = /panel|interface|\bapp\b|platform|پنل|برنامه|پلتفرم|محیط|صفحه/.test(text);
  const asks = panel || /\b(?:switch|change|set|make|put)\b|کن|تغییر|شود|بشه|بذار|بزار|بگذار/.test(text);
  if (asks && (panel || /language|زبان/.test(text))) {
    if (ENGLISH.test(text)) return { language: 'en' };
    if (PERSIAN.test(text)) return { language: 'fa' };
  }
  if (!panel && !/theme|mode|colou?r|dark|تم|حالت|پوسته|رنگ|دارک|لایت|تاریک|تیره/.test(text)) return null;
  return LOOKS.find(([pattern]) => pattern.test(text))?.[1] ?? null;
}
export function appearanceReply(look: Appearance, fa: boolean) {
  if (look.language) return look.language === 'fa' ? 'زبان پنل فارسی شد.' : 'The panel is now in English.';
  if (look.theme === 'dark') return fa ? 'پنل تیره شد.' : 'Dark mode is on.';
  if (look.theme === 'light') return fa ? 'پنل روشن شد.' : 'Light mode is on.';
  return fa ? 'رنگ پنل از این به بعد مثل سیستم توست.' : 'The panel now follows your system’s colours.';
}

const day = z.iso.date();
export const figuresQuery = {
  by: z.enum(['campaign', 'ad', 'ad_group', 'day', 'platform']),
  days: z.number().int().min(1).max(366).optional(), from: day.optional(), to: day.optional(),
  platform: z.enum(['meta', 'google_ads']).optional(),
  campaign: z.string().trim().min(1).max(160).optional(), ad: z.string().trim().min(1).max(160).optional(),
  status: z.enum(['on', 'off']).optional(),
  sort: z.enum(['spend', 'results', 'cost_per_result', 'clicks', 'ctr']).optional(),
};
type Query = z.infer<z.ZodObject<typeof figuresQuery>>;
const cents = (n: number | null) => n == null ? null : Math.round(n * 100) / 100;

/** The saved daily figures of this business, narrowed the way the Report page's filters narrow them. No provider read. */
export function reportFigures(wsId: string, q: Query) {
  if (!workspace(wsId)) throw new Error('Business not found.');
  const items = q.by === 'ad' || q.by === 'ad_group' || !!q.ad;
  const source: (CampaignDay & { group?: string; parent?: string })[] = items
    ? all(`SELECT day,platform AS channel,ad AS id,name,state,goal,event,currency,spend,impressions,clicks,results,NULL AS value,
        ad_group AS "group",campaign_name AS parent FROM ad_item_daily WHERE workspace_id=? ORDER BY day`, wsId) as any
    : campaignDays(wsId);
  const has = (value: string | undefined, wanted: string) => (value ?? '').toLowerCase().includes(wanted.toLowerCase());
  let rows = source.filter(r => (!q.platform || r.channel === q.platform)
    && (!q.campaign || has(items ? r.parent : r.name, q.campaign) || (!items && r.id === q.campaign)) && (!q.ad || has(r.name, q.ad) || r.id === q.ad));
  if (q.status) rows = filterCampaigns(rows, { campaigns: [], state: q.status, goal: 'all' });
  const every = source.map(r => r.day);
  if (!every.length) return { no_figures: true, note: items ? 'No figures per ad have been collected yet. They come with the daily report update of a connected ad account.' : 'No campaign figures have been collected yet. Connect an ad account or update the report.' };
  const collected = { from: every[0], to: every.at(-1)! };
  const end = q.to ?? collected.to, start = q.from ?? shift(end, 1 - (q.days ?? 30));
  if (start > end) throw new Error('The first day is after the last day.');
  const length = Math.round((Date.parse(end) - Date.parse(start)) / 86400_000) + 1;
  const before = { from: shift(start, -length), to: shift(start, -1) };
  const comparable = collected.from <= before.from;
  // Groups share their ads' figures, so each row is keyed by what the owner asked to see.
  const keyed = rows.map(r => q.by === 'ad_group' ? { ...r, id: `${r.parent}/${r.group || '-'}`, name: r.group || '-' }
    : q.by === 'platform' ? { ...r, id: r.channel, name: r.channel } : r) as typeof rows;
  const parent = new Map(keyed.map(r => [r.channel + r.id, r.parent]));
  const line = (t: ReturnType<typeof campaignTotals>[number]) => ({ spend: cents(t.spend), impressions: t.impressions, clicks: t.clicks, ctr: t.ctr == null ? null : Math.round(t.ctr * 10000) / 10000,
    results: t.results, cost_per_result: cents(t.cpr) });
  const sum = (from: string, to: string) => {
    const list = campaignTotals(rows, from, to), add = (k: 'spend' | 'impressions' | 'clicks') => list.reduce((n, t) => n + t[k], 0);
    const kinds = new Set(list.filter(t => t.results != null).map(t => t.event)), counted = list.filter(t => t.results != null);
    const results = kinds.size === 1 ? counted.reduce((n, t) => n + t.results!, 0) : null;
    return { spend: cents(add('spend')), impressions: add('impressions'), clicks: add('clicks'), results,
      ...(kinds.size > 1 ? { results_note: 'These rows count different results, so they are not added together.' } : {}) };
  };
  const currencies = [...new Set(rows.map(r => r.currency).filter(Boolean))];
  const base = { period: { from: start, to: end, days: length }, currency: currencies.length === 1 ? currencies[0] : currencies, collected,
    ...(rows.length ? {} : { nothing_matched: true }), total: sum(start, end), ...(comparable ? { previous_period: { ...before, ...sum(before.from, before.to) } } : {}) };
  if (q.by === 'day') {
    const daily = new Map<string, { spend: number; impressions: number; clicks: number; results: number | null }>();
    for (const r of rows) if (r.day >= start && r.day <= end) {
      const d = daily.get(r.day) ?? { spend: 0, impressions: 0, clicks: 0, results: null };
      d.spend += r.spend ?? 0; d.impressions += r.impressions ?? 0; d.clicks += r.clicks ?? 0; if (r.results != null) d.results = (d.results ?? 0) + r.results;
      daily.set(r.day, d);
    }
    const mixed = base.total.results == null;
    const list = [...daily].sort((a, b) => a[0].localeCompare(b[0])).map(([day, d]) => ({ day, ...d, spend: cents(d.spend), ...(mixed ? { results: null } : {}) }));
    return { ...base, rows: list.slice(-62), not_listed: Math.max(0, list.length - 62) };
  }
  const now = campaignTotals(keyed, start, end), old = new Map(comparable ? campaignTotals(keyed, before.from, before.to).map(t => [t.channel + t.id, t]) : []);
  const sort = q.sort ?? 'spend', value = (t: typeof now[number]) => sort === 'cost_per_result' ? t.cpr : sort === 'ctr' ? t.ctr : t[sort];
  now.sort((a, b) => { const x = value(a), y = value(b); return x == null ? y == null ? 0 : 1 : y == null ? -1 : sort === 'cost_per_result' ? x - y : y - x; });
  return { ...base, rows: now.slice(0, 30).map(t => ({ ...(q.by === 'platform' ? { platform: t.channel } : { id: q.by === 'ad_group' ? undefined : t.id, name: t.name, platform: t.channel, status: t.state,
    ...(items ? { campaign: parent.get(t.channel + t.id) } : {}), result: t.event }), ...line(t),
    ...(old.has(t.channel + t.id) ? { previous: line(old.get(t.channel + t.id)!) } : {}) })), not_listed: Math.max(0, now.length - 30) };
}

export const asksToStop = (text: string) => /\b(?:stop|cancel|abort|halt|kill)\b|متوقف|توقف|لغو|کنسل|نگه ?دار|وایسا|بی ?خیال|استاپ/i.test(plain(text));
/** Stops this business's jobs. A change being applied to a live account is left to finish, since half of it may already be there. */
export function stopWork(wsId: string, job?: string) {
  const live = all(`SELECT id,mode,pipeline_run_id,agent_id FROM runs WHERE workspace_id=? AND status IN ('running','queued') AND mode IN ('work','execute')
    ${job ? 'AND (pipeline_run_id=? OR id=?)' : ''}`, wsId, ...(job ? [job, job] : []));
  if (job && !live.length) throw new Error(one('SELECT 1 FROM pipeline_runs WHERE workspace_id=? AND id=?', wsId, job) ? 'That job has already ended.' : 'No such job in this business.');
  const applying = live.filter(r => r.mode === 'execute').length;
  const stopped = live.filter(r => r.mode === 'work' && cancelRun(r.id));
  return { stopped: new Set(stopped.map(r => r.pipeline_run_id ?? r.id)).size, ...(applying ? { left_running: applying, why: 'A change is being applied to a live account.' } : {}) };
}
