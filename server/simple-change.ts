import { blocks } from './google-edits.ts';

type Change = { platform: string; type: string; payload: Record<string, any> };
type Converting = { term: string; results: number }[];
const SMALL = 20;

/**
 * Why a requested change still needs the manager, or null when it is small, easy to undo and already checked by the panel itself.
 * The owner approves every change either way, and the panel reads the live value again before and after it writes.
 */
export function needsReview(changes: Change[], converting?: Converting): string | null {
  if (!changes.length) return 'No change was queued.';
  if (changes.length > 3) return 'Several changes at once.';
  for (const { platform, type, payload: p } of changes) {
    if (p.execution !== 'api') return 'The change is applied by hand.';
    // Taking away something that brings results is a decision a second person checks.
    const idle = p.reduction_check?.entity_goal_results === 0;
    const edit = p.google_edit, words = p.google_keywords;
    if (platform === 'google_ads' && edit?.kind === 'add_negatives') {
      if (!converting) return 'The searches that brought results could not be read.';
      if (edit.items.length > SMALL) return 'A long list of negative keywords.';
      if (edit.items.some((n: any) => converting.some(c => blocks(n, c.term)))) return 'A negative keyword blocks a search that brought results.';
    } else if (platform === 'google_ads' && words?.mode === 'add') {
      if (words.items.length > SMALL) return 'A long list of keywords.';
    } else if (platform === 'google_ads' && (words?.mode === 'pause' || edit?.kind === 'status' && edit.to === 'PAUSED')) {
      if (!idle || (words ?? edit).items.length > SMALL) return 'It pauses something that may bring results.';
    } else if (platform === 'meta' && type === 'pause_entity' && ['ad', 'adset', 'ad_set'].includes(p.entity?.level)) {
      if (!idle) return 'It pauses something that may bring results.';
    } else return 'It changes spend, reach, bidding or ad text.';
  }
  return null;
}
