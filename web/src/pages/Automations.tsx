import { isPersian, tx } from '../i18n';
import { useState } from 'react';
import { Pencil, Play, Plus } from 'lucide-react';
import { api, fmt, useApp, useData } from '../api';
import { Button, Callout, Card, ConfirmButton, DeptMark, Drawer, Empty, Field, Input, Loading, Seg, Select, Status, Textarea, Toggle, USES_PLAN } from '../ui';
import { ReportDrawer, weekdayName } from '../shared';
import { businessChat } from '../desk-target';
import type { Automation, AutomationRun, Automations as Data, PanelJob } from '../../../shared/automations';
import '../automations.css';

const t = (en: string, fa: string) => isPersian() ? fa : en;
/** “Every Monday at 09:00”, in the panel's language. */
export function when(s: { every_days: number; weekday: number | null; at_time: string }) {
  const day = s.weekday == null ? '' : weekdayName(s.weekday);
  const every = day ? s.every_days === 7 ? t(`Every ${day}`, `هر ${day}`) : t(`Every ${s.every_days / 7} weeks on ${day}`, `هر ${s.every_days / 7} هفته، ${day}`)
    : s.every_days === 1 ? t('Every day', 'هر روز') : s.every_days === 7 ? t('Every week', 'هر هفته') : t(`Every ${s.every_days} days`, `هر ${s.every_days} روز`);
  return `${every} ${t('at', 'ساعت')} ${s.at_time}`;
}
const WEEK_FA = [6, 0, 1, 2, 3, 4, 5], WEEK = [1, 2, 3, 4, 5, 6, 0];
type Timing = { every_days: number; weekday: number | null; at_time: string };
const isFailure = (r?: AutomationRun) => r?.status === 'failed' && Date.now() - Date.parse(r.at) < 7 * 86_400_000;

function TimingFields({ value, onChange }: { value: Timing; onChange: (v: Timing) => void }) {
  const mode = value.every_days === 1 ? 'day' : value.every_days === 7 ? 'week' : 'days';
  return <div className="au-time">
    <Field label={t('How often', 'هر چند وقت')}><Select value={mode} onChange={e => onChange({ ...value, every_days: e.target.value === 'day' ? 1 : e.target.value === 'week' ? 7 : 3, weekday: e.target.value === 'week' ? value.weekday ?? (isPersian() ? 6 : 1) : null })}
      options={[{ value: 'day', label: t('Every day', 'هر روز') }, { value: 'week', label: t('Every week', 'هر هفته') }, { value: 'days', label: t('Every few days', 'هر چند روز') }]} /></Field>
    {mode === 'week' && <Field label={t('Day', 'روز')}><Select value={String(value.weekday ?? '')} onChange={e => onChange({ ...value, weekday: e.target.value === '' ? null : Number(e.target.value) })}
      options={[...(value.weekday == null ? [{ value: '', label: t('Any day', 'فرقی ندارد') }] : []), ...(isPersian() ? WEEK_FA : WEEK).map(d => ({ value: String(d), label: weekdayName(d) }))]} /></Field>}
    {mode === 'days' && <Field label={t('Days between runs', 'فاصله به روز')}><Input type="number" min={2} max={90} value={value.every_days} onChange={e => onChange({ ...value, every_days: Math.max(1, Math.min(90, Number(e.target.value) || 2)), weekday: null })} style={{ width: 110 }} /></Field>}
    <Field label={t('Time', 'ساعت')}><Input type="time" required value={value.at_time} onChange={e => onChange({ ...value, at_time: e.target.value })} style={{ width: 140 }} /></Field>
  </div>;
}

const IDEAS: [string, string, string, string][] = [
  ['Post ideas', 'Write three post ideas for next week that fit our offers and the season, each with a hook, a caption and the picture it needs.', 'ایدهٔ پست', 'برای هفتهٔ بعد سه ایدهٔ پست متناسب با خدمات ما و حال‌وهوای فصل بنویس؛ هرکدام با جملهٔ شروع، کپشن و تصویری که لازم دارد.'],
  ['Competitor watch', 'Search the web for what our competitors published or offered since the last run and tell me what is worth answering.', 'زیر نظر گرفتن رقبا', 'در وب بگرد و ببین رقبا از اجرای قبلی تا حالا چه منتشر کرده‌اند یا چه پیشنهادی داده‌اند و بگو کدام ارزش واکنش دارد.'],
  ['Industry news', 'Search the web for new changes in our field and in ad platforms that affect us, and give me the three that matter with their sources.', 'خبرهای حوزهٔ کاری', 'تغییرهای تازهٔ حوزهٔ کاری ما و پلتفرم‌های تبلیغاتی را در وب پیدا کن و سه موردی را که روی کار ما اثر دارد با منبع بگو.'],
];

/** New automation, or the task and timing of one that exists. A ready-made check only has its timing to change. */
function Editor({ item, wsId, onClose, onSaved }: { item: Automation | null; wsId: string; onClose: () => void; onSaved: () => void }) {
  const { toast } = useApp();
  const cycle = item?.kind === 'cycle';
  const [f, setF] = useState({ title: item?.title ?? '', instruction: item?.instruction ?? '', every_days: item?.every_days ?? 7, weekday: item ? item.weekday : isPersian() ? 6 : 1, at_time: item?.at_time ?? '09:00' });
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  const save = async () => {
    setBusy(true); setError('');
    const timing = { every_days: f.every_days, weekday: f.weekday, at_time: f.at_time };
    try {
      if (cycle) await api(`/schedules/${item!.id}`, { method: 'PUT', body: timing });
      else if (item) await api(`/automations/${item.id}`, { method: 'PUT', body: { title: f.title, instruction: f.instruction, ...timing } });
      else await api(`/ws/${wsId}/automations`, { body: { title: f.title, instruction: f.instruction, ...timing } });
      toast(t('Saved.', 'ذخیره شد.')); onSaved(); onClose();
    } catch (e) { setError(tx((e as Error).message)); } finally { setBusy(false); }
  };
  return <Drawer title={item ? item.title : t('New automation', 'کار خودکار جدید')} onClose={onClose}
    intro={cycle ? t('Choose when this check runs.', 'انتخاب کن این بررسی چه زمانی اجرا شود.')
      : t('Describe a task in your own words. The Director does it at the chosen time and keeps the result for you. Changes to ad accounts still wait for your approval.', 'کار را با زبان خودت بنویس. مدیر آژانس سر وقت انجامش می‌دهد و نتیجه را نگه می‌دارد. تغییر در حساب‌های تبلیغاتی همچنان منتظر تأیید تو می‌ماند.')}
    foot={<><Button onClick={onClose}>{t('Cancel', 'انصراف')}</Button><Button variant="primary" type="submit" form="automation" busy={busy} disabled={!cycle && (f.title.trim().length < 2 || f.instruction.trim().length < 8)}>{item ? t('Save', 'ذخیره') : t('Create and switch on', 'بساز و روشن کن')}</Button></>}>
    <form id="automation" className="au-form" onSubmit={e => { e.preventDefault(); void save(); }}>
      {!cycle && <>
        {!item && <div><p className="small dim" style={{ margin: '0 0 8px' }}>{t('Start from an idea', 'از یک ایده شروع کن')}</p><div className="au-ideas">{IDEAS.map(([en, text, fa, textFa]) =>
          <Button key={en} size="sm" onClick={() => setF({ ...f, title: t(en, fa), instruction: t(text, textFa) })}>{t(en, fa)}</Button>)}</div></div>}
        <Field label={t('Task', 'کار')}><Textarea required rows={5} maxLength={1500} dir="auto" value={f.instruction} onChange={e => setF({ ...f, instruction: e.target.value })} /></Field>
        <Field label={t('Short name', 'نام کوتاه')}><Input required maxLength={80} dir="auto" value={f.title} onChange={e => setF({ ...f, title: e.target.value })} /></Field>
      </>}
      <TimingFields value={f} onChange={v => setF({ ...f, ...v })} />
      {error && <div role="alert"><Callout tone="warn">{error}</Callout></div>}
    </form>
  </Drawer>;
}

export default function Automations() {
  const { boot, ws, toast, go } = useApp();
  const { data, error, reload } = useData<Data>('/automations', ['schedule', 'pipeline', 'workspace', 'connection', 'metrics']);
  const many = boot.workspaces.length > 1;
  const [all, setAll] = useState(false);
  const [edit, setEdit] = useState<Automation | 'new' | null>(null);
  const [report, setReport] = useState<string | null>(null);
  const mine = <T extends { workspace_id: string | null }>(rows: T[]) => all ? rows : rows.filter(r => r.workspace_id === ws.id || r.workspace_id === null);
  const fail = (e: Error) => toast(tx(e.message), true);
  // Names and descriptions of the ready-made cycles follow the panel language; the owner's own titles stay as written.
  const named = <T extends { title: string; pipeline_id?: string | null }>(r: T, id = r.pipeline_id) => { const p = boot.pipelines.find(x => x.id === id); return p ? { ...r, title: (p.dept === 'google' ? 'Google Ads · ' : p.dept === 'meta' ? 'Meta Ads · ' : '') + p.name } : r; };
  const items = mine(data?.items ?? []).map(i => ({ ...named(i), description: boot.pipelines.find(p => p.id === i.pipeline_id)?.description ?? i.description }));
  const on = items.filter(i => i.enabled || i.running).sort((a, b) => String(a.next_run_at ?? '~').localeCompare(String(b.next_run_at ?? '~')));
  const off = items.filter(i => !i.enabled && !i.running && (i.kind === 'custom' || !all));
  const failing = on.filter(i => isFailure(i.recent[0]));
  const business = (id: string | null) => boot.workspaces.find(w => w.id === id)?.name ?? '';
  const toggle = (i: Automation, enabled: boolean) => api(i.kind === 'cycle' ? `/schedules/${i.id}` : `/automations/${i.id}`, { method: 'PUT', body: { enabled } })
    .then(() => { toast(enabled ? t(`“${i.title}” is on.`, `«${i.title}» روشن شد.`) : t(`“${i.title}” is off. It no longer starts by itself.`, `«${i.title}» خاموش شد و دیگر خودش شروع نمی‌شود.`)); reload(); }).catch(fail);
  const run = (i: Automation) => api(`/automations/${i.id}/run`, { body: {} }).then(() => { toast(t(`“${i.title}” started.`, `«${i.title}» شروع شد.`)); reload(); }).catch(fail);
  const result = (r: AutomationRun, wsId: string) => r.report_id ? <button className="linkish" onClick={() => setReport(r.report_id)}>{t('Open the result', 'دیدن نتیجه')}</button>
    : r.thread_id ? <button className="linkish" onClick={() => go(businessChat(wsId, r.thread_id!))}>{t('Open the result', 'دیدن نتیجه')}</button> : null;
  const row = (i: Automation) => {
    const last = i.recent[0], bad = isFailure(last);
    return <li key={i.id}><DeptMark dept={i.dept} size="sm" />
      <div className="au-main"><h3>{i.kind === 'custom' ? <bdi>{i.title}</bdi> : i.title}{all && <span className="muted" style={{ fontWeight: 400 }}> · <bdi>{i.business}</bdi></span>}</h3>
        <div className="au-when"><span>{when(i)}</span>{i.running ? <span className="soon">{t('Running now', 'در حال اجرا')}</span> : i.enabled && i.next_run_at ? <span className="soon">{t('next', 'بعدی')} {fmt.until(i.next_run_at)}</span> : null}</div>
        {(i.instruction || (!i.enabled && i.description)) && <p className="au-task" dir="auto">{i.instruction ?? i.description}</p>}
        {i.missing && <div className="au-last"><span>{t(`${i.missing.service} is not connected for this business, so this check has nothing to read.`, `${i.missing.service} برای این کسب‌وکار وصل نیست و این بررسی چیزی برای خواندن ندارد.`)}</span><a href={`#${i.missing.path}`}>{t('Connect it', 'وصلش کن')}</a></div>}
        {last && <>
          <div className="au-last"><Status value={last.status} /><span>{fmt.ago(last.at)}</span>
            {i.recent.length > 1 && <span className="au-dots" role="img" aria-label={t(`Last ${i.recent.length} runs, newest last: ${[...i.recent].reverse().map(r => r.status).join(', ')}`, `${i.recent.length} اجرای آخر، تازه‌ترین در انتها`)}>{[...i.recent].reverse().map(r => <i key={r.id} className={r.status} title={fmt.dateTime(r.at)} />)}</span>}
            {result(last, i.workspace_id)}{last.waiting > 0 && <a href="#/approvals" onClick={() => localStorage.setItem('agency.ws', i.workspace_id)}>{t(`${last.waiting} waiting for your approval`, `${last.waiting} مورد منتظر تأیید تو`)}</a>}</div>
          {last.summary && last.status !== 'running' && <p className="au-said" dir="auto" style={bad ? { color: 'var(--bad)' } : undefined}>{tx(last.summary)}</p>}
        </>}
      </div>
      <div className="au-act">
        {!i.running && <ConfirmButton calm icon={<Play />} text={t('Run now', 'اجرای الان')} label={t(`Run “${i.title}” once now. ${USES_PLAN}`, `«${i.title}» را همین حالا یک بار اجرا کن. ${USES_PLAN}`)} confirmLabel={t('Yes, run it', 'بله، اجرا کن')} onConfirm={() => run(i)} />}
        <button type="button" className="icon-btn" aria-label={t(`Edit ${i.title}`, `ویرایش ${i.title}`)} title={t('Edit', 'ویرایش')} onClick={() => setEdit(i)}><Pencil aria-hidden /></button>
        {i.kind === 'custom' && !i.enabled && <ConfirmButton text={t('Delete', 'حذف')} label={t(`Delete “${i.title}”. Its past results stay in the chat list.`, `حذف «${i.title}». نتیجه‌های قبلی در فهرست گفت‌وگوها می‌ماند.`)} confirmLabel={t('Yes, delete', 'بله، حذف کن')} onConfirm={() => api(`/automations/${i.id}`, { method: 'DELETE' }).then(reload).catch(fail)} />}
        <Toggle on={i.enabled} onChange={v => toggle(i, v)} label={t(`Switch ${i.title} on or off`, `روشن یا خاموش کردن ${i.title}`)} />
      </div></li>;
  };
  const startWithWindows = () => api('/autostart', { body: { on: true } }).then(() => { toast(t('The panel now starts with Windows.', 'پنل از این به بعد با ویندوز روشن می‌شود.')); reload(); }).catch(fail);
  const panel = mine(data?.panel ?? []);
  const PANEL: Record<PanelJob['kind'], (j: PanelJob) => string> = {
    figures: j => t(`Daily figures of ${j.service}`, `خواندن آمار روزانهٔ ${j.service}`), search: () => t('Search Console figures', 'خواندن آمار سرچ کنسول'),
    watch: j => t(`24-hour snapshot of ${j.service} campaigns`, `ثبت وضعیت ۲۴ساعتهٔ کمپین‌های ${j.service}`), telegram: () => t('Morning summary on Telegram', 'خلاصهٔ صبح در تلگرام'), health: () => t('Check that every connection still works', 'بررسی سالم بودن همهٔ اتصال‌ها') };
  const problem = (j: PanelJob) => j.problem === 'signed-out' ? t('Signed out', 'نیاز به ورود دوباره') : j.problem === 'access' ? t('No access to the account', 'دسترسی به حساب نیست')
    : j.problem === 'unsupported' ? t('Not available for this account', 'برای این حساب در دسترس نیست') : t('The last try failed, it repeats', 'آخرین بار نشد؛ دوباره امتحان می‌شود');
  const runs = mine(data?.runs ?? []).filter(r => r.status !== 'running').slice(0, 15);
  return <div className="page">
    <div className="page-head"><div className="grow"><h1>{t('Automations', 'کارهای خودکار')}</h1><div className="sub">{t('Everything that runs by itself: when it runs next and how it went last time.', 'هر کاری که خودش اجرا می‌شود: نوبت بعدی‌اش کی است و دفعهٔ قبل چطور پیش رفت.')}</div></div>
      <div className="row wrap au-head-act">{many && <Seg value={all ? 'all' : 'one'} onChange={v => setAll(v === 'all')} options={[{ value: 'one', label: ws.name }, { value: 'all', label: t('All businesses', 'همهٔ کسب‌وکارها') }]} />}
        <Button variant="primary" onClick={() => setEdit('new')}><Plus aria-hidden />{t('New automation', 'کار خودکار جدید')}</Button></div></div>
    {error && <Callout tone="bad" action={<Button size="sm" onClick={reload}>{t('Try again', 'دوباره')}</Button>}>{tx(error)}</Callout>}
    {!data && !error ? <Loading rows={6} /> : data && <>
      <div className="au-sum"><span><b>{on.length}</b> {t('on', 'روشن')}</span>
        {on.find(i => i.next_run_at) && <span>{t('Next', 'بعدی')}: <b><bdi>{on.find(i => i.next_run_at)!.title}</bdi></b> {fmt.until(on.find(i => i.next_run_at)!.next_run_at)}</span>}
        {failing.length > 0 && <span className="bad">{t(`${failing.length} failed last time`, `${failing.length} مورد دفعهٔ قبل ناموفق بود`)}</span>}</div>
      {data.windows && data.autostart === false && <Callout tone="warn" action={<Button size="sm" onClick={startWithWindows}>{t('Start with Windows', 'روشن شدن با ویندوز')}</Button>}>
        {t('Automations run only while this panel is open. Let it start with Windows so nothing is missed after a restart.', 'کارهای خودکار فقط وقتی پنل باز است اجرا می‌شوند. بگذار پنل با ویندوز روشن شود تا بعد از خاموش شدن رایانه چیزی جا نماند.')}</Callout>}
      {mine(data.left).length > 0 && <Callout>{t('Missed while the computer was off and moved to their next time: ', 'این موارد وقتی رایانه خاموش بود جا ماندند و به نوبت بعد رفتند: ')}{mine(data.left).map(l => l.title).join(t(', ', '، '))}</Callout>}
      <Card pad={false} title={t('Switched on', 'روشن‌ها')}>
        {on.length ? <ul className="au-list">{on.map(row)}</ul> : <Empty title={t('Nothing runs by itself yet', 'هنوز کاری خودکار اجرا نمی‌شود')} action={<Button onClick={() => setEdit('new')}>{t('New automation', 'کار خودکار جدید')}</Button>}>
          {t('Switch on a ready-made check below, or ask the Director in chat: “Every Monday at 9, write three post ideas”.', 'یکی از بررسی‌های آمادهٔ پایین را روشن کن، یا در چت به مدیر آژانس بگو: «هر شنبه ساعت ۹ سه ایدهٔ پست بنویس».')}</Empty>}</Card>
      {off.length > 0 && <section className="card"><details className="au-off" open={!on.length}><summary>{t('Ready to switch on', 'آمادهٔ روشن شدن')} <span className="muted">({off.length})</span></summary><ul className="au-list">{off.map(row)}</ul></details></section>}
      <Card pad={false} title={t('The panel’s own checks', 'بررسی‌های خود پنل')} sub={t('They only read, use no AI model and need nothing from you.', 'فقط می‌خوانند، از مدل هوش مصنوعی استفاده نمی‌کنند و به تو نیازی ندارند.')}>
        <div className="table-wrap"><table className="table au-plain"><thead><tr><th>{t('Check', 'بررسی')}</th><th>{t('Last done', 'آخرین بار')}</th><th className="hide-sm">{t('Next', 'بعدی')}</th></tr></thead>
          <tbody>{panel.map(j => <tr key={j.id}><td><b style={{ fontWeight: 600 }}>{PANEL[j.kind](j)}</b>{all && j.business && <span className="tiny muted" style={{ display: 'block' }}>{j.business}</span>}</td>
            <td className="small">{j.problem ? <span style={{ color: 'var(--bad)' }}>{problem(j)}</span> : !j.enabled ? <span className="muted">{t('Off', 'خاموش')}</span> : j.last_at ? fmt.ago(j.last_at) : <span className="muted">{t('Not yet', 'هنوز نه')}</span>}</td>
            <td className="small hide-sm">{j.enabled && j.next_at ? fmt.until(j.next_at) : '–'}</td></tr>)}</tbody></table></div></Card>
      {runs.length > 0 && <Card pad={false} title={t('Recent runs', 'اجراهای اخیر')}><div className="table-wrap"><table className="table au-plain"><thead><tr><th>{t('What', 'کار')}</th><th>{t('Status', 'وضعیت')}</th><th className="hide-sm">{t('When', 'زمان')}</th><th></th></tr></thead>
        <tbody>{runs.map(r => <tr key={r.id}><td><b style={{ fontWeight: 600 }}>{r.kind === 'custom' ? <bdi>{r.title}</bdi> : named(r).title}</b>{all && <span className="tiny muted" style={{ display: 'block' }}>{business(r.workspace_id)}</span>}<span className="tiny muted show-sm">{fmt.ago(r.at)}</span></td>
          <td><Status value={r.status} /></td><td className="small hide-sm">{fmt.dateTime(r.at)}</td><td className="r">{result(r, r.workspace_id)}</td></tr>)}</tbody></table></div></Card>}
    </>}
    {edit && <Editor item={edit === 'new' ? null : edit} wsId={ws.id} onClose={() => setEdit(null)} onSaved={reload} />}
    {report && <ReportDrawer id={report} onClose={() => setReport(null)} />}
  </div>;
}
