import { useState } from 'react';
import { api, useApp, useData } from './api';
import { Button, Callout, Field, Input, Loading, Textarea } from './ui';
import { tx } from './i18n';
import './business-questions.css';

type Values = { offer: string; customers: string; goal: string; area: string; site_url: string; monthly_budget: number | null; currency: string; target_cost: number | null;
  strengths: string; competitors: string; avoid: string; voice: string; good_lead: string; channels: string[] };
type Profile = { saved_at: string | null; hint: string | null; files: string[]; values: Values };

const GOALS: [string, string][] = [['More leads and enquiries', 'لید و درخواست بیشتر'], ['More online sales', 'فروش آنلاین بیشتر'], ['More bookings and calls', 'رزرو و تماس بیشتر'], ['More visits to our location', 'مراجعهٔ حضوری بیشتر'], ['More people knowing the brand', 'شناخته شدن برند']];
const CHANNELS: [string, string, string][] = [['meta_ads', 'Meta Ads', 'تبلیغات متا'], ['google_ads', 'Google Ads', 'تبلیغات گوگل'], ['seo', 'Google search', 'جست‌وجوی گوگل (سئو)'], ['social', 'Social media posts', 'پست در شبکه‌های اجتماعی'], ['other', 'Something else', 'کانال دیگر'], ['none', 'Nothing yet', 'هنوز هیچ‌کدام']];

/** The questions every business answers once. Used in the chat after a business is added and in Settings. */
export function BusinessQuestions({ fa = false, threadId, onSaved }: { fa?: boolean; threadId?: string; onSaved?: () => void }) {
  const { ws } = useApp();
  const { data, error, reload } = useData<Profile>(`/ws/${ws.id}/profile`);
  if (!data) return error ? <Callout tone="warn" action={<Button onClick={reload}>{fa ? 'دوباره' : 'Retry'}</Button>}>{tx(error)}</Callout> : <Loading rows={4} />;
  return <Form key={data.saved_at ?? 'new'} data={data} fa={fa} threadId={threadId} onSaved={() => { reload(); onSaved?.(); }} />;
}

function Form({ data, fa, threadId, onSaved }: { data: Profile; fa: boolean; threadId?: string; onSaved: () => void }) {
  const { ws, reloadBoot, toast } = useApp();
  const t = (en: string, persian: string) => fa ? persian : en;
  const [v, setV] = useState(data.values);
  const [step, setStep] = useState(0);
  const [busy, setBusy] = useState(false), [problem, setProblem] = useState('');
  const text = (key: keyof Values) => ({ dir: 'auto' as const, value: String(v[key] ?? ''), onChange: (e: { target: { value: string } }) => setV({ ...v, [key]: e.target.value }) });
  const number = (key: 'monthly_budget' | 'target_cost') => ({ type: 'number', min: 0, step: 'any', inputMode: 'decimal' as const, dir: 'ltr' as const, value: v[key] ?? '', onChange: (e: { target: { value: string } }) => setV({ ...v, [key]: Number(e.target.value) || null }) });
  const pick = (id: string) => setV({ ...v, channels: id === 'none' ? v.channels.includes('none') ? [] : ['none'] : v.channels.includes(id) ? v.channels.filter(c => c !== id) : [...v.channels.filter(c => c !== 'none'), id] });
  const known = GOALS.flat().includes(v.goal);
  const ready = v.offer.trim() && v.goal.trim() && v.area.trim();
  const save = async () => {
    setBusy(true); setProblem('');
    try {
      const saved = await api(`/ws/${ws.id}/profile`, { method: 'PUT', body: { ...v, thread_id: threadId, lang: fa ? 'fa' : 'en' } });
      await reloadBoot();
      if (!threadId) toast(saved.problem ? tx(saved.problem) : t('Saved. The business brief was updated.', 'ذخیره شد و پروندهٔ کسب‌وکار به‌روز شد.'), !!saved.problem);
      onSaved();
    } catch (e) { setProblem(tx((e as Error).message)); } finally { setBusy(false); }
  };
  const titles = [t('The business', 'کسب‌وکار'), t('Money and channels', 'بودجه و کانال‌ها'), t('Brand and rivals', 'برند و رقبا')];
  return <form className="bq" dir={fa ? 'rtl' : 'ltr'} onSubmit={e => { e.preventDefault(); if (step < 2) setStep(step + 1); else void save(); }}>
    <ol className="bq-steps">{titles.map((title, i) => <li key={title}><button type="button" aria-current={i === step ? 'step' : undefined} disabled={i > 0 && !ready} onClick={() => setStep(i)}><span>{(i + 1).toLocaleString(fa ? 'fa-IR' : 'en-US')}</span>{title}</button></li>)}</ol>
    {step === 0 && <>
      <Field label={t('What do you sell?', 'چه چیزی می‌فروشی؟')}><Textarea required rows={2} maxLength={600} placeholder={t('e.g. Dental implants and whitening', 'مثلاً ایمپلنت و بلیچینگ دندان')} {...text('offer')} /></Field>
      {data.hint && !v.offer && <p className="bq-hint small"><span>{t('Your website says:', 'در سایتت نوشته:')} <q dir="auto">{data.hint}</q></span> <button type="button" className="linkish" onClick={() => setV({ ...v, offer: data.hint! })}>{t('Use this', 'همین را بگذار')}</button></p>}
      <fieldset><legend>{t('Which result matters most?', 'کدام نتیجه از همه مهم‌تر است؟')}</legend>
        <div className="bq-picks">{GOALS.map(pair => { const on = pair.includes(v.goal); return <button key={pair[0]} type="button" aria-pressed={on} onClick={() => setV({ ...v, goal: on ? '' : t(...pair) })}>{t(...pair)}</button>; })}</div>
        <Input maxLength={400} aria-label={t('Or in your own words', 'یا با زبان خودت')} placeholder={t('Or in your own words', 'یا با زبان خودت بنویس')} {...text('goal')} value={known ? '' : v.goal} /></fieldset>
      <Field label={t('Where are your customers?', 'مشتری‌هایت کجا هستند؟')}><Input required maxLength={160} placeholder={t('City, region or country', 'شهر، منطقه یا کشور')} {...text('area')} /></Field>
    </>}
    {step === 1 && <>
      <div className="form-grid"><Field label={t('Monthly ad budget, roughly', 'بودجهٔ ماهانهٔ تبلیغات، تقریبی')}><Input {...number('monthly_budget')} /></Field>
        <Field label={t('Currency', 'واحد پول')}><Input maxLength={3} dir="ltr" placeholder="EUR" value={v.currency} onChange={e => setV({ ...v, currency: e.target.value.toUpperCase().replace(/[^A-Z]/g, '') })} /></Field>
        <Field label={t('What may one lead or sale cost?', 'هر لید یا فروش حداکثر چقدر هزینه داشته باشد؟')}><Input {...number('target_cost')} /></Field></div>
      <fieldset><legend>{t('Where do you already promote it?', 'الان کجا تبلیغ یا فعالیت می‌کنی؟')}</legend>
        <div className="bq-picks">{CHANNELS.map(([id, en, persian]) => <button key={id} type="button" aria-pressed={v.channels.includes(id)} onClick={() => pick(id)}>{t(en, persian)}</button>)}</div></fieldset>
      <Field label={t('What makes a lead a good one?', 'لید خوب چه ویژگی‌ای دارد؟')}><Textarea rows={2} maxLength={600} placeholder={t('e.g. Lives nearby and wants an appointment this month', 'مثلاً نزدیک ماست و همین ماه وقت می‌خواهد')} {...text('good_lead')} /></Field>
    </>}
    {step === 2 && <>
      <Field label={t('Who are your best customers?', 'بهترین مشتری‌هایت چه کسانی هستند؟')}><Textarea rows={2} maxLength={600} {...text('customers')} /></Field>
      <Field label={t('Why do they choose you?', 'چرا تو را انتخاب می‌کنند؟')}><Textarea rows={2} maxLength={600} placeholder={t('Strengths, guarantees, current offers', 'نقاط قوت، ضمانت، پیشنهادهای فعلی')} {...text('strengths')} /></Field>
      <div className="form-grid"><Field label={t('Main competitors', 'رقبای اصلی')}><Input maxLength={600} {...text('competitors')} /></Field>
        <Field label={t('Tone of voice', 'لحن برند')}><Input maxLength={300} placeholder={t('e.g. Warm and plain', 'مثلاً صمیمی و ساده')} {...text('voice')} /></Field>
        <Field label={t('What should we never say or do?', 'چه چیزی را هرگز نگوییم یا انجام ندهیم؟')}><Input maxLength={600} {...text('avoid')} /></Field>
        <Field label={t('Website', 'وب‌سایت')}><Input dir="ltr" inputMode="url" maxLength={300} placeholder="example.com" value={v.site_url} onChange={e => setV({ ...v, site_url: e.target.value })} /></Field></div>
    </>}
    {problem && <div role="alert"><Callout tone="warn">{problem}</Callout></div>}
    <div className="bq-foot">{step > 0 && <Button onClick={() => setStep(step - 1)}>{t('Back', 'قبلی')}</Button>}
      {step < 2 && <Button disabled={!ready} busy={busy} onClick={() => void save()}>{t('Save now, the rest later', 'همین را ذخیره کن، بقیه بعداً')}</Button>}
      <Button type="submit" variant="primary" disabled={!ready} busy={step === 2 && busy}>{step < 2 ? t('Next', 'بعدی') : t('Save and prepare the files', 'ذخیره و آماده‌سازی پرونده')}</Button></div>
  </form>;
}
