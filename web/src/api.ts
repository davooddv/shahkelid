import { isPersian, tx } from './i18n';
import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';

export async function api<T = any>(path: string, opts: { method?: string; body?: unknown } = {}): Promise<T> {
  let r: Response;
  try { r = await fetch(`/api${path}`, { method: opts.method ?? (opts.body ? 'POST' : 'GET'), headers: opts.body ? { 'Content-Type': 'application/json' } : undefined, body: opts.body ? JSON.stringify(opts.body) : undefined }); }
  catch { throw new Error(tx('The panel did not respond. Reconnect and check the current status before retrying.')); }
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error ? tx(j.error) : tx`The panel returned HTTP ${r.status}. Refresh the page to check the current status.`);
  return j as T;
}

// One shared live stream; pages subscribe to the event types they care about.
type Live = { type: string; wsId?: string; [k: string]: any };
const subs = new Set<(e: Live) => void>();
let es: EventSource | null = null;
// The panel's own server can be stopped while this page stays open. The live stream tells us when; on return every page reloads its data.
let offline = false;
const offSubs = new Set<(v: boolean) => void>();
function setOffline(v: boolean) {
  if (offline === v) return;
  offline = v; offSubs.forEach((f) => f(v));
  if (!v) subs.forEach((f) => f({ type: '__online' }));
}
export function useOffline() {
  const [v, setV] = useState(offline);
  useEffect(() => { ensureStream(); offSubs.add(setV); setV(offline); return () => { offSubs.delete(setV); }; }, []);
  return v;
}
function ensureStream() {
  if (es) return;
  es = new EventSource('/api/stream');
  es.onerror = () => setOffline(true);
  es.onopen = () => setOffline(false);
  es.onmessage = (m) => { try { const e = JSON.parse(m.data); subs.forEach((f) => f(e)); } catch { /* ignore malformed frame */ } };
}
export function useLive(fn: (e: Live) => void) {
  const ref = useRef(fn); ref.current = fn;
  useEffect(() => { ensureStream(); const f = (e: Live) => ref.current(e); subs.add(f); return () => { subs.delete(f); }; }, []);
}

/** Fetch + auto-refresh when a live event of one of the watched types arrives. */
export function useData<T = any>(path: string | null, watch: string[] = []) {
  const [state, setState] = useState<{ path: string; data: T | null; error: string | null } | null>(null);
  const timer = useRef<number | undefined>(undefined);
  const version = useRef(0);
  const reload = useCallback(() => {
    // A direct refresh already covers any live events waiting in this hook.
    window.clearTimeout(timer.current);
    timer.current = undefined;
    if (!path) { setState(null); return Promise.resolve(); }
    const request = ++version.current;
    return api<T>(path).then(data => {
      if (request === version.current) setState({ path, data, error: null });
    }).catch((e: Error) => {
      if (request === version.current) setState(previous => ({ path, data: previous?.path === path ? previous.data : null, error: e.message }));
    });
  }, [path]);
  useEffect(() => {
    void reload();
    return () => { version.current++; window.clearTimeout(timer.current); timer.current = undefined; };
  }, [reload]);
  const workspaceId = /^\/ws\/([^/]+)/.exec(path ?? '')?.[1];
  useLive((e) => {
    if (!path || (workspaceId && e.wsId && workspaceId !== e.wsId)) return;
    if (e.type === '__online' || watch.includes(e.type)) {
      // Coalesce bursts while streaming, without waiting for the last token.
      const chat = path.includes('/desk/') || path.endsWith('/edit-access');
      if (chat && timer.current !== undefined) return;
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => { timer.current = undefined; void reload(); }, chat ? 65 : 350);
    }
  });
  const current = state?.path === path ? state : null;
  return { data: current?.data ?? null, error: current?.error ?? null, loading: !!path && !current, reload };
}

export type Boot = { workspaces: any[]; departments: any[]; agents: any[]; retired_agents?: Record<string, { name: string; dept: string; now: string }>; pipelines: any[]; engine: any; campaign_fields: Record<string, any[]> };
export const AppCtx = createContext<{ boot: Boot; ws: any; setWs: (id: string, path?: string) => void; reloadBoot: () => Promise<void>; toast: (msg: string, bad?: boolean) => void; go: (path: string) => void; route: string[] }>(null as any);
export const useApp = () => useContext(AppCtx);

// ── formatting
const day = (s: string, options: Intl.DateTimeFormatOptions) => new Date(s).toLocaleString(isPersian() ? 'fa-IR-u-ca-gregory-nu-latn' : 'en-AU', options);
/** Agent, team and workflow names come from the server in English. */
export const inPersian = (boot: Boot): Boot => ({ ...boot,
  departments: boot.departments.map(d => ({ ...d, name: tx(d.name), blurb: tx(d.blurb ?? '') })),
  agents: boot.agents.map(a => ({ ...a, name: tx(a.name), title: tx(a.title ?? '') })),
  pipelines: boot.pipelines.map(p => ({ ...p, name: tx(p.name), description: tx(p.description ?? '') })) });
export const fmt = {
  n: (v: number | null | undefined, d = 0) => (v == null || !Number.isFinite(v) ? '–' : v.toLocaleString('en-AU', { maximumFractionDigits: d, minimumFractionDigits: d })),
  compact: (v: number | null | undefined) => (v == null || !Number.isFinite(v) ? '–' : Math.abs(v) >= 10000 ? v.toLocaleString('en-AU', { notation: 'compact', maximumFractionDigits: 1 }) : v.toLocaleString('en-AU', { maximumFractionDigits: 0 })),
  money: (v: number | null | undefined, cur?: string, d = 0) => (v == null || !Number.isFinite(v) ? '–' : v.toLocaleString('en-AU', { ...(cur ? { style: 'currency', currency: cur } : {}), maximumFractionDigits: d, minimumFractionDigits: d })),
  pct: (v: number | null | undefined, d = 1) => (v == null || !Number.isFinite(v) ? '–' : `${(v * 100).toFixed(d)}%`),
  day: (s?: string | null) => (s ? day(s, { day: 'numeric', month: 'short' }) : '–'),
  date: (s?: string | null) => (s ? day(s, { day: 'numeric', month: 'short', year: 'numeric' }) : '–'),
  dateTime: (s?: string | null) => (s ? day(s, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '–'),
  time: (s?: string | null) => (s ? new Date(s).toLocaleTimeString('en-AU', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }) : ''),
  ago: (s?: string | null) => {
    if (!s) return tx('never');
    const m = Math.round((Date.now() - new Date(s).getTime()) / 60000);
    if (m < 1) return tx('just now'); if (m < 60) return tx`${m} min ago`;
    const h = Math.round(m / 60); if (h < 24) return tx`${h} h ago`;
    const d = Math.round(h / 24); return d < 30 ? tx`${d} d ago` : fmt.date(s);
  },
  until: (s?: string | null) => {
    if (!s) return '–';
    const m = Math.round((new Date(s).getTime() - Date.now()) / 60000);
    if (m <= 0) return tx('due now'); if (m < 60) return tx`in ${m} min`;
    const h = Math.round(m / 60); if (h < 36) return tx`in ${h} h`;
    return tx`in ${Math.round(h / 24)} d`;
  },
  dur: (a?: string | null, b?: string | null) => {
    if (!a) return '–';
    const s = Math.max(0, Math.round(((b ? new Date(b).getTime() : Date.now()) - new Date(a).getTime()) / 1000));
    return s < 60 ? tx`${s}s` : tx`${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s`;
  },
};
export const DEPT_CODE: Record<string, string> = { exec: 'EXEC', seo: 'SEO', meta: 'META', google: 'GADS', creative: 'CRTV' };
export const initials = (name: string) => name.replace(/&/g, '').split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join('').toUpperCase();
