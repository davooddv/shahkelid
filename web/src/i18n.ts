// The panel's second language. English texts are the keys; a text without a Persian version is shown as it is.
// Language is what the owner picked at the top of the panel; until then it follows the business, then the browser.
// It changes the panel's own words only: the team answers in the language the owner writes in.
// App sets it before anything below it renders.
import words from './fa.json';

const dictionary = words as Record<string, string>;
let persian = typeof navigator !== 'undefined' && navigator.language.startsWith('fa');

const CHOICE = 'agency.lang';
export type PanelLanguage = 'fa' | 'en';
export const chosenLanguage = (): PanelLanguage | null => { const saved = localStorage.getItem(CHOICE); return saved === 'fa' || saved === 'en' ? saved : null; };
export const chooseLanguage = (language: PanelLanguage) => localStorage.setItem(CHOICE, language);
export const wantsPersian = (locale?: string | null) => {
  const chosen = chosenLanguage();
  return chosen ? chosen === 'fa' : /^fa\b/i.test(locale ?? '') || navigator.language.startsWith('fa');
};
export const setPersian = (value: boolean) => { persian = value; };
export const isPersian = () => persian;

/** tx('Save') translates a text; tx`Read ${name}` translates one with values. Outer spaces are kept. */
export function tx(text: string | TemplateStringsArray, ...values: unknown[]): string {
  if (typeof text === 'string') {
    if (!persian) return text;
    const key = text.replace(/\s+/g, ' ').trim();
    let found = Object.hasOwn(dictionary, key) ? dictionary[key] : null;
    // A sentence from the server that differs only in its numbers: "13 cycles are scheduled" is "{0} cycles are scheduled".
    if (found == null && /\d/.test(key)) {
      const numbers: string[] = [];
      const pattern = key.replace(/\d[\d,.]*(?<=\d)/g, n => `{${numbers.push(n) - 1}}`);
      if (Object.hasOwn(dictionary, pattern)) found = dictionary[pattern].replace(/\{(\d+)\}/g, (_, i) => numbers[Number(i)] ?? '');
    }
    if (found == null) return text;
    return (/^\s/.test(text) ? ' ' : '') + found + (/\s$/.test(text) ? ' ' : '');
  }
  if (!Array.isArray(text)) return text as unknown as string; // a number, an element or nothing from an untyped field
  const key = text.map((part, i) => part + (i < values.length ? `{${i}}` : '')).join('');
  const clean = key.replace(/\s+/g, ' ').trim();
  const found = persian && Object.hasOwn(dictionary, clean) ? (/^\s/.test(key) ? ' ' : '') + dictionary[clean] + (/\s$/.test(key) ? ' ' : '') : key;
  return found.replace(/\{(\d+)\}/g, (_, i) => String(values[Number(i)] ?? ''));
}
