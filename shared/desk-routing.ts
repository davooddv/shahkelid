export type DeskBusiness = { id: string; name: string; site?: string | null; aliases?: readonly string[] };

const spoken: Record<string, string> = {
  zero: '0', one: '1', two: '2', three: '3', four: '4', five: '5', six: '6', seven: '7', eight: '8', nine: '9',
  صفر: '0', یک: '1', دو: '2', سه: '3', چهار: '4', پنج: '5', شش: '6', هفت: '7', هشت: '8', نه: '9',
  سیکس: '6', تو: 'to', فیت: 'fit', اف: 'f', پی: 'p', بی: 'b', سی: 'c', دی: 'd', جی: 'g', ال: 'l', ام: 'm', ان: 'n', اس: 's',
};
const normalize = (value: string) => value.normalize('NFKC').toLowerCase().replace(/\p{M}/gu, '')
  .replace(/[يى]/g, 'ی').replace(/ك/g, 'ک').replace(/[۰-۹٠-٩]/g, digit => String(digit.charCodeAt(0) & 15));
const words = (value: string) => normalize(value).match(/[\p{L}\p{N}]+/gu) ?? [];
const compact = (value: string[]) => value.join('');
const phonetic = (value: string[]) => value.map(word => spoken[word] ?? word).join('');
const qualifiers = /^(?:and|the|of|more|group|company|co|inc|llc|ltd|و|شرکت|گروه)$/i;

function names(business: DeskBusiness) {
  const site = business.site?.replace(/^www\./i, '').split('.')[0];
  const parts = words(business.name);
  const prefix = parts.slice(0, parts.findIndex(word => qualifiers.test(word)) < 0 ? parts.length : parts.findIndex(word => qualifiers.test(word)));
  const aliases = [business.name, ...(business.aliases ?? []), site, prefix.join(' '),
    parts.length > 1 && (parts[0]?.length ?? 0) >= 5 ? parts[0] : ''];
  return new Set(aliases.filter((value): value is string => !!value).flatMap(value => {
    const tokens = words(value);
    return [compact(tokens), phonetic(tokens)].filter(key => key.length >= 2 && !qualifiers.test(key));
  }));
}

export function deskDestination<T extends DeskBusiness>(raw: string, selected: string, businesses: T[]) {
  const text = raw.trim();
  const explicit = /^@([^:\r\n]{1,120}):\s*([\s\S]*)$/.exec(text);
  const candidates = businesses.map(business => ({ business, keys: names(business) }));
  if (explicit) {
    const word = compact(words(explicit[1]));
    const matched = candidates.filter(candidate => candidate.keys.has(word)).map(candidate => candidate.business);
    const business = matched.length === 1 ? matched[0] : undefined;
    return { business, matches: matched, text: explicit[2].trim(),
      issue: business ? null : matched.length ? 'ambiguous' as const : 'unknown' as const };
  }
  if (selected) return { business: businesses.find(business => business.id === selected), matches: [], text, issue: null };
  const tokens = words(text);
  const matched = new Map<string, T>();
  for (let i = 0; i < tokens.length; i++) {
    // Take the longest name at each position so “Acme Flooring” beats the alias “Acme”.
    for (let width = Math.min(12, tokens.length - i); width > 0; width--) {
      const segment = tokens.slice(i, i + width);
      const rawName = compact(segment);
      const spokenName = phonetic(segment);
      const hits = candidates.filter(candidate => candidate.keys.has(rawName) || candidate.keys.has(spokenName));
      if (!hits.length) continue;
      for (const { business } of hits) matched.set(business.id, business);
      i += width - 1;
      break;
    }
  }
  const matches = [...matched.values()];
  return { business: matches.length === 1 ? matches[0] : undefined, matches, text,
    issue: matches.length === 1 ? null : matches.length ? 'ambiguous' as const : 'missing' as const };
}

export function portfolioStatusRequest(raw: string) {
  const text = compact(words(raw));
  return /^(?:all|status|anyupdates|portfoliostatus|statusforallbusinesses|allbusinessesstatus|showallbusinesses|همه|وضعیت|چهخبر|وضعیتهمهی?(?:کسبوکارها|بیزینسها|پروژهها|پروژههام)?(?:روبگو|چیه)?|همهی?(?:کسبوکارها|بیزینسها|پروژهها)چهخبر)$/i.test(text);
}
