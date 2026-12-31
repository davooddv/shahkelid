// A new campaign that is staged as an unpublished Meta draft. The owner approved every command word for word, so no model is needed
// to apply it: the panel runs the commands in order, reads every object back and stops at the first difference.
import { metaEntities } from './meta-entities.ts';
import type { RunTools } from './codex-tools.ts';
import { J } from './db.ts';

type Step = { order: number; tool: string; params: Record<string, any>; pauseNew?: boolean; adCopy?: unknown; media?: unknown; repair?: unknown };
const LEVEL: Record<string, string> = { ads_create_campaign: 'campaign', ads_create_ad_set: 'adset', ads_create_ad: 'ad' };
const READ = 'meta-ads__ads_get_ad_entities';

/** Only a build that starts with its own new campaign. Copies, media repairs and work under an existing campaign keep the operator's checks. */
export const newDraftBuild = (steps: Step[]) => steps[0]?.tool === 'ads_create_campaign' &&
  steps.every((s, i) => !s.adCopy && !s.media && !s.repair && (s.pauseNew || !!LEVEL[s.tool] && (i > 0) === (s.tool !== 'ads_create_campaign')));

const parsed = (v: any): any => { if (typeof v !== 'string' || !/^\s*[[{]/.test(v)) return v; try { return JSON.parse(v); } catch { return v; } };
/** Meta adds its own defaults to a creative. Everything the owner approved must still be there, unchanged. Returns the first path that is not. */
export function missingFrom(asked: any, saved: any, path = ''): string | null {
  const a = parsed(asked), b = parsed(saved);
  if (a && typeof a === 'object') {
    if (!b || typeof b !== 'object' || Array.isArray(a) && (!Array.isArray(b) || a.length !== b.length)) return path || 'creative';
    for (const [k, v] of Object.entries(a)) { const at = missingFrom(v, b[k], path ? `${path}.${k}` : k); if (at) return at; }
    return null;
  }
  return a == null || String(a) === String(b) ? null : path;
}

export async function executeDraftBuild(tools: RunTools, account: string, steps: Step[], verified: () => boolean, persian: boolean, pause = 2000) {
  const made: { level: string; id: string; name: string }[] = [];
  const data = (r: any) => J<any>(r.content?.find((b: any) => b.type === 'text')?.text, {});
  const stop = (what: string, reason = ''): never => {
    const left = made.length ? ` Unpublished draft left in Ads Manager: ${made.map(m => `${m.level} ${m.id}`).join(', ')}.` : '';
    throw new Error(`${what}${reason ? ` ${reason.replace(/\s+/g, ' ').slice(0, 260)}` : ''}${left}`);
  };
  const said = (r: any) => String(r.content?.find((b: any) => b.type === 'text')?.text ?? '');
  const rows = async (input: Record<string, unknown>, key: 'ad_drafts' | 'ad_entities') => {
    const all: any[] = []; let cursor: string | undefined;
    for (let page = 0; page < 20; page++) {
      const r = await tools.call(READ, { ad_account_id: account, ...input, ...(cursor ? { cursor } : {}) }), d = data(r), found = metaEntities(d[key]);
      if (r.isError || d.error || !Array.isArray(found)) return null;
      all.push(...found);
      cursor = d.pagination?.next_cursor ?? d.next_cursor;
      if (!cursor) return all;
    }
    return null;
  };

  // The same name twice means an earlier try already made it.
  const name = String(steps[0].params.campaign_name ?? steps[0].params.name ?? '');
  const [live, drafts] = await Promise.all([rows({ level: 'campaign', object_state: 'live', fields: ['id', 'name'], limit: 500 }, 'ad_entities'), rows({ level: 'campaign', object_state: 'draft' }, 'ad_drafts')]);
  if (!live || !drafts) stop('No write sent to Meta. The account could not be read for a campaign with the same name.');
  const same = [...live!.filter(c => c.name === name).map(c => c.id), ...drafts!.filter(d => d.ad_object_type === 'campaign' && d.values?.name?.new === name).map(d => d.ad_object_id)];
  if (same.length) stop(`No write sent to Meta. A campaign named "${name}" already exists: ${same.join(', ')}.`);

  const readBack = (m: { level: string; id: string }) => rows({ level: m.level, object_state: 'draft', object_ids: [m.id] }, 'ad_drafts');
  for (const step of steps) {
    const r = step.tool === 'ads_create_campaign' ? await tools.call(`meta-ads__${step.tool}`, step.params) : await tools.call('apply_approved_draft_step', { order: step.order });
    if (r.isError) stop(`The build stopped at step ${step.order} of ${steps.length}.`, said(r));
    const level = LEVEL[step.tool];
    if (!level || step.pauseNew) continue;
    const d = data(r), id = d.campaign_id && level === 'campaign' ? d.campaign_id : level === 'adset' ? d.ad_set_id ?? d.adset_id : level === 'ad' ? d.ad_id : null;
    if (!(id ?? d.id)) stop(`Meta did not return an ID at step ${step.order}. Check Ads Manager before any retry.`);
    const item = { level, id: String(id ?? d.id), name: String(step.params.ad_name ?? step.params.ad_set_name ?? step.params.adset_name ?? step.params.campaign_name ?? step.params.name ?? '') };
    made.push(item);
    const row = (await readBack(item))?.find(x => String(x.ad_object_id) === item.id);
    if (row && metaEntities(row.active_errors) instanceof Array && row.active_errors.length) stop(`Meta reports a problem in ${level} "${item.name}".`, JSON.stringify(row.active_errors));
    if (level === 'ad') {
      const { object_story_spec, asset_feed_spec, url_tags } = parsed(step.params.creative) ?? {};
      const at = missingFrom({ object_story_spec, asset_feed_spec, url_tags }, row?.values?.creative?.new);
      if (at) stop(`Ad "${item.name}" was read back with a different ${at}.`);
    }
  }
  // Meta can take a moment to validate a new ad.
  for (let attempt = 0; attempt < 4 && !verified(); attempt++) {
    if (attempt) await new Promise(done => setTimeout(done, pause));
    for (const item of made) await readBack(item);
  }
  if (!verified()) stop('The draft was made, but a value read back from Meta differs from the approved one or is not validated yet. Check it in Ads Manager before any retry.');
  const count = (level: string) => made.filter(m => m.level === level).length;
  const answer = persian
    ? `پیش‌نویس کمپین «${name}» با ${count('adset')} ادست و ${count('ad')} آگهی در متا ساخته و بازخوانی شد. همهٔ آگهی‌ها خاموش‌اند، چیزی منتشر نشده و هزینه‌ای ندارد. برای انتشار، Ads Manager را باز کنید.`
    : `The draft campaign "${name}" was made in Meta with ${count('adset')} ad set(s) and ${count('ad')} ad(s), and read back. Every ad is off, nothing is published and nothing is spent. Publish it in Ads Manager.`;
  await tools.call('report_execution', { success: true, summary: answer, platform_ids: made.map(m => m.id),
    verification: 'Each draft was read back from Meta: parent, name, objective, budget, optimization goal, attribution, targeting, ad text, image, link, button, tracking, validation and off status match the approval.' });
  return { value: { answer }, threadId: undefined, usage: { input_tokens: 0, output_tokens: 0 } };
}
