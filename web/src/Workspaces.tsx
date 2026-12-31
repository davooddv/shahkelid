import { isPersian, tx } from './i18n';
import { useEffect, useRef, useState } from 'react';
import { Check, ChevronsUpDown, FolderPlus, Settings2 } from 'lucide-react';
import { api, useApp, useData } from './api';
import { Button, Callout, Drawer, Field, Input, Loading } from './ui';
import { businessChat } from './desk-target';

/** Switch between businesses and set up another workspace. */
export function WorkspaceMenu() {
  const { boot, ws, setWs, go, route } = useApp();
  const [open, setOpen] = useState(false); const [add, setAdd] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const switcher = useRef<HTMLButtonElement>(null);
  useEffect(() => { if (!open) return; const f = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); }; const k = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', f); document.addEventListener('keydown', k); return () => { document.removeEventListener('mousedown', f); document.removeEventListener('keydown', k); }; }, [open]);
  const fa = isPersian();
  const tr = (en: string, faText: string) => fa ? faText : en;
  const site = (w: any) => (w.site_url ? w.site_url.replace(/^https?:\/\//, '').replace(/\/$/, '') : tr('Workspace', 'فضای کاری'));
  const allApprovals = route[0] === 'approvals' && route[1] === 'all';
  const allBusinesses = (route[0] === 'desk' && (!route[1] || route[1] === 'chat')) || allApprovals;
  return <div className="ws-wrap" ref={ref}>
    <button className="ws" ref={switcher} onClick={() => setOpen(!open)} aria-haspopup="menu" aria-expanded={open}>
      <span className="grow" style={{ minWidth: 0 }}><span className="ws-name truncate">{allBusinesses ? tr('All businesses', 'همهٔ کسب‌وکارها') : ws.name}</span>
        <span className="site truncate">{allBusinesses ? tr('Agency Director', 'مدیر آژانس') : site(ws)}</span></span><ChevronsUpDown />
    </button>
    {open && <div className="ws-menu" role="menu">
      <div className="ws-menu-label">{tr('Workspaces', 'فضاهای کاری')}</div>
      {!allBusinesses && <button role="menuitem" className="ws-item" onClick={() => { go('/desk'); setOpen(false); }}>{tr('All businesses', 'همهٔ کسب‌وکارها')}</button>}
      {boot.workspaces.map((w) => <button key={w.id} role="menuitem" className={`ws-item ${!allBusinesses && w.id === ws.id ? 'on' : ''}`}
        onClick={() => { setWs(w.id, route[0] === 'desk' ? businessChat(w.id) : allApprovals ? '/approvals' : undefined); setOpen(false); }}>
        <span className="grow" style={{ minWidth: 0 }}><span className="ws-name truncate">{w.name}</span><span className="site truncate" title={w.cwd}>{site(w)}</span></span>{!allBusinesses && w.id === ws.id && <Check />}</button>)}
      <hr className="sep" />
      <button role="menuitem" className="ws-item" onClick={() => { setAdd(true); setOpen(false); }}><FolderPlus /><span>{tr('Add a business', 'افزودن کسب‌وکار')}</span></button>
      <button role="menuitem" className="ws-item" onClick={() => { go('/settings'); setOpen(false); }}><Settings2 /><span>{tr('Workspace settings', 'تنظیمات فضای کاری')}</span></button>
    </div>}
    {add && <AddProject onClose={() => { setAdd(false); requestAnimationFrame(() => switcher.current?.focus()); }} fa={fa} />}
  </div>;
}

function AddProject({ onClose, fa }: { onClose: () => void; fa: boolean }) {
  const { reloadBoot, setWs, toast, go } = useApp();
  const [existing, setExisting] = useState(false);
  const { data, error } = useData<any[]>(existing ? '/claude-projects' : null);
  const [f, setF] = useState({ name: '', site_url: '', cwd: '', goal: '' });
  const [formError, setFormError] = useState('');
  const [busy, setBusy] = useState(false);
  const tr = (en: string, faText: string) => fa ? faText : en;
  const create = async () => {
    setBusy(true); setFormError('');
    try {
      const { name, site_url, goal, cwd } = f;
      const w = await api('/workspaces', { body: { name, site_url, cwd: existing ? cwd : '', settings: { goal, ...(fa ? { locale: 'fa' } : {}) } } });
      await reloadBoot(); setWs(w.id); onClose(); go('/connections');
      toast(tr(`${w.name} is ready for setup.`, `فضای کاری ${w.name} ساخته شد.`));
    } catch (e) { setFormError((e as Error).message); }
    finally { setBusy(false); }
  };
  return <Drawer dir={fa ? 'rtl' : 'ltr'} closeLabel={tr('Close', 'بستن')} title={tr('Add a business', 'افزودن کسب‌وکار')} sub={tr('Give the team a workspace for this business and its accounts.', 'برای این کسب‌وکار و حساب‌هایش یک فضای کاری بسازید.')} onClose={onClose}
    foot={<><Button onClick={onClose}>{tr('Cancel', 'انصراف')}</Button><Button variant="primary" busy={busy} disabled={!f.name.trim()} type="submit" form="new-business">{tr('Create workspace', 'ساخت فضای کاری')}</Button></>}>
    <form id="new-business" className="col connection-controls" dir={fa ? 'rtl' : 'ltr'} onSubmit={e => { e.preventDefault(); void create(); }}>
      <div className="form-grid">
        <Field label={tr('Business name', 'نام کسب‌وکار')}><Input autoFocus required maxLength={120} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
        <Field label={tr('Website (optional)', 'وب‌سایت (اختیاری)')}><Input dir="ltr" value={f.site_url} onChange={(e) => setF({ ...f, site_url: e.target.value })} placeholder="example.com" /></Field>
        <Field label={tr('Marketing goal (optional)', 'هدف بازاریابی (اختیاری)')} full><Input maxLength={400} value={f.goal} onChange={(e) => setF({ ...f, goal: e.target.value })} placeholder={tr('e.g. Book more consultations', 'مثلاً افزایش رزرو مشاوره')} /></Field>
      </div>
      {formError && <div role="alert"><Callout tone="warn">{formError}</Callout></div>}
      <details onToggle={e => setExisting(e.currentTarget.open)}><summary>{tr('Use an existing project folder', 'استفاده از پوشهٔ پروژهٔ موجود')}</summary>
    <div className="col" style={{ gap: 8 }}><h3>{tx('Folders Claude Code already uses')}</h3>
      {!data ? (error ? <p className="small" style={{ color: 'var(--bad)' }}>{tx('The folder list could not be loaded (')}{error}{tx('). You can still type the folder path below.')}</p> : <Loading rows={3} />) : data.length === 0 ? <p className="small muted">{tx('None found. Type the folder path below.')}</p> :
        <div className="card"><div className="rows">{data.map((p) => <button type="button" key={p.path} className={`lrow click ws-pick ${f.cwd === p.path ? 'on' : ''}`} disabled={!!p.workspace_id} onClick={() => setF({ ...f, name: f.name || p.name, cwd: p.path })}>
          <span className="grow" style={{ minWidth: 0, textAlign: 'start' }}><span className="title">{p.name}</span><span className="tiny muted truncate" style={{ display: 'block' }}>{p.path}</span>
            <span className="tiny muted">{[p.has_claude_md ? tx('has CLAUDE.md') : tx('no CLAUDE.md'), p.has_knowledge ? tx('knowledge folder') : null].filter(Boolean).join(', ')}</span></span>
          {p.workspace_id ? <span className="tag">{tx('Added')}</span> : f.cwd === p.path ? <Check style={{ width: 16, height: 16 }} /> : null}</button>)}</div></div>}
    </div>
    <Field label={tr('Folder on the server', 'پوشه روی سرور')}><Input className="mono" dir="ltr" value={f.cwd} onChange={(e) => setF({ ...f, cwd: e.target.value })} /></Field>
    </details>
    </form>
  </Drawer>;
}
