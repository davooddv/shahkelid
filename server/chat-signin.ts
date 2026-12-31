// What the owner means when they talk about connecting Meta or Google in chat, and the address a sign-in lands on.
// Text only: desk.ts creates the links, checks the accounts and answers.
import { createServer } from 'node:http';
import type { ComposioToolkit } from './connection-setup.ts';

export type SignInRequest = { meta: boolean; google: ComposioToolkit | 'any' | null };

const META = /متا|فیسبوک|فیس بوک|اینستاگرام|\b(?:meta|facebook|instagram)\b/i;
const GOOGLE: [ComposioToolkit, RegExp][] = [
  ['googleads', /google\s*ads|گوگل\s*اد[زس]|تبلیغات\s*گوگل/i],
  ['google_analytics', /\bga4\b|google\s*analytics|آنالیتیکس/i],
  ['google_search_console', /\bgsc\b|search\s*console|سرچ\s*کنسول/i],
  ['googlesheets', /google\s*sheets?|گوگل\s*شیت|شیت\s*گوگل/i],
  ['googledrive', /google\s*drive|گوگل\s*درایو/i],
];
const ANY_GOOGLE = /\bgoogle\b|گوگل|composio|ک(?:ا)?مپوزیو/i;
// "a link to sign in", in either order: clear whatever else the message mentions.
const SIGN_IN_LINK = /لینک.{0,24}(?:ورود(?!ی)|لاگین|اتصال|احراز|وصل|کانکت|اوث|اوس\b|oauth|oath)|(?:ورود(?!ی)|لاگین|اتصال|احراز|oauth|oath).{0,16}لینک|\b(?:oauth|oath)\b|اوث|\b(?:sign|log)[ -]?in\b.{0,24}\blink|\blink\b.{0,30}\b(?:sign|log)[ -]?in\b|\b(?:auth\w*|connection)\s+link\b/i;
const GIVE_LINK = /لینک.{0,24}(?:بده|بفرست|می ?خوام|میخوام|کو\b)|\b(?:send|give|get)\b.{0,20}\blink\b/i;
const NOT_CONNECTED = /(?:وصل|متصل|کانکت) (?:نیست(?:م|یم)?|نشد(?:م|ه)?|نمی ?ش(?:ه|ود|م))|(?:اتصال|دسترسی).{0,14}(?:قطع|پرید|ندارم|نداریم)|(?:not|isn['’]t|never) connected|\bdisconnected\b|\bno access\b/i;
// The same words appear when the owner edits an ad or a page. Those are jobs, not connections.
const EDITS = /عوض|تغییر|ویرایش|اصلاح|\b(?:change|replace|edit|update)\b/i;
const AD_OBJECT = /کمپین|آگهی|اد ?ست|فرود|لندینگ|دکمه|بودجه|\b(?:campaign|ads? ?set|landing|button|utm|budget|creative)\b/i;

/** Which sign-in the owner asks for, or null. `about` is the service the last reply was about, for "لینک ورود بده". */
export function signInRequest(message: string, about: 'meta' | 'google' | null = null): SignInRequest | null {
  const t = message.replaceAll('\u200c', ' ').replace(/\s+/g, ' ').trim();
  if (!t || t.length > 400 || /https?:\/\//i.test(t) || EDITS.test(t)) return null;
  const strong = SIGN_IN_LINK.test(t);
  if (!strong && (AD_OBJECT.test(t) || !(GIVE_LINK.test(t) || NOT_CONNECTED.test(t)))) return null;
  const named = GOOGLE.find(([, pattern]) => pattern.test(t))?.[0] ?? null;
  const several = GOOGLE.filter(([, pattern]) => pattern.test(t)).length > 1;
  let meta = META.test(t);
  let google: SignInRequest['google'] = several ? 'any' : named ?? (ANY_GOOGLE.test(t) ? 'any' : null);
  // "لینک شیت گوگل را بفرست" asks for a file, and "گوگل" alone may be Maps or a business profile.
  if (!strong && !NOT_CONNECTED.test(t) && (google === 'any' || google === 'googlesheets' || google === 'googledrive')) google = null;
  if (!meta && !google) { meta = about === 'meta'; google = about === 'google' ? 'any' : null; }
  return meta || google ? { meta, google } : null;
}

const CLAIM = /(?:وصل|متصل|کانکت)(?:ه|ن|ه ?که| ?(?:هست(?:ش|ن)?|است|بود(?:ه)?|شده(?: ?است)?|کرد(?:م|ه ?ام|یم|ما|م ?که)))(?![\p{L}])|\b(?:already|is|it['’]?s|i|we|have|has|got)\b.{0,30}\b(?:connected|linked|signed in|hooked up)\b/iu;
const PRESENT = /(?:^|\s)(?:هست(?:ش|ن)?|موجوده|دارمش|اونجاست)(?: ?(?:که|دیگه|ها))?[.!؟?]*$|\bit['’]?s (?:in|there|already)\b/iu;
const OTHER_SERVICE = /\bcrm\b|سی ?آر ?ام|سایت|تلگرام|واتس|چت ?جی|کلا?و?د\b|\b(?:site|website|telegram|whatsapp|hubspot|salesforce|highlevel|chatgpt|claude|gemini|openai)\b/i;
const OTHER_JOB = /چطور|چقدر|چند|هفته|نتیجه|وصل(?:ش)? کن(?!م)|قطع|بهینه|گزارش|تحلیل|عملکرد|هزینه|\b(?:how|results?|week|month|report|optimi[sz]e|spend|performance|disconnect)\b/i;
/** The owner says, or asks whether, a Google service is connected. The panel then checks it itself instead of repeating what it said before. */
export function connectedClaim(message: string, about: 'meta' | 'google' | null = null): ComposioToolkit | 'any' | null {
  const t = message.replaceAll('\u200c', ' ').replace(/[يى]/g, 'ی').replace(/ك/g, 'ک').replace(/\s+/g, ' ').trim();
  if (!t || t.length > 160 || /https?:\/\//i.test(t) || EDITS.test(t) || AD_OBJECT.test(t) || OTHER_JOB.test(t)) return null;
  const named = GOOGLE.filter(([, pattern]) => pattern.test(t));
  const google = named.length > 0 || ANY_GOOGLE.test(t);
  if (META.test(t) || !google && (about !== 'google' || OTHER_SERVICE.test(t))) return null;
  if (!CLAIM.test(t) && !(PRESENT.test(t) && (about === 'google' || google))) return null;
  return named.length === 1 ? named[0][0] : 'any';
}

/** The address a Google (Composio) sign-in lands on, pasted into chat; null when the text is not one. */
export function googleReturn(text: string) {
  const raw = text.match(/https?:\/\/[^\s<>"'/]+\/api\/oauth\/composio\/callback\?[^\s<>"']+/i)?.[0];
  const url = raw ? URL.parse(raw) : null;
  return url?.searchParams.get('state') && (url.searchParams.has('code') || url.searchParams.has('error')) ? url : null;
}

const listeners = new Map<string, () => void>();
/** While a Meta link is open, catches the browser coming back on this computer, so nothing has to be pasted.
 *  When the port is taken, or the link is opened on another computer, the owner pastes the address instead. */
export function catchReturn(key: string, link: string, minutes: number, onReturn: (url: URL) => void) {
  listeners.get(key)?.();
  const redirect = URL.parse(URL.parse(link)?.searchParams.get('redirect_uri') ?? '');
  if (!redirect || !['localhost', '127.0.0.1'].includes(redirect.hostname) || !redirect.port) return;
  const server = createServer((req, res) => {
    const url = URL.parse(req.url ?? '', redirect.origin);
    if (req.method !== 'GET' || url?.pathname !== redirect.pathname || !(url.searchParams.has('code') || url.searchParams.has('error'))) { res.writeHead(404).end(); return; }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', Connection: 'close' });
    res.end('<!doctype html><meta charset="utf-8"><title>Shahkelid</title><p dir="rtl">پنل ورود را دریافت کرد. به چت برگرد؛ نتیجه همان‌جا می‌آید.</p>');
    stop(); onReturn(url);
  });
  const timer = setTimeout(() => stop(), minutes * 60_000); timer.unref();
  const stop = () => { clearTimeout(timer); if (listeners.get(key) === stop) listeners.delete(key); server.close(); };
  server.on('error', stop);
  server.listen(Number(redirect.port), '127.0.0.1'); server.unref();
  listeners.set(key, stop);
}
export const stopCatching = (key: string) => listeners.get(key)?.();
