// Why something took long, from the times the panel itself records. The owner gets the cause and a way out at once,
// without a model: a slow model must not be the one to explain that it is slow.
import { all, one } from './db.ts';
import { agentById, pipelineById } from './registry.ts';
import { adsQuestion } from './business-intake.ts';

const plain = (text: string) => text.replaceAll('\u200c', ' ').replace(/[يى]/g, 'ی').replace(/ك/g, 'ک').replace(/\s+/g, ' ').trim();

// ───────────────────────── is this a complaint about the panel's own speed
const SLOW = new RegExp([
  String.raw`(?:خیلی|چقد[رر]?|انقدر|این ?قدر|زیاد|یه ساعت|نیم ساعت|دقیقه).{0,24}(?:طول|زمان|وقت).{0,8}(?:کشید|می ?کشه|می ?کشد|برد|می ?بره|می ?برد|گرفت|می ?گیره)`,
  String.raw`طول.{0,3}(?:کشید|می ?کشه|می ?کشد|کشیده|داد)`,
  String.raw`(?:چرا|هنوز|هنوزم).{0,30}(?:تموم|تمام|کامل|آماده|حاضر) ?(?:نشد|نمی ?ش|نشده|نیست)`,
  String.raw`(?:سرعت|سرعتش|سرعتت).{0,24}(?:پایین|کم|کند|ضعیف|افتضاح|بد|بالا ببر|بیشتر|افزایش|زیاد)`,
  String.raw`(?:خیلی|چرا|انقدر|این ?قدر|چقد[رر]?).{0,16}(?:کند|کُند|یواش|آروم|آرام|دیر)(?:ه|ی|ید|ند|تر)?(?=\s|$|[.!؟?،])`,
  String.raw`(?:پنل|پلتفرم|ایجنت|برنامه|سیستم).{0,20}(?:کند|یواش|هنگ|گیر|مشکل دار|خراب|کار نمی ?کن)`,
  String.raw`(?:گیر|هنگ) کرد(?:ه|ی|ید)?(?=\s|$|[.!؟?،])`,
  String.raw`\b(?:too|so|very|really|why|painfully) (?:\w+ ){0,3}slow(?:ly)?\b|\b(?:is|are|it['’]s|you['’]re) slow\b`,
  String.raw`\b(?:tak(?:es?|ing)|took) (?:\w+ ){0,2}(?:long|forever|ages|\d+ minutes)\b|\bhow long (?:is|does|will) (?:this|it)\b`,
  String.raw`\b(?:still|why)\b.{0,24}\b(?:not (?:done|finished|ready)|isn['’]t (?:done|finished|ready)|running|working on)\b`,
  String.raw`\b(?:panel|platform|agent|app|report|review)\b.{0,20}\b(?:stuck|hangs?|hanging|frozen|broken|has a problem)\b|\b(?:it['’]s|got|is) stuck\b|\b(?:is|are) (?:it|this|that|you|the \w+) (?:stuck|frozen|slow|so slow)\b|\bspeed (?:it|this|things) up\b|\bmake (?:it|this|the (?:panel|platform)) faster\b`,
].join('|'), 'i');
// A slow website, a slow sale or a late callback is a marketing subject, not the panel, whoever reports on it.
const OTHER = /سایت|صفحه|لندینگ|لود|فروش|رشد|ارسال|تحویل|مشتری|یادگیری|نتیجه بد|\b(?:site|website|page|landing|load(?:s|ing)?|sales?|growth|delivery|shipping|customers?|learning phase|spend(?:s|ing)?|traffic|callback)\b/i;
const PANEL = /پنل|پلتفرم|ایجنت|\b(?:panel|platform|agent)\b/i;
// A campaign that is not ready is also another subject, unless the work on it is what took long.
const ADS = /کمپین|آگهی|تبلیغ|لید|سرنخ|\b(?:campaigns?|ads?|leads?)\b/i;
const JOB = /گزارش|بررسی|جواب|پاسخ|تحلیل|\b(?:report|review|reply|answer|analysis|check)\b/i;
const own = (p: string) => PANEL.test(p) || !OTHER.test(p) && (JOB.test(p) || !ADS.test(p));
const WORK = /بساز|ایجاد کن|کپی کن|راه ?اندازی|متوقف کن|خاموش کن|روشن کن|عوض کن|اضافه کن|بنویس|بفرست|وصل کن|زمان ?بندی کن|\b(?:build|create|launch|copy|duplicate|pause|stop|turn (?:on|off)|add|write|send|connect|schedule)\b/i;

/** Null when the message is about something else. "only" when nothing but the complaint needs an answer. */
export function speedComplaint(message: string): { only: boolean } | null {
  const text = plain(message);
  if (!text || text.length > 1200) return null;
  const parts = message.split(/[\n.!؟?؛;]+/).map(plain).filter(Boolean);
  const about = parts.filter(p => SLOW.test(p) && own(p));
  if (!about.length) return null;
  const rest = parts.filter(p => !about.includes(p));
  return { only: !rest.some(p => adsQuestion(p) || WORK.test(p)) && !about.some(p => WORK.test(p)) };
}

// ───────────────────────── what the recorded times say
type Stage = 'queue' | 'read' | 'model' | 'tools' | 'other';
const data = (raw: string) => { try { return JSON.parse(raw); } catch { return {}; } };
const ms = (from?: string | null, to?: string | null) => from ? Math.max(0, (to ? Date.parse(to) : Date.now()) - Date.parse(from)) : 0;

/** How long this cycle normally takes: the middle of its last finished runs, here first and otherwise anywhere. */
export function usualMs(pipelineId: string, wsId: string, except = ''): number | null {
  const times = (where: string, ...args: string[]) => all(`SELECT started_at, finished_at FROM pipeline_runs WHERE pipeline_id = ? AND id <> ? AND status = 'succeeded'
    AND finished_at IS NOT NULL ${where} ORDER BY started_at DESC LIMIT 7`, pipelineId, except, ...args).map(r => ms(r.started_at, r.finished_at)).sort((a, b) => a - b);
  for (const list of [times('AND workspace_id = ?', wsId), times('')]) if (list.length > 1) return list[Math.floor(list.length / 2)];
  return null;
}

function runTimes(run: any) {
  const events = all("SELECT ts, data FROM run_events WHERE run_id = ? AND kind = 'timing' ORDER BY id", run.id).map(e => ({ ...e, data: data(e.data) }));
  const phase = (name: string) => events.find(e => e.data.phase === name);
  const total = ms(run.created_at, run.finished_at), queue = run.started_at ? ms(run.created_at, run.started_at) : total;
  // The account and the landing page are read side by side, so only the longer one counts.
  const read = Math.max(0, ...['review_data', 'account_data', 'build_data'].map(p => Number(phase(p)?.data.ms) || 0));
  const done = phase('model_with_tools'), start = phase('model_start');
  const tools = Number(done?.data.tool_ms) || 0, session = done ? Number(done.data.ms) || 0 : start ? ms(start.ts, run.finished_at) : 0;
  const parts = { queue, read, tools, model: Math.max(0, session - tools) };
  return { ...parts, other: Math.max(0, total - queue - read - session), now: run.finished_at ? null : !run.started_at ? 'queue' as const : start ? 'model' as const : 'read' as const };
}

export function cycleTimes(prId: string) {
  const pr = one(`SELECT p.*, w.name FROM pipeline_runs p JOIN workspaces w ON w.id = p.workspace_id WHERE p.id = ?`, prId);
  if (!pr) return null;
  const runs = all("SELECT * FROM runs WHERE pipeline_run_id = ? AND mode = 'work' ORDER BY rowid", prId), each = runs.map(r => ({ run: r, times: runTimes(r) }));
  const stages = Object.fromEntries((['queue', 'read', 'model', 'tools', 'other'] as Stage[]).map(k => [k, each.reduce((n, x) => n + x.times[k], 0)])) as Record<Stage, number>;
  const steps = pipelineById(pr.pipeline_id)?.steps ?? [], last = runs.at(-1);
  const heard = last && one('SELECT ts FROM run_events WHERE run_id = ? ORDER BY id DESC LIMIT 1', last.id)?.ts;
  return { id: pr.id as string, workspace_id: pr.workspace_id as string, business: pr.name as string, pipeline: pr.pipeline_id as string, status: pr.status as string,
    started_at: pr.started_at as string, finished_at: pr.finished_at as string | null, total: ms(pr.started_at, pr.finished_at), usual: usualMs(pr.pipeline_id, pr.workspace_id, pr.id), stages,
    step: Math.min(pr.current_step + 1, steps.length || 1), steps: steps.length || 1, who: agentById(last?.agent_id ?? steps[pr.current_step])?.name ?? null,
    now: each.at(-1)?.times.now ?? null, quiet: pr.status === 'running' ? ms(heard ?? last?.created_at ?? pr.started_at) : 0,
    revised: !!pr.revision_done,
    error: pr.status === 'failed' ? String(last?.error ?? pr.note ?? '').split('\n')[0].slice(0, 200) : '' };
}
export type CycleTimes = NonNullable<ReturnType<typeof cycleTimes>>;

/** The last answer of the Director in these conversations, with the parts of it that were measured. */
function lastReply(threads: string[]) {
  const marks = threads.map(() => '?').join(',');
  const asked = threads.length ? one(`SELECT id, thread_id, ts FROM desk_messages m WHERE thread_id IN (${marks}) AND role = 'user'
    AND EXISTS (SELECT 1 FROM desk_messages a WHERE a.thread_id = m.thread_id AND a.id > m.id AND a.role <> 'user') ORDER BY id DESC LIMIT 1`, ...threads) : null;
  const reply = asked && one("SELECT ts, meta FROM desk_messages WHERE thread_id = ? AND id > ? AND role <> 'user' ORDER BY id LIMIT 1", asked.thread_id, asked.id);
  if (!reply) return null;
  const meta = data(reply.meta);
  return { at: reply.ts as string, total: ms(asked.ts, reply.ts), read: Number(meta.timing?.read) || 0, model: Number(meta.timing?.model) || 0, run: meta.pipeline_run_id as string | undefined };
}

export function speedFacts(threads: string[]) {
  const marks = threads.map(() => '?').join(','), since = new Date(Date.now() - 86_400_000).toISOString();
  const row = threads.length ? one(`SELECT id FROM pipeline_runs WHERE desk_thread_id IN (${marks}) AND (status = 'running' OR started_at > ?)
    ORDER BY (status = 'running') DESC, started_at DESC LIMIT 1`, ...threads, since) : null;
  const reply = lastReply(threads);
  return { cycle: row ? cycleTimes(row.id) : null, reply: reply && ms(reply.at) < 86_400_000 ? reply : null };
}
export type SpeedFacts = ReturnType<typeof speedFacts>;

// ───────────────────────── in words
export function duration(value: number, fa: boolean) {
  const seconds = Math.round(value / 1000), m = Math.floor(seconds / 60), s = seconds % 60, n = (x: number) => x.toLocaleString(fa ? 'fa-IR' : 'en-US');
  if (!m) return fa ? `${n(s)} ثانیه` : `${n(s)} s`;
  if (m >= 10 || !s) return fa ? `${n(Math.round(seconds / 60))} دقیقه` : `${n(Math.round(seconds / 60))} min`;
  return fa ? `${n(m)} دقیقه و ${n(s)} ثانیه` : `${n(m)} min ${n(s)} s`;
}
/** "Usually about 6 minutes", or nothing when there is too little history to say so. */
export function usualLine(pipelineId: string, wsId: string, fa: boolean) {
  const usual = usualMs(pipelineId, wsId);
  if (!usual || usual < 60_000) return '';
  const minutes = Math.round(usual / 60_000).toLocaleString(fa ? 'fa-IR' : 'en-US');
  return fa ? `معمولاً حدود ${minutes} دقیقه طول می‌کشد. لازم نیست منتظر بمانی؛ نتیجه همین‌جا می‌آید.` : `This usually takes about ${minutes} min. No need to wait: the result arrives here.`;
}

type Cause = 'failed' | 'stuck' | 'queue' | 'revised' | 'read' | 'model';
export function causeOf(c: CycleTimes): Cause {
  if (c.status === 'failed') return 'failed';
  if (c.status === 'running' && c.quiet > 6 * 60_000 && c.total > Math.max(10 * 60_000, 2 * (c.usual ?? 0))) return 'stuck';
  const { queue, read, model, tools } = c.stages, top = Math.max(queue, read, model + tools);
  if (top === queue && queue > 20_000) return 'queue';
  if (c.revised) return 'revised';
  return top === read && read > 0 ? 'read' : 'model';
}

export function speedReply(facts: SpeedFacts, fa: boolean, label: (pipeline: string, fa: boolean) => string): { text: string; choices: string[] } {
  const t = (en: string, f: string) => fa ? f : en, d = (v: number) => duration(v, fa), { cycle: c, reply } = facts;
  const quickly = t('To get a figure fast, just ask, for example “is the cost per lead worse this week?”. I answer from the account right away and start no review unless you ask for one.',
    'برای جواب سریع فقط سؤال بپرس، مثلاً «هزینهٔ هر لید این هفته بدتر شده؟». همان‌جا از روی حساب جواب می‌دهم و تا خودت نخواهی بررسی کامل شروع نمی‌شود.');
  if (!c) {
    if (!reply) return { text: t('No work is running in this chat and no recent reply time is recorded, so I cannot name a cause yet. Tell me which reply or report was slow.',
      'در این گفت‌وگو کاری در حال اجرا نیست و زمان پاسخ تازه‌ای هم ثبت نشده، پس هنوز نمی‌توانم علت را بگویم. بگو کدام جواب یا گزارش کند بود.'), choices: [] };
    const parts = [reply.read && t(`reading the accounts ${d(reply.read)}`, `خواندن حساب‌ها ${d(reply.read)}`), reply.model && t(`the model’s answer ${d(reply.model)}`, `جواب مدل ${d(reply.model)}`)].filter(Boolean);
    const slowRead = reply.read > reply.model && reply.read > 15_000;
    return { choices: [], text: [t(`My last answer took **${d(reply.total)}**`, `آخرین جواب من **${d(reply.total)}** طول کشید`) + (parts.length ? ` (${parts.join(t(', ', '، '))}).` : '.'),
      slowRead ? t('**Cause:** the ad account answered slowly. **Fix:** ask about one platform at a time; if it stays slow, reconnect that account.', '**مشکل:** حساب تبلیغاتی دیر جواب داد.\n**راه‌حل:** هر بار دربارهٔ یک پلتفرم بپرس؛ اگر باز هم کند بود، همان حساب را دوباره وصل کن.')
        : t('**Cause:** most of it is the AI model writing its answer; no other work is running in this chat. **Fix:** ask one thing per message, or choose a faster model in Connections.', '**مشکل:** بیشترش زمان نوشتن مدل هوش مصنوعی است؛ کار دیگری در این گفت‌وگو در حال اجرا نیست.\n**راه‌حل:** در هر پیام یک چیز بپرس، یا در بخش اتصال‌ها مدل سریع‌تری انتخاب کن.')].join('\n\n') };
  }
  const running = c.status === 'running', cause = causeOf(c), s = c.stages, name = `«${label(c.pipeline, fa)}»`;
  const lines = [s.queue >= 5000 && t(`waiting in line: ${d(s.queue)}`, `ماندن در صف: ${d(s.queue)}`), s.read >= 1000 && t(`reading the account: ${d(s.read)}`, `خواندن داده‌های حساب: ${d(s.read)}`),
    s.model >= 1000 && t(`the model’s analysis and writing: ${d(s.model)}`, `تحلیل و نوشتن مدل: ${d(s.model)}`), s.tools >= 1000 && t(`extra checks during the work: ${d(s.tools)}`, `بررسی‌های اضافه حین کار: ${d(s.tools)}`)].filter(Boolean).map(l => `- ${l}`);
  const usual = c.usual ? t(` It usually takes about ${d(c.usual)}.`, ` معمولاً حدود ${d(c.usual)} طول می‌کشد.`) : '';
  const stage = c.now === 'queue' ? t('waiting for its turn', 'در صف') : c.now === 'read' ? t('reading the account', 'خواندن داده‌های حساب') : t('analysis and writing', 'تحلیل و نوشتن');
  const head = running
    ? t(`${name} for ${c.business} is still running: **${d(c.total)}** so far, step ${c.step} of ${c.steps} (${stage}).${usual} It runs in the background, separately from the answer you already have.`,
      `${name} برای ${c.business} هنوز در حال اجراست: تا الان **${d(c.total)}**، مرحلهٔ ${c.step.toLocaleString('fa-IR')} از ${c.steps.toLocaleString('fa-IR')} (${stage}).${usual} این کار جدا از جوابی که گرفتی در پس‌زمینه ادامه دارد.`)
    : t(`${name} for ${c.business} took **${d(c.total)}**.${usual}`, `${name} برای ${c.business} **${d(c.total)}** طول کشید.${usual}`);
  const why: Record<Cause, [string, string]> = {
    failed: [t(`the work stopped with an error: ${c.error || 'no reason was recorded'}`, `کار با خطا متوقف شد: ${c.error || 'علتی ثبت نشده'}`), t('fix that cause, then ask me to run it again.', 'اول همین علت را رفع کن، بعد بگو دوباره اجرایش کنم.')],
    stuck: [t(`nothing new has been recorded for ${d(c.quiet)}, so it is probably stuck.`, `${d(c.quiet)} است که هیچ قدم تازه‌ای ثبت نشده؛ احتمالاً گیر کرده.`), t('stop it and start it again. Nothing in the ad account has been changed.', 'متوقفش کن و دوباره شروع کن. در حساب تبلیغاتی چیزی تغییر نکرده است.')],
    queue: [t('it waited behind other work; the panel runs only a few jobs at once.', 'پشت کارهای دیگر منتظر ماند؛ پنل هم‌زمان فقط چند کار اجرا می‌کند.'), t('stop work you no longer need, or schedule heavy reviews for the night.', 'کارهایی را که لازم نداری متوقف کن، یا بررسی‌های سنگین را برای شب زمان‌بندی کن.')],
    revised: [t('the manager sent the work back for a correction, so it was done twice.', 'مدیر کار را برای اصلاح برگرداند، پس دو بار انجام شد.'), t('state the limits you care about in the request, so the first version fits.', 'محدودیت‌های مهمت را در خود درخواست بگو تا نسخهٔ اول درست باشد.')],
    read: [t('most of the time went into reading the ad account.', 'بیشتر وقت صرف خواندن داده از حساب تبلیغاتی شد.'), t('the same data is reused for ten minutes, so a repeat is faster. If reading stays above a minute, reconnect the account.', 'همین داده تا ده دقیقه دوباره خوانده نمی‌شود، پس تکرارش سریع‌تر است. اگر خواندن باز هم بیش از یک دقیقه شد، حساب را دوباره وصل کن.')],
    model: [c.steps > 1 ? t('this is a full review: a specialist analyses, then a manager checks everything again. Most of the time is the AI model working.', 'این یک بررسی کامل است: متخصص تحلیل می‌کند و بعد مدیر همه چیز را دوباره کنترل می‌کند. بیشتر وقت را خود مدل هوش مصنوعی می‌گیرد.')
      : t('most of the time is the AI model working.', 'بیشتر وقت را خود مدل هوش مصنوعی می‌گیرد.'), quickly + (/-review$/.test(c.pipeline) ? t(' Full reviews can be scheduled so they are ready before you need them.', ' بررسی کامل را هم می‌شود زمان‌بندی کرد تا از قبل آماده باشد.') : '')],
  };
  const choices = running ? [t('Stop the running work', 'کار در حال اجرا را متوقف کن')] : /-review$/.test(c.pipeline) && cause === 'model' ? [t('Schedule this review', 'این بررسی را زمان‌بندی کن')] : [];
  return { choices, text: [head, lines.join('\n'), `**${t('Cause', 'مشکل')}:** ${why[cause][0]}\n**${t('Fix', 'راه‌حل')}:** ${why[cause][1]}`].filter(Boolean).join('\n\n') };
}
