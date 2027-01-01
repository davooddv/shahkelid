// The starting questions every new business answers once, and the project files the panel prepares from the answers.
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { exec, now, one, workspace } from './db.ts';
import { publicPageUrl } from './local-browser.ts';

type Project = NonNullable<ReturnType<typeof workspace>>;
const line = (max: number) => z.string().trim().max(max);
const amount = z.number().positive().max(1e12);
export const CHANNELS = ['meta_ads', 'google_ads', 'seo', 'social', 'other', 'none'] as const;
/** An empty text or null clears an answer. A missing field leaves it as it was. */
export const profileInput = z.object({
  offer: line(600), customers: line(600), goal: line(400), area: line(160), site_url: line(300),
  monthly_budget: amount.nullable(), currency: z.string().trim().toUpperCase().regex(/^(?:[A-Z]{3})?$/, 'Use a three-letter currency code such as EUR.'), target_cost: amount.nullable(),
  strengths: line(600), competitors: line(600), avoid: line(600), voice: line(300), good_lead: line(600),
  channels: z.array(z.enum(CHANNELS)).max(6),
}).partial().strict();
export type ProfileInput = z.infer<typeof profileInput>;
type Saved = Pick<ProfileInput, 'offer' | 'customers' | 'monthly_budget' | 'strengths' | 'competitors' | 'avoid' | 'voice' | 'channels'> & { saved_at?: string };
const KEPT = ['offer', 'customers', 'monthly_budget', 'strengths', 'competitors', 'avoid', 'voice', 'channels'] as const;
const CHANNEL_NAMES: Record<typeof CHANNELS[number], string> = { meta_ads: 'Meta Ads', google_ads: 'Google Ads', seo: 'Google Search (SEO)', social: 'Organic social media', other: 'Other channels', none: 'No marketing yet' };

export const profileOf = (w: Project) => (w.settings?.profile ?? {}) as Saved;
/** Essentials are still unknown and the owner has never answered. A business that already has a goal and an area is left alone. */
export const needsQuestions = (w: Project) => !profileOf(w).saved_at && !(w.settings?.goal && w.settings?.market);
export function profileView(w: Project) {
  const s = w.settings ?? {}, p = profileOf(w);
  return { saved_at: p.saved_at ?? null, hint: String(s.profile_hint ?? '') || null, files: p.saved_at ? profileFiles(w) : [], values: {
    offer: p.offer ?? '', customers: p.customers ?? '', goal: String(s.goal ?? ''), area: String(s.market ?? ''), site_url: w.site_url ?? '', monthly_budget: p.monthly_budget ?? null, currency: String(s.currency ?? ''),
    target_cost: Number(s.target_cpl) || null, strengths: p.strengths ?? '', competitors: p.competitors ?? '', avoid: p.avoid ?? '', voice: p.voice ?? '', good_lead: String(s.ads_lead_quality ?? ''), channels: p.channels ?? [] } };
}
const budgetLine = (budget: number, currency: unknown) => `About ${budget} ${currency || ''} a month in total (owner, starting questions)`.replace(/\s+/g, ' ');

/** Saves the answers for every specialist and prepares the project files. Returns what was written and what could not be. */
export function saveProfile(wsId: string, raw: unknown) {
  const a = profileInput.parse(raw), w = workspace(wsId);
  if (!w) throw new Error('Business not found.');
  const s: Record<string, any> = { ...w.settings }, before = profileOf(w), p: Record<string, any> = { ...before };
  for (const key of KEPT) if (a[key] !== undefined) { const v = a[key]; if (v == null || v === '' || Array.isArray(v) && !v.length) delete p[key]; else p[key] = v; }
  const put = (key: string, v: unknown) => { if (v === undefined) return; if (v == null || v === '') delete s[key]; else s[key] = v; };
  put('goal', a.goal); put('market', a.area); put('currency', a.currency); put('target_cpl', a.target_cost); put('ads_lead_quality', a.good_lead);
  // The ads brief reads the budget from its own field. An owner's own text there is never replaced.
  const old = before.monthly_budget ? budgetLine(before.monthly_budget, w.settings?.currency) : null;
  if (!s.ads_spend_plan || s.ads_spend_plan === old) put('ads_spend_plan', p.monthly_budget ? budgetLine(p.monthly_budget, s.currency) : '');
  let site = w.site_url ?? '';
  if (a.site_url !== undefined) {
    const url = a.site_url ? publicPageUrl(a.site_url.includes('://') ? a.site_url : `https://${a.site_url}`) : null;
    if (a.site_url && !url) throw new Error('Enter a website address such as https://example.com.');
    site = url?.href ?? '';
  }
  s.profile = { ...p, saved_at: now() };
  exec('UPDATE workspaces SET settings = ?, site_url = ? WHERE id = ?', JSON.stringify(s), site, wsId);
  const saved = workspace(wsId)!;
  try { return { profile: profileView(saved), written: writeFiles(saved), problem: null }; }
  catch (error) { return { profile: profileView(saved), written: [] as string[], problem: (error as Error).message }; }
}

/** The answers as facts, for every agent's instructions. Goal, area, currency and target are already there. */
export function profileBlock(w: Project) {
  const p = profileOf(w);
  const rows = [['What it sells', p.offer], ['Best customers', p.customers], ['Monthly advertising budget', p.monthly_budget && `${p.monthly_budget} ${w.settings?.currency ?? ''}`.trim()], ['Why customers choose it', p.strengths],
    ['Competitors', p.competitors], ['Never say or do', p.avoid], ['Voice', p.voice], ['Channels in use', p.channels?.map(c => CHANNEL_NAMES[c]).join(', ')]].filter(([, v]) => v);
  return rows.length ? rows.map(([k, v]) => `- ${k}: ${String(v).replace(/\s+/g, ' ')}`).join('\n') : '';
}

// ───────────────────────── project files
const MARK = '<!-- Written by Shahkelid from the owner\'s answers and rewritten when they change. Keep your own notes in another file. -->';
const FOLDERS = ['knowledge', 'outputs', 'research', 'assets'];
const stat = (path: string) => { try { return lstatSync(path); } catch { return null; } };
/** Only a plain file this panel wrote may be replaced. Anything of the client's, and any link, is left alone. */
function mayWrite(path: string) {
  const info = stat(path);
  return !info || info.isFile() && info.nlink === 1 && readFileSync(path, 'utf8').includes(MARK);
}
const BRIEFS = ['business-brief.md', 'shahkelid-brief.md'];
function profileFiles(w: Project) {
  if (!w.cwd) return [];
  return ['CLAUDE.md', ...BRIEFS.map(f => 'knowledge/' + f)].filter(f => { const path = join(w.cwd, f); return stat(path)?.isFile() && mayWrite(path); });
}
function brief(w: Project) {
  const { values: v } = profileView(w), s = w.settings ?? {};
  const money = (n: number | null) => n ? `${n} ${v.currency}`.trim() : '';
  const part = (title: string, rows: [string, string][]) => `## ${title}\n\n${rows.map(([k, t]) => `- **${k}:** ${t.replace(/\s+/g, ' ') || 'Not answered yet. Ask the owner; do not assume.'}`).join('\n')}\n`;
  return [`# ${w.name}: business brief`, MARK, `Answered by the owner. Last change: ${profileOf(w).saved_at!.slice(0, 10)}.`,
    part('Business', [['Website', v.site_url], ['What it sells', v.offer], ['Best customers', v.customers], ['Area served', v.area], ['Why customers choose it', v.strengths], ['Competitors', v.competitors]]),
    part('Goal and money', [['Goal', v.goal], ['Monthly advertising budget', money(v.monthly_budget)], ['Target cost per result', money(v.target_cost)], ['A good lead or sale', v.good_lead], ['Event counted as a result', String(s.ads_conversion_event ?? '')]]),
    part('Brand', [['Voice', v.voice], ['Never say or do', v.avoid]]),
    part('Marketing today', [['Channels in use', v.channels.map(c => CHANNEL_NAMES[c]).join(', ')]])].join('\n\n');
}
function guide(w: Project) {
  return `# ${w.name}\n\n${MARK}\n\nFacts about this business are in \`knowledge/\`. Start with its business brief.\n\n- \`knowledge/\`: what is true about the business: offers, prices, rules, brand.\n- \`research/\`: market, competitor and keyword research with sources and dates.\n- \`outputs/\`: finished work.\n- \`assets/\`: pictures, logos and other source material.\n\nUse only facts from these files or from connected accounts. When something is missing, say so and ask the owner. Every change to an ad account waits for the owner's approval.\n`;
}
function writeFiles(w: Project) {
  const root = w.cwd, written: string[] = [];
  if (!root || !existsSync(root)) throw new Error('The project folder was not found. Check it in Settings.');
  // A folder the client already filled keeps its own structure. It only gains the brief.
  const own = readdirSync(root).filter(f => !f.startsWith('.') && !FOLDERS.includes(f) && !(f === 'CLAUDE.md' && mayWrite(join(root, f))));
  const folder = (name: string) => {
    const path = join(root, name), info = stat(path);
    if (info && !info.isDirectory()) throw new Error(`“${name}” in the project folder is a link or a file, so nothing was written there.`);
    if (!info) mkdirSync(path);
    return path;
  };
  const knowledge = folder('knowledge');
  const name = BRIEFS.find(f => mayWrite(join(knowledge, f)));
  if (!name) throw new Error('The project folder already has its own brief, so the panel did not replace it.');
  writeFileSync(join(knowledge, name), brief(w), 'utf8'); written.push('knowledge/' + name);
  if (!own.length) {
    for (const f of FOLDERS) { if (!stat(join(root, f))) written.push(f + '/'); folder(f); }
    if (mayWrite(join(root, 'CLAUDE.md'))) { writeFileSync(join(root, 'CLAUDE.md'), guide(w), 'utf8'); written.push('CLAUDE.md'); }
  }
  return written;
}

/** What the website says about itself, offered as a starting point for the first question. Never saved as a fact. */
export function saveHint(wsId: string, text: string) {
  const w = workspace(wsId), hint = text.replace(/\s+/g, ' ').trim().slice(0, 300);
  if (w && hint && !profileOf(w).offer) exec('UPDATE workspaces SET settings = ? WHERE id = ?', JSON.stringify({ ...w.settings, profile_hint: hint }), wsId);
}
export const askedFor = (wsId: string) => !!one("SELECT 1 FROM desk_messages m JOIN desk_threads t ON t.id = m.thread_id WHERE t.workspace_id = ? AND json_extract(m.meta, '$.setup') = 'profile' LIMIT 1", wsId);

export const questionsChoice = (fa: boolean) => fa ? 'سوال‌های شروع را بپرس' : 'Ask me the starting questions';
export const questionsRequest = (text: string) => {
  const t = text.replaceAll('\u200c', ' ').replace(/[يى]/g, 'ی').replace(/ك/g, 'ک').replace(/\s+/g, ' ').trim().replace(/[.!؟?]+$/, '');
  return t.length < 90 && (/^(?:لطفا |خب |الان )*(?:سوال|سؤال|پرسش) ?(?:های|ای)? ?(?:شروع|اولیه|لازم|مهم|بیزینس|بیزنس|کسب و ?کار)(?: (?:در ?مورد|درباره) ?.{0,25})? ?(?:را|رو)? ?(?:بپرس|نشان بده|نشون بده|باز کن|بیار)(?: ازم)?$/.test(t)
    || /^(?:please )?(?:ask(?: me)?|show(?: me)?|open) (?:the |your )?(?:starting|setup|first|onboarding|business) questions(?: about (?:my|this|the) business)?$/i.test(t)
    || /^(?:edit|change|update|open) (?:the |my )?business (?:brief|profile)$/i.test(t) || /^(?:پروفایل|پرونده|مشخصات) ?(?:ی|ه)? ?(?:بیزینس|بیزنس|کسب و ?کار) (?:را|رو)? ?(?:باز کن|ویرایش کن|تغییر بده|نشان بده)$/.test(t));
};
