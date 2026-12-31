import { isPersian, tx } from '../i18n';
import { EditAccess } from '../EditAccess';
import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowUp, Copy, Download, FolderDown, Hammer, MessagesSquare, Plus, Search, SlidersHorizontal, Trash2, X } from 'lucide-react';
import { api, fmt, useApp, useData, useLive } from '../api';
import { Button, Callout, Card, ConfirmButton, DeptMark, Drawer, Empty, Field, Input, LineChart, Loading, Markdown, Select, Stat, Status, Tabs, Textarea, Toggle, USES_PLAN, agentName } from '../ui';
import { Cycles, CycleRuns, ManagerReview, ReportList, TeamGrid } from '../shared';
import { AccountCampaigns, usePaid } from './AccountCampaigns';
import { campaignStatus } from '../CampaignFlow';
import { MetaConnection } from './MetaConnection';

type Platform = 'meta' | 'google_ads';
const changeText = (value: unknown) => typeof value === 'string' ? value : value == null ? '' : JSON.stringify(value, null, 2);
// Older chat drafts can have structured copy instructions alongside unrelated form defaults.
function copyOverrides(cfg: any) {
  return cfg.mode === 'clone' && cfg.changes && typeof cfg.changes === 'object' && !Array.isArray(cfg.changes)
    ? cfg.changes : {};
}
const TYPE_LABEL: Record<string, string> = { search: 'Search', pmax: 'Performance Max', display: 'Display', demand_gen: 'Demand Gen', shopping:'Standard Shopping' };
const visible = (w: any, c: any) => { if (!w) return true; const v = c[w.k] ?? ''; return w.in ? w.in.includes(v) : !(w.not ?? []).includes(v); };
const optLabel = (f: any, v: any) => { const o = (f.options ?? []).find((x: any) => (typeof x === 'string' ? x : x.value) === v); return o ? tx(typeof o === 'string' ? o : o.label) : String(v); };
const show = (f: any, v: any) => (f.type === 'toggle' ? (v ? tx('On') : tx('Off')) : f.type === 'select' ? optLabel(f, v) : String(v));

function FieldInput({ f, c, set }: { f: any; c: any; set: (k: string, v: any) => void }) {
  return <Field label={tx(f.label)} hint={f.hint && tx(f.hint)} full={f.full}>
    {f.type === 'select' ? <Select value={c[f.k] ?? ''} onChange={(e) => set(f.k, e.target.value)} options={f.options.map((o: any) => typeof o === 'string' ? o : { ...o, label: tx(o.label) })} />
      : f.type === 'textarea' ? <Textarea value={c[f.k] ?? ''} onChange={(e) => set(f.k, e.target.value)} placeholder={f.placeholder && tx(f.placeholder)} />
      : f.type === 'toggle' ? <div className="row"><Toggle on={!!c[f.k]} onChange={(v) => set(f.k, v)} label={tx(f.label)} /><span className="small muted">{c[f.k] ? tx('On') : tx('Off')}</span></div>
      : <Input type={f.type ?? 'text'} value={c[f.k] ?? ''} onChange={(e) => set(f.k, f.type === 'number' ? (e.target.value === '' ? '' : Number(e.target.value)) : e.target.value)} placeholder={f.placeholder && tx(f.placeholder)} />}
  </Field>;
}

// ───────────────────────── Campaign studio: describe it in the chat, watch the brief fill in, send it to the team.
function CampaignStudio({ platform, initial, onClose, onChanged }: { platform: Platform; initial: any | null; onClose: () => void; onChanged: () => void }) {
  const { boot, ws, toast } = useApp();
  const sections: any[] = boot.campaign_fields?.[platform] ?? [];
  const defaults = useMemo(() => Object.fromEntries(sections.flatMap((s) => s.fields).filter((f: any) => f.def !== undefined).map((f: any) => [f.k, f.def])), [sections]);
  const [camp, setCamp] = useState<any | null>(initial);
  const [msgs, setMsgs] = useState<any[]>([]);
  const [draft, setDraft] = useState(''); const [stream, setStream] = useState(''); const [busy, setBusy] = useState(false); const [working, setWorking] = useState('');
  const [tab, setTab] = useState<'brief' | 'all'>('brief');
  const [edits, setEdits] = useState<any | null>(null); const [name, setName] = useState(initial?.name ?? '');
  const [building, setBuilding] = useState(false);
  const scroll = useRef<HTMLDivElement>(null); const box = useRef<HTMLTextAreaElement>(null);
  const id = camp?.id;

  const loadCamp = () => id && api(`/campaigns/${id}`).then((c) => { setCamp(c); setName((n: string) => (document.activeElement?.id === 'studio-name' ? n : c.name)); });
  const loadChat = () => id && api(`/campaigns/${id}/chat`).then((r) => { setMsgs(r.messages); setBusy(r.busy); });
  useEffect(() => { loadChat(); }, [id]);
  useLive((e) => {
    if (e.type === 'campaign' && e.id === id) { loadCamp(); onChanged(); }
    if (e.type !== 'chat' || e.campaignId !== id) return;
    if (e.kind === 'delta') { setStream((s) => s + e.text); setWorking(''); }
    else if (e.kind === 'working') setWorking(String(e.tool).includes('set_fields') ? tx('Updating the brief') : String(e.tool).includes('mark_ready') ? tx('Marking the brief ready') : tx('Checking your business files'));
    else if (e.kind === 'done' || e.kind === 'error' || e.kind === 'closed') { setStream(''); setWorking(''); loadChat(); loadCamp(); }
  });
  useEffect(() => { scroll.current?.scrollTo({ top: scroll.current.scrollHeight, behavior: 'smooth' }); }, [msgs.length, stream, working]);

  const ensure = async () => {
    if (camp) return camp;
    const c = await api(`/ws/${ws.id}/campaigns`, { body: { platform, name: name.trim() || tx('New campaign'), config: defaults } });
    setCamp(c); onChanged(); return c;
  };
  const send = async (text: string) => {
    const t = text.trim(); if (!t || busy) return;
    setDraft(''); setBusy(true); setMsgs((m) => [...m, { id: `tmp${Date.now()}`, role: 'user', text: t }]);
    try { const c = await ensure(); await api(`/campaigns/${c.id}/chat`, { body: { text: t } }); }
    catch (e: any) { toast(e.message, true); setBusy(false); }
    box.current?.focus();
  };
  const cfg = edits ?? camp?.config ?? defaults;
  const set = (k: string, v: any) => setEdits({ ...cfg, [k]: v });
  const saveEdits = async () => { const c = await ensure(); await api(`/campaigns/${c.id}`, { method: 'PUT', body: { name: name.trim() || c.name, config: { ...cfg } } }); setEdits(null); await api(`/campaigns/${c.id}`).then(setCamp); onChanged(); toast(tx('Brief saved.')); };
  const saveName = async () => { if (!camp || name.trim() === camp.name || !name.trim()) return; await api(`/campaigns/${camp.id}`, { method: 'PUT', body: { name: name.trim(), config: camp.config } }); loadCamp(); onChanged(); };

  const isClone = cfg.mode === 'clone';
  const fields = sections.filter((s) => visible(s.when, cfg)).flatMap((s) => s.fields.filter((f: any) => visible(f.when, cfg)));
  const essentials = isClone ? [] : fields.filter((f: any) => f.essential);
  const empty = (v: any) => v === undefined || v === '' || v === null;
  const missing: string[] = isClone ? [empty(cfg.source_ref) && tx('Which campaign, ad set or ad to copy'), empty(cfg.changes) && empty(cfg.new_name) && empty(cfg.daily_budget) && empty(cfg.locations) && empty(cfg.landing_url) && tx('What should be different in the copy')].filter(Boolean) as string[]
    : essentials.filter((f: any) => empty(cfg[f.k])).map((f: any) => tx(f.label));
  const done = isClone ? (missing.length ? 0 : 1) : essentials.length - missing.length;
  const total = isClone ? 1 : essentials.length;
  const decided = fields.filter((f: any) => cfg[f.k] !== undefined && cfg[f.k] !== '' && cfg[f.k] !== null && (f.essential || cfg[f.k] !== f.def));
  const cloneRows = isClone ? [[tx('Copy of'), `${tx(cfg.source_level ?? 'Campaign')}: ${cfg.source_ref ?? ''}`], [tx('Changes'), changeText(cfg.changes)], [tx('New name'), cfg.new_name], [tx('Put it in'), cfg.destination]].filter((r) => r[1]) : [];
  const pipeline = isClone ? (platform === 'meta' ? 'meta-clone' : 'gads-clone') : (platform === 'meta' ? 'meta-build' : 'gads-build');
  const chain = boot.pipelines.find((p) => p.id === pipeline)?.steps.map((s: string) => agentName(boot, s)).join(' → ');

  const build = async () => {
    setBuilding(true);
    try {
      const c = await ensure();
      if (edits) await api(`/campaigns/${c.id}`, { method: 'PUT', body: { name: name.trim() || c.name, config: cfg } });
      if (platform === 'google_ads' && !isClone) {
        const existing = await api(`/ws/${ws.id}/keywords?campaign_id=${c.id}`);
        if (!existing.length && cfg.seed_keywords?.trim() && cfg.keyword_mode !== 'suggest') await api(`/ws/${ws.id}/keywords`, { body: { campaign_id: c.id, text: cfg.seed_keywords, match_type: 'phrase' } });
        if (!existing.some((k: any) => k.negative) && cfg.negatives?.trim()) await api(`/ws/${ws.id}/keywords`, { body: { campaign_id: c.id, text: cfg.negatives, match_type: 'phrase', negative: true } });
      }
      await api(`/ws/${ws.id}/pipelines/${pipeline}/run`, { body: { params: { campaign_id: c.id } } });
      toast(tx('The team has started. You will find the build in Approvals when it is ready.')); onChanged(); onClose();
    } catch (e: any) { toast(e.message, true); } finally { setBuilding(false); }
  };
  const starters = platform === 'meta'
    ? [tx('I want more leads for one product, in one area'), tx('Copy one of my campaigns and change the area or the budget'), tx('I have new photos and videos in Google Drive to promote')]
    : [tx('I want a Search campaign for one service in my area'), tx('Copy an existing campaign with a few changes'), tx('Suggest the keywords for a product I sell')];

  return <div className="scrim" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
    <aside className="drawer xl" role="dialog" aria-modal="true" aria-label={tx('Campaign studio')}>
      <div className="drawer-head" style={{ alignItems: 'center' }}>
        <div className="grow"><div className="eyebrow">{platform === 'meta' ? 'Meta Ads' : 'Google Ads'}{tx(', campaign studio')}</div>
          <input id="studio-name" className="input" style={{ border: 0, background: 'none', padding: 0, minHeight: 0, fontSize: 21, fontWeight: 600, letterSpacing: '-0.025em', boxShadow: 'none', marginTop: 4 }} value={name} onChange={(e) => setName(e.target.value)} onBlur={saveName} placeholder={tx('Untitled campaign')} aria-label={tx('Campaign name')} /></div>
        <button className="icon-btn" onClick={onClose} aria-label={tx('Close')}><X /></button>
      </div>
      <div className="studio">
        <section className="chat" aria-label={tx('Chat with the Campaign Planner')}>
          <div className="chat-scroll" ref={scroll}>
            {msgs.length === 0 && !busy ? <div className="chat-start">
              <h2>{tx('Tell me what you want to run.')}</h2>
              <p className="dim">{tx('I ask only what I cannot work out from your business files, fill in the rest, and hand a complete brief to the team. Nothing goes live from here.')}</p>
              <div className="col" style={{ gap: 8 }}>{starters.map((s) => <button key={s} className="starter" onClick={() => send(s)}>{s}</button>)}</div>
            </div> : <>
              {msgs.map((m) => <div key={m.id} className={`msg ${m.role}`}>{m.role === 'assistant' && <div className="msg-who">{tx('Campaign Planner')}</div>}<div dir="auto">{m.text}</div></div>)}
              {(stream || busy) && <div className="msg assistant"><div className="msg-who">{tx('Campaign Planner')}</div><div dir="auto">{stream}</div>{!stream && <span className="row" style={{ gap: 10 }}><span className="typing"><i /><i /><i /></span><span className="small muted">{working || (msgs.length <= 1 ? tx('Reading your business files (the first reply takes a little longer)') : tx('Thinking'))}</span></span>}</div>}
            </>}
          </div>
          <form className="composer" onSubmit={(e) => { e.preventDefault(); send(draft); }}>
            <textarea ref={box} rows={1} dir="auto" value={draft} onChange={(e) => setDraft(e.target.value)} placeholder={busy ? tx('The planner is replying…') : tx('Describe the campaign, or answer the question')} aria-label={tx('Message')}
              onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(draft); } }} autoFocus />
            <Button variant="primary" type="submit" disabled={busy || !draft.trim()} aria-label={tx('Send')} style={{ width: 42, padding: 0, height: 42 }}><ArrowUp /></Button>
          </form>
        </section>

        <section className="brief" aria-label={tx('Campaign brief')}>
          <div className="brief-scroll">
            <div className="col" style={{ gap: 8 }}>
              <div className="row"><h2 style={{ fontSize: 16 }}>{tx('Brief')}</h2><span className="right mono muted">{done}/{total}{tx(' essentials')}</span></div>
              <div className="meter"><i style={{ width: `${total ? (done / total) * 100 : 0}%` }} /></div>
            </div>
            <div className="row"><div className="seg"><button className={tab === 'brief' ? 'on' : ''} onClick={() => setTab('brief')}><MessagesSquare style={{ width: 13, height: 13 }} />{tx('What is decided')}</button><button className={tab === 'all' ? 'on' : ''} onClick={() => setTab('all')}><SlidersHorizontal style={{ width: 13, height: 13 }} />{tx('Every setting')}</button></div></div>
            {tab === 'brief' ? <>
              {missing.length > 0 && <div className="col" style={{ gap: 6 }}>{missing.map((m) => <div key={m} className="brief-missing">{tx('Still needed: ')}{m}</div>)}</div>}
              {decided.length === 0 && cloneRows.length === 0 ? <p className="small muted">{tx('Nothing decided yet. As you chat, each decision appears here. You can also switch to “Every setting” and fill it in yourself.')}</p>
                : <dl style={{ margin: 0 }}>{cloneRows.map(([k, v]) => <div key={k} className="brief-item"><dt>{k}</dt><dd>{String(v)}</dd></div>)}
                  {!isClone && decided.map((f: any) => <div key={f.k} className="brief-item"><dt>{tx(f.label)}</dt><dd>{show(f, cfg[f.k])}</dd></div>)}
                  {isClone && decided.filter((f: any) => ['daily_budget', 'landing_url', 'locations', 'drive_url', 'utm_campaign'].includes(f.k)).map((f: any) => <div key={f.k} className="brief-item"><dt>{tx(f.label)}</dt><dd>{show(f, cfg[f.k])}</dd></div>)}</dl>}
              {camp?.config?.__summary && !missing.length && <Callout tone="good">{camp.config.__summary}</Callout>}
              {!isClone && <p className="tiny muted">{tx('Settings not listed use the standard default. The strategist checks every one against the ad account before the build.')}</p>}
            </> : isClone ? <p className="small muted">{tx('This is a copy request. Edit it from “Copy from existing” in the campaign list, or tell the planner what to change.')}</p>
              : <div className="form-grid">{sections.filter((s) => visible(s.when, cfg)).map((s) => [<div key={s.title} className="form-section">{tx(s.title)}</div>, ...s.fields.filter((f: any) => visible(f.when, cfg)).map((f: any) => <FieldInput key={f.k} f={f} c={cfg} set={set} />)])}</div>}
          </div>
          <div className="drawer-foot" style={{ justifyContent: 'space-between' }}>
            <span className="tiny muted grow clamp2" title={chain}>{tx('Then: ')}{chain}</span>
            <span className="row" style={{ flex: 'none' }}>{edits && <Button onClick={saveEdits}>{tx('Save changes')}</Button>}
              <Button variant="primary" icon={isClone ? <Copy /> : <Hammer />} busy={building} disabled={missing.length > 0 || busy} onClick={build} title={missing.length ? tx`Still needed: ${missing.join(', ')}` : undefined}>{isClone ? tx('Prepare the copy') : tx('Build with the team')}</Button></span>
          </div>
        </section>
      </div>
    </aside>
  </div>;
}

// ───────────────────────── copy an existing campaign / ad set / ad and change only what is listed
function CloneForm({ platform, campaign, onClose, onSaved }: { platform: Platform; campaign: any | null; onClose: () => void; onSaved: () => void }) {
  const { ws, toast } = useApp();
  const mid = platform === 'meta' ? 'Ad set' : 'Ad group';
  const [c, setC] = useState<any>(() => {
    const config = { mode: 'clone', source_level: 'Campaign', include_children: true, ...(campaign?.config ?? {}) };
    const overrides = copyOverrides(config);
    for (const key of ['daily_budget', 'locations', 'landing_url']) {
      if (config[key] == null && ['number', 'string'].includes(typeof overrides[key])) config[key] = overrides[key];
    }
    return config;
  });
  const [name, setName] = useState(campaign?.name ?? '');
  const [busy, setBusy] = useState(false);
  const set = (k: string, v: any) => setC((p: any) => {
    const overrides = copyOverrides(p);
    return { ...p, [k]: v, ...(['daily_budget','locations','landing_url'].includes(k) && Object.hasOwn(overrides, k)
      ? { changes: { ...overrides, [k]: v } } : {}) };
  });
  const parent = tx(c.source_level === 'Ad' ? mid.toLowerCase() : 'campaign');
  const inside = c.source_level === 'Campaign' ? (platform === 'meta' ? tx('its ad sets and ads') : tx('its ad groups, keywords, ads and assets')) : (platform === 'meta' ? tx('its ads') : tx('its keywords and ads'));
  const save = async () => {
    if (!c.source_ref?.trim()) return toast(tx('Enter the name or ID of what to copy.'), true);
    if (!changeText(c.changes).trim() && !c.new_name && !c.daily_budget && !c.landing_url && !c.locations && !c.drive_url) return toast(tx('Say what should be different in the copy.'), true);
    setBusy(true);
    const label = name.trim() || tx`Copy of ${c.source_ref.trim()}`;
    try {
      if (campaign) await api(`/campaigns/${campaign.id}`, { method: 'PUT', body: { name: label, config: c } });
      else await api(`/ws/${ws.id}/campaigns`, { body: { platform, name: label, config: c } });
      toast(tx('Copy request saved.')); onSaved(); onClose();
    } catch (e: any) { toast(e.message, true); } finally { setBusy(false); }
  };
  return <Drawer wide title={campaign ? tx('Edit copy request') : tx('Copy from existing')} sub={tx('The specialist reads the original in full, keeps everything you do not mention, and returns an exact paused copy for your approval. The original is never touched.')} onClose={onClose}
    foot={<><Button onClick={onClose}>{tx('Cancel')}</Button><Button variant="primary" busy={busy} onClick={save}>{tx('Save copy request')}</Button></>}>
    <div className="form-grid">
      <div className="form-section">{tx('What to copy')}</div>
      <Field label={tx('Copy a')}><Select value={c.source_level} onChange={(e) => set('source_level', e.target.value)} options={['Campaign', mid, 'Ad']} /></Field>
      <Field label={tx`${tx(c.source_level)} name or ID`} hint={tx('Exactly as it appears in the ad account. If more than one matches, the specialist stops and lists them rather than guessing.')}><Input value={c.source_ref ?? ''} onChange={(e) => set('source_ref', e.target.value)} placeholder={platform === 'meta' ? tx('e.g. Spring offer – North region – Leads, or 1202…') : tx('e.g. Search – Spring offer – North region')} autoFocus /></Field>
      {c.source_level !== 'Campaign' && <Field label={tx('Put the copy in (optional)')} hint={tx`Leave blank to keep it in the same ${parent}. Or name another ${parent}.`} full><Input value={c.destination ?? ''} onChange={(e) => set('destination', e.target.value)} /></Field>}
      {c.source_level !== 'Ad' && <Field label={tx('Copy what is inside it')} full><div className="row"><Toggle on={c.include_children !== false} onChange={(v) => set('include_children', v)} label={tx('Copy what is inside it')} /><span className="small muted">{c.include_children !== false ? tx`Yes, with ${inside}` : tx`No, only the ${tx(c.source_level.toLowerCase())} itself`}</span></div></Field>}
      <div className="form-section">{tx('What should be different')}</div>
      <Field label={tx('Changes')} full hint={tx('Plain language is fine. Anything you do not mention stays identical to the original.')}><Textarea value={changeText(c.changes)} onChange={(e) => set('changes', e.target.value)} style={{ minHeight: 110 }} placeholder={tx('e.g. Target the South region instead of the North region.\nNew headline: "Now open in the South".\nKeep the same images and audiences.')} /></Field>
      <Field label={tx('New name (optional)')} hint={tx('Otherwise named by the workspace convention.')}><Input value={c.new_name ?? ''} onChange={(e) => set('new_name', e.target.value)} /></Field>
      <Field label={tx('New daily budget (optional)')}><Input type="number" value={c.daily_budget ?? ''} onChange={(e) => set('daily_budget', e.target.value === '' ? '' : Number(e.target.value))} /></Field>
      <Field label={tx('New landing page URL (optional)')} full><Input value={c.landing_url ?? ''} onChange={(e) => set('landing_url', e.target.value)} placeholder="https://…" /></Field>
      <Field label={tx('New locations (optional)')} full><Textarea value={c.locations ?? ''} onChange={(e) => set('locations', e.target.value)} placeholder={tx('Suburbs, postcodes or radius targets that replace the original\'s.')} style={{ minHeight: 60 }} /></Field>
      {platform === 'meta' && <Field label={tx('New creative from Google Drive (optional)')} full hint={tx('Leave blank to reuse the original\'s images and videos.')}><Input value={c.drive_url ?? ''} onChange={(e) => set('drive_url', e.target.value)} placeholder="https://drive.google.com/drive/folders/…" /></Field>}
      <Field label={tx('UTM campaign for the copy (optional)')}><Input value={c.utm_campaign ?? ''} onChange={(e) => set('utm_campaign', e.target.value)} /></Field>
      <Field label={tx('Label in this panel (optional)')}><Input value={name} onChange={(e) => setName(e.target.value)} placeholder={tx('Defaults to “Copy of …”')} /></Field>
    </div>
  </Drawer>;
}

const fieldFa: Record<string,string> = {
  'Objective':'هدف', 'Campaign type':'نوع کمپین', 'What are we promoting?':'محصول یا خدمت', 'Landing page URL':'نشانی صفحهٔ فرود',
  'Daily budget':'بودجهٔ روزانه', 'Which campaign, ad set or ad to copy':'مبدأ کپی', 'What should be different in the copy':'تغییرات موردنظر'
};
function Campaigns({ platform }: { platform: Platform }) {
  const { ws, toast, route, go } = useApp();
  const { data, reload } = useData<any[]>(`/ws/${ws.id}/campaigns?platform=${platform}`, ['campaign', 'pipeline', 'action']);
  const { data: codex } = useData<{ status: string }>('/chatgpt/status');
  const [studio, setStudio] = useState<any | 'new' | null>(null);
  const [clone, setClone] = useState<any | 'new' | null>(null);
  const [blueprint, setBlueprint] = useState<any | null>(null);
  const [opening, setOpening] = useState('');
  const cur = ws.settings.currency;
  // New campaigns and copies are asked for at the Desk; the studio and the copy form only edit an existing brief.
  const ask = (kind: 'new' | 'copy') => go(`/desk/new/${kind === 'copy' ? 'copy-' : ''}${platform === 'meta' ? 'meta' : 'google'}`);
  useEffect(() => { if (route[2] === 'new') ask('new'); }, [route[2]]);
  const openChat = async (id: string) => {
    setOpening(id);
    try { const result = await api(`/ws/${ws.id}/desk/campaigns/${id}`, { body: { provider: codex?.status === 'connected' ? 'chatgpt' : 'claude' } }); go(`/desk/${result.id}`); }
    catch (e) { toast((e as Error).message, true); }
    finally { setOpening(''); }
  };
  const fa = isPersian();
  const t = (en: string, f: string) => fa ? f : en;
  const [archived, setArchived] = useState(false);
  const archive = async (c: any) => {
    try {
      await api('/ws/'+ws.id+'/campaigns/'+c.id+'/archive', { method:'PUT',body:{ archived: !c.archived_at } });
      await reload();
      toast(c.archived_at ? t('Brief restored','پیش‌نویس بازگردانده شد') : t('Moved to archive','به بایگانی منتقل شد'));
    } catch (e) { toast((e as Error).message,true); }
  };
  if (!data) return <div className="card"><Loading /></div>;
  const items = data.filter(c => !!c.archived_at === archived);
  return <>
    <section className="pa-briefs" dir={fa ? 'rtl' : 'ltr'}>
      <div className="pa-brief-head"><div className="grow">
        <h2>{t('Local briefs','پیش‌نویس‌های محلی')}</h2>
        <p>{t('Plans saved in this workspace. The amounts are proposed budgets. Saving a brief does not launch an ad.', 'این‌ها طرح‌های ذخیره‌شده با بودجهٔ پیشنهادی هستند. ذخیرهٔ پیش‌نویس تبلیغی منتشر نمی‌کند.')}</p>
      </div>
      <Button size="sm" icon={<Copy />} onClick={() => ask('copy')}>{t('Plan a copy','درخواست کپی')}</Button></div>
      <div className="pa-filters">
        <button aria-pressed={!archived} onClick={() => setArchived(false)}>{t('Current','جاری')} · {data.filter(c => !c.archived_at).length}</button>
        <button aria-pressed={archived} onClick={() => setArchived(true)}>{t('Archive','بایگانی')} · {data.filter(c => c.archived_at).length}</button>
      </div>
      {!items.length && <div className="pa-none">{archived ? t('No archived briefs.','بایگانی خالی است.') : t('No current briefs. Start a campaign to prepare one.','هنوز پیش‌نویسی نداری. از ساخت کمپین شروع کن.')}</div>}
      {items.map(c => {
        const cfg = c.config ?? {};
        const overrides = copyOverrides(cfg);
        const objective = overrides.objective ?? cfg.objective;
        const locations = overrides.locations ?? cfg.locations;
        const dailyBudget = overrides.daily_budget ?? cfg.daily_budget;
        const next = c.flow?.action?.status;
        const dept = platform === 'meta' ? 'meta' : 'google';
        const decision = ['proposed','approved','failed','executing'].includes(next);
        const running = c.flow?.build === 'running' || c.status === 'in_progress';
        const edit = () => cfg.mode === 'clone' ? setClone(c) : setStudio(c);
        const missing = c.missing?.length && !decision && !running && !next;
        const rejected = next === 'rejected';
        const status = rejected ? t('Proposal declined','پیشنهاد رد شده') : missing ? t('Brief incomplete','اطلاعات ناقص') :
          next === 'proposed' ? t('Ready for approval','منتظر تأیید') : !next && !c.flow?.build && !c.blueprint ? t('Brief ready','طرح آماده است') : campaignStatus(c);
        const reason = running ? t('The team is preparing a proposal.','تیم در حال آماده‌سازی پیشنهاد است.') :
          rejected ? c.flow.action.decision_note || t('The proposed change was declined. Revise this plan or archive it.', 'این پیشنهاد تأیید نشد. طرح را اصلاح کن یا به بایگانی بفرست.') :
          decision ? c.flow.action.title : missing ? t('Missing · ','موارد ناقص · ')+c.missing.map((x:string) => fa ? fieldFa[x] ?? x : x).join(fa ? '، ' : ', ') :
          next === 'done' ? t('Verify delivery and status in the account.','وضعیت انتشار را در حساب بررسی کن.') :
          !c.blueprint && !c.flow?.build ? t('The brief is saved. No build has started.','طرح ذخیره شده است. ساخت هنوز شروع نشده.') : t('Open the plan to review the next step.','طرح را برای بررسی مرحلهٔ بعد باز کن.');
        const budget = dailyBudget && Number.isFinite(+dailyBudget) ? (cur ? fmt.money(+dailyBudget,cur) + ' ' + cur : String(dailyBudget)) : '';
        return <article key={c.id} className="pa-brief">
          <div className="pa-brief-body"><div className="pa-byline">
            <span className={'pa-tag ' + (rejected || missing ? 'warn' : '')}>{status}</span>
            <span>{cfg.mode === 'clone' || c.flow.action?.type === 'duplicate_structure' ? t('Copy','کپی') : t('New campaign','کمپین جدید')}</span>
            <time>{fmt.date(c.updated_at)}</time></div>
            <h3 dir="auto">{c.name}</h3>
            <p dir="auto">{reason}</p>
          </div>
          <div className="pa-budget"><bdi>{budget || '—'}</bdi><span>{t('Planned per day','پیشنهادی در روز')}</span></div>
          <div className="pa-primary">{archived ? <Button onClick={() => archive(c)}>{t('Restore','بازگردانی')}</Button> :
            decision ? <a className="btn primary" href={'#/approvals/'+(next === 'executing' ? 'approved' : next)+'/'+dept+'/'+c.flow.action.id}>{t('Review decision','بررسی تصمیم')}</a> :
            <Button icon={<MessagesSquare />} busy={opening === c.id} onClick={() => openChat(c.id)}>{rejected ? t('Revise in chat','اصلاح در چت') : t('Review in chat','بررسی در چت')}</Button>}</div>
          <div className="pa-brief-tools">
            {objective && <span>{String(objective)}</span>}
            {locations && <span dir="auto">{String(locations).slice(0,100)}</span>}
            {c.blueprint && <button onClick={() => setBlueprint(c)}>{t('View build plan','مشاهدهٔ طرح ساخت')}</button>}
            {!archived && !decision && !running && <><button onClick={edit}>{t('Edit brief','ویرایش طرح')}</button>
              <button onClick={() => archive(c)}>{t('Archive','بایگانی')}</button></>}
            {!archived && !running && next === 'failed' && <button onClick={() => archive(c)}>{t('Archive','بایگانی')}</button>}
            {archived && <ConfirmButton text={t('Delete permanently','حذف دائمی')} confirmLabel={t('Delete brief','حذف طرح')} label={t('Delete this brief and its planner messages?', 'طرح و پیام‌های برنامه‌ریز حذف شوند؟')} onConfirm={() => api('/campaigns/'+c.id,{method:'DELETE'}).then(reload).catch(e => toast(e.message,true))} />}
          </div>
        </article>;
      })}
    </section>
    {studio && <CampaignStudio platform={platform} initial={studio === 'new' ? null : studio} onClose={() => { setStudio(null); reload(); }} onChanged={reload} />}
    {clone && <CloneForm platform={platform} campaign={clone === 'new' ? null : clone} onClose={() => setClone(null)} onSaved={reload} />}
    {blueprint && <Drawer wide title={blueprint.name} sub={tx('Build plan')} intro={blueprint.flow?.action
      ? t('This is the saved plan. Check the decision for its execution status.', 'این طرح ذخیره‌شده است. وضعیت اجرا را در بخش تأییدها بررسی کن.')
      : t('This is a local plan. No build proposal has been submitted for approval.', 'این طرح فقط در پنل ذخیره شده است. پیشنهادی برای ساخت به صف تأیید نرفته است.')} onClose={() => setBlueprint(null)} foot={<Button onClick={() => navigator.clipboard.writeText(blueprint.blueprint).then(() => toast(tx('Build plan copied.')))}>{tx('Copy the text')}</Button>}><Markdown text={blueprint.blueprint} /></Drawer>}
  </>;
}

function Performance({ platform, compact }: { platform: Platform; compact?: boolean }) {
  const { ws } = useApp();
  const { data } = useData<any>('/ws/'+ws.id+'/metrics', ['metrics']);
  const rows = data?.[platform] ?? [];
  if (!rows.length) return null;
  const fa = isPersian();
  const t = (en: string, f: string) => fa ? f : en;
  const cur = ws.settings.currency;
  const money = (v: number | null) => cur ? fmt.money(v,cur,2) : fmt.n(v,2);
  const meta = platform === 'meta';
  const spend = meta ? 'spend' : 'cost', result = meta ? 'results' : 'conversions';
  const last = rows.at(-1).date;
  const stale = Date.now()-Date.parse(last) > 3*86400000;
  const visible = rows.filter((r:any) => Date.parse(last)-Date.parse(r.date)<28*86400000);
  const sum = (key: string) => visible.every((r:any) => Number.isFinite(r[key])) ? visible.reduce((n:number,r:any) => n+r[key],0) : null;
  const div = (a: string,b: string) => sum(b) && sum(a)!=null ? sum(a)/sum(b) : null;
  const resultLabel = meta ? t('Results','نتیجه') : t('Conversions','تبدیل');
  return <section className="pa-stats" dir={fa ? 'rtl' : 'ltr'}>
    <div className="pa-stats-head"><h2>{t('Saved account totals','آمار ذخیره‌شدهٔ حساب')}</h2>
      <span>{fmt.date(visible[0].date)} – {fmt.date(last)} · {visible.length}/28 {t('days','روز')}</span>
      {stale && <span className="pa-tag warn">{t('Historical','قدیمی')}</span>}
    </div>
    <div className="stat-strip">
      <Stat label={t('Spend','هزینه')+(cur ? ' · '+cur : '')} value={money(sum(spend))} />
      <Stat label={resultLabel} value={fmt.n(sum(result),meta?0:1)} />
      <Stat label={t('Cost per result','هزینهٔ هر نتیجه')} value={money(div(spend,result))} />
      <Stat label={t('Click-through rate','نرخ کلیک')} value={fmt.pct(div('clicks','impressions'),2)} />
    </div>
    <p>{t('All campaigns combined. Includes recorded days only.','مجموع همهٔ کمپین‌ها در روزهایی که داده ثبت شده است.')}</p>
    {!compact && visible.length > 1 && <div className="grid g2" dir="ltr">
      {[spend,result].map(key => visible.every((r:any)=>Number.isFinite(r[key])) &&
        <div key={key}><h3>{key===spend ? t('Daily spend','هزینهٔ روزانه') : resultLabel}</h3>
        <LineChart label={key} data={visible.map((r:any)=>({date:r.date,value:r[key]}))} format={key===spend?money: v=>fmt.n(v,1)} color="var(--dept)" /></div>)}
    </div>}
  </section>;
}

function Creatives({ platform }: { platform: Platform }) {
  const { ws, toast } = useApp();
  const { data } = useData<any[]>(`/ws/${ws.id}/assets?platform=${platform}`, ['asset']);
  const { data: conn } = useData<any>(`/ws/${ws.id}/connections`, ['connection']);
  const [url, setUrl] = useState('');
  const [busy, setBusy] = useState(false);
  const importNow = async () => {
    if (!/drive\.google\.com|^[\w-]{20,}$/.test(url.trim())) return toast(tx('Paste a Google Drive folder or file link.'), true);
    setBusy(true);
    try {
      const c = await api(`/ws/${ws.id}/campaigns`, { body: { platform, name: tx`Asset import ${new Date().toLocaleDateString('en-AU')}`, config: { drive_url: url.trim() } } });
      await api(`/ws/${ws.id}/pipelines/meta-creative/run`, { body: { params: { campaign_id: c.id } } });
      toast(tx('Import started. Files appear here as they are checked.')); setUrl('');
    } catch (e: any) { toast(e.message, true); } finally { setBusy(false); }
  };
  return <div className="col" style={{ gap: 16 }}>
    {conn && !conn.google.connected && <Callout tone="warn" action={<a className="btn sm" href="#/connections">{tx('Connect Google')}</a>}>{tx('Google is not connected, so Drive folders cannot be read yet. One sign-in covers both Search Console and Drive.')}</Callout>}
    {platform === 'meta' && <div className="col" style={{ gap: 8 }}><h2>{tx('Import from Google Drive')}</h2>
      <p className="small dim" style={{ maxWidth: '70ch' }}>{tx('The Ad Asset Producer downloads each file, checks size, ratio and duration against placement specs, and queues the upload to the ad account for your approval.')}</p>
      <div className="row" style={{ maxWidth: 720 }}><Input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://drive.google.com/drive/folders/…" aria-label={tx('Google Drive folder or file link')} /><ConfirmButton size="md" calm variant="primary" icon={<FolderDown />} busy={busy} text={tx('Import')} label={tx`The Ad Asset Producer downloads and checks every file in this folder. ${USES_PLAN}`} confirmLabel={tx('Yes, import them')} onConfirm={importNow} /></div></div>}
    <div className="card">{!data ? <Loading /> : data.length === 0 ? <Empty title={tx('No assets registered yet')}>{tx('Add a Drive link to a campaign')}{platform === 'meta' ? tx(' or import a folder above') : tx(' of type Performance Max, Display or Demand Gen')}.</Empty> :
      <div className="table-wrap"><table className="table"><thead><tr><th>{tx('File')}</th><th>{tx('Format')}</th><th>{tx('Size')}</th><th>{tx('Fits')}</th><th>{tx('Status')}</th><th>{tx('Producer\'s note')}</th></tr></thead>
        <tbody>{data.map((a) => <tr key={a.id}><td style={{ fontWeight: 600, maxWidth: 240 }} className="truncate" title={a.local_path ?? a.name}>{a.name}</td>
          <td className="small">{a.ratio ?? '–'}{a.width ? <span className="muted">, {a.width}×{a.height}</span> : null}{a.duration ? <span className="muted">, {Math.round(a.duration)}s</span> : null}</td>
          <td className="small num">{a.bytes ? tx`${(a.bytes / 1048576).toFixed(1)} MB` : '–'}</td>
          <td className="small">{(a.placements ?? []).join(', ') || '–'}</td><td className="small">{String(a.status).replace(/_/g, ' ')}</td><td className="small dim" style={{ maxWidth: 320 }}>{a.notes ?? ''}</td></tr>)}</tbody></table></div>}</div>
  </div>;
}

function KeywordLab() {
  const { ws, toast } = useApp();
  const { data: camps } = useData<any[]>(`/ws/${ws.id}/campaigns?platform=google_ads`, ['campaign']);
  const [cid, setCid] = useState('');
  useEffect(() => { if (!cid && camps?.length) setCid(camps[0].id); }, [camps]);
  const { data: kws, reload } = useData<any[]>(cid ? `/ws/${ws.id}/keywords?campaign_id=${cid}` : null, ['keywords']);
  const [text, setText] = useState(''); const [match, setMatch] = useState('phrase'); const [neg, setNeg] = useState(false);
  const groups = useMemo(() => { const g: Record<string, any[]> = {}; for (const k of kws ?? []) (g[k.negative ? tx('Negative keywords') : k.ad_group || tx('Not yet grouped')] ??= []).push(k); return Object.entries(g).sort(([a], [b]) => (a === tx('Negative keywords') ? 1 : b === tx('Negative keywords') ? -1 : a.localeCompare(b))); }, [kws]);
  const add = () => text.trim() && api(`/ws/${ws.id}/keywords`, { body: { campaign_id: cid, text, match_type: match, negative: neg } }).then((r) => { toast(tx`${r.added} keywords added.`); setText(''); reload(); }).catch((e) => toast(e.message, true));
  const notation = (k: any) => (k.match_type === 'exact' ? `[${k.keyword}]` : k.match_type === 'phrase' ? `"${k.keyword}"` : k.keyword);
  const exportCsv = () => {
    const lines = [['Ad group', 'Keyword', 'Match type', 'Negative', 'Intent', 'Landing page', 'Source', 'Status'].join(','), ...(kws ?? []).map((k) => [k.ad_group ?? '', k.keyword, k.match_type ?? '', k.negative ? 'yes' : 'no', k.intent ?? '', k.landing_page ?? '', k.source, k.status].map((v) => `"${String(v).replace(/"/g, '""')}"`).join(','))];
    const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([lines.join('\n')], { type: 'text/csv' })); a.download = 'keyword-plan.csv'; a.click();
  };
  if (!camps) return <div className="card"><Loading /></div>;
  if (!camps.length) return <div className="card"><Empty title={tx('Create a Google Ads campaign first')}>{tx('The Keyword Lab holds each campaign\'s keywords: the ones you add and the ones the Keyword Strategist suggests, with match types, ad groups and negatives.')}</Empty></div>;
  return <div className="col" style={{ gap: 16 }}>
    <div className="row wrap" style={{ alignItems: 'flex-end' }}><Field label={tx('Campaign')}><Select value={cid} onChange={(e) => setCid(e.target.value)} options={camps.map((c) => ({ value: c.id, label: c.name }))} style={{ minWidth: 280 }} /></Field><span className="right" />
      <Button icon={<Download />} disabled={!kws?.length} onClick={exportCsv}>{tx('Export CSV')}</Button>
      <ConfirmButton size="md" calm variant="primary" icon={<Search />} text={tx('Suggest keywords')} label={tx`The Keyword Strategist researches and suggests keywords for this campaign. ${USES_PLAN}`} confirmLabel={tx('Yes, start it')} onConfirm={() => api(`/ws/${ws.id}/pipelines/gads-keywords/run`, { body: { params: { campaign_id: cid } } }).then(() => toast(tx('Keyword research started: Keyword Strategist, then the Head of Paid Search. The suggestions appear here.'))).catch((e) => toast(e.message, true))} /></div>
    <Card title={tx('Add your own keywords')} sub={tx('One per line. [exact match] and "phrase match" notation is understood; plain lines take the match type below.')}>
      <div className="col"><Textarea value={text} onChange={(e) => setText(e.target.value)} className="mono" placeholder={tx('[product name city]\n"product name installation"\nproduct name near me')} />
        <div className="row wrap"><Select value={match} onChange={(e) => setMatch(e.target.value)} options={[{ value: 'phrase', label: tx('Phrase match') }, { value: 'exact', label: tx('Exact match') }, { value: 'broad', label: tx('Broad match') }]} style={{ width: 160 }} />
          <label className="row small"><Toggle on={neg} onChange={setNeg} label={tx('Add as negatives')} />{tx('Add as negative keywords')}</label><span className="right" /><Button onClick={add}>{tx('Add to the lab')}</Button></div>
        {match === 'broad' && !neg && <Callout tone="warn">{tx('Broad match spends fastest and matches loosest. Start with phrase and exact; test broad only with conversion-based bidding, enough conversion volume and a solid negative list.')}</Callout>}</div>
    </Card>
    {!kws ? <div className="card"><Loading /></div> : kws.length === 0 ? <div className="card"><Empty title={tx('No keywords for this campaign yet')}>{tx('Add your own above, or press "Suggest keywords". Each keyword is listed here by ad group, with its match type.')}</Empty></div> : groups.map(([g, list]) => <Card key={g} pad={false} title={g} sub={`${list.length} ${g === tx('Negative keywords') ? 'negatives' : 'keywords'}${list[0]?.landing_page && g !== 'Negative keywords' ? `, ${list[0].landing_page}` : ''}`}>
      <div className="table-wrap"><table className="table"><thead><tr><th>{tx('Keyword')}</th><th>{tx('Match')}</th><th>{tx('Intent')}</th><th className="r">{tx('Volume')}</th><th>{tx('From')}</th><th>{tx('Note')}</th><th></th></tr></thead>
        <tbody>{list.map((k) => <tr key={k.id}><td className="mono">{notation(k)}</td>
          <td><Select value={k.match_type ?? 'phrase'} aria-label={tx`Match type of ${k.keyword}`} onChange={(e) => api(`/keywords/${k.id}`, { method: 'PUT', body: { match_type: e.target.value } }).then(() => { toast(tx`Match type saved: ${tx(e.target.value)}.`); reload(); }).catch((x) => toast(x.message, true))} options={['exact', 'phrase', 'broad']} style={{ width: 96, minHeight: 28, padding: '2px 6px' }} /></td>
          <td className="small">{k.intent ?? '–'}</td><td className="r num small" title={k.volume_source ?? ''}>{k.volume != null ? fmt.n(k.volume) : '–'}</td>
          <td className="small">{k.source === 'user' ? tx('You') : tx('Strategist')}</td><td className="small dim" style={{ maxWidth: 260 }}>{k.note ?? ''}</td>
          <td className="r"><ConfirmButton icon={<Trash2 />} label={tx`Remove ${k.keyword} from the keyword plan`} confirmLabel={tx('Remove')} onConfirm={() => api(`/keywords/${k.id}`, { method: 'DELETE' }).then(() => { toast(tx('Keyword removed.')); reload(); }).catch((x) => toast(x.message, true))} /></td></tr>)}</tbody></table></div>
    </Card>)}
  </div>;
}

function Investigation({platform,fa}:{platform:Platform;fa:boolean}){
  const {ws,toast}=useApp();
  const [question,setQuestion]=useState('');
  const [busy,setBusy]=useState(false);
  const [started,setStarted]=useState(false);
  const pipeline=platform==='meta'?'meta-investigate':'gads-investigate';
  const run=async()=>{
    setBusy(true);
    try{
      await api('/ws/'+ws.id+'/pipelines/'+pipeline+'/run',{body:{instruction:question.trim()}});
      setStarted(true);
    }catch(e:any){toast(e.message,true);}
    finally{setBusy(false);}
  };
  return <section className="card card-body col" dir={fa?'rtl':'ltr'}>
    <label htmlFor="paid-question"><strong>{fa?'تحلیل عمیق کمپین':'Campaign investigation'}</strong></label>
    <div className="small muted">{fa?'نام یا شناسهٔ کمپین، تاریخ‌ها و سؤال خود را بنویسید. فقط گزارش تهیه می‌شود.':'Include campaign names or IDs, dates and your question. This run only produces a report.'}</div>
    <Textarea id="paid-question" dir="auto" maxLength={4000} value={question} disabled={busy}
      onChange={e=>{setQuestion(e.target.value);setStarted(false);}}
      placeholder={fa?'مثلاً چرا هزینهٔ هر لید در کمپین شمال بالا رفت؟ اثر کلیک، صفحه و کیفیت لیدها را جدا کن.':'Why did North’s cost per lead rise? Check clicks, landing page and lead quality.'}/>
    <div className="row wrap">
      <Button icon={<Search/>} busy={busy} disabled={busy||!question.trim()||started} onClick={run}>{fa?'شروع تحلیل':'Start investigation'}</Button>
      <span className="small muted" role="status">{started?(fa?'تحلیل شروع شد. نتیجه در گزارش‌ها ثبت می‌شود.':'Started. See Reports for the result.'):(fa?'از اعتبار مدل پروژه استفاده می‌کند.':'Uses the project’s model plan.')}</span>
    </div>
  </section>;
}

export default function Paid({ platform }: { platform: Platform }) {
  const { route, go, ws } = useApp();
  const fa = isPersian();
  const t = (en: string, f: string) => fa ? f : en;
  const dept = platform === 'meta' ? 'meta' : 'google';
  const tab = route[1] ?? 'overview';
  const { data: board, reload, error } = usePaid(platform);
  const tabs = [{ id: 'overview', label: t('Overview','نمای کلی') }, { id: 'campaigns', label: t('Campaigns','کمپین‌ها') },
    { id: 'briefs', label: t('Briefs','پیش‌نویس‌ها'), count: board?.drafts },
    ...(platform === 'google_ads' ? [{ id: 'keywords', label: t('Keywords','کلیدواژه‌ها') }] : []),
    { id: 'creatives', label: t('Assets','رسانه‌ها') }, { id: 'reports', label: t('Reports','گزارش‌ها') },
    { id: 'team', label: t('Team','تیم') }, { id: 'connection', label: t('Connection','اتصال') }];
  const changeTab = (next: string) => go(next === 'connection' && dept === 'google' ? '/connections/google-ads' : '/'+dept+'/'+next);
  useEffect(() => {
    if (tab === 'campaigns' && route[2] === 'new') go('/desk/new/'+dept);
    if (tab === 'connection' && dept === 'google') changeTab('connection');
  },[route[2],tab,dept]);
  return <div className="page pa-page" data-dept={dept}>
    <header className="pa-head" dir={fa ? 'rtl' : 'ltr'}><DeptMark dept={dept} size="lg" />
      <div className="grow"><h1>{platform === 'meta' ? 'Meta Ads' : 'Google Ads'}</h1>
        <p><bdi>{ws.name}</bdi> · {board?.snapshot ? t('Checked '+fmt.ago(board.snapshot.at),'آخرین بررسی '+new Date(board.snapshot.at).toLocaleString('fa-IR',{day:'numeric', month:'short',hour:'2-digit',minute:'2-digit'})) : t('No campaign snapshot','بدون گزارش کمپین')}</p>
      </div>
      <Button icon={<Plus />} variant={tab==='briefs' ? 'primary' : undefined} onClick={() => go('/desk/new/'+dept)}>{t('New campaign','کمپین جدید')}</Button>
    </header>
    {tab!=='connection'&&<EditAccess platform={platform} fa={fa}/>}
    <div dir={fa ? 'rtl' : 'ltr'}><Tabs value={tab} onChange={changeTab} tabs={tabs} /></div>
    {error && <div role="alert">{error} <button className="btn" onClick={reload}>{t('Retry','تلاش دوباره')}</button></div>}
    {(tab === 'overview' || tab === 'campaigns') && (board
      ? <AccountCampaigns key={tab} platform={platform} board={board} overview={tab === 'overview'} reload={reload} />
      : !error && <Loading />)}
    {tab === 'campaigns' && board?.latest && !board.snapshot && <Performance compact platform={platform} />}
    {tab === 'overview' && <>
      <div className="row wrap"><a className="btn" href={'#/reports/business/'+ws.id}>{t('Open the report','باز کردن ریپورت')}</a><Button onClick={()=>go('/reports/live/'+platform)}>{t('Live ads and audit','تبلیغات زنده و تحلیل')}</Button></div>
      <Investigation key={ws.id+platform} platform={platform} fa={fa}/>
      {board?.latest && <Performance platform={platform} />}
      <ManagerReview dept={dept} />
      <details><summary>{t('Recent work and manual runs','فعالیت‌های اخیر و اجرای دستی')}</summary><div className="col"><Cycles dept={dept} /><div className="card"><CycleRuns dept={dept} limit={6} /></div></div></details>
    </>}
    {tab === 'briefs' && <Campaigns platform={platform} />}
    {tab === 'keywords' && platform === 'google_ads' && <KeywordLab />}
    {tab === 'creatives' && <Creatives platform={platform} />}
    {tab === 'reports' && <div className="card"><ReportList path={`/ws/${ws.id}/reports?dept=${dept}`} /></div>}
    {tab === 'team' && <TeamGrid dept={dept} />}
    {tab === 'connection' && platform === 'meta' && <MetaConnection key={ws.id} />}
  </div>;
}
