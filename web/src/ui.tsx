import { tx } from './i18n';
import { cloneElement, isValidElement, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { marked } from 'marked';
import DOMPurify from 'dompurify';
import { AlertTriangle, ArrowDownRight, ArrowUpRight, Check, CircleAlert, CircleCheck, CircleDashed, CircleSlash, Crown, Info, Loader2, Megaphone, Minus, MousePointerClick, Palette, Search, Users, X } from 'lucide-react';
import { fmt, initials, useApp } from './api';

export function Button({ children, variant, size, icon, busy, ...p }: { children?: ReactNode; variant?: 'primary' | 'ghost' | 'danger'; size?: 'sm'; icon?: ReactNode; busy?: boolean } & React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return <button {...p} disabled={p.disabled || busy} className={`btn ${variant ?? ''} ${size ?? ''} ${p.className ?? ''}`}>{busy ? <Loader2 className="spin" /> : icon}{children}</button>;
}
export function Field({ label, hint, full, children }: { label: string; hint?: string; full?: boolean; children: ReactNode }) {
  const generated = useId();
  const control = isValidElement<{ id?: string; 'aria-describedby'?: string }>(children) && [Input, Textarea, Select, 'input', 'textarea', 'select'].includes(children.type as typeof Input);
  const id = control ? children.props.id ?? generated : undefined;
  const hintId = hint && id ? `${id}-hint` : undefined;
  return <div className={`field ${full ? 'full' : ''}`}><label htmlFor={id}>{label}</label>
    {control ? cloneElement(children, { id, 'aria-describedby': [children.props['aria-describedby'], hintId].filter(Boolean).join(' ') || undefined }) : children}
    {hint && <span className="hint" id={hintId}>{hint}</span>}
  </div>;
}
export const Input = (p: React.InputHTMLAttributes<HTMLInputElement>) => <input {...p} className={`input ${p.className ?? ''}`} />;
export const Textarea = (p: React.TextareaHTMLAttributes<HTMLTextAreaElement>) => <textarea {...p} className={`textarea ${p.className ?? ''}`} />;
export function Select({ options, ...p }: { options: (string | { value: string; label: string })[] } & React.SelectHTMLAttributes<HTMLSelectElement>) {
  return <select {...p} className={`select ${p.className ?? ''}`}>{options.map((o) => typeof o === 'string' ? <option key={o} value={o}>{tx(o)}</option> : <option key={o.value} value={o.value}>{o.label}</option>)}</select>;
}
export const Toggle = ({ on, onChange, label, disabled }: { on: boolean; onChange: (v: boolean) => void; label?: string; disabled?: boolean }) =>
  <button type="button" role="switch" aria-checked={on} aria-label={label} disabled={disabled} className={`toggle ${on ? 'on' : ''}`} onClick={(e) => { e.stopPropagation(); onChange(!on); }} />;
/**
 * On a narrow screen a row of tabs or filters scrolls sideways. This marks the row with `more` while something is hidden past
 * its right edge (the CSS fades that edge), and keeps the chosen item in view.
 */
function useMoreRight<E extends HTMLElement>(value: unknown) {
  const ref = useRef<E>(null);
  useEffect(() => {
    const el = ref.current; if (!el) return;
    const mark = () => { el.classList.toggle('more', el.scrollWidth - el.clientWidth - el.scrollLeft > 2); el.classList.toggle('less', el.scrollLeft > 2); };
    mark(); el.addEventListener('scroll', mark, { passive: true }); window.addEventListener('resize', mark);
    return () => { el.removeEventListener('scroll', mark); window.removeEventListener('resize', mark); };
  }, []);
  useEffect(() => {
    const el = ref.current; const on = el?.querySelector<HTMLElement>('.on'); if (!el || !on || el.scrollWidth <= el.clientWidth) return;
    const left = on.getBoundingClientRect().left - el.getBoundingClientRect().left + el.scrollLeft;
    el.scrollLeft = Math.min(el.scrollWidth - el.clientWidth, Math.max(0, left - (el.clientWidth - on.offsetWidth) / 2));
  }, [value]);
  return ref;
}
export function Seg<T extends string>({ value, onChange, options }: { value: T; onChange: (v: T) => void; options: { value: T; label: string; count?: number }[] }) {
  const ref = useMoreRight<HTMLDivElement>(value);
  return <div className="seg" ref={ref}>{options.map((o) => <button key={o.value} className={value === o.value ? 'on' : ''} onClick={() => onChange(o.value)}>{o.label}{o.count ? <span className="n">{o.count}</span> : null}</button>)}</div>;
}
export function Tabs({ value, onChange, tabs }: { value: string; onChange: (v: string) => void; tabs: { id: string; label: string; count?: number }[] }) {
  const ref = useMoreRight<HTMLDivElement>(value);
  return <div className="tabs" role="tablist" ref={ref}>{tabs.map((t) => <button key={t.id} role="tab" aria-selected={value === t.id} className={`tab ${value === t.id ? 'on' : ''}`} onClick={() => onChange(t.id)}>{t.label}{t.count ? <span className="n">{t.count}</span> : null}</button>)}</div>;
}
export function Card({ title, actions, children, pad = true, sub }: { title?: ReactNode; sub?: ReactNode; actions?: ReactNode; children?: ReactNode; pad?: boolean }) {
  return <section className="card">{title && <div className="card-head"><div className="grow"><h2>{title}</h2>{sub && <div className="small muted">{sub}</div>}</div>{actions}</div>}<div className={pad ? 'card-body' : ''}>{children}</div></section>;
}
/** An empty place: a small robot (resting, or pleased when `art` is "ok"), one plain sentence and, where there is one, the button that fills it. */
export function Empty({ title, children, action, art = 'rest' }: { title: string; children?: ReactNode; action?: ReactNode; art?: 'rest' | 'ok' }) {
  return <div className={`empty ${art}`}><div className="empty-art" aria-hidden><Bot status={art === 'ok' ? 'idle' : 'resting'} />{art === 'ok' && <span className="tick"><Check /></span>}</div>
    <div className="empty-say"><div className="t">{title}</div>{children && <p className="small">{children}</p>}{action}</div></div>;
}
export function Callout({ tone = 'info', children, action }: { tone?: 'info' | 'warn' | 'bad' | 'good'; children: ReactNode; action?: ReactNode }) {
  const Icon = tone === 'warn' ? AlertTriangle : tone === 'bad' ? CircleAlert : tone === 'good' ? CircleCheck : Info;
  return <div className={`callout ${tone === 'info' ? '' : tone}`}><Icon /><div className="grow small">{children}</div>{action}</div>;
}
export function Loading({ rows = 4 }: { rows?: number }) { return <div className="skel-wrap" aria-busy="true" aria-label={tx('Loading')}>{Array.from({ length: rows }, (_, i) => <div key={i} className="skel" style={{ height: i === 0 ? 22 : 14, width: `${[46, 88, 72, 80, 60][i % 5]}%` }} />)}</div>; }

const STATUS: Record<string, { tone: string; label: string; Icon: any }> = {
  succeeded: { tone: 'good', get label() { return tx('Done'); }, Icon: Check }, done: { tone: 'good', get label() { return tx('Done'); }, Icon: Check }, connected: { tone: 'good', get label() { return tx('Connected'); }, Icon: Check },
  approved: { tone: 'info', get label() { return tx('Approved'); }, Icon: Check }, running: { tone: 'info', get label() { return tx('Working'); }, Icon: Loader2 }, executing: { tone: 'info', get label() { return tx('Being applied'); }, Icon: Loader2 },
  queued: { tone: '', get label() { return tx('Queued'); }, Icon: CircleDashed }, proposed: { tone: 'warn', get label() { return tx('Waiting for your decision'); }, Icon: CircleDashed }, pending: { tone: '', get label() { return tx('Starting'); }, Icon: CircleDashed },
  partial: { tone: 'warn', get label() { return tx('Partly done'); }, Icon: AlertTriangle }, degraded: { tone: 'warn', get label() { return tx('Needs attention'); }, Icon: AlertTriangle }, 'needs-auth': { tone: 'warn', get label() { return tx('Sign-in needed'); }, Icon: AlertTriangle },
  failed: { tone: 'bad', get label() { return tx('Failed'); }, Icon: X }, rejected: { tone: '', get label() { return tx('Rejected'); }, Icon: CircleSlash }, superseded: { tone: '', get label() { return tx('Replaced by a revision'); }, Icon: CircleSlash }, cancelled: { tone: '', get label() { return tx('Stopped'); }, Icon: CircleSlash },
  not_configured: { tone: '', get label() { return tx('Not set up'); }, Icon: Minus }, disabled: { tone: '', get label() { return tx('Off'); }, Icon: Minus },
  brief: { tone: '', get label() { return tx('Brief'); }, Icon: CircleDashed }, draft: { tone: '', get label() { return tx('Draft'); }, Icon: CircleDashed }, review: { tone: 'warn', get label() { return tx('Ready for review'); }, Icon: CircleDashed },
  needs_rewrite: { tone: 'bad', get label() { return tx('Needs rewrite'); }, Icon: X }, published: { tone: 'good', get label() { return tx('Published'); }, Icon: Check },
  blueprint_ready: { tone: 'good', get label() { return tx('Build plan ready'); }, Icon: Check }, in_progress: { tone: 'info', get label() { return tx('Team working'); }, Icon: Loader2 },
  suggested: { tone: 'warn', get label() { return tx('Suggested'); }, Icon: CircleDashed }, accepted: { tone: 'good', get label() { return tx('Accepted'); }, Icon: Check },
  catalogued: { tone: '', get label() { return tx('Catalogued'); }, Icon: Check }, uploaded: { tone: 'good', get label() { return tx('Uploaded'); }, Icon: Check }, approved_for_upload: { tone: 'info', get label() { return tx('Approved for upload'); }, Icon: Check },
};
export function Status({ value, label }: { value: string; label?: string }) {
  const s = STATUS[value] ?? { tone: '', label: value, Icon: Minus };
  return <span className={`badge ${s.tone} ${s.Icon === Loader2 ? 'live' : ''}`}>{label ?? s.label}</span>;
}
export const Risk = ({ value }: { value: string }) => <span className="row tiny dim" style={{ gap: 6 }}><span className={`risk-dot ${value}`} />{tx(`${value} risk`)}</span>;
export function DeptChip({ dept }: { dept: string }) {
  const { boot } = useApp();
  return <span className="tag dept" data-dept={dept}>{boot.departments.find((d) => d.id === dept)?.name ?? dept}</span>;
}
/** Each team's own sign: its icon on its colour. The colour comes from data-dept (see "departments" in theme.css). */
const DEPT_ICON: Record<string, any> = { exec: Crown, seo: Search, meta: Megaphone, google: MousePointerClick, creative: Palette };
export function DeptMark({ dept, size }: { dept: string; size?: 'sm' | 'lg' }) {
  const Icon = DEPT_ICON[dept] ?? Users;
  return <span className={`dept-mark ${size ?? ''}`} data-dept={dept} aria-hidden><Icon /></span>;
}
export function Avatar({ agentId, lg }: { agentId: string; lg?: boolean }) {
  const { boot } = useApp();
  const a = boot.agents.find((x) => x.id === agentId) ?? boot.retired_agents?.[agentId] as any;
  return <span className={`avatar ${lg ? 'lg' : ''} ${a?.role === 'manager' || a?.role === 'cmo' ? 'lead' : ''}`} data-dept={a?.dept} aria-hidden>{initials(a?.name ?? agentId ?? '?')}</span>;
}
/** Stored runs, reports and actions can carry the id of a role that no longer exists: show its old name, or failing that the id. */
export const agentName = (boot: any, id: string) => boot.agents.find((a: any) => a.id === id)?.name ?? boot.retired_agents?.[id]?.name ?? id;
/** A small desk worker. Its posture and light say what it is doing. Shared by the flat office and the 3D office. */
export function Bot({ status, lead }: { status: string; lead?: boolean }) {
  return <svg className="bot-fig" viewBox="0 0 64 72" aria-hidden>
    <ellipse className="shadow" cx="32" cy="68" rx="18" ry="3.5" />
    <g className="body">
      <line className="antenna" x1="32" y1="9" x2="32" y2="16" />
      <circle className="lamp" cx="32" cy="7" r="4" />
      <rect className="ear" x="6.5" y="23" width="9" height="14" rx="4" /><rect className="ear" x="48.5" y="23" width="9" height="14" rx="4" />
      <rect className="head" x="13" y="16" width="38" height="28" rx="10" />
      {status === 'resting' || status === 'off' ? <><path className="eye-shut" d="M22 31 q4 3 8 0" /><path className="eye-shut" d="M34 31 q4 3 8 0" /></>
        : <><circle className="eye" cx="26" cy="30" r="3.4" /><circle className="eye" cx="38" cy="30" r="3.4" /></>}
      <rect className="torso" x="19" y="46" width="26" height="16" rx="6" />
      {lead ? <path className="tie" d="M32 47 l3 5 -3 8 -3 -8 z" /> : <rect className="chest" x="27" y="51" width="10" height="5" rx="2.5" />}
    </g>
    {status === 'resting' && <text className="zzz" x="50" y="16">z</text>}
  </svg>;
}
/**
 * Anything that removes something, starts work that uses the plan, or changes a live account asks once, inline, instead of
 * opening a browser dialog: the first press arms the button, the second within a few seconds does it.
 * `calm` is for starting work (the second press is the accent colour); without it the second press is red, for removing or stopping.
 */
export function ConfirmButton({ label, confirmLabel = tx('Confirm'), onConfirm, icon, text, variant, size = 'sm', calm, disabled, busy }: { label: string; confirmLabel?: string; onConfirm: () => void; icon?: ReactNode; text?: string;
  variant?: 'primary' | 'ghost' | 'danger'; size?: 'sm' | 'md'; calm?: boolean; disabled?: boolean; busy?: boolean }) {
  const [armed, setArmed] = useState(false);
  useEffect(() => { if (!armed) return; const t = setTimeout(() => setArmed(false), 4000); return () => clearTimeout(t); }, [armed]);
  const sz = size === 'sm' ? 'sm' : '';
  if (busy) return <button type="button" className={`btn ${sz} ${variant ?? ''}`} disabled><Loader2 className="spin" />{text}</button>;
  return armed ? <button type="button" className={`btn ${sz} ${calm ? 'primary' : 'danger'}`} onClick={(e) => { e.stopPropagation(); setArmed(false); onConfirm(); }} onBlur={() => setArmed(false)}>{confirmLabel}</button>
    : text ? <button type="button" className={`btn ${sz} ${variant ?? ''}`} title={label} disabled={disabled} onClick={(e) => { e.stopPropagation(); setArmed(true); }}>{icon}{text}</button>
    : <button type="button" className="icon-btn" aria-label={label} title={label} disabled={disabled} onClick={(e) => { e.stopPropagation(); setArmed(true); }}>{icon}</button>;
}
/** Said in the hover text of every button that starts work. */
export const USES_PLAN = { toString: () => tx('It uses some of your model plan.') };

/**
 * A long page in named sections: the list of them stays at the top while the page scrolls, and a press jumps to one.
 * `right` holds the page's own button (Settings puts Save there).
 */
export function SectionNav({ sections, right, note }: { sections: { id: string; label: string; count?: number }[]; right?: ReactNode; note?: ReactNode }) {
  const jump = (id: string) => document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  const ref = useMoreRight<HTMLElement>(null);
  return <div className="section-nav"><nav className="section-links" ref={ref} aria-label={tx('Sections of this page')}>{sections.map((s) => <button key={s.id} onClick={() => jump(s.id)}>{s.label}{s.count ? <span className="n">{s.count}</span> : null}</button>)}</nav>
    {right}{note && <div className="section-note tiny muted">{note}</div>}</div>;
}
/** One named section of a long page. */
export function Section({ id, title, sub, children }: { id: string; title: string; sub?: ReactNode; children: ReactNode }) {
  return <section id={id} className="page-section" aria-label={title}><div className="page-section-head"><h2>{title}</h2>{sub && <p className="small dim">{sub}</p>}</div>{children}</section>;
}

/** The short version of a report for the owner: its saved brief (at most three lines), or for reports saved before briefs existed, the first sentence or two of the summary. */
export function briefOf(r: any): { lines: string[]; saved: boolean } {
  const b = r?.brief ?? r?.data?.brief;
  if (typeof b === 'string' && b.trim()) return { lines: b.split(/\r?\n/).map((s) => s.trim()).filter(Boolean).slice(0, 3), saved: true };
  const clean = String(r?.summary ?? '').replace(/[*_`#>|]/g, '').replace(/\s+/g, ' ').trim();
  if (!clean) return { lines: [], saved: false };
  const max = 220; const ends: number[] = []; const re = /[.!?](?=\s|$)/g;
  for (let m = re.exec(clean); m && ends.length < 2; m = re.exec(clean)) if (m.index >= 20) ends.push(m.index + 1);
  let out = ends[1] && ends[1] <= max ? clean.slice(0, ends[1]) : ends[0] ? clean.slice(0, ends[0]) : clean;
  if (out.length > max) { const cut = out.slice(0, max - 1); out = `${cut.slice(0, Math.max(cut.lastIndexOf(' '), 60)).replace(/[,;:]$/, '')}…`; }
  return { lines: [out], saved: false };
}
export function Brief({ report, size, lead }: { report: any; size?: 'sm'; lead?: boolean }) {
  const { lines, saved } = briefOf(report);
  if (!lines.length) return null;
  const cls = `brief ${size ?? ''} ${lead ? 'lead' : ''}`;
  if (!saved || lines.length !== 3) return <div className={`${cls} plain`}>{lines.map((l, i) => <div key={i}>{l}</div>)}</div>;
  const keys = [report?.kind === 'review' ? tx('Verdict') : tx('Found'), tx('Change'), tx('Result')];
  return <dl className={cls}>{keys.map((k, i) => [<dt key={k}>{k}</dt>, <dd key={`${k}v`}>{lines[i]}</dd>])}</dl>;
}
/** How a manager's review ended, as a short label; null when the report carries no verdict. */
export const verdictLabel = (r: any): string | null => { const v = r?.data?.review?.verdict; return v === 'approved' ? tx('Approved') : v === 'revise' ? tx('Sent back once for revision') : null; };

export function Drawer({ title, sub, intro, onClose, children, foot, wide, dir, closeLabel = tx('Close') }: { title: ReactNode; sub?: ReactNode; /** One plain sentence: what this drawer is for. */ intro?: ReactNode; onClose: () => void; children: ReactNode; foot?: ReactNode; wide?: boolean; dir?: 'rtl' | 'ltr'; closeLabel?: string }) {
  const ref = useRef<HTMLDialogElement>(null);
  const label = useId();
  useLayoutEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => { if (dialog.open) dialog.close(); };
  }, []);
  return <dialog className="drawer-modal" ref={ref} aria-labelledby={label} onCancel={e => { e.preventDefault(); onClose(); }} onMouseDown={e => e.target === e.currentTarget && onClose()}>
    <aside className={`drawer ${wide ? 'wide' : ''}`} dir={dir}>
      <div className="drawer-head"><div className="grow"><h1 id={label} style={{ fontSize: 18 }}>{title}</h1>{sub && <div className="small dim" style={{ marginTop: 3 }}>{sub}</div>}</div><button className="icon-btn" onClick={onClose} aria-label={closeLabel}><X /></button></div>
      <div className="drawer-body">{intro && <p className="drawer-intro small dim">{intro}</p>}{children}</div>
      {foot && <div className="drawer-foot">{foot}</div>}
    </aside>
  </dialog>;
}
// Agent text can quote a hostile page. An image or a style in it would load by itself and could carry data out in its address,
// so media, forms and styles are dropped and only links, which the reader has to press, stay.
const AGENT_HTML = { FORBID_TAGS: ['img', 'picture', 'source', 'video', 'audio', 'track', 'svg', 'math', 'style', 'form', 'button', 'select', 'textarea'], FORBID_ATTR: ['style', 'background', 'srcset', 'poster'] };
export function Markdown({ text }: { text: string }) {
  const html = useMemo(() => DOMPurify.sanitize(marked.parse(text ?? '', { async: false, gfm: true }) as string, AGENT_HTML), [text]);
  return <div className="md" dangerouslySetInnerHTML={{ __html: html }} />;
}

// ── stat tile: value, change against the previous equal period, direction judged by whether up is good
export function Stat({ label, value, cur, prev, goodWhen = 'up', foot }: { label: string; value: string; cur?: number | null; prev?: number | null; goodWhen?: 'up' | 'down'; foot?: ReactNode }) {
  let delta: ReactNode = null;
  if (cur != null && prev != null && prev !== 0 && Number.isFinite(cur) && Number.isFinite(prev)) {
    const ch = (cur - prev) / Math.abs(prev);
    const flat = Math.abs(ch) < 0.005;
    const good = flat ? null : (ch > 0) === (goodWhen === 'up');
    delta = <span className={`delta ${flat ? 'flat' : good ? 'up' : 'down'}`}>{flat ? <Minus /> : ch > 0 ? <ArrowUpRight /> : <ArrowDownRight />}{Math.abs(ch * 100).toFixed(1)}%</span>;
  }
  return <div className="card stat"><div className="label">{label}</div><div className="value">{value}</div><div className="foot">{delta}{delta && <span>{tx('vs previous period')}</span>}{foot}</div></div>;
}

// ── line chart: one measure, one axis, crosshair + tooltip
export function LineChart({ data, color = 'var(--accent)', height = 190, format = (v: number) => fmt.n(v), label, invert }: { data: { date: string; value: number }[]; color?: string; height?: number; format?: (v: number) => string; label: string; invert?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(600);
  const [hover, setHover] = useState<number | null>(null);
  useLayoutEffect(() => { if (!ref.current) return; const ro = new ResizeObserver(([e]) => setW(Math.max(240, e.contentRect.width))); ro.observe(ref.current); return () => ro.disconnect(); }, []);
  if (data.length < 2) return <div className="empty plain small" style={{ height }}>{tx('Not enough data to chart yet.')}</div>;
  const padL = 44, padR = 10, padT = 10, padB = 22;
  const vals = data.map((d) => d.value);
  let min = Math.min(...vals), max = Math.max(...vals);
  if (!invert) min = Math.min(0, min);
  if (max === min) max = min + 1;
  const span = max - min; const top = max + span * 0.08; const bot = invert ? Math.max(0, min - span * 0.08) : min;
  const x = (i: number) => padL + (i / (data.length - 1)) * (w - padL - padR);
  const y = (v: number) => { const t = (v - bot) / (top - bot); return padT + (invert ? t : 1 - t) * (height - padT - padB); };
  const path = data.map((d, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(d.value).toFixed(1)}`).join('');
  const base = invert ? padT : height - padB;
  const ticks = [0, 0.5, 1].map((t) => bot + (top - bot) * t);
  const xl = [0, Math.floor((data.length - 1) / 2), data.length - 1];
  const short = (s: string) => new Date(s).toLocaleDateString('en-AU', { day: 'numeric', month: 'short' });
  return <div className="chart" ref={ref} role="img" aria-label={tx`${label}: ${short(data[0].date)} to ${short(data[data.length - 1].date)}`}>
    <svg height={height} viewBox={`0 0 ${w} ${height}`}
      onMouseMove={(e) => { const r = e.currentTarget.getBoundingClientRect(); const i = Math.round(((e.clientX - r.left - padL) / (w - padL - padR)) * (data.length - 1)); setHover(Math.max(0, Math.min(data.length - 1, i))); }}
      onMouseLeave={() => setHover(null)}>
      {ticks.map((t, i) => <g key={i}><line x1={padL} x2={w - padR} y1={y(t)} y2={y(t)} stroke="var(--grid)" strokeWidth="1" /><text x={padL - 8} y={y(t) + 4} textAnchor="end" fontSize="11" fill="var(--ink-3)">{format(t)}</text></g>)}
      {xl.map((i) => <text key={i} x={x(i)} y={height - 5} textAnchor={i === 0 ? 'start' : i === data.length - 1 ? 'end' : 'middle'} fontSize="11" fill="var(--ink-3)">{short(data[i].date)}</text>)}
      <path d={`${path}L${x(data.length - 1)},${base}L${x(0)},${base}Z`} fill={color} opacity="0.13" />
      <path d={path} fill="none" stroke={color} strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" />
      {hover != null && <g><line x1={x(hover)} x2={x(hover)} y1={padT} y2={height - padB} stroke="var(--line-strong)" /><circle cx={x(hover)} cy={y(data[hover].value)} r="4.5" fill={color} stroke="var(--surface)" strokeWidth="2" /></g>}
    </svg>
    {hover != null && <div className="tip" style={{ left: x(hover), top: y(data[hover].value) }}><b>{format(data[hover].value)}</b>, {short(data[hover].date)}</div>}
  </div>;
}

/** Sum the last `days` dated rows and the equal period before them. */
export function periods(rows: any[], days = 28) {
  const sorted = [...rows].sort((a, b) => a.date.localeCompare(b.date));
  const cur = sorted.slice(-days), prev = sorted.slice(-days * 2, -days);
  const sum = (set: any[], k: string) => set.reduce((s, r) => s + (Number(r[k]) || 0), 0);
  return { cur, prev, sum, through: sorted.at(-1)?.date ?? null, hasPrev: prev.length >= Math.min(days, 7) };
}
