import { useState } from 'react';
import { api, useApp, useData } from './api';
import { BusinessScope } from './BusinessScope';
import { connectionActions, ConnectionActionPanel, isConnectionAction } from './ConnectionActions';
import { Button } from './ui';

type Message = { id: number; meta?: { setup?: unknown; toolkit?: unknown; item_id?: string; retry_model_for?: number; model_error?: string;
  googleBrowser?: string; resume_seo?: boolean } };

export function isMetaTurn(m: { role: string; meta?: { setup?: unknown; pipeline_id?: string; kind?: string } }) {
  return m.role !== 'user' && (m.meta?.setup === 'meta-ads' ||
    (m.meta?.pipeline_id?.startsWith('meta-') && m.meta.kind !== 'progress'));
}

type Access = { account: string | null; checked: string | null; verified: boolean; write: boolean; broad: boolean; canApply: boolean; decisions: number;
  build?: 'queued' | 'review' | 'revision' | 'preparing' | null };
function MetaControls({ fa, threadId, requested }: { fa: boolean; threadId: string; requested: boolean }) {
  const [expanded, expand] = useState(requested);
  const { ws, toast } = useApp();
  const path = '/ws/' + ws.id + '/desk/meta-access';
  const { data: s, error, reload } = useData<Access>(path, ['meta_access','connection','workspace','action','pipeline','run']);
  const [preview, arm] = useState<Access | null>(null);
  const [busy, setBusy] = useState('');
  const [panel, show] = useState<'meta-ads' | null>(null);
  const t = (en: string, f: string) => fa ? f : en;
  const run = async (change?: Access) => {
    setBusy(change ? 'save' : 'check');
    try {
      if (change) {
        await api(path, { method: 'PUT', body: { account: change.account, checked: change.checked, write: !change.write, confirmed: true } });
        toast(t('Project permission saved. No campaign changed.', 'مجوز پروژه ذخیره شد. هیچ کمپینی تغییر نکرد.'));
      } else await api('/ws/' + ws.id + '/connections/meta-check', { method: 'POST' });
    } catch (e) { toast((e as Error).message, true); }
    finally { arm(null); await reload(); setBusy(''); }
  };
  if (error || !s) return error ? <Button onClick={reload}>{t('Retry loading permissions','تلاش دوباره برای دریافت مجوزها')}</Button> : <small role="status">{t('Checking permissions…','در حال دریافت مجوزها…')}</small>;
  const confirming = preview && preview.account === s.account && preview.checked === s.checked && preview.write === s.write;
  if (!expanded && s.verified && !s.build) return <div dir={fa ? 'rtl' : 'ltr'} className="row wrap dk-meta-summary">
    <button className="linkish small" type="button" onClick={() => expand(true)}>
      {t('Meta connected · Manage access','متا متصل است · مدیریت دسترسی')}</button>
  </div>;
  return <section className="dk-setup dk-meta-controls" dir={fa ? 'rtl' : 'ltr'}>
    <strong><bdi>{ws.name}</bdi> · <bdi>Meta Ads {s.account}</bdi></strong>
    {s.build && <div role="status" className="dk-build-state">{{
      queued: t('Campaign plan queued','طرح کمپین در صف بررسی است'),
      preparing: t('Preparing the campaign plan','طرح کمپین در حال آماده‌سازی است'),
      revision: t('Revising the campaign plan','طرح کمپین در حال اصلاح است'),
      review: t('Manager reviewing the campaign plan','مدیر در حال بازبینی طرح کمپین است'),
    }[s.build]} · {t('No live changes at this step','در این مرحله تغییری در متا انجام نمی‌شود')}</div>}
    <div role="status">{s.verified ? t('Read verified','خواندن تأیید شده') : t('Read unverified','خواندن تأیید نشده')} · {
      s.broad ? t('Project policy blocks edits','قوانین پروژه ویرایش را بسته‌اند') :
      !s.write ? t('Editing is off','ویرایش بسته است') : s.canApply ? t('Editing enabled for approved actions','ویرایش برای اقدامات تأییدشده باز است') :
      t('Permission on, execution blocked. Check connection and operator settings.','مجوز باز است اما اجرا مسدود است. اتصال و مجوز مجری را بررسی کنید.')}</div>
    {s.checked && Number.isFinite(Date.parse(s.checked)) && <small className="muted">{t('Last connection check','آخرین بررسی اتصال')} · <time dateTime={s.checked}>
      {new Date(s.checked).toLocaleString(fa ? 'fa-IR' : 'en-AU', { dateStyle: 'short', timeStyle: 'short' })}</time></small>}
    {confirming && <div>{s.write ? t('Disable editing for this project?', 'ویرایش این پروژه بسته شود؟') :
      t('Allow editing across this project until you turn it off? Each change still needs separate approval and execution.', 'ویرایش برای کل این پروژه تا زمانی که آن را ببندید باز بماند؟ هر تغییر همچنان تأیید و اجرای جداگانه می‌خواهد.')}</div>}
    <div className="row wrap">
      {confirming ? <>
        <Button variant="primary" busy={busy === 'save'} disabled={!!busy || (!s.write && (!s.verified || s.broad))} onClick={() => run(preview)}>
          {s.write ? t('Confirm disabling','تأیید بستن دسترسی') : t('Confirm enabling','تأیید باز کردن دسترسی')}</Button>
        <Button disabled={!!busy} onClick={() => arm(null)}>{t('Cancel','انصراف')}</Button>
      </> : <>
        {(s.write || (s.verified && !s.broad)) && <Button disabled={!!busy} onClick={() => { show(null); arm(s); }}>
          {s.write ? t('Disable editing','بستن دسترسی ویرایش') : t('Enable editing','باز کردن دسترسی ویرایش')}</Button>}
        <Button busy={busy === 'check'} disabled={!!busy} onClick={() => run()}>{t('Recheck connection','بررسی دوباره اتصال')}</Button>
        <Button aria-expanded={panel === 'meta-ads'} onClick={() => show(panel === 'meta-ads' ? null : 'meta-ads')}>{t('Connection settings','تنظیمات اتصال')}</Button>
        {s.verified && !s.build && <button className="linkish" type="button" onClick={() => {show(null); expand(false);}}>{t('Close','بستن')}</button>}
      </>}
    </div>
    {panel && <div className="col connection-controls"><ConnectionActionPanel key={panel} target={panel} threadId={threadId} fa={fa} /></div>}
  </section>;
}

export function DeskMessageSetup({ message, workspaceId, threadId, active, fa, onWebsiteSaved, showMeta }: {
  showMeta?: boolean;
  message: Message; workspaceId: string; threadId: string; active: boolean; fa: boolean; onWebsiteSaved?: () => void;
}) {
  const { toast } = useApp();
  const [expanded, setExpanded] = useState<boolean | undefined>(undefined);
  const [busy, setBusy] = useState('');
  const meta = message.meta;
  const target = isConnectionAction(meta?.setup) ? meta.setup : null;
  if (!showMeta && !target && !meta?.googleBrowser) return null;
  const label = target ? connectionActions[target].title : fa ? 'مرورگر پروژه' : 'Project browser';
  const open = expanded ?? active;
  const path = `/ws/${workspaceId}/desk/threads/${threadId}`;
  const send = async (action: 'open' | 'resume' | 'retry') => {
    setBusy(action);
    try {
      if (action === 'retry') await api(`${path}/retry-model`, { body: { message_id: message.id } });
      else await api(`${path}/google-browser`, { body: { action } });
    } catch (error) { toast((error as Error).message, true); }
    finally { setBusy(''); }
  };
  return <BusinessScope workspaceId={workspaceId}>
    {showMeta && <MetaControls key={workspaceId} fa={fa} threadId={threadId} requested={target === 'meta-ads'} />}
    {((target && !(showMeta && target === 'meta-ads')) || meta?.googleBrowser) && <section className="dk-setup" dir={fa ? 'rtl' : 'ltr'}>
      <button type="button" className="linkish dk-setup-toggle" aria-expanded={open} onClick={() => setExpanded(!open)}>
        {label} <span aria-hidden>{open ? '−' : '+'}</span>
      </button>
      {open && <div className="col connection-controls">
        {target && <ConnectionActionPanel key={target} target={target} toolkit={meta?.toolkit} itemId={meta?.item_id}
          fa={fa} threadId={threadId} onWebsiteSaved={onWebsiteSaved} />}
        {active && meta?.googleBrowser && <div className="row wrap">
          <Button variant="primary" busy={busy === 'open'} disabled={!!busy} onClick={() => send('open')}>{fa ? 'باز کردن مرورگر پروژه' : 'Open project browser'}</Button>
          <Button busy={busy === 'resume'} disabled={!!busy} onClick={() => send('resume')}>{fa ? 'ادامهٔ همین کار' : 'Continue this task'}</Button>
        </div>}
        {active && meta?.retry_model_for && <div className="col">
          {meta.model_error && <small className="muted" dir="auto">{meta.model_error}</small>}
          <div><Button busy={busy === 'retry'} disabled={!!busy} onClick={() => send('retry')}>{fa ? 'ادامهٔ همین درخواست' : 'Continue this request'}</Button></div>
        </div>}
      </div>}
    </section>}
  </BusinessScope>;
}
