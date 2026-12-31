// One Search Console sync per business at a time, shared by the schedule, the SEO page and the report.
import { bus } from './bus.ts';
import { kvSet, now, workspace } from './db.ts';
import { syncGsc } from './google.ts';

const gscPending = new Map<string, { site: string; request: ReturnType<typeof syncGsc> }>();
export const searchRefreshing = (wsId: string) => gscPending.has(wsId);
export function refreshSearchConsole(wsId: string, read = syncGsc) {
  const site = workspace(wsId)?.settings?.gsc_site;
  if (!site) return Promise.reject(new Error('Choose a Search Console property first.'));
  const pending = gscPending.get(wsId);
  if (pending && pending.site === site) return pending.request;
  const request = read(wsId).then(result => {
    if (workspace(wsId)?.settings?.gsc_site === site) {
      kvSet(`gsc_sync_${wsId}`, now());
      kvSet(`gsc_failed_${wsId}`, '');
    }
    return result;
  }).catch(error => {
    if (workspace(wsId)?.settings?.gsc_site === site) kvSet(`gsc_failed_${wsId}`, now());
    throw error;
  }).finally(() => {
    if (gscPending.get(wsId)?.request === request) gscPending.delete(wsId);
    bus.emit('event', { type: 'connection', wsId, ts: now() });
  });
  gscPending.set(wsId, { site, request });
  return request;
}
