import { z } from 'zod';
import { publicPageUrl } from './local-browser.ts';

const FORBIDS = /\b(?:do not|don't|never|without)\s+(?:browse|brows|search|research)|(?:جست.?جو|سرچ|ریسرچ|تحقیق)\s+نکن|بدون\s+(?:جست.?جو|سرچ)/i;
/** The owner leaves it to the Director: a public fact may be looked up unless the owner said no. Asking for research is asksForWeb. */
export const mayUseWeb = (text: string) => !FORBIDS.test(text) && (asksForWeb(text) || text.trim().length >= 12);
export const asksForWeb = (text: string) => !FORBIDS.test(text)
  && /\b(?:search (?:the web|online)|look up|research|find (?:sources|out|competitors)|web search|latest|up-to-date)\b|(?:جست.?جو|سرچ|ریسرچ|تحقیق|جدیدترین|آخرین اخبار|توی وب|در وب)/i.test(text);
const resultSchema = z.object({ web: z.object({ results: z.array(z.object({
  title: z.string(), url: z.string(), description: z.string().optional(),
})) }).optional() });

export async function searchPublicWeb(query: string, signal: AbortSignal) {
  const key = process.env.BRAVE_SEARCH_API_KEY?.trim();
  if (!key) throw new Error('Public search is unavailable. Use the connected model’s web search or open a public URL.');
  const url = new URL('https://api.search.brave.com/res/v1/web/search');
  url.search = new URLSearchParams({ q: query, count: '6', country: 'ALL', extra_snippets: 'false' }).toString();
  const response = await fetch(url, { signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]), redirect: 'error',
    headers: { Accept: 'application/json', 'X-Subscription-Token': key } });
  if (!response.ok) throw new Error(`The search provider returned HTTP ${response.status}.`);
  const results = resultSchema.parse(await response.json()).web?.results ?? [];
  return results.filter(result => publicPageUrl(result.url)).slice(0, 6).map(result => ({
    title: result.title.slice(0, 130), url: result.url, snippet: result.description?.replace(/<[^>]*>/g, '').slice(0, 230) ?? '',
  }));
}
