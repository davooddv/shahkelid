import { useEffect, useRef, useState } from 'react';
import { isPersian } from './i18n';

type Idea = [en: string, fa: string];
// Everything the Director can do from the chat, as sentences the owner can send or finish. “…” marks what to fill in.
const GROUPS: { title: Idea; ideas: Idea[] }[] = [
  { title: ['Strategy, offer and creative', 'استراتژی، آفر و کریتیو'], ideas: [
    ['Make a growth plan for this business', 'برای این کسب‌وکار برنامهٔ رشد بساز'],
    ['Design a stronger offer for …', 'یک آفر قوی‌تر طراحی کن برای …'],
    ['Give me ad and video ideas for …', 'برای تبلیغ و ویدیوی … ایده بده'],
  ] },
  { title: ['Report', 'ریپورت'], ideas: [
    ['Which ads worked best in the last 30 days?', 'در ۳۰ روز اخیر کدام آگهی‌ها بهتر بودند؟'],
    ['Compare my campaigns with the previous 30 days', 'کمپین‌هایم را با ۳۰ روز قبل مقایسه کن'],
    ['Update the report', 'ریپورت را به‌روزرسانی کن'],
    ['Set the report target to … results in 30 days', 'هدف ریپورت را … نتیجه در ۳۰ روز بگذار'],
  ] },
  { title: ['Ads', 'تبلیغات'], ideas: [
    ['Review my live campaigns and tell me what to improve', 'کمپین‌های فعالم را بررسی کن و بگو چه چیزی را بهتر کنم'],
    ['I want a new Google Ads campaign for …', 'یک کمپین جدید گوگل ادز می‌خواهم برای …'],
    ['I want a new Meta campaign for …', 'یک کمپین جدید متا می‌خواهم برای …'],
    ['Change the daily budget of … to …', 'بودجهٔ روزانهٔ … را به … تغییر بده'],
    ['Show decisions waiting for me', 'چی منتظر تأیید منه؟'],
    ['Show me what ads my competitors are running', 'تبلیغات رقبایم را نشان بده'],
  ] },
  { title: ['SEO', 'سئو'], ideas: [
    ['Find my best SEO opportunity', 'بهترین فرصت سئو را پیدا کن'],
    ['Write a new article for my website about …', 'یک مقالهٔ جدید برای سایتم بنویس دربارهٔ …'],
  ] },
  { title: ['Work and schedules', 'کارها و زمان‌بندی'], ideas: [
    ['What is running now?', 'الان چه کارهایی در حال انجام است؟'],
    ['Stop the running work', 'کارهای در حال انجام را متوقف کن'],
    ['Check Meta Ads every day at 08:00', 'هر روز ساعت ۰۸:۰۰ متا ادز را بررسی کن'],
    ['Check Google Ads every day at 08:00', 'هر روز ساعت ۰۸:۰۰ گوگل ادز را بررسی کن'],
  ] },
  { title: ['Business and settings', 'کسب‌وکار و تنظیمات'], ideas: [
    ['Set the business goal to …', 'هدف کسب‌وکار را بگذار …'],
    ['Set the daily budget cap to …', 'سقف بودجهٔ روزانه را … بگذار'],
    ['Add a new business: name …, website …', 'یک کسب‌وکار جدید اضافه کن: نام …، سایت …'],
    ['Which accounts are connected?', 'کدام حساب‌ها وصل‌اند؟'],
    ['Connect Google Ads', 'گوگل ادز را وصل کن'],
    ['Which model are you using?', 'از چه مدلی استفاده می‌کنی؟'],
  ] },
  { title: ['Panel', 'پنل'], ideas: [
    ['Dark mode', 'حالت تیره'], ['Light mode', 'حالت روشن'],
    ['زبان پنل را فارسی کن', 'Switch the panel to English'],
  ] },
];

/** The list behind “/” and the lightbulb. The page hands it the keys while it is open. */
export function ChatIdeas({ query, onPick, onClose, keys }: { query: string; onPick: (text: string) => void; onClose: () => void;
  keys: React.RefObject<((e: React.KeyboardEvent) => boolean) | null> }) {
  const fa = isPersian(), pick = ([en, f]: Idea) => fa ? f : en;
  const [at, setAt] = useState(0);
  const list = useRef<HTMLDivElement>(null);
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const shown = GROUPS.map(g => ({ title: pick(g.title), ideas: g.ideas.filter(i => words.every(w => (i.join(' ') + ' ' + g.title.join(' ')).toLowerCase().includes(w))).map(pick) })).filter(g => g.ideas.length);
  const flat = shown.flatMap(g => g.ideas), index = Math.min(at, flat.length - 1);
  useEffect(() => setAt(0), [query]);
  useEffect(() => { list.current?.querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest' }); }, [index]);
  keys.current = e => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { if (flat.length) setAt((index + (e.key === 'ArrowDown' ? 1 : flat.length - 1)) % flat.length); }
    else if (e.key === 'Enter' && !e.shiftKey && flat[index]) onPick(flat[index]);
    else if (e.key === 'Escape') onClose();
    else return false;
    e.preventDefault(); return true;
  };
  useEffect(() => () => { keys.current = null; }, [keys]);
  let n = -1;
  return <div className="dh-ideas" ref={list} role="listbox" id="chat-ideas" dir={fa ? 'rtl' : 'ltr'} aria-label={fa ? 'از چت چه کارهایی می‌شود کرد' : 'What you can do from the chat'}>
    {!flat.length && <p className="muted small">{fa ? 'موردی پیدا نشد. همان را با کلمات خودت بنویس.' : 'Nothing found. Just write it in your own words.'}</p>}
    {shown.map(g => <section key={g.title} role="group" aria-label={g.title}><h3>{g.title}</h3>{g.ideas.map(text => {
      const mine = ++n;
      return <button type="button" key={text} role="option" aria-selected={mine === index} dir="auto" onPointerMove={() => mine !== index && setAt(mine)} onClick={() => onPick(text)}>{text}</button>;
    })}</section>)}
  </div>;
}
