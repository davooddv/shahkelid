import { isPersian, tx } from '../i18n';
import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowRight, Check, Eye, FileText, Image, KeyRound, Layers, Loader2, Lock, Pause, Pencil, Play, Type, Upload, Wallet, Wrench, X, Zap } from 'lucide-react';
import { api, fmt, useApp, useData } from '../api';
import { Avatar, Brief, Button, Callout, ConfirmButton, Drawer, Empty, Field, Input, Loading, Markdown, Seg, Textarea, USES_PLAN, agentName, verdictLabel } from '../ui';
import { ReportDrawer, RunDrawer } from '../shared';
import { elapsedLabel, useElapsedClock } from '../elapsed';
import { GoogleEditSummary } from './GoogleEditSummary';

function useApprovalLanguage(chatFa = false) {
  const { ws } = useApp();
  const fa = chatFa || isPersian();
  return {fa, t:(en:string, persian:string)=>fa ? persian : en};
}

const PLATFORM: Record<string, string> = { meta: 'Meta Ads', google_ads: 'Google Ads', get website() { return tx('Website'); }, get content() { return tx('Content'); }, search_console: 'Search Console', get other() { return tx('Operations'); } };
const glyph = (type: string) => {
  const t = type.toLowerCase();
  if (t.includes('pause')) return Pause;
  if (t.includes('budget') || t.includes('bid')) return Wallet;
  if (t.includes('keyword') || t.includes('negative')) return KeyRound;
  if (t.includes('upload')) return Upload;
  if (t.includes('review') || t.includes('check')) return Eye;
  if (t.includes('copy') || t.includes('title') || t.includes('meta')) return Type;
  if (t.includes('creative') || t.includes('image')) return Image;
  if (t.includes('create') || t.includes('duplicate') || t.includes('structure')) return Layers;
  if (t.includes('fix') || t.includes('technical')) return Wrench;
  if (t.includes('article') || t.includes('content')) return FileText;
  return Zap;
};
const firstSentence = (s?: string | null, max = 170) => {
  const clean = String(s ?? '').replace(/[*_`#>|]/g, '').replace(/\s+/g, ' ').trim();
  const m = clean.match(/^.{20,}?[.!?](?=\s|$)/);
  const out = (m ? m[0] : clean);
  return out.length > max ? `${out.slice(0, max - 1).trimEnd()}…` : out;
};
const kind = (type: string) => tx(String(type).replace(/_/g, ' '));

const RISK: Record<string, string> = { get low() { return tx('Low risk'); }, get medium() { return tx('Medium risk'); }, get high() { return tx('High risk'); } };
/** Which campaign, ad or page the change is on, unless the title already names it. */
const target = (a: any) => {
  const e = a.payload?.entity; const name = String(e?.name ?? '').trim();
  if (!name || String(a.title).toLowerCase().includes(name.toLowerCase())) return '';
  return `${e.level ? `${tx(String(e.level).replace(/_/g, ' '))}: ` : ''}${name}`;
};
const PRIO: Record<string, string> = { get urgent() { return tx('Urgent'); }, get important() { return tx('Important'); }, get improvement() { return tx('Improvement'); } };
const prioRank = (a: any) => ({ urgent: 0, important: 1, improvement: 2 } as Record<string, number>)[a.priority] ?? 3;
const riskMix =(list: any[]) => ['low', 'medium', 'high'].map((r) => [r, list.filter((a) => a.risk === r).length] as const).filter(([, n]) => n > 0).map(([r, n]) => `${n} ${tx(`${r} risk`)}`).join(tx(', '));

const MOVE: Record<string, string> = { get up() { return tx('go up'); }, get down() { return tx('go down'); }, get hold() { return tx('stay where it is'); } };
const lower = (s: string) => (s ? s[0].toLowerCase() + s.slice(1) : s);

/** Edit before approving: the wording, budget amounts and dates of one waiting change. The server decides which fields these are and checks every saved value. Saving never approves. */
function EditAction({ a, onClose, onSaved }: { a: any; onClose: () => void; onSaved: () => void }) {
  const { toast } = useApp();
  const { fa,t } = useApprovalLanguage();
  const { data, error } = useData<any>(`/actions/${a.id}/fields`);
  const [vals, setVals] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const fields: any[] = data?.fields ?? [];
  const dirty = fields.filter((f) => vals[f.path] != null && vals[f.path] !== String(f.value));
  const save = () => { setSaving(true); api(`/actions/${a.id}/edit`, { body: { hash: data?.hash, edits: dirty.map((f) => ({ path: f.path, value: vals[f.path] })) } })
    .then(() => { toast(t('Saved. Review the updated proposal before approval.','ذخیره شد. پیش از تأیید، پیشنهاد تازه را بررسی کن.')); onSaved(); onClose(); }).catch((e) => toast(e.message, true)).finally(() => setSaving(false)); };
  return <Drawer dir={fa?'rtl':'ltr'} onClose={onClose} title={t('Edit before approving','ویرایش پیش از تأیید')} sub={a.title} intro={t('Review the updated wording, amount or date. The target stays fixed.','متن، مبلغ یا تاریخ را بررسی و ویرایش کن. مقصد تغییر ثابت می‌ماند.')}
    foot={<><span className="small muted grow">{t('Saving leaves the decision open.','ذخیره و تأیید دو مرحلهٔ جدا هستند.')}</span><Button onClick={onClose}>{t('Cancel','انصراف')}</Button><Button variant="primary" busy={saving} disabled={!dirty.length} onClick={save}>{t('Save changes','ذخیرهٔ تغییرات')}</Button></>}>
    {error ? <Callout tone="warn">{tx('The fields of this change could not be loaded (')}{error}{tx('). Close this and try again.')}</Callout>
      : !data ? <Loading rows={4} />
      : fields.length === 0 ? <Empty title={tx('Nothing here can be edited')}>{tx('This change has no wording, budget amount or date to edit. Approve it or reject it as it is.')}</Empty>
      : <div className="col" style={{ gap: 16 }}>{fields.map((f) => {
        const first = String(f.was ?? f.value); const v = vals[f.path] ?? String(f.value); const set = (x: string) => setVals((p) => ({ ...p, [f.path]: x }));
        const hint = [v !== first ? tx`was: ${first}` : '', f.hint ?? ''].filter(Boolean).join(' ');
        return <Field key={f.path} label={f.label} hint={hint || undefined}>
          {f.kind === 'text' && (first.length > 70 || first.includes('\n')) ? <Textarea rows={Math.min(8, Math.max(3, Math.ceil(first.length / 80)))} value={v} onChange={(e) => set(e.target.value)} />
            : <Input value={v} inputMode={f.kind === 'number' ? 'decimal' : undefined} onChange={(e) => set(e.target.value)} />}
        </Field>; })}</div>}
    {data?.fixed?.length > 0 && <details><summary>{tx('What cannot be changed here')}</summary><dl className="kv" style={{ paddingBlockStart: 8, paddingInlineStart: 15 }}>
      {data.fixed.map((x: any) => [<dt key={x.label}>{x.label}</dt>, <dd key={`${x.label}v`}>{x.value}</dd>])}</dl>
      <div className="small muted" style={{ paddingBlockStart: 8, paddingInlineStart: 15 }}>{tx('To change any of these, reject the change and ask the team for a new one.')}</div></details>}
  </Drawer>;
}

/** The wording of an ad this approval would create, read from the creative that is sent to Meta. */
function newAd(step: any) {
  if (!/(?:^|__)ads_create_ad$/.test(step.tool ?? '') || step.adCopy) return null;
  let creative = step.params?.creative;
  if (typeof creative === 'string') try { creative = JSON.parse(creative); } catch { return null; }
  const body = creative?.object_story_spec?.video_data ?? creative?.object_story_spec?.link_data;
  return body ? { name: step.params.ad_name, text: body.message, title: body.title ?? body.name, description: body.link_description ?? body.description } : null;
}

/** A change being applied right now: how long it has really been running, and what comes next. */
function Applying({ a, t }: { a: any; t: (en: string, fa: string) => string }) {
  const time = useElapsedClock(true);
  const slow = !!a.exec_started_at && time - Date.parse(a.exec_started_at) > 3 * 60_000;
  return <div className={`callout ${slow ? 'warn' : ''}`} data-applying><Loader2 className="spin" aria-hidden /><div className="grow small">
    <b role="status">{a.exec_started_at ? t('Applying now','در حال اجرا') : t('Waiting for the operator to start','در صف شروع اجرا')}</b>
    {a.exec_started_at && <span aria-hidden> · <bdi>{elapsedLabel(a.exec_started_at, null, time)}</bdi></span>}
    <div className="muted">{slow ? t('This is taking longer than usual. Do not make the change again yourself; the result will appear here.','بیشتر از معمول طول کشیده. تغییر را خودت دوباره انجام نده؛ نتیجه همین‌جا می‌آید.')
      : t('The change is sent, then read back from the account. The result will appear here.','تغییر ثبت می‌شود و بعد دوباره از حساب خوانده می‌شود. نتیجه همین‌جا می‌آید.')}</div>
  </div></div>;
}

/** One decision. By default: the change, why, the result, the risk and the buttons. Everything else is behind Details. */
export function Decision({ a, locks, report, focused, busy, onFocus, onDecide, onReload, onMetaSettings, chatFa }: { a: any; locks: any; report?: any; focused: boolean; busy?: string; onFocus: () => void; onDecide: (a: any, decision: 'approve' | 'reject', note?: string) => void; onReload: () => void; onMetaSettings?: () => void; chatFa?: boolean }) {
  const { boot, ws, setWs, toast } = useApp();
  const { fa,t } = useApprovalLanguage(chatFa);
  const [open, setOpen] = useState(false); const [note, setNote] = useState(''); const [own, setOwn] = useState('');
  const [run, setRun] = useState<string | null>(null); const [rep, setRep] = useState(false); const [edit, setEdit] = useState(false);
  const ref = useRef<HTMLElement>(null);
  const e = a.expectation; const m = e?.measure; const edited: any[] = a.edited_fields ?? [];
  useEffect(() => { if (focused) ref.current?.scrollIntoView({ block: 'nearest' }); }, [focused]);
  const p = a.payload ?? {};
  const [tested, setTested] = useState<{ ok: boolean; summary: string } | null>(null);
  useEffect(() => setTested(null), [a.hash, a.status]);
  const googleTest = a.platform === 'google_ads' && p.execution === 'api' && <Button busy={own === 'test'} disabled={!!own || !!busy} title={t('Google checks the exact change. Nothing is applied.', 'گوگل همین تغییر را بررسی می‌کند. چیزی اجرا نمی‌شود.')}
    onClick={() => { setOwn('test'); setTested(null); api(`/actions/${a.id}/check-google`, { body: { hash: a.hash } }).then(setTested).catch(x => toast(x.message, true)).finally(() => setOwn('')); }}>{t('Test with Google','آزمایش با گوگل')}</Button>;
  const isApi = p.execution === 'api' && ['meta', 'google_ads'].includes(a.platform);
  const plan = !!a.plan_only && !isApi;
  const effect = plan && a.status === 'done' ? t('Plan marked complete manually. Execution unverified.', 'پایان بررسی طرح دستی ثبت شد. اجرای واقعی تأیید نشده است.') : a.status === 'proposed'
    ? plan ? t('Approve just the plan? Nothing will be applied.', 'فقط طرح را تأیید می‌کنید؟ چیزی اجرا نمی‌شود.')
      : isApi ? t('Approve this change? You can apply it separately.', 'این تغییر را تأیید می‌کنید؟ اجرا جداگانه است.')
      : t('Approve this work for manual implementation?', 'این کار برای اجرای دستی تأیید شود؟')
    : a.status === 'approved' ? plan ? t('Plan approved. No execution requested.', 'طرح تأیید شد. مجوز اجرا صادر نشده است.')
      : isApi ? t('Approved. Waiting for you to apply it.', 'تأیید شد. منتظر دستور اجراست.')
      : t('Approved for manual work. Record completion after checking the result.', 'برای اجرای دستی تأیید شد. پس از بررسی نتیجه، انجام کار را ثبت کنید.') : '';
  const locked = isApi && (a.platform==='meta' ? locks?.meta!==false : locks?.google_ads!==false);
  const act = (path: string, tag: string, ok: string, body: unknown = {}) => { setOwn(tag); api(path, { method: 'POST', body }).then(result => { toast(result?.summary||ok,result?.success===false); onReload(); }).catch((e) => toast(e.message, true)).finally(() => setOwn('')); };
  const changes: any[] = p.changes ?? [];
  const steps: any[] = [...(p.steps ?? [])].sort((x, y) => x.order - y.order);
  const G = glyph(a.type);
  const campaign = steps.find(step => /^(?:mcp__meta-ads__|meta-ads__)?ads_create_campaign$/.test(step.tool));
  const parentOnly = isApi && a.platform === 'meta' && !!campaign && steps.length === 1;
  const draftOnly = isApi && a.platform === 'meta' && p.draft_only === true;
  const build = campaign?.params ?? steps.find(step => step.params?.objective && step.params?.name)?.params;
  const amount = Number(build?.campaign_daily_budget);
  const codes = steps.find(step => Array.isArray(step.params?.postcodes))?.params?.postcodes;
  const summary = build && !changes.length ? [
    draftOnly ? t('Ads Manager draft only, no publishing or spend','فقط پیش‌نویس در متا، بدون انتشار و هزینه') + (parentOnly ? t(', no ad sets or ads','، بدون ادست و آگهی') : '') :
    parentOnly ? t('Paused campaign only, no ad sets or ads','فقط کمپین متوقف، بدون ادست و آگهی') :
      build.status === 'PAUSED' ? t('Start paused','شروع در حالت توقف') : '',
    campaign && Number.isSafeInteger(amount) && amount>0 && p.currency ?
      t(`${p.currency} ${amount/100}/day`,`روزانه ${(amount/100).toLocaleString('fa-IR')} ${p.currency}`) : '',
    Number.isFinite(build.daily_budget_aud) ? t('AUD ' + build.daily_budget_aud + '/day', 'روزانه ' + build.daily_budget_aud.toLocaleString('fa-IR') + ' دلار استرالیا') : '',
    codes?.length ? t(codes.length + ' postcodes', codes.length.toLocaleString('fa-IR') + ' کدپستی') : '',
  ].filter(Boolean).join(' · ') : '';
  const outcome = !a.result || a.result.manual || plan ? '' : a.result.success
    ? a.result.verification ? t('Done and confirmed in the account','انجام شد و در حساب تأیید شد') : t('Done','انجام شد')
    : /^No (change|write) sent/.test(a.result.summary ?? '') ? t('Not applied. Nothing changed.','اجرا نشد. چیزی تغییر نکرد.')
      : t('Result not confirmed. Check the account first.','نتیجه تأیید نشد. اول حساب را بررسی کن.');
  const what = [PLATFORM[a.platform] ?? a.platform, target(a)].filter(Boolean).join(' · ');
  return <article dir={fa?'rtl':'ltr'} ref={ref} className={`dcard ${focused ? 'on' : ''} ${a.status}`} data-dept={a.department} onClick={onFocus}>
    <div className="dcard-main">
      <span className="glyph"><G /></span>
      <div style={{ minWidth: 0 }}>
        <div className="dcard-title"><b dir="auto">{edited.length && changes.length ? [p.entity?.name,kind(a.type)].filter(Boolean).join(' · ') : a.title}</b><span className="on-what" title={what}>{what}</span></div>
        {effect && <div className="decision-effect">{effect}</div>}
        {summary && <div className="decision-scope">{summary}</div>}
        {isApi && (p.google_format||p.google_keywords) && <div className="decision-scope" style={{overflowWrap:'anywhere'}}>
          <strong>Google · <bdi>{p.google_customer}</bdi> · {p.google_format?.type.toUpperCase()??tx('Search keywords')}{tx(' · PAUSED')}</strong>
          {p.google_format&&<div>{p.google_format.name} · {p.google_format.daily_budget} {p.currency}/{t('day','روز')} · {p.google_format.type==='shopping'?t('Manual CPC · All products in feed','قیمت دستی کلیک · همه محصولات فید'):t('Maximise conversions','حداکثر تبدیل')} · {t('Presence, all hours, default goals','حضور، تمام ساعات، اهداف پیش‌فرض')}</div>}
          <details><summary>{t('Exact settings','تنظیمات دقیق')}</summary><pre dir="ltr" style={{whiteSpace:'pre-wrap'}}>{JSON.stringify(p.google_format??p.google_keywords,null,2)}</pre></details>
        </div>}
        {isApi && p.google_edit && <GoogleEditSummary edit={p.google_edit} currency={p.currency} t={t} />}
        {p.google_search && <div className="decision-scope" style={{overflowWrap:'anywhere'}}>
          <strong>{tx('Google Search · PAUSED · ')}<bdi>{p.google_search.name}</bdi></strong>
          <div>{t('Daily budget','بودجهٔ روزانه')} <bdi>{p.google_search.daily_budget} {p.currency}</bdi> · {p.google_search.groups.length} {t('ad groups','گروه تبلیغاتی')}</div>
          <div>{t('Search only, presence, all hours, account goals.','فقط جستجوی گوگل، حضور در منطقه، همهٔ ساعات و اهداف حساب.')} {p.google_search.eu_political_ads === false && t('No EU political ads.','بدون تبلیغ سیاسی اتحادیهٔ اروپا.')} {t('Campaign, groups, ads and keywords start paused.','کمپین، گروه‌ها، آگهی‌ها و کلمات کلیدی متوقف ساخته می‌شوند.')}</div>
          <details onClick={e=>e.stopPropagation()}><summary>{t('Review targeting, bids, keywords and ads','بررسی هدف‌گیری، پیشنهاد قیمت، کلمات و آگهی‌ها')}</summary>
            <div className="col" style={{gap:6}}>
              <div><a href={`/api/actions/${a.id}/editor-file`} download>{t('Download the Google Ads Editor file','دریافت فایل Google Ads Editor')}</a></div>
              <div>{t('Location IDs','شناسهٔ مناطق')} · <bdi>{p.google_search.locations.join(', ')}</bdi></div>
              {p.google_search.excluded_locations?.length > 0 && <div>{t('Excluded location IDs','شناسهٔ مناطق حذف‌شده')} · <bdi>{p.google_search.excluded_locations.join(', ')}</bdi></div>}
              <div>{t('Language IDs','شناسهٔ زبان‌ها')} · <bdi>{p.google_search.languages.join(', ')}</bdi></div>
              <div>{t('Bidding','پیشنهاد قیمت')} · <bdi>{p.google_search.bidding.strategy} {p.google_search.bidding.max_cpc ? tx(' · Max CPC ')+p.google_search.bidding.max_cpc+' '+p.currency : p.google_search.bidding.target_cpa ? tx(' · Target CPA ')+p.google_search.bidding.target_cpa+' '+p.currency : ''}</bdi></div>
              <div>{t('Dates','تاریخ‌ها')} · <bdi>{p.google_search.start_date||t('Creation date','روز ساخت')}</bdi> – <bdi>{p.google_search.end_date||t('No end date','بدون پایان')}</bdi></div>
              <div>{t('Negative keywords','کلمات منفی')} · {p.google_search.negatives.map((k:any)=><bdi key={k.text+k.match}>{k.text} ({k.match}) </bdi>)}{!p.google_search.negatives.length&&'–'}</div>
              {p.google_search.groups.map((group:any)=><div key={group.name}>
                <strong><bdi>{group.name}</bdi></strong>
                <div>{group.keywords.map((k:any)=><bdi key={k.text+k.match}>{k.text} ({k.match}) </bdi>)}</div>
                {group.ads.map((ad:any,i:number)=><div key={i}>
                  <div dir="auto">{ad.headlines.join(' · ')}</div>
                  <div dir="auto">{ad.descriptions.join(' · ')}</div>
                  <div dir="ltr">{ad.final_url}</div>
                  {ad.path1&&<div dir="ltr">{[ad.path1,ad.path2].filter(Boolean).join('/')}</div>}
                </div>)}
              </div>)}
            </div>
          </details>
        </div>}
        {steps.filter(s=>s.adCopy?.copy?.feed).map(({order,adCopy:s})=>
          <details key={order} className="decision-scope" style={{overflowWrap:'anywhere'}} onClick={e=>e.stopPropagation()}>
            <summary>{t('Review ad copy','بررسی متن آگهی')} · <bdi>{s.copy.name}</bdi> · {t('Source','منبع')} <bdi>{s.source}</bdi></summary>
            {Object.entries({bodies:t('Primary text','متن اصلی'),titles:t('Headline','تیتر'),descriptions:t('Description','توضیحات')}).map(([key,label])=>
              <div key={key}><strong>{label}</strong>
                {s.copy.feed[key]?.map((v:any,i:number)=><div dir="auto" style={{whiteSpace:'pre-wrap'}} key={i}>{v.text}</div>)}
              </div>)}
          </details>)}
        {steps.map(s=>{ const ad=newAd(s); return ad && <details key={'new'+s.order} className="decision-scope" style={{overflowWrap:'anywhere'}} onClick={e=>e.stopPropagation()}>
          <summary>{t('Review new ad','بررسی آگهی جدید')} · <bdi>{ad.name}</bdi>{s.welcome_message && <> · {t('with greeting and FAQ','با پیام خوش‌آمد و FAQ')}</>}</summary>
          {([[t('Primary text','متن اصلی'),ad.text],[t('Headline','تیتر'),ad.title],[t('Description','توضیحات'),ad.description],[t('Greeting','پیام خوش‌آمد'),s.welcome_message?.greeting]] as [string,string|undefined][])
            .filter(([,value])=>value).map(([label,value])=><div key={label}><strong>{label}</strong><div dir="auto" style={{whiteSpace:'pre-wrap'}}>{value}</div></div>)}
          {s.welcome_message?.faq?.map((q:any,i:number)=><div key={i} dir="auto"><strong>{q.question}</strong><div style={{whiteSpace:'pre-wrap'}}>{q.answer}</div></div>)}
        </details>; })}
        <dl className="dcard-lines">
          {(open || isApi || !p.entity?.name) && (p.google_customer || steps[0]?.params?.ad_account_id || p.entity?.id) && <>
            <dt>{t('Target','مقصد')}</dt><dd>
              {(p.google_customer || steps[0]?.params?.ad_account_id) && <>{t('Account','حساب')} <bdi>{p.google_customer || steps[0]?.params?.ad_account_id}</bdi> · </>}
              {tx(String(p.entity?.level ?? '').replace(/_/g, ' '))} {p.entity?.name && <bdi>{p.entity.name}</bdi>} <bdi className="muted">{p.entity?.id}</bdi></dd></>}
          {changes.map((change,i)=><Fragment key={i}><dt>{t('Change','تغییر')}</dt>
            <dd className="approval-value"><bdi>{change.field === 'daily_budget' ? t('Daily budget','بودجهٔ روزانه') : tx(String(change.field).replace(/_/g, ' '))}</bdi>
              <span dir="ltr"><bdi>{tx(String(change.from ?? '–'))}</bdi> → <bdi>{tx(String(change.to))}</bdi> {/budget/i.test(change.field) && <bdi>{p.currency || t('Check currency','واحد پول نامشخص')}</bdi>}</span>
            </dd></Fragment>)}
          {(a.why || a.rationale) && <><dt>{t('Why','دلیل')}</dt><dd dir="auto">{a.why || firstSentence(a.rationale, 120)}</dd></>}
          {open && <>
          <dt>{t('Expected','انتظار')}</dt><dd className="result" dir="auto">{a.outcome || firstSentence(a.expected_impact, 120)}</dd>
          {m && a.status !== 'done' && <><dt>{t('Review','پیگیری')}</dt><dd><bdi>{m.name} · {m.current_value} ({m.date_range})</bdi> · {fa ? ({up:'افزایش',down:'کاهش',hold:'ثبات'} as Record<string,string>)[m.direction] : MOVE[m.direction]} · {fa ? new Date(e.review_on).toLocaleDateString('fa-IR',{timeZone:'UTC'}) : fmt.date(e.review_on)}</dd></>}
          </>}
        </dl>
      </div>
      <div className="dcard-tags">{a.priority && ['proposed', 'approved', 'failed'].includes(a.status) && <span className={`dcard-prio ${a.priority}`}>{fa ? ({urgent:'فوری',important:'مهم',improvement:'بهبود'} as Record<string,string>)[a.priority] : PRIO[a.priority]}</span>}
        <span className={`dcard-risk ${a.risk}`}><span className={`risk-dot ${a.risk}`} />{fa ? ({low:'ریسک کم',medium:'ریسک متوسط',high:'ریسک زیاد'} as Record<string,string>)[a.risk] : RISK[a.risk]}</span></div>
    </div>

    {a.approval_hold && <Callout tone="warn">{a.approval_hold === 'pending'
      ? t('Wait for the team to complete its review.','هنوز کار تیم و بازبینی پیشنهاد تمام نشده است.')
      : a.retry_review ? <>{t('The reviewer did not save a report. ','گزارش مدیر ذخیره نشد. ')}
        <Button busy={own === 'review'} disabled={!!own || !!busy} onClick={() => act(`/ws/${a.workspace_id}/actions/${a.id}/retry-review`, 'review', t('Review started','بازبینی شروع شد'), { hash: a.hash })}>
          {t('Retry review','بازبینی دوباره همین پیشنهاد')}</Button></>
      : t('The work or review was incomplete. Request a fresh proposal.','کار تیم یا بازبینی کامل نشده است. پیشنهاد تازه‌ای بگیر.')}</Callout>}
    {a.status === 'executing' && <Applying a={a} t={t} />}
    {a.result && (!plan || open) && <Callout tone={a.result.success ? 'good' : 'bad'}>{outcome && <div><b>{outcome}</b></div>}{fa && a.result.summary?.startsWith('The approved writes were not fully verified') ? 'نتیجه در متا تأیید نشد. قبل از تلاش دوباره، کمپین‌ها و پیش‌نویس‌ها را بررسی کنید.' : fa && a.result.summary?.startsWith('No write sent to Meta.') ? 'هیچ دستور تغییری به متا ارسال نشد. ' + a.result.summary.slice(22) : a.result.summary}{a.result.platform_ids?.length ? <div className="mono">{a.result.platform_ids.join(', ')}</div> : null}{a.result.verification && <div className="muted">{a.result.verification}</div>}</Callout>}
    {tested && <Callout tone={tested.ok ? 'good' : 'bad'}>{tested.ok ? t('Google accepted this exact change in a test. Nothing was changed in the account.','گوگل همین تغییر را در آزمایش پذیرفت. هیچ چیزی در حساب عوض نشد.') : <>{t('Google did not accept this change in a test. Nothing was changed.','گوگل این تغییر را در آزمایش نپذیرفت. هیچ چیزی در حساب عوض نشد.')} <span dir="auto">{tested.summary.replace(/^Google did not accept this change in a test\. Nothing was changed\. /, '')}</span></>}</Callout>}
    {a.status === 'approved' && locked && <Callout tone="warn" action={<Lock style={{ width: 15, height: 15 }} />}>{a.platform === 'meta' ? <>{tx(locks?.metaReason ?? 'Writing to Meta Ads is off.')} {onMetaSettings
      ? <button className="linkish" onClick={onMetaSettings}>{tx('Manage Meta permissions')}</button> : <a href="#/meta/connection" onClick={e => {
      if (a.workspace_id && a.workspace_id !== ws.id) { e.preventDefault(); setWs(a.workspace_id, '/meta/connection'); }
    }}>{tx('Manage Meta permissions')}</a>}</> : <> {tx(locks?.googleReason||'Check Google Ads permissions.')} <button className="linkish" onClick={()=>setWs(a.workspace_id||ws.id,'/connections/google-ads')}>{tx('Google Ads settings')}</button></>}</Callout>}
    {a.decided_via === 'phone' && <div className="small muted dcard-note">{tx('Decided from the phone.')}</div>}
    {a.decision_note && <div className="small muted dcard-note">{a.status === 'superseded' ? tx('Why it was closed') : tx('Note')}: {a.decision_note}</div>}
    {edited.length > 0 && <div className="small muted dcard-note">{t('Edited fields','ویرایش شما')} · {edited.map((f) => lower(f.label)).join(', ')}</div>}
    {!plan && a.status === 'done' && a.review_due !== undefined && <div className="small dcard-note">{a.checked
      ? <><span className={`risk-dot ${a.checked.verdict === 'kept' ? 'low' : a.checked.verdict === 'not_kept' ? 'high' : a.checked.verdict === 'cannot_tell' ? 'medium' : ''}`} style={{ marginInlineEnd: 8, verticalAlign: 'middle' }} /><b>{a.checked.line}</b>{a.checked.note ? <span className="muted">. {a.checked.note}</span> : null}</>
      : <span className="muted">{e && a.review_due ? tx`Not checked yet, due ${fmt.date(a.review_due)}` : tx('No result check was planned for this change.')}</span>}</div>}

    <div className="dcard-foot">
      <button className="linkish" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? t('Hide details','بستن جزئیات') : t('Details','جزئیات')}</button>
      <span className="right" />
      {a.status === 'proposed' && <>
        {googleTest}
        {a.can_edit > 0 && <Button className="edit" icon={<Pencil />} disabled={!!busy} onClick={() => setEdit(true)}>{t('Edit','ویرایش')}</Button>}
        <Button icon={<X />} busy={busy === 'reject'} disabled={!!busy} onClick={() => onDecide(a, 'reject', note)}>{t('Reject','رد')}</Button>
        <Button variant="primary" icon={<Check />} busy={busy === 'approve'} disabled={!!busy || !!a.approval_hold} onClick={() => onDecide(a, 'approve', note)}>{draftOnly ? t('Approve draft only','تأیید فقط پیش‌نویس') : parentOnly ? t('Approve campaign only','تأیید ساخت فقط کمپین') : plan ? t('Approve plan only','تأیید فقط طرح') : isApi ? t('Approve change','تأیید تغییر') : t('Approve manual work','تأیید اجرای دستی')}</Button>
      </>}
      {!plan && (a.status === 'approved' || a.status === 'failed') && <>
        <ConfirmButton size="md" calm disabled={!!a.approval_hold} busy={own === 'd'} text={t('I completed it manually','خودم انجام دادم')} label={t('Did you apply this change and verify the result?', 'این تغییر را انجام دادید و نتیجه را بررسی کردید؟')} confirmLabel={t('Yes, I applied it','اجرا و بررسی کردم')} onConfirm={() => act(`/actions/${a.id}/done`, 'd', t('Marked as done.','انجام کار ثبت شد.'))} />
        {googleTest}
        {isApi && a.status === 'approved' && <ConfirmButton size="md" calm variant="primary" icon={<Play />} disabled={locked || !!a.approval_hold} busy={own === 'x'} text={draftOnly ? t('Create draft','ساخت پیش‌نویس') : t('Apply now','اجرای تغییر')} label={draftOnly ? t('Save this unpublished draft in Ads Manager?','این پیش‌نویس بدون انتشار در متا ثبت شود؟') : t('Apply this change in the live account and read back the result. '+(a.platform==='meta'?USES_PLAN:''),'این تغییر روی حساب واقعی اجرا و نتیجه دوباره خوانده می‌شود.'+(a.platform==='meta'?' این کار از سهمیهٔ مدل استفاده می‌کند.':''))} confirmLabel={t('Yes, apply it now','تأیید و اجرا')} onConfirm={() => act(`/actions/${a.id}/execute`, 'x', tx('The operator is applying it now. The result appears on this card.'))} />}
      </>}
      {!['proposed', 'approved', 'failed', 'executing'].includes(a.status) && <span className="small muted">{a.status === 'done' ? plan ? t('Plan reviewed','طرح بررسی شد') : a.result?.manual ? t('Marked done manually','ثبت دستی') : t('Applied','اجرا شد') : a.status === 'superseded' ? tx('Closed without a decision') : tx('Rejected')}{a.applied_at || a.decided_at ? `, ${fmt.ago(a.applied_at || a.decided_at)}` : ''}</span>}
    </div>

    {open && <div className="dcard-more" dir="ltr">
      <div className="small muted">{tx('Proposed by the ')}{agentName(boot, a.agent_id)}, {fmt.ago(a.created_at)}{tx('. Kind of change: ')}{kind(a.type)}. {plan ? t('Plan review only','فقط بازبینی طرح') : isApi ? t('Separate execution','اجرای جداگانه') : t('Manual implementation','اجرای دستی')}</div>
      {a.status === 'proposed' && <Input dir="auto" placeholder={t('Optional feedback for similar work in this project','بازخورد اختیاری برای کارهای مشابه در همین پروژه')} value={note} onChange={(e) => setNote(e.target.value)} style={{ maxWidth: 520 }} />}
      {m && <div><h3>{tx('What this should do')}</h3><dl className="kv">
        <dt>{tx('Should change')}</dt><dd>{e.expect}</dd>
        <dt>{tx('Figure watched')}</dt><dd>{m.name}: {m.current_value}{tx(' over ')}{m.date_range} ({m.source}{tx('). It should ')}{MOVE[m.direction] ?? m.direction}.</dd>
        {e.target && <><dt>{tx('Target')}</dt><dd>{e.target.value}{tx('. Worked out from this account\'s own figures: ')}{e.target.derivation}</dd></>}
        <dt>{tx('Checked on')}</dt><dd>{fmt.date(a.status === 'done' && a.review_due ? a.review_due : e.review_on)}{a.status !== 'done' ? ' (later if it is applied late)' : ''}</dd>
        <dt>{tx('Undone if')}</dt><dd>{e.reverse_if}</dd></dl></div>}
      {edited.length > 0 && <div><h3>{tx('Your edits')}</h3>{edited.map((f, i) => <div key={i} className="small" style={{ marginBottom: 4 }}><b>{f.label}</b> <span className="muted">{tx('was: ')}{String(f.was)}</span></div>)}</div>}
      {(p.entity?.name || changes.length > 0) && <div><h3>{tx('What changes')}</h3>
        {p.entity?.name && <div className="small" style={{ marginBottom: 4 }}>{p.entity.level ? `${p.entity.level}: ` : ''}<b>{p.entity.name}</b>{p.entity.id ? <span className="muted mono"> {p.entity.id}</span> : null}</div>}
        {changes.map((c: any, i: number) => <div key={i} className="change"><span className="muted">{c.field}</span><span className="from">{c.from ?? '–'}</span><ArrowRight style={{ width: 13, height: 13, color: 'var(--ink-3)' }} /><span className="to">{c.to}</span></div>)}</div>}
      {steps.length > 0 && <div><h3>{plan ? t('Plan','طرح') : t('Steps','مراحل')} ({steps.length})</h3><div className="col" style={{ gap: 10 }}>{steps.map((s, i) => <div key={i} className="small"><b>{s.order}.</b> {s.description} {s.tool && <code>{s.tool}</code>}{s.params && <pre className="mono" style={{ margin: '4px 0 0', whiteSpace: 'pre-wrap', color: 'var(--ink-2)' }}>{JSON.stringify(s.params, null, 1)}</pre>}</div>)}</div></div>}
      {(p.rollback || p.notes || p.files?.length > 0) && <div><h3>{tx('Rollback and notes')}</h3><dl className="kv">
        {p.rollback && <><dt>{tx('Rollback')}</dt><dd>{p.rollback}</dd></>}{p.notes && <><dt>{tx('Notes')}</dt><dd>{p.notes}</dd></>}{p.files?.length > 0 && <><dt>{tx('Files')}</dt><dd className="mono">{p.files.join('\n')}</dd></>}</dl></div>}
      {a.rationale && <div><h3>{tx('Full evidence')}</h3><Markdown text={a.rationale} /></div>}
      {a.expected_impact && <div><h3>{tx('Expected result in detail')}</h3><Markdown text={a.expected_impact} /></div>}
      {(report || a.exec_run_id) && <div><h3>{tx('Where this came from')}</h3>
        {report && <div className="col" style={{ gap: 8 }}><div className="small"><b>{report.title}</b></div><Brief report={report} size="sm" /></div>}
        <div className="row wrap" style={{ marginTop: 10 }}>{report && <Button size="sm" onClick={() => setRep(true)}>{tx('Open the report')}</Button>}{a.exec_run_id && <Button size="sm" variant="ghost" onClick={() => setRun(a.exec_run_id)}>{tx('How it was applied')}</Button>}</div></div>}
    </div>}
    {run && <RunDrawer id={run} onClose={() => setRun(null)} />}
    {rep && report && <ReportDrawer id={report.id} onClose={() => setRep(false)} />}
    {edit && <EditAction a={a} onClose={() => setEdit(false)} onSaved={onReload} />}
  </article>;
}

export default function Approvals() {
  const { boot, ws, route, go, toast } = useApp();
  const { fa,t } = useApprovalLanguage();
  const tab = route[1] ?? 'proposed';
  const dept = route[2] ?? '';
  const { data, reload } = useData<any>(`/ws/${ws.id}/actions`, ['action', 'meta_access', 'connection', 'workspace', 'pipeline', 'run']);
  const { data: prs } = useData<any[]>(`/ws/${ws.id}/pipeline-runs?limit=100`, ['pipeline']);
  const { data: reps } = useData<any[]>(`/ws/${ws.id}/reports?limit=200`, ['report']);
  const [sel, setSel] = useState<string | null>(route[3] ?? null);
  useEffect(() => { if (route[3]) setSel(route[3]); }, [route[3]]);
  const [busy, setBusy] = useState<Record<string, string>>({});
  const [bulk, setBulk] = useState('');
  const [review, setReview] = useState<string | null>(null);
  const all: any[] = data?.items ?? [];
  const inTab = (a: any) => (tab === 'rejected' ? ['rejected', 'superseded'].includes(a.status) : tab === 'approved' ? ['approved', 'executing'].includes(a.status) : a.status === tab);
  const items = useMemo(() => all.filter((a) => inTab(a) && (!dept || a.department === dept)).sort((x, y) => x.created_at.localeCompare(y.created_at)), [data, tab, dept]);
  const count = (s: string) => all.filter((a) => a.status === s && (!dept || a.department === dept)).length;

  // Group by the cycle that produced each decision, newest cycle first; the manager's review of that cycle sits on top.
  const reportOf = useMemo(() => { const m = new Map<string, any>(); for (const r of reps ?? []) if (r.run_id && !m.has(r.run_id)) m.set(r.run_id, r); return m; }, [reps]);
  const groups = useMemo(() => {
    const cycleOf = new Map<string, any>(); for (const p of prs ?? []) for (const r of p.runs ?? []) cycleOf.set(r.id, p);
    const map = new Map<string, { key: string; pr: any; name: string; at: string; review: any; items: any[] }>();
    for (const a of items) {
      const pr = a.run_id ? cycleOf.get(a.run_id) : null;
      const key = pr?.id ?? (a.run_id ? `run:${a.run_id}` : 'none');
      let g = map.get(key);
      if (!g) {
        const review = pr ? (reps ?? []).find((r) => r.kind === 'review' && pr.runs.some((x: any) => x.id === r.run_id)) : null;
        g = { key, pr, name: pr ? (boot.pipelines.find((x) => x.id === pr.pipeline_id)?.name ?? pr.pipeline_id) : a.run_id ? tx`${agentName(boot, a.agent_id)}, one job on its own` : tx('Other changes'), at: pr?.started_at ?? a.created_at, review, items: [] };
        map.set(key, g);
      }
      g.items.push(a);
    }
    return [...map.values()].sort((x, y) => y.at.localeCompare(x.at));
  }, [items, prs, reps]);
  const flat = useMemo(() => groups.flatMap((g) => g.items), [groups]);

  // Every approval, single or in bulk, goes through the same decide route, one action at a time.
  // A note typed by the owner is kept as a lesson for that team; the note the panel writes for a bulk approval is not (learn: false).
  const decideCall = (a: any, decision: 'approve' | 'reject', note?: string, learn = true) => api(`/actions/${a.id}/decide`, { method: 'POST', body: { decision, note: note || undefined, learn, hash:a.hash } });
  const decide = (a: any, decision: 'approve' | 'reject', note?: string) => {
    setBusy((b) => ({ ...b, [a.id]: decision }));
    decideCall(a, decision, note).then(() => {
      toast(decision === 'reject' ? t('Rejected.','رد شد.') : a.plan_only ? t('Plan approved. No execution requested.','فقط طرح تأیید شد.') : t('Approved. Execution is separate.','تأیید شد. اجرا جداست.'));
      if (sel === a.id) { const i = flat.findIndex((x) => x.id === a.id); setSel(flat[i + 1]?.id ?? flat[i - 1]?.id ?? null); }
      reload();
    }).catch((e) => toast(e.message, true)).finally(() => setBusy((b) => { const n = { ...b }; delete n[a.id]; return n; }));
  };
  const lowRisk = (g: { items: any[] }) => g.items.filter((a) => a.status === 'proposed' && a.risk === 'low' && !['meta','google_ads'].includes(a.platform));
  const approveLow = async (g: { key: string; items: any[] }) => {
    const list = lowRisk(g); let ok = 0; const errors: string[] = [];
    setBulk(g.key);
    for (const a of list) { try { await decideCall(a, 'approve', tx('Approved together with the other low-risk changes of this cycle.'), false); ok++; } catch (e: any) { errors.push(e?.message ?? 'failed'); } }
    setBulk(''); reload();
    toast(errors.length ? tx`${ok} approved, ${errors.length} not approved: ${errors[0]}` : tx`${ok} low-risk decisions approved. No changes were applied.`, errors.length > 0);
  };

  useEffect(() => {
    const f = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement)?.closest('input, textarea, select') || document.querySelector('.scrim') || e.metaKey || e.ctrlKey || e.altKey || !flat.length) return;
      const i = flat.findIndex((a) => a.id === sel);
      if (e.key === 'ArrowDown' || e.key === 'j') { e.preventDefault(); setSel(flat[Math.min(flat.length - 1, i + 1)].id); }
      if (e.key === 'ArrowUp' || e.key === 'k') { e.preventDefault(); setSel(flat[Math.max(0, i - 1)].id); }
      const cur = flat[i];
      if (!cur || cur.status !== 'proposed' || busy[cur.id] || bulk || e.repeat) return;
      if (e.key === 'a' && !cur.approval_hold) decide(cur, 'approve');
      if (e.key === 'r') decide(cur, 'reject');
    };
    window.addEventListener('keydown', f); return () => window.removeEventListener('keydown', f);
  }, [flat, sel, busy, bulk]);

  const depts = boot.departments.filter((d) => all.some((a) => a.department === d.id));
  const waiting = count('proposed'); const toApply = count('approved')+count('executing');
  // For the empty Waiting tab: what else waits on the owner, and where the decisions closed lately went.
  const weekAgo = new Date(Date.now() - 7 * 86_400_000).toISOString();
  const closedLately = all.filter((a) => a.status === 'superseded' && (a.decided_at ?? a.created_at) >= weekAgo && (!dept || a.department === dept)).length;
  return <div className="page approval-page" dir={fa?'rtl':'ltr'}>
    <div className="page-head"><div className="grow"><h1>{fa ? 'تأییدها' : waiting ? `${waiting} ${waiting === 1 ? 'decision' : 'decisions'} waiting` : 'Approvals'}</h1>
      <div className="sub">{fa ? ({
        proposed:'هر پیشنهاد را بررسی کن. تأیید و اجرا دو مرحلهٔ جدا هستند.',
        approved:'هر تغییر را جداگانه اجرا کن. اجرای دستی را پس از بررسی در حساب ثبت کن.',
        failed:'قبل از تلاش دوباره، وضعیت واقعی حساب را بررسی کن. ممکن است بخشی از تغییر انجام شده باشد.',
        rejected:'پیشنهادهای ردشده، جایگزین‌شده یا بسته‌شده.',
        done:'تغییرات اجراشده و نتیجهٔ پیگیری آن‌ها در این بخش ثبت می‌شود.'
      } as Record<string,string>)[tab] : tab === 'approved' ? 'These are approved but not live yet. Apply each one (Apply now, or by hand on the platform and then Mark as done).'
        : tab === 'failed' ? 'Inspect the live account before retrying. Some changes may already have taken effect.'
        : tab === 'rejected' ? 'Decisions you rejected, and ones closed without a decision (replaced by a newer version, or too old to act on). Each card says why. Nothing here was applied.'
        : tab === 'done' ? 'These were applied. Each one shows whether it did what it was meant to, once the team has read the figure again on its review date.'
        : !waiting ? 'Changes the team proposes wait here for your yes or no. Nothing is applied until you approve it.'
        : 'Each one shows the change, why, and the result. Approve or reject, or edit the wording first; nothing is applied until you approve it, and new campaigns and ads are always created paused.'}</div></div></div>
    <div className="row wrap">
      <Seg value={tab} onChange={(t) => go(`/approvals/${t}${dept ? `/${dept}` : ''}`)} options={[{ value: 'proposed', label: t('Waiting','منتظر تصمیم'), count: waiting }, { value: 'approved', label: t('Approved','تأییدشده'), count: toApply }, { value: 'done', label: t('Done','انجام‌شده') }, { value: 'failed', label: t('Failed','ناموفق'), count: count('failed') }, { value: 'rejected', label: t('Rejected or closed','رد یا بسته‌شده') }]} />
      {depts.length > 1 && <Seg value={dept} onChange={(d) => go(`/approvals/${tab}${d ? `/${d}` : ''}`)} options={[{ value: '', label: t('All teams','همهٔ تیم‌ها') }, ...depts.map((d) => ({ value: d.id, label: d.name }))]} />}
      {!fa && tab === 'proposed' && items.length > 0 && <span className="right tiny muted row keys-hint" style={{ gap: 6 }}><span className="kbd">↑</span><span className="kbd">↓</span>{tx(' to move, ')}<span className="kbd">A</span>{tx(' approve, ')}<span className="kbd">R</span>{tx(' reject')}</span>}
    </div>
    
    {!data ? <div className="card"><Loading rows={5} /></div> : items.length === 0 ? <div className="card"><Empty art={tab === 'proposed' ? 'ok' : 'rest'} title={tab === 'proposed' ? t('Nothing waiting for you','پیشنهادی منتظر تصمیم تو نیست') : t('Nothing here','موردی در این بخش نیست')}
      action={tab === 'proposed' && (toApply > 0 || closedLately > 0) ? <div className="row wrap" style={{ justifyContent: 'center' }}>
        {toApply > 0 && <Button variant="primary" onClick={() => go(`/approvals/approved${dept ? `/${dept}` : ''}`)}>{t('View approved changes','مشاهدهٔ تغییرات تأییدشده')} · {toApply}</Button>}
        {closedLately > 0 && <Button variant="ghost" onClick={() => go(`/approvals/rejected${dept ? `/${dept}` : ''}`)}>{t('Closed this week','بسته‌شده در این هفته')} · {closedLately}</Button>}</div> : undefined}>
      {fa ? (tab === 'proposed' ? 'پیشنهادهای جدید ایجنت‌ها برای بررسی اینجا نمایش داده می‌شوند.' : 'در این دسته هنوز تغییری ثبت نشده است.') : tab === 'proposed' ? <>When an agent wants to change something on an ad platform, the site or your content, it appears here first.{closedLately > 0 ? ` ${closedLately} older ${closedLately === 1 ? 'one was' : 'ones were'} closed unanswered this week; ${closedLately === 1 ? 'it is' : 'they are'} under "Rejected or closed", with the reason.` : ''}</>
        : tab === 'approved' ? 'A decision you approve waits here until it is applied.'
        : tab === 'done' ? 'Changes that were applied are listed here, each with its result check once the review date has passed.'
        : tab === 'failed' ? 'A change that could not be applied is listed here with the reason.'
        : 'Decisions you reject, or that the team replaces with a newer version, are kept here.'}</Empty></div> :
      <div className="dgroups">{groups.map((g) => { const low = lowRisk(g); const label = verdictLabel(g.review) ?? g.pr?.note ?? null;
        return <section key={g.key} className="dgroup" aria-label={g.name}>
          <div className="dgroup-head">
            <div className="grow">
              <div><h2 dir="auto">{fa && !g.pr ? 'پیشنهادهای تیم' : g.name}</h2><span className="small muted">{fa ? new Date(g.at).toLocaleString('fa-IR')+' · '+g.items.length+' مورد' : <>{fmt.dateTime(g.at)}, {tab === 'proposed' ? `${g.items.length} ${g.items.length === 1 ? 'decision' : 'decisions'} waiting` : `${g.items.length} ${g.items.length === 1 ? 'change' : 'changes'}`}: {riskMix(g.items)}</>}</span></div>
              {g.review ? <div className="dgroup-verdict"><Avatar agentId={g.review.agent_id} />
                <div className="grow col" style={{ gap: 5 }}>
                  <div className="small"><b>{agentName(boot, g.review.agent_id)}</b>{g.review.score != null && <span className="dim">, {Math.round(g.review.score)}/100</span>}{label && <span className="dim">. {label}</span>}</div>
                  <Brief report={g.review} size="sm" />
                  <button className="linkish" onClick={() => setReview(g.review.id)}>{tx('Read the review')}</button>
                </div></div>
                : label ? <div className="small muted" style={{ marginTop: 6 }}>{label}</div> : null}
            </div>
            {tab === 'proposed' && low.length >= 2 && (bulk === g.key ? <Button size="sm" busy>{tx('Approving')}</Button>
              : <ConfirmButton icon={<Check />} text={tx`Approve all ${low.length} low-risk`} label={tx`Approve the ${low.length} low-risk decisions in this group; medium and high risk stay waiting. Approving applies nothing.`} confirmLabel={tx`Yes, approve ${low.length} low-risk`} onConfirm={() => approveLow(g)} />)}
          </div>
          {[...g.items].sort((x, y) => prioRank(x) - prioRank(y)).map((a) => <Decision key={a.id} a={a} locks={data.locks} report={a.run_id ? reportOf.get(a.run_id) : undefined} focused={sel === a.id} busy={busy[a.id] ?? (bulk === g.key && a.risk === 'low' ? 'bulk' : undefined)} onFocus={() => setSel(a.id)} onDecide={decide} onReload={reload} />)}
        </section>; })}</div>}
    {review && <ReportDrawer id={review} onClose={() => setReview(null)} />}
  </div>;
}
