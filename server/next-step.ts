// The one next step worth taking for a business, worked out from recorded state. Each step is a sentence and an order:
// the owner clicks it, or writes yes, and the panel does it. No model is needed to know it.
import { all, one, workspace } from './db.ts';
import { businessMap } from './business-intake.ts';
import { pipelineById, PIPELINE_NAMES_FA } from './registry.ts';
import { needsQuestions, profileOf, questionsChoice } from './onboarding.ts';

export type NextStep = { key: string; text: string; choice: string; pipeline?: string };
const DAY = 86_400_000;

/** Orders that start one read-only cycle without asking a model what they mean. */
const WORK: Record<string, [en: string, fa: string, sayEn: string, sayFa: string]> = {
  'gads-review': ['Start the full Google Ads review', 'بررسی کامل تبلیغات گوگل را شروع کن', 'The full review started: a specialist analyses the account and the manager checks it. Every change waits for your approval.', 'بررسی کامل شروع شد: متخصص تحلیل می‌کند و مدیر آن را کنترل می‌کند. هر تغییر جداگانه تأیید تو را لازم دارد.'],
  'meta-review': ['Start the full Meta Ads review', 'بررسی کامل تبلیغات متا را شروع کن', 'The full review started: a specialist analyses the account and the manager checks it. Every change waits for your approval.', 'بررسی کامل شروع شد: متخصص تحلیل می‌کند و مدیر آن را کنترل می‌کند. هر تغییر جداگانه تأیید تو را لازم دارد.'],
  'performance-audit': ['Find the best improvement across my channels', 'بهترین فرصت بهبود را در همهٔ کانال‌ها پیدا کن', 'Comparing the channels against your goal and ranking what to improve first.', 'کانال‌ها را با هدفت مقایسه می‌کنم و مهم‌ترین بهبودها را به ترتیب می‌گویم.'],
  'seo-opportunity': ['Find my best SEO opportunity', 'بهترین فرصت سئوی من را پیدا کن', 'Finding one page to improve and preparing the change for your review.', 'یک صفحه را برای بهبود پیدا می‌کنم و پیشنهاد تغییر را برای بررسی آماده می‌کنم.'],
  'growth-plan': ['Write a growth plan for this business', 'برنامهٔ رشد این کسب‌وکار را بنویس', 'Writing the growth plan: positioning, offer, channels, and ad ideas in the order to test them.', 'برنامهٔ رشد را می‌نویسم: جایگاه، پیشنهاد فروش، کانال‌ها و ایدهٔ آگهی‌ها به ترتیب آزمایش.'],
};
export const workChoice = (pipeline: string, fa: boolean) => WORK[pipeline][fa ? 1 : 0];
/** The button that starts a cycle: an order the panel knows by heart where there is one. */
export const startChoice = (pipeline: string, label: string, fa: boolean) => WORK[pipeline] ? workChoice(pipeline, fa) : (fa ? 'شروع کن: ' : 'Start: ') + label;
export function chosenWork(text: string): { pipeline: string; summary: string } | null {
  const said = text.trim();
  for (const [pipeline, [en, fa, sayEn, sayFa]] of Object.entries(WORK)) if (said === en || said === fa) return { pipeline, summary: said === fa ? sayFa : sayEn };
  return null;
}

const CONNECT = { meta_ads: ['Connect Meta Ads', 'متا ادز را وصل کن', 'Meta Ads', 'متا ادز'], google_ads: ['Connect Google Ads', 'گوگل ادز را وصل کن', 'Google Ads', 'گوگل ادز'], search_console: ['Connect Search Console', 'سرچ کنسول را وصل کن', 'Search Console', 'سرچ کنسول'] } as const;
type Channel = keyof typeof CONNECT;

/** Every step that is open for this business, the most useful first. */
export function nextSteps(wsId: string, fa: boolean): NextStep[] {
  const w = workspace(wsId); if (!w) return [];
  const t = (en: string, persian: string) => fa ? persian : en;
  const steps: NextStep[] = [], add = (key: string, text: string, choice: string, pipeline?: string) => { steps.push({ key, text, choice, ...(pipeline ? { pipeline } : {}) }); };
  const work = (pipeline: string, text: string) => add(pipeline, text, workChoice(pipeline, fa), pipeline);
  const waiting = one("SELECT COUNT(*) n FROM actions WHERE workspace_id = ? AND status = 'proposed'", wsId)?.n ?? 0;
  if (waiting) add('approvals', t(`${waiting} ${waiting === 1 ? 'proposal is' : 'proposals are'} waiting for your decision.`, `${waiting.toLocaleString('fa-IR')} پیشنهاد منتظر تصمیم توست.`), t('Pending approvals', 'تصمیم‌های تبلیغاتی را نشان بده'));
  if (needsQuestions(w)) add('questions', t('A few questions about the business, so every specialist works from your facts.', 'چند سؤال دربارهٔ کسب‌وکار، تا همهٔ متخصص‌ها با اطلاعات خودت کار کنند.'), questionsChoice(fa));
  // Nothing runs yet, so a plan comes before any account.
  const last = (pipeline: string) => Date.parse(one("SELECT MAX(started_at) at FROM pipeline_runs WHERE workspace_id = ? AND pipeline_id = ? AND status IN ('running','succeeded','partial')", wsId, pipeline)?.at ?? '') || 0;
  const plan = () => { if (!needsQuestions(w) && !last('growth-plan') && !steps.some(s => s.key === 'growth-plan')) work('growth-plan', t('There is no growth plan yet. Later campaigns build on it.', 'هنوز برنامهٔ رشد نوشته نشده. کمپین‌های بعدی از روی آن ساخته می‌شوند.')); };
  const { channels, saved_reports } = businessMap(w);
  const used = profileOf(w).channels ?? [], ready = (c: Channel) => channels[c] === 'ready', off = channels.meta_ads.startsWith('reading turned off');
  if (used.length && used.every(c => c === 'none' || c === 'other')) plan();
  const wanted: Channel[] = [...(used.includes('meta_ads') ? ['meta_ads' as const] : []), ...(used.includes('google_ads') ? ['google_ads' as const] : []), ...(used.includes('seo') ? ['search_console' as const] : [])];
  // An account that was chosen before and no longer opens is in use, whatever the answers say.
  for (const c of ['meta_ads', 'google_ads'] as const) if (!wanted.includes(c) && (w.settings?.[c === 'meta_ads' ? 'meta_account_id' : 'google_ads_customer_id'])) wanted.push(c);
  const open = wanted.find(c => !ready(c) && !(c === 'meta_ads' && off));
  const any = ready('meta_ads') || ready('google_ads') || ready('search_console');
  if (open) { const [en, persian, name, nameFa] = CONNECT[open]; add('connect', t(`${name} is not connected yet, so its figures cannot be read.`, `${nameFa} هنوز وصل نیست و آمارش خوانده نمی‌شود.`), t(en, persian)); }
  else if (!any) add('connect', t('Connect the first account you advertise with, so the team can read real figures.', 'اولین حسابی را که با آن تبلیغ می‌کنی وصل کن تا تیم آمار واقعی را بخواند.'), t('Show my connections', 'اتصال‌ها را نشان بده'));
  const on = new Set(all('SELECT pipeline_id FROM schedules WHERE workspace_id = ? AND enabled = 1', wsId).map(r => r.pipeline_id));
  const failed = all(`SELECT s.pipeline_id, (SELECT p.status || '|' || p.started_at FROM pipeline_runs p WHERE p.schedule_id = s.id AND p.status <> 'running' ORDER BY p.started_at DESC LIMIT 1) last FROM schedules s WHERE s.workspace_id = ? AND s.enabled = 1`, wsId)
    .filter(r => { const [status, at] = String(r.last ?? '').split('|'); return status === 'failed' && Date.now() - Date.parse(at) < 2 * DAY; })
    .map(r => ({ title: fa ? PIPELINE_NAMES_FA[r.pipeline_id] ?? r.pipeline_id : pipelineById(r.pipeline_id)?.name ?? r.pipeline_id }))[0];
  if (failed && any) add('failed', t(`The automation “${failed.title}” did not finish last time.`, `کار خودکار «${failed.title}» دفعهٔ قبل تمام نشد.`), t(`Why did “${failed.title}” fail?`, `چرا «${failed.title}» ناموفق بود؟`));
  const ads = [...(ready('google_ads') ? [['gads-review', 'gads-pulse', 'Google Ads', 'گوگل ادز']] : []), ...(ready('meta_ads') ? [['meta-review', 'meta-pulse', 'Meta Ads', 'متا ادز']] : [])];
  for (const [review, , name, nameFa] of ads) if (!last(review)) work(review, t(`${name} is connected but has not been reviewed yet.`, `${nameFa} وصل است ولی هنوز بررسی نشده.`));
  for (const [, pulse, name, nameFa] of ads) if (!on.has(pulse)) add(pulse, t(`Nobody watches ${name} every day yet. A daily check warns you early.`, `هنوز کسی ${nameFa} را هر روز زیر نظر ندارد. بررسی روزانه زود خبرت می‌کند.`), t(`Check ${name} every day at 09:00`, `${nameFa} را هر روز ساعت ۹ بررسی کن`));
  if (ready('search_console') && !last('seo-opportunity')) work('seo-opportunity', t('Search Console is connected. One page can usually be improved first.', 'سرچ کنسول وصل است. معمولاً یک صفحه هست که اول از همه ارزش بهبود دارد.'));
  plan();
  for (const [review, , name, nameFa] of ads) if (last(review) && Date.now() - last(review) > 14 * DAY) work(review, t(`The last full ${name} review is more than two weeks old.`, `از آخرین بررسی کامل ${nameFa} بیش از دو هفته گذشته.`));
  if (any && saved_reports && Date.now() - last('performance-audit') > 7 * DAY) work('performance-audit', t('Compare the channels and find what to improve first.', 'کانال‌ها را مقایسه کن و ببین اول چه چیزی بهتر شود.'));
  return steps;
}
export const nextStep = (wsId: string, fa: boolean) => nextSteps(wsId, fa)[0] ?? null;

/** The buttons under finished work or an answer that offers none. Never the work that just ran. An answer does not repeat an offer made moments ago; finished work always closes with one. */
export function offerNext(wsId: string, threadId: string, fa: boolean, done?: string): { choices: string[] } | Record<string, never> {
  const shown = new Set(all("SELECT meta FROM desk_messages WHERE thread_id = ? AND role = 'assistant' ORDER BY id DESC LIMIT 4", threadId).flatMap(m => { try { return JSON.parse(m.meta ?? '{}').choices ?? []; } catch { return []; } }));
  const recent = all("SELECT json_extract(meta, '$.setup') setup FROM desk_messages WHERE thread_id = ? ORDER BY id DESC LIMIT 4", threadId);
  const step = nextSteps(wsId, fa).find(s => (!done || s.pipeline !== done) && !(s.key === 'questions' && recent.some(m => m.setup === 'profile')));
  return step && (done || !shown.has(step.choice)) ? { choices: [step.choice] } : {};
}
/** "What should we do next?" asks for advice. The owner approves the step before it starts. */
export const asksForAdvice = (text: string) => { const t = text.replaceAll('\u200c', ' ').replace(/[يى]/g, 'ی').replace(/ك/g, 'ک').replace(/\s+/g, ' ').trim();
  return t.length < 220 && (/(?:قدم|گام|کار|مرحله) ?(?:ی|ه)? ?بعدی?(?:م|مون|یم)? ?(?:.{0,30}) ?(?:چیه|چیست|چی هست|رو بگو|را بگو|پیشنهاد)|(?:چی ?کار|چکار|چه کار(?:ی)?) (?:باید )?(?:کن(?:م|یم)|بکن(?:م|یم))|از کجا (?:باید )?شروع (?:کن|بکن)/.test(t)
    || /\bnext steps?\b|\bwhat(?:['’]s| is| should (?:i|we) do) next\b|\bwhat should (?:i|we) do\b|\bwhere (?:do|should) (?:i|we) start\b|\bwhat do you (?:recommend|suggest)\b/i.test(t)); };
export const asksBack = (text: string) => /[?؟]\s*[)»"”*]*\s*$/.test(text.trim());
