// Recognises a plain request for this business's report, so the Director answers from the panel at once.
// Only messages made entirely of report words match. Anything more specific goes to the Director as usual.
export type ReportRequest = { refresh: boolean; written: boolean; days?: 7 | 30 | 90 };

const noun = /^(?:report|reports|dashboard|numbers|figures|stats|briefing|گزارش|گزارشم|ریپورت|ریپورتم|ریپورتها|گزارشها|آمار|امار|داشبورد)$/;
const renew = /^(?:update|updated|refresh|refreshed|آپدیت|اپدیت|بروز|بروزرسانی|روزرسانی|تازه|رفرش|ریفرش|همگام|جدید)$/;
const full = /^(?:write|written|full|complete|detailed|briefing|کامل|بنویس|تحلیلی|مفصل)$/;
const ask = /^(?:show|give|get|see|send|بده|بدید|نشون|نشان|بیار|ببینم|بگیر|بفرست|میخوام|میخواهم|چیه|کو)$/;
const filler = new RegExp('^(?:please|me|my|our|us|the|a|an|for|of|on|about|this|that|its|it|and|to|latest|current|new|last|past|now|today|performance|marketing|business|businesses|all|i|want|days?|weeks?|weekly|months?|monthly|' +
  'لطفا|لطفاً|خب|الان|را|رو|و|یه|یک|من|ما|برام|برای|واسه|این|اون|همه|همهٔ|همه‌ی|تمام|کن|کنید|به|عملکرد|کسب|وکار|وکارم|وکارها|وکارهای|وکارهایم|کار|کارم|کارها|کارهای|کارهایم|بیزینس|بیزینسم|بیزینسها|امروز|روز|هفته|هفتگی|ماه|ماهانه|اخیر|آخر|گذشته|آخرین|می|خوام|خواهم|ها|های|ی|کنی|بکن|پلتفرم|\\d{1,2})$');

export function reportRequest(input: string, names: string[] = []): ReportRequest | null {
  let text = input.normalize('NFKC').toLowerCase().replaceAll('\u200c', ' ').replace(/[يى]/g, 'ی').replace(/ك/g, 'ک')
    .replace(/[۰-۹٠-٩]/g, d => String(d.charCodeAt(0) & 15)).replace(/\p{M}/gu, '');
  if (text.length > 160) return null;
  for (const name of names.map(n => n.toLowerCase().replaceAll('\u200c', ' ').trim()).filter(n => n.length > 1).sort((a, b) => b.length - a.length))
    text = text.replace(name, ' ');
  const words = text.match(/[\p{L}\p{N}]+/gu) ?? [];
  if (!words.some(w => noun.test(w)) || !words.every(w => [noun, renew, full, ask, filler].some(kind => kind.test(w)))) return null;
  // "Show my latest reports" asks for the library of finished reports, not for the figures.
  if (words.some(w => /^(?:reports|گزارشها|ریپورتها)$/.test(w) || /(?:گزارش|ریپورت) ها/.test(text)) && !words.some(w => renew.test(w)) && !/performance|عملکرد/.test(text)) return null;
  // "به روز کن" and "بروز کن" both mean refresh. "امروز" alone does not.
  const refresh = words.some(w => renew.test(w)) || /به روز\s*(?:کن|رسانی)/.test(text);
  const written = words.some(w => full.test(w));
  // A bare noun such as "numbers" is too vague on its own.
  if (!refresh && !written && !words.some(w => ask.test(w)) && !/performance|عملکرد|report|گزارش|ریپورت/.test(text)) return null;
  const days = /\b90\b|(?:3|سه) ماه|3 months/.test(text) ? 90 : /\b30\b|\bmonth|ماه/.test(text) ? 30 : /\b7\b|week|هفته|هفتگی/.test(text) ? 7 : undefined;
  if (/\b\d+\b/.test(text) && !/\b(?:7|30|90)\b|\b3 (?:ماه|months)/.test(text)) return null; // another period needs the Director
  return { refresh, written, ...(days ? { days } : {}) };
}
