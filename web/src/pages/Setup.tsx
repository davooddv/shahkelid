import { isPersian, tx } from '../i18n';
import { useEffect, useState } from 'react';
import { Plus, RefreshCw, Trash2 } from 'lucide-react';
import { api, fmt, useApp, useData } from '../api';
import { Button, Callout, Card, ConfirmButton, DeptChip, Empty, Field, Input, Loading, Section, SectionNav, Select, Status, Textarea, USES_PLAN } from '../ui';
import { KeepsRunningCard, ModelPlanCard, PhoneCard, VideoCard } from './SetupCards';
import { BusinessQuestions } from '../BusinessQuestions';
import { modelName } from '../shared';
import { adsSetup } from '../ads-setup';
import './connections.css';

function useWsSave() {
  const { ws, reloadBoot, toast } = useApp();
  return (patch: any, msg = tx('Saved.')) => api(`/workspaces/${ws.id}`, { method: 'PUT', body: patch }).then(() => { toast(msg); return reloadBoot(); }).catch((e) => toast(e.message, true));
}
/** A link such as #/settings/ads opens the page at that section, once the page has something to scroll to. */
function useSectionFromRoute(ready: boolean) {
  const { route } = useApp();
  useEffect(() => { if (ready && route[1]) document.getElementById(route[1])?.scrollIntoView({ behavior: 'instant', block: 'start' }); }, [ready, route[1]]);
}

export function ConnectionDiagnostics({ target }: { target: 'phone' | 'other' }) {
  const { ws, toast } = useApp();
  const { data, error, reload } = useData<any>(target === 'other' ? `/ws/${ws.id}/connections` : null, ['connection']);
  const saveWs = useWsSave();
  const [busy, setBusy] = useState('');
  const [conn, setConn] = useState({ name: '', url: '', header: '', value: '' });
  if (target === 'other' && !data) return error ? <Callout tone="warn" action={<Button onClick={reload}>{tx('Retry')}</Button>}>{error}</Callout> : <Loading />;
  const run = (tag: string, fn: () => Promise<any>, ok?: string) => { setBusy(tag); fn().then(() => { ok && toast(ok); reload(); }).catch((e) => toast(e.message, true)).finally(() => setBusy('')); };
  const off = (data?.probe?.connectors ?? []).filter((c: any) => c.name !== 'meta-ads' && c.status !== 'connected');
  return <>
    {target === 'phone' && <Section id="phone" title={tx('Your phone')} sub={tx('Optional. A morning message, and a way to approve small changes away from the computer.')}>
      <PhoneCard />
    </Section>}

    {target === 'other' && <>
    <Section id="claude" title={tx('Engine diagnostics')}>
      <Card title={tx('Claude Code diagnostics')} sub={tx('Check the local Claude model catalogue and the connectors it can access.')}
        actions={<Button size="sm" icon={<RefreshCw />} busy={busy === 'probe'} onClick={() => run('probe', () => api(`/ws/${ws.id}/connections/probe`, { method: 'POST' }), tx('Engine checked.'))}>{tx('Check engine')}</Button>}>
        {!data.probe ? <Empty title={tx('Engine not checked yet')}>{tx('Press "Check engine" and the plan in use, the connections that are signed in and the installed skills are listed here.')}</Empty> : <div className="col" style={{ gap: 12 }}>
          <dl className="kv"><dt>{tx('Plan at that check')}</dt><dd>{data.probe.account.plan ?? (data.probe.account.api_key_source && data.probe.account.api_key_source !== 'none' ? tx`API key (${data.probe.account.api_key_source})` : tx('Signed in'))}</dd>
            <dt>{tx('Connections')}</dt><dd>{data.probe.connectors.length - off.length}{tx(' of ')}{data.probe.connectors.length}{tx(' ready')}{off.length ? <span className="muted">{tx('. Not ready: ')}{off.map((c: any) => c.name).join(', ')}</span> : ''}</dd>
            <dt>{tx('Shared agency skills')}</dt><dd>{data.probe.skills.length}</dd><dt>{tx('Project folder')}</dt><dd className="mono">{ws.cwd}</dd><dt>{tx('Checked')}</dt><dd>{fmt.ago(data.probe.checked_at)}</dd></dl>
          <details><summary>{tx('All connectors found (technical)')}</summary>
            <div className="table-wrap" style={{ marginTop: 8 }}><table className="table"><thead><tr><th>{tx('Connector')}</th><th>{tx('Status')}</th><th className="r">{tx('Tools')}</th><th>{tx('Where it is set')}</th><th>{tx('Detail')}</th></tr></thead>
              <tbody>{data.probe.connectors.map((c: any) => <tr key={c.name}><td style={{ fontWeight: 600 }}>{c.name}</td><td><Status value={c.status} /></td><td className="r num">{c.tools}</td><td className="small muted">{c.scope ?? ''}</td><td className="small dim">{c.error ?? ''}</td></tr>)}</tbody></table></div></details>
        </div>}
      </Card>
    </Section>

    <Section id="other" title={tx('Other data sources')} sub={tx('Optional, for a source the three accounts above do not cover.')}>
      <Card title={tx('Add a data source')} sub={tx('Give the address of its connector (an MCP server URL), for example for keyword data or a CRM. Agents can only read from it.')}>
        <div className="col" style={{ gap: 12 }}>
          {(data.connectors ?? []).length > 0 ? <table className="table"><tbody>{data.connectors.map((c: any, i: number) => <tr key={i}><td style={{ fontWeight: 600 }}>{c.name}</td><td className="mono small">{c.url}</td><td className="small muted">{Object.keys(c.headers ?? {}).join(', ')}</td>
            <td className="r"><ConfirmButton icon={<Trash2 />} label={tx`Remove ${c.name}. The agents can no longer read from it.`} confirmLabel={tx('Remove')} onConfirm={() => saveWs({ settings: { connectors: data.connectors.filter((_: any, j: number) => j !== i) } }, tx`${c.name} removed.`).then(reload)} /></td></tr>)}</tbody></table>
            : <div className="small muted">{tx('None added. A source you add is listed here, and the agents can read from it from their next job.')}</div>}
          <div className="form-grid"><Field label={tx('Name')}><Input value={conn.name} onChange={(e) => setConn({ ...conn, name: e.target.value.replace(/[^\w-]/g, '') })} placeholder="keyword-data" /></Field><Field label={tx('Address')}><Input value={conn.url} onChange={(e) => setConn({ ...conn, url: e.target.value })} placeholder="https://…/mcp" /></Field>
            <Field label={tx('Sign-in header name (optional)')}><Input value={conn.header} onChange={(e) => setConn({ ...conn, header: e.target.value })} placeholder="Authorization" /></Field><Field label={tx('Sign-in header value')}><Input type="password" value={conn.value} onChange={(e) => setConn({ ...conn, value: e.target.value })} placeholder="Bearer …" /></Field></div>
          <div><Button icon={<Plus />} onClick={() => { if (!conn.name || !/^https?:\/\//.test(conn.url)) return toast(tx('Enter a name, and an address that starts with https://'), true); saveWs({ settings: { connectors: [...(data.connectors ?? []), { name: conn.name, type: 'http', url: conn.url, headers: conn.header ? { [conn.header]: conn.value } : {} }] } }, tx`${conn.name} added. Agents can read from it from their next job.`).then(() => { setConn({ name: '', url: '', header: '', value: '' }); reload(); }); }}>{tx('Add data source')}</Button></div>
        </div>
      </Card>
      <VideoCard />
    </Section>
    </>}
  </>;
}

const ADS_TEXT = ['ads_reviewer','ads_conversion_event', 'ads_lead_quality', 'ads_timezone', 'ads_attribution', 'ads_spend_plan', 'ads_recent_changes'];
const ADS_NUM = ['google_ads_lag_days','meta_lag_days','alert_spend_pct', 'alert_cost_pct', 'alert_min_results', 'alert_ignore_days'];

/** Lessons each team is given at the start of every job. The owner's own are in force at once; an agent's wait here to be accepted. */
function Lessons() {
  const { ws, toast } = useApp();
  const { data, reload } = useData<any[]>(`/ws/${ws.id}/lessons`, ['lesson', 'action']);
  const [edit, setEdit] = useState<{ id: string; text: string } | null>(null);
  const call = (path: string, method: string, ok: string, body?: unknown) => api(`/ws/${ws.id}/lessons/${path}`, { method, body }).then(() => { toast(ok); setEdit(null); reload(); }).catch((e) => toast(e.message, true));
  const proposed = (data ?? []).filter((l) => l.status === 'proposed');
  const active = (data ?? []).filter((l) => l.status !== 'proposed');
  const depts = [...new Set(active.map((l) => l.department as string))];
  return <Card pad={false} title={tx('What the team has learned')} sub={tx('Each team is given its lessons at the start of every job. Yours come from the notes on your decisions. A lesson an agent suggests is used only after you accept it. Each agent\'s own working notes are in its drawer (Team and activity).')}>
    {!data ? <Loading /> : data.length === 0 ? <Empty title={tx('No lessons yet')}>{tx('When you reject a decision, or approve one with a note, your reason is kept here and given to that team from then on.')}</Empty> : <div className="rows">
      {proposed.map((l) => <div key={l.id} className="lrow" style={{ alignItems: 'flex-start', flexWrap: 'wrap' }}>
        <div className="grow" style={{ minWidth: 220 }}><div>{l.text}</div><div className="row wrap tiny muted" style={{ marginTop: 5, gap: 8 }}><Status value="suggested" label={tx('Waiting for you')} /><span>{tx('Suggested by the ')}{l.source}{tx(' on ')}{fmt.date(l.at)}</span><DeptChip dept={l.department} /></div></div>
        <Button size="sm" variant="primary" onClick={() => call(`${l.id}/accept`, 'POST', tx('Accepted. The team uses it from the next job.'))}>{tx('Accept')}</Button>
        <ConfirmButton text={tx('Discard')} label={tx('Discard this suggestion')} confirmLabel={tx('Yes, discard')} onConfirm={() => call(l.id, 'DELETE', tx('Discarded.'))} />
      </div>)}
      {depts.map((d) => [<div key={d} className="lrow" style={{ padding: '10px 20px' }}><DeptChip dept={d} /><span className="tiny muted">{active.filter((l) => l.department === d).length}{tx(' in use')}</span></div>,
        ...active.filter((l) => l.department === d).map((l) => <div key={l.id} className="lrow" style={{ alignItems: 'flex-start' }}>
          {edit && edit.id === l.id ? <div className="grow col"><Textarea autoFocus maxLength={400} value={edit.text} onChange={(e) => setEdit({ id: l.id, text: e.target.value })} aria-label={tx('Lesson text')} />
            <div className="row"><Button size="sm" variant="primary" onClick={() => call(l.id, 'PUT', tx('Lesson updated.'), { text: edit.text })}>{tx('Save')}</Button><Button size="sm" variant="ghost" onClick={() => setEdit(null)}>{tx('Cancel')}</Button></div></div>
            : <><div className="grow"><div>{l.text}</div><div className="tiny muted" style={{ marginTop: 5 }}>{fmt.date(l.at)}{tx(', from ')}{l.from_owner ? 'you' : tx`the ${l.source}`}</div></div>
              <Button size="sm" variant="ghost" onClick={() => setEdit({ id: l.id, text: l.text })}>{tx('Edit')}</Button>
              <ConfirmButton label={tx('Delete this lesson')} confirmLabel={tx('Delete')} icon={<Trash2 />} onConfirm={() => call(l.id, 'DELETE', tx('Lesson deleted.'))} /></>}
        </div>)])}
    </div>}
  </Card>;
}

export function Settings() {
  const { ws, boot, reloadBoot, toast, setWs } = useApp();
  const fa = isPersian();
  const tr = (en: string, f: string) => fa ? f : en;

  const { data: app, reload } = useData<any>('/settings');
  const { data: team } = useData<any>(`/ws/${ws.id}/team`);
  const { data: storage } = useData<any>('/ws/'+ws.id+'/storage',['workspace','asset','report','schedule']);
  const { data: lessons } = useData<any[]>(`/ws/${ws.id}/lessons`, ['lesson']);
  const [f, setF] = useState<any>({}); const [f0, setF0] = useState('');
  const [a, setA] = useState<any>(null); const [a0, setA0] = useState('');
  const [saving, setSaving] = useState(false);
  useEffect(() => { const s = ws.settings; const next = { name: ws.name, site_url: ws.site_url ?? '', cwd: ws.cwd, market: s.market ?? '', locale: s.locale ?? '', currency: s.currency ?? '', goal: s.goal ?? '', target_cpl: s.target_cpl ?? '', notes: s.notes ?? '', default_model: s.default_model ?? '', max_budget_change_pct: s.guardrails?.max_budget_change_pct ?? '', max_daily_budget: s.guardrails?.max_daily_budget ?? '',
    ...Object.fromEntries([...ADS_TEXT, ...ADS_NUM].map((k) => [k, s[k] ?? ''])) }; setF(next); setF0(JSON.stringify(next)); }, [ws.id]);
  useEffect(() => { if (app && !a) { setA(app); setA0(JSON.stringify(app)); } }, [app]);
  useSectionFromRoute(true);
  const set = (k: string, v: any) => setF((p: any) => ({ ...p, [k]: v }));
  const ads = adsSetup(f);
  const dirtyF = JSON.stringify(f) !== f0; const dirtyA = !!a && JSON.stringify(a) !== a0; const dirty = dirtyF || dirtyA;
  // One Save for every field on the page: the project's own settings, and the limits that apply to every project on this computer.
  const save = async () => {
    setSaving(true);
    try {
      if (dirtyF) await api(`/workspaces/${ws.id}`, { method: 'PUT', body: { name: f.name, site_url: f.site_url, cwd: f.cwd, settings: { market: f.market, locale: f.locale, currency: f.currency, goal: f.goal, target_cpl: f.target_cpl, notes: f.notes, default_model: f.default_model,
        ...Object.fromEntries(ADS_TEXT.map((k) => [k, f[k] ?? ''])), ...Object.fromEntries(ADS_NUM.map((k) => [k, f[k] === '' || f[k] == null ? null : Number(f[k])])),
        guardrails: { max_budget_change_pct: f.max_budget_change_pct === '' ? null : Number(f.max_budget_change_pct), max_daily_budget: f.max_daily_budget === '' ? null : Number(f.max_daily_budget) } } } });
      if (dirtyA) { const saved = await api('/settings', { method: 'PUT', body: a }); setA(saved); setA0(JSON.stringify(saved)); reload(); }
      setF0(JSON.stringify(f));
      toast(tr('Saved. The team works to it from the next job.', 'ذخیره شد. تیم از کار بعدی این تنظیمات را اعمال می‌کند.'));
      await reloadBoot();
    } catch (e: any) { toast(tx`Not saved. ${e.message}`, true); } finally { setSaving(false); }
  };
  const models = [{ value: '', label: tx('Follow the model plan') }, ...((team?.models ?? []).map((m: any) => ({ value: m.value, label: modelName(m) })))];
  const removeProject = () => {
    const other = boot.workspaces.find((w) => w.id !== ws.id);
    api('/workspaces/' + ws.id, { method: 'DELETE' }).then(async () => { await reloadBoot(); if (other) setWs(other.id); toast(tx`${ws.name} was removed from the panel.`); }).catch((e) => toast(e.message, true));
  };
  const waiting = (lessons ?? []).filter((l) => l.status === 'proposed').length;
  return <div className="page">
    <div className="page-head" dir={fa ? 'rtl' : 'ltr'}><div className="grow"><h1>{tr('Settings', 'تنظیمات')} · <bdi>{ws.name}</bdi></h1><div className="sub">{tr('Business details, targets and limits for the team.', 'اطلاعات کسب‌وکار، هدف‌ها و محدودیت‌های تیم')}</div></div></div>
    <SectionNav sections={[{ id: 'ads', label: tr('Ads and alerts', 'تبلیغات و هشدارها') }, { id: 'lessons', label: tr('Lessons', 'آموخته‌ها'), count: waiting }, { id: 'business', label: tr('The business', 'کسب‌وکار') }, { id: 'limits', label: tr('Limits', 'محدودیت‌ها') }, { id: 'models', label: tr('Models and running', 'مدل‌ها و اجرا') }]}
      right={dirty ? <Button variant="primary" busy={saving} onClick={save}>{tr('Save changes', 'ذخیرهٔ تغییرات')}</Button> : <span className="small muted">{tr('Nothing to save', 'تغییری ثبت نشده')}</span>}
      note={dirty ? tr('You have unsaved changes.', 'تغییرات را ذخیره کنید.') : tr('A Save button appears when you edit a field. Lessons, the model plan and switches save immediately.', 'بعد از ویرایش، دکمهٔ ذخیره ظاهر می‌شود. درس‌ها، طرح مدل و کلیدها بلافاصله ذخیره می‌شوند.')} />

    <div dir={fa ? 'rtl' : 'ltr'}>
    <Section id="ads" title={tr("Ads and alerts", "تبلیغات و هشدارها")} sub={tr("What a good ads result means for this business, and when you want to be told.", "مشخص کنید چه نتیجه‌ای برای این کسب‌وکار مهم است و چه زمانی باید خبر بدهیم.")}>
    <Card title={tr("What a good result means", "معیار موفقیت تبلیغات")} sub={tr("The Meta Ads and Google Ads teams and the CMO read this before every job. Leave a field empty if you are unsure.", "مدیر بازاریابی و تیم‌های گوگل ادز و متا پیش از هر کار این اطلاعات را می‌خوانند. موارد نامشخص را خالی بگذارید.")}>
      <div className="form-grid">
        <Field label={tr("What counts as a result", "رویداد تبدیل")} hint={tr("The event the ads are judged on, as the ad account names it.", "نام رویداد را مطابق حساب تبلیغاتی وارد کنید.")}><Input value={f.ads_conversion_event ?? ''} onChange={(e) => set('ads_conversion_event', e.target.value)} placeholder={tr("e.g. Lead form submitted", "مثلاً ارسال فرم درخواست")} /></Field>
        <Field label={tr("What makes a lead good", "ویژگی سرنخ مناسب")} hint={tr("And where that is recorded, so the team can check it.", "محل ثبت آن را هم بنویسید تا تیم بتواند بررسی کند.")}><Input value={f.ads_lead_quality ?? ''} onChange={(e) => set('ads_lead_quality', e.target.value)} placeholder={tr("e.g. Booked a measure, recorded in the CRM", "مثلاً ثبت رزرو در CRM")} /></Field>
        <Field label={tr("Target cost per lead", "هزینهٔ هدف هر سرنخ")} hint={tr("The cost alert below is measured against this.", "مبنای محاسبهٔ هشدار هزینه است.")}><Input value={f.target_cpl ?? ''} onChange={(e) => set('target_cpl', e.target.value)} placeholder={tr("e.g. $45", "مثلاً ۴۵ دلار")} /></Field>
        <Field label={tr('Ad manager review account','حساب بازبینی مدیران تبلیغات')} hint={tr('Optional. Sends Meta and Google manager reviews to the signed-in account. Choose a different provider from the specialist for a second opinion.','اختیاری است. محتوای بازبینی مدیران متا و گوگل به حساب انتخابی ارسال می‌شود. برای نظر دوم، ارائه‌دهنده‌ای متفاوت از متخصص انتخاب کنید.')}><Select value={f.ads_reviewer??''} onChange={e=>set('ads_reviewer',e.target.value)} options={[{value:'',label:tr('Business default','پیش‌فرض کسب‌وکار')},{value:'chatgpt',label:'ChatGPT / Codex'},{value:'claude',label:'Claude Code'}]}/></Field>
        {(['meta','google_ads'] as const).map(p=><Field key={p} label={(p==='meta'?'Meta':'Google')+tr(' · Conversion delay (days)',' · تأخیر تبدیل (روز)')} hint={tr('Skip the most recent 0–90 complete days in live 7/30/90 day reports. Blank uses the shared delay when configured.','در گزارش‌های ۷، ۳۰ و ۹۰ روزه، از ۰ تا ۹۰ روز کامل اخیر را کنار می‌گذارد. در صورت خالی بودن، تأخیر مشترک تنظیم‌شده اعمال می‌شود.')}><Input type="number" min={0} max={90} value={f[p+'_lag_days']??''} onChange={e=>set(p+'_lag_days',e.target.value)}/></Field>)}
        <Field label={tr("Account timezone", "منطقهٔ زمانی حساب")}><Input value={f.ads_timezone ?? ''} onChange={(e) => set('ads_timezone', e.target.value)} placeholder={tr("e.g. Australia/Sydney", "مثلاً Asia/Tehran")} /></Field>
        <Field label={tr("How results are counted", "روش انتساب تبدیل")} hint={tr("The attribution setting used for reporting.", "تنظیمات انتساب مورد استفاده در گزارش‌ها")}><Input value={f.ads_attribution ?? ''} onChange={(e) => set('ads_attribution', e.target.value)} placeholder={tr("e.g. 7-day click, 1-day view", "مثلاً ۷ روز بعد از کلیک و یک روز بعد از مشاهده")} /></Field>
        <Field label={tr("Approved budget", "بودجهٔ مصوب")} full hint={tr("Monthly or daily, and any periods you plan to spend more.", "روزانه یا ماهانه و بازه‌های افزایش بودجه را مشخص کنید.")}><Textarea value={f.ads_spend_plan ?? ''} onChange={(e) => set('ads_spend_plan', e.target.value)} /></Field>
        <Field label={tr("Promotions, exclusions and recent changes", "تخفیف‌ها، استثناها و تغییرات اخیر")} full hint={tr("Anything that explains a jump or a dip, so it is not mistaken for a problem.", "مواردی که ممکن است باعث رشد یا افت موقت آمار شوند.")}><Textarea value={f.ads_recent_changes ?? ''} onChange={(e) => set('ads_recent_changes', e.target.value)} /></Field>
      </div>
    </Card>
    <Card title={tr("When to alert me", "زمان ارسال هشدار")} sub={tr("The daily ads check lists only what breaks one of these rules. A rule left empty is not checked.", "پایش روزانه فقط مواردی را گزارش می‌کند که از آستانه‌های مشخص‌شده عبور کنند. مقدار خالی بررسی نمی‌شود.")}>
      <div className="form-grid">
        <Field label={tr("Spend away from the plan (%)", "انحراف هزینه از بودجه (درصد)")} hint={tr("Alert when spend is this far above or below the approved budget.", "افزایش یا کاهش نسبت به بودجهٔ مصوب")}><Input type="number" min={1} value={f.alert_spend_pct ?? ''} onChange={(e) => set('alert_spend_pct', e.target.value)} /></Field>
        <Field label={tr("Cost per result above target (%)", "افزایش هزینهٔ هر نتیجه (درصد)")} hint={tr("Measured against the target cost per lead above.", "مبنای مقایسه هزینهٔ هدف هر سرنخ است.")}><Input type="number" min={1} value={f.alert_cost_pct ?? ''} onChange={(e) => set('alert_cost_pct', e.target.value)} /></Field>
        <Field label={tr("Results before a campaign is judged", "حداقل تعداد نتیجه برای ارزیابی")} hint={tr("With fewer than this, a campaign is not judged yet.", "کمپین با نتیجهٔ کمتر هنوز ارزیابی نمی‌شود.")}><Input type="number" min={0} step={1} value={f.alert_min_results ?? ''} onChange={(e) => set('alert_min_results', e.target.value)} /></Field>
        <Field label={tr("Recent days left out", "حذف روزهای اخیر از تحلیل")} hint={tr("Results are still arriving for the newest days. 3 if left empty.", "برای تأخیر در ثبت تبدیل‌ها. پیش‌فرض ۳ روز است.")}><Input type="number" min={0} max={30} step={1} value={f.alert_ignore_days ?? ''} onChange={(e) => set('alert_ignore_days', e.target.value)} placeholder="3" /></Field>
      </div>
    </Card>
    {(ads.needsBudget || ads.needsTarget) && <Callout tone="warn">
      {ads.needsBudget && <div>{tr('Enter an approved budget to compare spending.', 'برای هشدار انحراف هزینه، بودجهٔ مصوب را وارد کنید.')}</div>}
      {ads.needsTarget && <div>{tr('Enter a target cost per lead to compare costs.', 'برای هشدار هزینهٔ هر نتیجه، هزینهٔ هدف هر سرنخ را وارد کنید.')}</div>}
    </Callout>}
    </Section>
    </div>

    <Section id="lessons" title={tx('Lessons')} sub={tx('What each team has been taught. Accept or discard what the agents suggest.')}>
      <Lessons />
    </Section>

    <Section id="business" title={tx('The business')} sub={tx('Set once: who the client is and where its files are.')}>
    <Card title={tr('Business brief', 'پروندهٔ کسب‌وکار')} sub={tr('The owner’s answers. Every agent works from them, and the files in the project folder follow.', 'جواب‌های صاحب کسب‌وکار. همهٔ ایجنت‌ها از روی آن کار می‌کنند و فایل‌های پوشهٔ پروژه هم به‌روز می‌شوند.')}><BusinessQuestions key={ws.id} fa={fa} /></Card>
    <Card title={tx('This client')} sub={tx('Every agent is given these facts at the start of every job.')}><div className="form-grid">
      <Field label={tx('Client name')}><Input value={f.name ?? ''} onChange={(e) => set('name', e.target.value)} /></Field>
      <Field label={tx('Website')}><Input value={f.site_url ?? ''} onChange={(e) => set('site_url', e.target.value)} placeholder="https://…" /></Field>
      <Field label={tx('Business goal')} full><Input value={f.goal ?? ''} onChange={(e) => set('goal', e.target.value)} placeholder={tx('What a good month looks like')} /></Field>
      <Field label={tx('Market')}><Input value={f.market ?? ''} onChange={(e) => set('market', e.target.value)} placeholder={tx('City, country')} /></Field>
      <Field label={tx('Language')}><Input value={f.locale ?? ''} onChange={(e) => set('locale', e.target.value)} placeholder={tx('Australian English')} /></Field>
      <Field label={tr('Currency','واحد پول')}><Input dir="ltr" maxLength={3} value={f.currency ?? ''} onChange={(e) => set('currency', e.target.value.toUpperCase())} placeholder="AUD" /></Field>
      <Field label={tx('Standing notes for the whole team')} full><Textarea value={f.notes ?? ''} onChange={(e) => set('notes', e.target.value)} placeholder={tx('Constraints, priorities, things never to do.')} /></Field>
      <Field label={tr('Project folder','پوشهٔ پروژه')} full hint={tr('Use one folder per business. Changing the path does not move files.', 'برای هر کسب‌وکار پوشه‌ای مستقل انتخاب کن. تغییر مسیر فایل‌ها را جابه‌جا نمی‌کند.')}><Input className="mono" dir="ltr" value={f.cwd ?? ''} onChange={(e) => set('cwd', e.target.value)} /></Field>
      {storage?.id === ws.id && <details style={{gridColumn:'1/-1',overflowWrap:'anywhere'}} dir={fa?'rtl':'ltr'}>
        <summary style={{cursor:'pointer'}}>{tr('Storage and migration','ذخیره‌سازی و انتقال')} · {storage.present ? tr('Folder available','پوشه در دسترس است') : tr('Folder missing','پوشه پیدا نشد')} · {storage.reports} {tr('reports','گزارش')} · {storage.assets} {tr('local assets','فایل محلی')}</summary>
        <dl className="small">
          <dt>{tr('Shared database · back up separately','پایگاه دادهٔ مشترک · جداگانه پشتیبان بگیر')}</dt><dd className="mono" dir="ltr">{storage.database}</dd>
          {!storage.hosted && <><dt>{tr('Ubuntu destination for this project','مقصد این پروژه روی اوبونتو')}</dt><dd className="mono" dir="ltr">{storage.project}</dd></>}
          <dt>{tr('Assets outside this folder','فایل‌های خارج از پوشهٔ پروژه')}</dt><dd>{storage.external}</dd>
          <dt>{tr('Missing files or paths to review','فایل‌های مفقود یا مسیرهای نیازمند بررسی')}</dt><dd>{storage.unresolved}</dd>
        </dl>
        {storage.privateFiles && <p className="small">{tr('Private configuration found. Transfer secrets separately and reconnect providers on the new host.','تنظیمات خصوصی پیدا شد. اطلاعات ورود را جداگانه منتقل کن و اتصال سرویس‌ها را روی میزبان جدید بررسی کن.')}</p>}
      </details>}
    </div></Card>
    </Section>

    <Section id="limits" title={tr('Limits','محدودیت‌ها')} sub={tr('The panel checks budget limits at proposal and execution.','پنل هنگام پیشنهاد و هنگام اجرا محدودیت بودجه را بررسی می‌کند.')}>
    <Card title={tr('Budget limits','محدودیت بودجه')}><div className="form-grid">
      <Field label={tr('Largest budget change per step (%)','حداکثر درصد تغییر در هر مرحله')} hint={tr('Leave empty for no limit.','خالی گذاشتن یعنی بدون محدودیت.')}><Input type="number" min="0.01" step="any" value={f.max_budget_change_pct ?? ''} onChange={(e) => set('max_budget_change_pct', e.target.value)} /></Field>
      <Field label={tr('Daily budget cap per campaign','سقف بودجهٔ روزانهٔ هر کمپین')+' '+(f.currency || '')} hint={tr('Leave empty for no limit.','خالی گذاشتن یعنی بدون سقف.')}><Input type="number" min="0.01" step="any" value={f.max_daily_budget ?? ''} onChange={(e) => set('max_daily_budget', e.target.value)} /></Field>
    </div>
      <Callout>{tr('Approve each change separately. The operator creates new campaigns and ads paused. Check manual changes directly in the ad account.','هر تغییر را جداگانه تأیید کن. اپراتور کمپین و تبلیغ جدید را در حالت متوقف می‌سازد. تغییرات دستی را در حساب تبلیغاتی بررسی کن.')}</Callout>
    </Card>
    </Section>

    <Section id="models" title={tx('Models and running')} sub={tx('Choose the agency’s models, how much runs at once, and what keeps the panel going.')}>
    <Card title={tx('Agency models')}><a className="btn" href="#/connections/models">{tx('Choose provider and connection method')}</a></Card>
    <ModelPlanCard />
    <Card title={tx('Claude model set by hand')} sub={tx('A model chosen here replaces the strongest model in the Claude plan. A Claude model set on one agent still wins.')}>
      <div className="form-grid"><Field label={tx('Model')}><Select value={f.default_model ?? ''} onChange={(e) => set('default_model', e.target.value)} options={models} /></Field></div>
    </Card>
    {a && <Card title={tx('Speed and limits')} sub={tx('How many agents work at the same time, and when a single job is stopped. These apply to every project on this computer.')}><div className="form-grid">
      <Field label={tx('Agents working at once')} hint={tx('1 to 4. More is faster, but reaches your plan\'s limits sooner.')}><Input type="number" min={1} max={4} value={a.max_concurrent} onChange={(e) => setA({ ...a, max_concurrent: e.target.value })} /></Field>
      <Field label={tx('Usage limit for one job (US$)')} hint={tx('0 means no limit. A job stops when it reaches this.')}><Input type="number" min={0} step="0.5" value={a.max_run_usd} onChange={(e) => setA({ ...a, max_run_usd: e.target.value })} /></Field>
      <Field label={tx('Time limit for one job (minutes)')} hint={tx('5 to 180. A job that takes longer is stopped.')}><Input type="number" min={5} max={180} value={a.run_timeout_min} onChange={(e) => setA({ ...a, run_timeout_min: e.target.value })} /></Field>
    </div>
      <details style={{ marginTop: 14 }}><summary>{tx('Advanced')}</summary><div className="form-grid" style={{ paddingBlockStart: 10, paddingInlineStart: 15 }}>
        <Field label={tx('Outbound proxy')} full hint={tx('Only if this computer reaches the internet through a proxy. Used for Google sign-in, Search Console and Drive, and passed to the agent engine.')}><Input className="mono" value={a.proxy ?? ''} onChange={(e) => setA({ ...a, proxy: e.target.value })} placeholder="http://127.0.0.1:10809" /></Field>
        <div className="small muted" style={{ gridColumn: '1 / -1' }}>{tx('The program that runs the agents: ')}<span className="mono">{boot.engine.claude_path === 'sdk-bundled' ? tx('the copy that came with the panel') : boot.engine.claude_path}</span></div></div></details>
    </Card>}
    <KeepsRunningCard />
    </Section>

    {boot.workspaces.length > 1 && <section className="col" style={{ gap: 6 }}>
      <h2>{tx('Remove this project from the panel')}</h2>
      <div className="row"><p className="small dim grow">{tx('Only the panel\'s record of this project is removed; the folder and everything in it are not touched.')}</p>
        <ConfirmButton label={tx('Remove this project from the panel')} confirmLabel={tx('Remove')} icon={<Trash2 />} onConfirm={removeProject} /></div>
    </section>}
  </div>;
}
