import { execFileSync } from 'node:child_process';
import { lookup, resolve4 } from 'node:dns/promises';
import { existsSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { join } from 'node:path';
import { isIPv4, type Socket } from 'node:net';
import { connect as tlsConnect } from 'node:tls';
import { chromium } from './browser-library.ts';
import { pfetch, proxyUrl } from './google.ts';

export function browserExecutable() {
  const configured = process.env.AGENCY_BROWSER_PATH?.trim();
  if (configured) {
    if (existsSync(configured)) return configured;
    throw new Error('AGENCY_BROWSER_PATH does not point to an installed browser.');
  }
  if (process.platform !== 'win32') {
    for (const executable of [chromium().executablePath(), '/usr/bin/chromium', '/usr/bin/google-chrome-stable', '/usr/bin/google-chrome']) {
      if (existsSync(executable)) return executable;
    }
    throw new Error('Install Playwright Chromium on the server or set AGENCY_BROWSER_PATH.');
  }
  for (const [base, path] of [
    [process.env.ProgramFiles, 'Google/Chrome/Application/chrome.exe'],
    [process.env.LOCALAPPDATA, 'Google/Chrome/Application/chrome.exe'],
    [process.env['ProgramFiles(x86)'], 'Microsoft/Edge/Application/msedge.exe'],
    [process.env.ProgramFiles, 'Microsoft/Edge/Application/msedge.exe'],
  ]) {
    if (base && path && existsSync(join(base, path))) return join(base, path);
  }
  throw new Error('Install Chrome or Microsoft Edge on this Windows desktop.');
}

export function publicPageUrl(raw: string) {
  const url = URL.parse(raw);
  if (!url || !['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.port ||
    !/^[a-z0-9][a-z0-9.-]*\.[a-z][a-z0-9-]*$/i.test(url.hostname) ||
    /\.(?:localhost|local|internal|test|invalid|example|onion)$/i.test(url.hostname)) return null;
  return url;
}

const host = (url: URL) => url.hostname.replace(/^www\./, '');
export const pageInScope = (url: URL, authorized: URL[]) => authorized.some(allowed => host(allowed) === host(url));

/** Node's own resolver has no server behind some VPNs and proxies, where Windows itself still finds the address. */
export async function hostAddresses(name: string, direct: (name: string) => Promise<string[]> = resolve4) {
  const found = await direct(name).catch(() => [] as string[]);
  return found.length ? found : [...new Set((await lookup(name, { family: 4, all: true })).map(entry => entry.address))];
}

export function publicIPv4(address: string) {
  if (!isIPv4(address)) return false;
  const octets = address.split('.').map(Number);
  const [a, b, c] = octets;
  return !([0, 10, 127].includes(a) || a >= 224 || a === 100 && b >= 64 && b <= 127 ||
    a === 169 && b === 254 || a === 172 && b >= 16 && b <= 31 || a === 192 && (
      b === 0 || b === 168 || b === 88 && c === 99) || a === 198 && (
      b === 18 || b === 19 || b === 51 && c === 100) || a === 203 && b === 0 && c === 113);
}

type Resource = { status: number; headers: Record<string, string>; body: Buffer };
/** A connection to one checked address through the panel's own proxy setting. */
function tunnel(proxy: string, address: string, port: number, signal: AbortSignal) {
  const p = new URL(proxy); const target = `${address}:${port}`;
  return new Promise<Socket>((done, fail) => {
    const req = httpRequest({ host: p.hostname, port: Number(p.port) || 80, method: 'CONNECT', path: target, headers: { Host: target }, signal });
    req.once('connect', (res, socket) => res.statusCode === 200 ? done(socket) : fail(new Error('The proxy refused the connection.')));
    req.once('error', fail);
    req.setTimeout(7_000, () => req.destroy(new Error('The proxy timed out.')));
    req.end();
  });
}

async function pageResource(url: URL, address: string, signal: AbortSignal, proxy = ''): Promise<Resource> {
  const secure = url.protocol === 'https:';
  const socket = proxy ? await tunnel(proxy, address, secure ? 443 : 80, signal) : null;
  return new Promise<Resource>((done, fail) => {
    const req = (secure ? httpsRequest : httpRequest)(url, {
      signal, ...(socket ? { createConnection: () => secure ? tlsConnect({ socket, servername: url.hostname }) : socket }
        : { family: 4, agent: false, lookup: (_name: string, _opts: unknown, finish: (e: null, a: string, f: number) => void) => finish(null, address, 4) }),
      headers: { 'User-Agent': 'Shahkelid page reader', Accept: '*/*', ...(socket ? { Connection: 'close' } : {}) },
    } as Parameters<typeof httpsRequest>[1], response => {
      const status = response.statusCode ?? 502;
      const headers: Record<string, string> = {};
      if (typeof response.headers['content-type'] === 'string') headers['content-type'] = response.headers['content-type'];
      if (typeof response.headers.location === 'string') headers.location = response.headers.location;
      const parts: Buffer[] = [];
      let size = 0;
      response.on('data', (part: Buffer) => {
        size += part.length;
        if (size > 8 * 1024 * 1024) req.destroy(new Error('Page resource is too large.'));
        else parts.push(part);
      });
      response.on('error', fail);
      response.on('end', () => done({ status, headers, body: Buffer.concat(parts) }));
    });
    req.on('error', fail);
    req.setTimeout(7_000, () => req.destroy(new Error('Page request timed out.')));
    req.end();
  });
}

/** The address in Windows' own proxy setting ("127.0.0.1:8080" or "http=…;https=…"), as an http URL. */
export function windowsProxy(registry: string) {
  if (!/ProxyEnable\s+REG_DWORD\s+0x1\b/i.test(registry)) return '';
  const value = /ProxyServer\s+REG_SZ\s+(\S+)/i.exec(registry)?.[1] ?? '';
  const entry = value.includes('=') ? value.split(';').find(part => /^https=/i.test(part))?.slice(6) ?? '' : value;
  const url = URL.parse(entry.includes('://') ? entry : `http://${entry}`);
  return entry && url?.protocol === 'http:' && url.hostname && !url.username ? url.origin : '';
}
let system: { at: number; url: string } | null = null;
/** Used only when a page cannot be reached directly: the panel's proxy, or else the one this computer uses. */
function pageProxy() {
  const own = proxyUrl();
  if (own || process.platform !== 'win32') return own;
  if (!system || Date.now() - system.at > 60_000) {
    let url = '';
    try { url = windowsProxy(execFileSync('reg', ['query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings'], { encoding: 'utf8', windowsHide: true, timeout: 3_000, stdio: ['ignore', 'pipe', 'ignore'] })); }
    catch { /* No readable setting means no proxy. */ }
    system = { at: Date.now(), url };
  }
  return system.url;
}

type Route = { address: string; proxy: string };
/** Where a hostname really is, asked through the proxy when the local network hides it. Private addresses are never used. */
async function proxiedRoute(name: string, proxy: string): Promise<Route> {
  const answer = await pfetch(`https://dns.google/resolve?type=A&name=${encodeURIComponent(name)}`, { proxy, timeoutMs: 7_000, redirects: 0 });
  const ips = ((JSON.parse(answer.body.toString('utf8')).Answer ?? []) as { type: number; data: string }[]).filter(a => a.type === 1).map(a => a.data);
  if (!ips.length || !ips.every(publicIPv4)) throw new Error('The hostname does not resolve to a public address.');
  return { address: ips[0], proxy };
}
async function hostRoute(name: string): Promise<Route> {
  const ips = await hostAddresses(name).catch(() => [] as string[]);
  if (ips.length && ips.every(publicIPv4)) return { address: ips[0], proxy: '' };
  const proxy = pageProxy();
  if (!proxy) throw new Error('The hostname does not resolve to a public address.');
  return proxiedRoute(name, proxy);
}

/** One reader per page visit: remembers each host's route, and follows redirects itself so every hop is checked. */
function pageReader(target: URL, signal: AbortSignal) {
  const routes = new Map<string, Promise<Route>>();
  const once = async (url: URL) => {
    if (!routes.has(url.hostname)) routes.set(url.hostname, hostRoute(url.hostname));
    const route = await routes.get(url.hostname)!;
    try { return await pageResource(url, route.address, signal, route.proxy); }
    catch (error) {
      const proxy = pageProxy();
      if (route.proxy || !proxy || signal.aborted) throw error;
      const other = proxiedRoute(url.hostname, proxy);
      routes.set(url.hostname, other);
      return pageResource(url, (await other).address, signal, proxy);
    }
  };
  return async (from: URL) => {
    let url = from;
    for (let hop = 0; hop < 6; hop++) {
      const resource = await once(url);
      if (resource.status < 300 || resource.status >= 400 || !resource.headers.location) return { url, resource };
      const next = publicPageUrl(new URL(resource.headers.location, url).href);
      if (!next || !pageInScope(next, [target])) throw new Error('The page redirects outside the requested site.');
      url = next;
    }
    throw new Error('The page redirects too many times.');
  };
}

function trackingService(raw: string) {
  const url = URL.parse(raw);
  if (!url) return;
  const host = url.hostname;
  if (/^(?:www\.)?googletagmanager\.com$/.test(host) && /^\/(?:gtag\/js|gtm\.js)$/.test(url.pathname)) return 'Google tag';
  if (/^(?:(?:www|region\d+)\.)?google-analytics\.com$/.test(host) && /\/collect$/.test(url.pathname)) return 'Google Analytics';
  if (host === 'connect.facebook.net' && url.pathname.endsWith('/fbevents.js')) return 'Meta Pixel script';
  if (/^(?:www\.)?facebook\.com$/.test(host) && url.pathname === '/tr/') return 'Meta Pixel request';
}

export async function inspectPublicPage(raw: string, allowed: URL[], abort: AbortSignal, options: { mobile?: boolean; tracking?: boolean } = {}) {
  const target = publicPageUrl(raw);
  if (!target || !pageInScope(target, allowed)) throw new Error('Use the project website or a public site shared by the owner in this conversation.');
  const signal = AbortSignal.any([abort, AbortSignal.timeout(22_000)]);
  const browser = await chromium().launch({
    executablePath: browserExecutable(), chromiumSandbox: true, headless: true, timeout: 8_000,
    // Requests outside the reader's interception must have no direct network route.
    proxy: { server: 'http://127.0.0.1:1', bypass: '<-loopback>' },
    args: ['--disable-background-networking', '--force-webrtc-ip-handling-policy=disable_non_proxied_udp'],
  });
  const stop = () => { void browser.close().catch(() => {}); };
  signal.addEventListener('abort', stop, { once: true });
  try {
    signal.throwIfAborted();
    const context = await browser.newContext({ serviceWorkers: 'block', acceptDownloads: false,
      ...(options.mobile ? { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true } : {}) });
    await context.routeWebSocket('**/*', socket => socket.close());
    const read = pageReader(target, signal);
    // Chromium does not hand a redirected request back to the interceptor, so the final address is found first.
    let first: Awaited<ReturnType<typeof read>> | null = await read(target);
    const start = first.url;
    const observed = new Map<string, number>();
    let remaining = 30;
    await context.route('**/*', async route => {
      const req = route.request();
      if (options.tracking) {
        const service = trackingService(req.url());
        if (service) observed.set(service, (observed.get(service) ?? 0) + 1);
      }
      const url = publicPageUrl(req.url());
      if (!url || !pageInScope(url, [target]) || req.method() !== 'GET' ||
        !['document', 'script', 'stylesheet', 'fetch', 'xhr'].includes(req.resourceType()) || remaining-- <= 0) {
        await route.abort().catch(() => {});
        return;
      }
      try {
        const ready = first && req.resourceType() === 'document' && url.href.split('#')[0] === start.href.split('#')[0] ? first : null;
        if (ready) first = null;
        const { resource } = ready ?? await read(url);
        await route.fulfill(resource);
      } catch { await route.abort().catch(() => {}); }
    });
    const page = await context.newPage();
    const response = await page.goto(start.href, { waitUntil: 'commit', timeout: 12_000 });
    if (!response?.ok()) throw new Error(`The website returned HTTP ${response?.status() ?? 'unavailable'}.`);
    // A slow script must not hide text that has already arrived.
    await page.waitForLoadState('domcontentloaded', { timeout: 8_000 }).catch(() => {});
    await page.waitForLoadState('load', { timeout: 2_500 }).catch(() => {});
    const evidence = await page.locator('body').evaluate(body => ({
      url: location.href,
      title: document.title.slice(0, 160),
      description: (document.querySelector('meta[name=description]')?.getAttribute('content') ?? '').slice(0, 300),
      canonical: (document.querySelector('link[rel=canonical]')?.getAttribute('href') ?? '').slice(0, 500),
      robots: (document.querySelector('meta[name=robots]')?.getAttribute('content') ?? '').slice(0, 120),
      headings: Array.from(document.querySelectorAll('h1,h2')).slice(0, 12).map(node => node.textContent?.trim().slice(0, 120)),
      text: ((document.querySelector<HTMLElement>('main, [role=main]') ?? body as HTMLElement).innerText ?? '').replace(/\s+/g, ' ').trim().slice(0, 3500),
      links: Array.from(document.querySelectorAll<HTMLAnchorElement>('main a[href], [role=main] a[href], nav a[href]'))
        .filter(link => link.host === location.host && /^(?:https?:)$/.test(link.protocol) && link.textContent?.trim())
        .slice(0, 12).map(link => ({ label: link.textContent?.trim().slice(0, 100), url: link.href.split('#')[0].slice(0, 500) })),
    }), undefined, { timeout: 6_000 });
    const tracking = options.tracking ? { url: target.origin + target.pathname,
      observed_requests: [...observed].map(([service, attempts]) => ({ service, attempts })),
      method: 'Initial public page load only. Third-party requests were intercepted, and no tracking delivery or user-triggered event was verified.' } : undefined;
    return { ...evidence, ...(tracking ? { tracking } : {}) };
  } finally {
    signal.removeEventListener('abort', stop);
    await browser.close().catch(() => {});
  }
}
