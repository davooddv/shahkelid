/** What one approved Google Ads edit does, in plain words. Everything that will be written is shown before approval. */
type T = (en: string, fa: string) => string;
const MATCH: Record<string, [string, string]> = { EXACT: ['exact', 'دقیق'], PHRASE: ['phrase', 'عبارتی'], BROAD: ['broad', 'گسترده'] };
const LEVEL: Record<string, [string, string]> = { ad_group: ['ad groups', 'گروه تبلیغاتی'], ad: ['ads', 'آگهی'], keyword: ['keywords', 'کلمهٔ کلیدی'], asset: ['assets', 'افزونه'] };
const STRATEGY: Record<string, [string, string]> = {
  MAXIMIZE_CONVERSIONS: ['Maximise conversions', 'حداکثر تبدیل'], MAXIMIZE_CONVERSION_VALUE: ['Maximise conversion value', 'حداکثر ارزش تبدیل'],
  MAXIMIZE_CLICKS: ['Maximise clicks', 'حداکثر کلیک'], TARGET_SPEND: ['Maximise clicks', 'حداکثر کلیک'], MANUAL_CPC: ['Manual CPC', 'قیمت دستی کلیک'],
  TARGET_CPA: ['Target CPA', 'هزینهٔ هدف هر تبدیل'], TARGET_ROAS: ['Target ROAS', 'بازگشت هدف هزینه'],
};
const LIMIT: Record<string, [string, string]> = { target_cpa: ['Target cost per conversion', 'هزینهٔ هدف هر تبدیل'], target_roas: ['Target ROAS', 'بازگشت هدف هزینه'], max_cpc: ['Maximum cost per click', 'سقف قیمت هر کلیک'] };

const DAYS: [string, string, string][] = [['MONDAY', 'Monday', 'دوشنبه'], ['TUESDAY', 'Tuesday', 'سه‌شنبه'], ['WEDNESDAY', 'Wednesday', 'چهارشنبه'], ['THURSDAY', 'Thursday', 'پنج‌شنبه'], ['FRIDAY', 'Friday', 'جمعه'], ['SATURDAY', 'Saturday', 'شنبه'], ['SUNDAY', 'Sunday', 'یکشنبه']];
const DEVICE: Record<string, [string, string]> = { MOBILE: ['mobile phones', 'موبایل'], DESKTOP: ['computers', 'کامپیوتر'], TABLET: ['tablets', 'تبلت'], CONNECTED_TV: ['TV screens', 'تلویزیون'] };

function lines(e: any, currency: string, t: T): { title: string; note?: string; rows: string[] } {
  const word = (k: any) => `${k.text} (${t(...(MATCH[k.match] ?? [k.match, k.match]))})`;
  const where = e.group ? t('one ad group', 'یک گروه تبلیغاتی') : t('the whole campaign', 'کل کمپین');
  const cash = (v?: string) => (v ? `${v} ${currency}` : t('not set', 'تنظیم نشده'));
  const paused = t('Created paused. Switching it on is a separate approval.', 'متوقف ساخته می‌شود. روشن کردنش یک تأیید جدا می‌خواهد.');
  switch (e.kind) {
    case 'add_negatives': return { title: t(`Stop showing ads for these searches in ${where}`, `آگهی برای این جستجوها در ${where} نشان داده نشود`), rows: e.items.map(word) };
    case 'lift_negatives': return { title: t(`Allow these searches again in ${where}`, `این جستجوها دوباره در ${where} مجاز شوند`), rows: e.items.map(word) };
    case 'status': return { title: e.to === 'ENABLED' ? t(`Switch on ${LEVEL[e.level][0]}`, `روشن کردن ${LEVEL[e.level][1]}`) : t(`Pause ${LEVEL[e.level][0]}`, `متوقف کردن ${LEVEL[e.level][1]}`),
      note: e.to === 'ENABLED' ? t('These can start spending as soon as the change is applied.', 'با اجرای این تغییر، این موارد می‌توانند هزینه کنند.') : undefined, rows: e.items.map((i: any) => i.name) };
    case 'bids': return { title: t('Change the maximum cost per click', 'تغییر سقف قیمت هر کلیک'), rows: e.items.map((i: any) => `${i.text ?? t('Default for the ad group', 'پیش‌فرض گروه تبلیغاتی')}: ${cash(i.from)} → ${cash(i.to)}`) };
    case 'target': { const show = (v?: string) => (e.setting === 'target_roas' && v ? `${Math.round(Number(v) * 10000) / 100}%` : cash(v)); return { title: t(...LIMIT[e.setting]), rows: [`${show(e.from)} → ${show(e.to)}`] }; }
    case 'strategy': { const name = (v: string) => t(...(STRATEGY[v] ?? [v, v]));
      return { title: t('Change the bid strategy', 'تغییر روش قیمت‌گذاری'), note: t('Google relearns after this. Judge the result after about two weeks.', 'گوگل بعد از این تغییر دوباره یاد می‌گیرد. نتیجه را بعد از حدود دو هفته بسنج.'),
        rows: [`${name(e.from)} → ${name(e.to)}`, ...(['target_cpa', 'max_cpc'] as const).filter(k => e[k]).map(k => `${t(...LIMIT[k])}: ${cash(e[k])}`), ...(e.target_roas ? [`${t(...LIMIT.target_roas)}: ${Math.round(Number(e.target_roas) * 10000) / 100}%`] : [])] }; }
    case 'ad': return { title: t('Add a new search ad', 'افزودن آگهی جستجوی جدید'), note: paused, rows: [e.final_url + (e.path1 ? ` (${[e.path1, e.path2].filter(Boolean).join('/')})` : ''), ...e.headlines, ...e.descriptions] };
    case 'assets': return { title: t('Add assets to the campaign', 'افزودن افزونه به کمپین'), note: paused, rows: [
      ...(e.sitelinks ?? []).map((s: any) => `${t('Link', 'لینک')}: ${s.text} · ${s.final_url}${s.description1 ? ` · ${s.description1} · ${s.description2}` : ''}`),
      ...(e.callouts ?? []).map((c: string) => `${t('Callout', 'مزیت')}: ${c}`), ...(e.snippets ?? []).map((s: any) => `${s.header}: ${s.values.join(', ')}`),
      ...(e.calls ?? []).map((c: any) => `${t('Phone', 'تلفن')}: ${c.phone} (${c.country})`),
      ...(e.promotions ?? []).map((p: any) => [`${t('Offer', 'پیشنهاد')}: ${p.target}`, p.percent_off ? t(`${p.percent_off}% off`, `${p.percent_off}٪ تخفیف`) : t(`${cash(p.amount_off)} off`, `${cash(p.amount_off)} تخفیف`), p.code && `${t('Code', 'کد')} ${p.code}`,
        p.orders_over && t(`Orders over ${cash(p.orders_over)}`, `خرید بالای ${cash(p.orders_over)}`), p.start && `${t('From', 'از')} ${p.start}`, p.end && `${t('Until', 'تا')} ${p.end}`, p.final_url].filter(Boolean).join(' · '))] };
    case 'locations': return { title: e.mode === 'add' ? t('Also show ads in', 'آگهی در این مناطق هم نشان داده شود') : t('Stop showing ads in', 'آگهی در این مناطق نشان داده نشود'), rows: e.items.map((i: any) => i.name) };
    case 'network': return { title: e.setting === 'search_partners' ? t('Google search partners', 'سایت‌های همکار جستجوی گوگل') : t('Google Display Network', 'شبکهٔ نمایش گوگل'),
      rows: [`${e.from ? t('On', 'روشن') : t('Off', 'خاموش')} → ${e.to ? t('On', 'روشن') : t('Off', 'خاموش')}`] };
    case 'schedule': {
      const show = (slots: any[]) => slots.length ? DAYS.flatMap(([day, en, fa]) => { const hours = slots.filter(s => s.day === day).map(s => `${s.start}–${s.end}`).sort(); return hours.length ? [`${t(en, fa)}: ${hours.join(t(', ', '، '))}`] : []; }) : [t('All hours', 'همهٔ ساعت‌ها')];
      return { title: t('Change the hours the ads run', 'تغییر ساعت‌های نمایش آگهی'), note: t('Account time zone. Days not listed have no ads.', 'به وقت حساب تبلیغاتی. در روزهایی که نیامده آگهی نمایش داده نمی‌شود.'),
        rows: [...show(e.to), `${t('Before', 'قبل')}: ${show(e.from).join(' · ')}`] }; }
    case 'device': { const show = (v: string) => v === '-100' ? t('Off', 'خاموش') : v === '0' ? t('No adjustment', 'بدون تغییر قیمت') : `${Number(v) > 0 ? '+' : ''}${v}%`;
      return { title: t(`Ads on ${DEVICE[e.device][0]}`, `آگهی در ${DEVICE[e.device][1]}`), rows: [`${show(e.from)} → ${show(e.to)}`] }; }
    case 'audience': return { title: e.mode === 'observe' ? t('Measure these audiences', 'سنجش نتیجهٔ این مخاطبان') : t('Stop showing ads to these audiences', 'آگهی به این مخاطبان نشان داده نشود'),
      note: e.mode === 'observe' ? t('Who sees the ads does not change.', 'کسانی که آگهی را می‌بینند تغییر نمی‌کنند.') : undefined, rows: e.items.map((i: any) => i.name) };
    case 'negative_list': return { title: e.mode === 'attach' ? t('Add a shared negative keyword list', 'افزودن لیست منفی مشترک') : t('Remove a shared negative keyword list', 'برداشتن لیست منفی مشترک'), rows: [e.list.name] };
    case 'shared_budget': return { title: t('Change a shared daily budget', 'تغییر بودجهٔ روزانهٔ مشترک'), note: t('Every campaign below spends from this budget.', 'همهٔ کمپین‌های زیر از این بودجه خرج می‌کنند.'),
      rows: [`${cash(e.from)} → ${cash(e.to)}`, ...e.campaigns.map((c: any) => c.name)] };
    default: return { title: String(e.kind), rows: [JSON.stringify(e)] };
  }
}

export function GoogleEditSummary({ edit, currency, t }: { edit: any; currency?: string; t: T }) {
  const { title, note, rows } = lines(edit, currency ?? '', t);
  const list = (part: string[]) => <ul className="google-edit-rows">{part.map((row, i) => <li key={i}><bdi>{row}</bdi></li>)}</ul>;
  return <div className="decision-scope google-edit" onClick={e => e.stopPropagation()}>
    <strong>{title}</strong>
    {note && <div>{note}</div>}
    {list(rows.slice(0, 8))}
    {rows.length > 8 && <details><summary>{t(`${rows.length - 8} more`, `${(rows.length - 8).toLocaleString('fa-IR')} مورد دیگر`)}</summary>{list(rows.slice(8))}</details>}
  </div>;
}
