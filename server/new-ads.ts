import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';

type Row = Record<string, any>;
const short = (tool: unknown) => String(tool ?? '').replace(/^(?:mcp__meta-ads__|meta-ads__)/, '');
const isRow = (value: unknown): value is Row => !!value && typeof value === 'object' && !Array.isArray(value);
const parsed = (value: unknown): unknown => {
  if (typeof value !== 'string') return value;
  try { return JSON.parse(value); } catch { return value; }
};

/** The first message a person sees after tapping a message ad, with the questions they can tap. */
// Strict, with no default: an FAQ under another name must be refused, never dropped without a word.
export const welcomeSchema = z.strictObject({
  greeting: z.string().trim().min(1).max(1000).describe('The greeting, word for word from the owner or the sheet.'),
  faq: z.array(z.strictObject({ question: z.string().trim().min(1).max(300), answer: z.string().trim().max(2000).optional() })).max(10)
    .describe('Every FAQ question in order, each with its automatic answer, word for word. Use [] only when the owner gave no FAQ.'),
});
export type Welcome = z.infer<typeof welcomeSchema>;

/** Meta takes the greeting and questions as one JSON string inside the ad's own creative. */
export function welcomeMessage(welcome: Welcome): string {
  return JSON.stringify({ type: 'VISUAL_EDITOR', version: 2, landing_screen_type: 'welcome_message', media_type: 'text',
    text_format: { customer_action_type: 'ice_breakers', message: {
      ice_breakers: welcome.faq.map(q => ({ title: q.question, ...(q.answer ? { response: q.answer } : {}) })),
      quick_replies: [], text: welcome.greeting } },
    user_edit: false, surface: 'visual_editor_new' });
}

const storyBody = (creative: unknown): Row | null => {
  const story = isRow(creative) && creative.object_story_spec;
  if (!isRow(story)) return null;
  const bodies = [story.video_data, story.link_data].filter(isRow);
  return bodies.length === 1 ? bodies[0] : null;
};
const messageButton = /^(?:WHATSAPP_MESSAGE|MESSAGE_PAGE|INSTAGRAM_MESSAGE)$/;

/** Google's download address works for videos only. Meta can fetch a shared image from this one. */
export function driveImageUrl(link: unknown): string | null {
  const url = URL.parse(String(link ?? ''));
  if (!url || url.protocol !== 'https:' || !/^(?:drive\.google\.com|drive\.usercontent\.google\.com)$/.test(url.hostname)) return null;
  const id = /^\/file\/d\/([\w-]{10,100})(?:\/|$)/.exec(url.pathname)?.[1] ?? url.searchParams.get('id');
  return id && /^[\w-]{10,100}$/.test(id) ? `https://lh3.googleusercontent.com/d/${id}=s0` : null;
}

const pauseFields = JSON.stringify({ status: 'PAUSED' });
/** The ad-creating step this step pauses, or 0. Only an ad created earlier in the same plan qualifies. */
export function pausesNewAd(step: Row, steps: Row[]): number {
  const p = step?.params;
  if (short(step?.tool) !== 'ads_update_entity' || !isRow(p) || p.entity_type !== 'ad' ||
      Object.keys(p).some(key => !['ad_account_id', 'entity_id', 'entity_type', 'fields'].includes(key)) ||
      !isDeepStrictEqual(parsed(p.fields), { status: 'PAUSED' })) return 0;
  const order = Number(/^\$(\d+)\.(?:ad_id|id)$/.exec(String(p.entity_id))?.[1]);
  return steps.some(s => s.order === order && order < step.order && short(s.tool) === 'ads_create_ad') ? order : 0;
}

/** The greeting shown for approval must be the one inside the creative that is sent. */
export function welcomeMatches(step: Row): boolean {
  if (step.welcome_message == null) return true;
  const welcome = welcomeSchema.safeParse(step.welcome_message);
  return welcome.success && short(step.tool) === 'ads_create_ad' &&
    storyBody(parsed(step.params?.creative))?.page_welcome_message === welcomeMessage(welcome.data);
}

/** Writes a step's greeting and FAQ into its creative. Used when it is proposed and again after the owner edits the wording. */
export function embedWelcome<T extends Row>(step: T): T {
  if (!step.welcome_message) return step;
  const welcome = welcomeSchema.parse(step.welcome_message);
  const creative = parsed(step.params?.creative);
  const body = storyBody(creative);
  if (!body) throw Error(`Step ${step.order}: a greeting or FAQ needs the full object_story_spec with video_data or link_data in this step's creative. No action was saved.`);
  if (!messageButton.test(String(body.call_to_action?.type)))
    throw Error(`Step ${step.order}: a greeting or FAQ only works on an ad whose button opens a chat (WhatsApp, Messenger or Instagram). No action was saved.`);
  const next = structuredClone(creative) as Row;
  storyBody(next)!.page_welcome_message = welcomeMessage(welcome);
  return { ...step, welcome_message: welcome,
    params: { ...step.params, creative: typeof step.params.creative === 'string' ? JSON.stringify(next) : next } };
}

/**
 * Completes the steps for new ads before the owner sees them: greeting and FAQ inside the creative, an image address
 * Meta can fetch, and a pause for each ad that the connector only stages as a draft. Meta stages those drafts switched
 * on, so without the pause an ad would spend as soon as someone publishes the draft.
 */
export function prepareNewAds(steps: Row[], draft: boolean): Row[] {
  const ready = [...steps].sort((a, b) => a.order - b.order).map(step => {
    const tool = short(step.tool);
    if (tool === 'ads_creative_upload_media' && step.params?.media_type === 'IMAGE') {
      const url = driveImageUrl(step.params.media_url);
      return url ? { ...step, params: { ...step.params, media_url: url } } : step;
    }
    if (tool !== 'ads_create_ad') {
      if (step.welcome_message) throw Error(`Step ${step.order}: welcome_message belongs on the ads_create_ad step. No action was saved.`);
      return step;
    }
    const creative = parsed(step.params?.creative);
    if (draft && !step.params?.source_ad_id && !step.adCopy && isRow(creative) && /^\$\d+\./.test(String(creative.creative_id ?? '')))
      throw Error(`Step ${step.order}: put the full object_story_spec (Page, Instagram account, media, primary text, headline, description, button) in this step's creative and drop the ads_create_creative step. A draft that only refers to a creative opens with empty text in Ads Manager. No action was saved.`);
    return embedWelcome(step);
  });
  if (!draft) return ready;
  const paused = new Set(ready.map(step => pausesNewAd(step, ready)));
  let order = Math.max(0, ...ready.map(step => Number(step.order) || 0));
  return [...ready, ...ready.filter(step => short(step.tool) === 'ads_create_ad' && !paused.has(step.order)).map(step => ({
    order: ++order, description: `Switch off the new draft: ${step.params?.ad_name ?? 'ad'}`, tool: 'ads_update_entity',
    params: { ad_account_id: step.params?.ad_account_id, entity_type: 'ad', entity_id: `$${step.order}.ad_id`, fields: pauseFields },
  }))];
}
