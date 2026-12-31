import { createHash } from 'node:crypto';
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { BrowserContext, Page } from 'playwright-core';
import { chromium } from './browser-library.ts';
import { SECRETS_DIR } from './db.ts';
import { browserExecutable } from './local-browser.ts';

const profiles = new Map<string, Promise<BrowserContext>>();
const manual = new Map<string, ChildProcess>();
const opening = new Set<string>();
const readers = new Map<string, number>();
const idle = new Map<string, ReturnType<typeof setTimeout>>();
const closing = new Map<string, Promise<void>>();
const uploads = new Set<string>();
const drive = 'https://drive.google.com';
const sheets = 'https://docs.google.com';
const mimeTypes: Record<string, string> = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', mp4: 'video/mp4', mov: 'video/quicktime' };
const fileId = /^[\w-]{10,100}$/;
const limit = 100 * 1024 * 1024;
const profilePath = (wsId: string) => join(SECRETS_DIR, 'google-browser', createHash('sha256').update(wsId).digest('hex'));
export const googleBrowserEnabled = (wsId: string) => profiles.has(wsId) || existsSync(join(profilePath(wsId), 'Default', 'Preferences'));

export class GoogleBrowserAccess extends Error {}
export const interactiveBrowser = () => process.platform === 'win32' || !!(process.env.DISPLAY || process.env.WAYLAND_DISPLAY);
const signIn = () => new GoogleBrowserAccess('Open the project browser, sign in with a Google account that can view this link, then close that browser window.');
const mimeForName = (name: string) => mimeTypes[name.match(/\.([a-z0-9]+)$/i)?.[1].toLowerCase() ?? ''];
async function browser(wsId: string) {
  await closing.get(wsId);
  let starting = profiles.get(wsId);
  if (!starting) {
    starting = (async () => {
      const executablePath = browserExecutable();
      const context = await chromium().launchPersistentContext(profilePath(wsId), {
        executablePath, headless: true, chromiumSandbox: true, acceptDownloads: true, serviceWorkers: 'block', timeout: 12_000,
      }).catch(() => { throw new GoogleBrowserAccess('Could not start the project browser. Close its sign-in window before continuing.'); });
      context.on('close', () => profiles.delete(wsId));
      try {
        await context.route('**/*', route => {
          const url = URL.parse(route.request().url());
          const google = url?.protocol === 'https:' && !url.port && !url.username && !url.password &&
            /^(?:[a-z0-9-]+\.)*(?:google\.com|googleusercontent\.com|gstatic\.com|googleapis\.com)$/.test(url.hostname);
          const allowedPage = !route.request().isNavigationRequest() ||
            /^(?:accounts\.google\.com|drive\.google\.com|docs\.google\.com|(?:[a-z0-9-]+\.)*googleusercontent\.com)$/.test(url?.hostname ?? '');
          return google && allowedPage ? route.continue() : route.abort();
        });
      } catch (error) {
        await context.close();
        throw error;
      }
      return context;
    })();
    profiles.set(wsId, starting);
    void starting.catch(() => { if (profiles.get(wsId) === starting) profiles.delete(wsId); });
  }
  return starting;
}

export async function openGoogleBrowser(wsId: string, raw?: string) {
  if (!interactiveBrowser()) throw new GoogleBrowserAccess('This server has a headless browser. Sign in to the project’s Google connection from your own browser.');
  if (readers.get(wsId)) throw new GoogleBrowserAccess('Wait for the project browser to finish its current work.');
  if (manual.has(wsId) || opening.has(wsId)) throw new GoogleBrowserAccess('The project sign-in window is already open. Finish signing in and close that window.');
  opening.add(wsId);
  clearTimeout(idle.get(wsId));
  idle.delete(wsId);
  const url = URL.parse(raw ?? '');
  const target = url && [drive, sheets].includes(url.origin) && !url.username && !url.password ? url.href : `${drive}/drive/my-drive`;
  try {
    await closing.get(wsId);
    const current = await profiles.get(wsId);
    await current?.close();
    const child = spawn(browserExecutable(), [`--user-data-dir=${profilePath(wsId)}`, '--no-first-run',
      '--no-default-browser-check', '--disable-background-mode', '--new-window', target], { detached: true, stdio: 'ignore' });
    manual.set(wsId, child);
    const closed = () => { if (manual.get(wsId) === child) manual.delete(wsId); };
    child.once('error', closed);
    child.once('exit', closed);
    await once(child, 'spawn');
    child.unref();
  } finally { opening.delete(wsId); }
}

async function view<T>(wsId: string, url: URL, read: (page: Page) => Promise<T>, signal?: AbortSignal): Promise<T> {
  if (manual.has(wsId) || opening.has(wsId))
    throw new GoogleBrowserAccess('Finish signing in and close the project sign-in window, then continue.');
  if (!googleBrowserEnabled(wsId)) throw signIn();
  signal?.throwIfAborted();
  clearTimeout(idle.get(wsId));
  idle.delete(wsId);
  readers.set(wsId, (readers.get(wsId) ?? 0) + 1);
  try {
    const context = await browser(wsId);
    signal?.throwIfAborted();
    const page = await context.newPage();
    const cancel = () => { void page.close().catch(() => {}); };
    signal?.addEventListener('abort', cancel, { once: true });
    try {
      signal?.throwIfAborted();
      await page.goto(url.href, { waitUntil: 'domcontentloaded', timeout: 20_000 });
      if (new URL(page.url()).origin !== url.origin) throw signIn();
      return await read(page);
    } finally {
      signal?.removeEventListener('abort', cancel);
      await page.close().catch(() => {});
    }
  } finally {
    const remaining = (readers.get(wsId) ?? 1) - 1;
    if (remaining) readers.set(wsId, remaining);
    else {
      readers.delete(wsId);
      idle.set(wsId, setTimeout(() => {
        idle.delete(wsId);
        const stopped = profiles.get(wsId)?.then(context => context.close()).catch(() => {});
        if (stopped) {
          closing.set(wsId, stopped);
          void stopped.then(() => closing.delete(wsId));
        }
      }, 60_000).unref());
    }
  }
}

function driveTarget(raw: string, id: string) {
  const url = URL.parse(raw);
  if (!url || url.origin !== drive || url.username || url.password || !fileId.test(id)) throw new Error('Use a Google Drive link.');
  const folder = /^(?:\/drive(?:\/u\/\d+)?)?\/folders\/([\w-]+)(?:\/|$)/.exec(url.pathname)?.[1] === id;
  const file = /^\/file\/d\/([\w-]+)(?:\/|$)/.exec(url.pathname)?.[1] === id;
  if (!folder && !file && (!['/open', '/uc'].includes(url.pathname) || url.searchParams.get('id') !== id))
    throw new Error('The Drive link does not match the requested file.');
  const target = new URL(folder ? `/drive/folders/${id}` : `/file/d/${id}/view`, drive);
  const key = url.searchParams.get('resourcekey');
  if (key && /^[\w-]{1,120}$/.test(key)) target.searchParams.set('resourcekey', key);
  target.searchParams.set('hl', 'en');
  return { target, folder };
}

export async function readDriveBrowser(wsId: string, raw: string, id: string, signal?: AbortSignal) {
  const { target, folder } = driveTarget(raw, id);
  return view(wsId, target, async page => {
    if (folder) {
      const main = page.getByRole('main').first();
      await main.waitFor({ timeout: 8_000 });
      await page.waitForFunction(() => !!document.querySelector('[role=main] [data-id], main [data-id]') ||
        /drop files here|this folder is empty|no items/i.test(document.querySelector('[role=main], main')?.textContent ?? ''), undefined, { timeout: 8_000 });
      if (!new URL(page.url()).pathname.includes(`/folders/${id}`)) throw signIn();
      const nodes = main.locator('[data-id]');
      const rows = new Map<string, string>();
      for (let i = 0; i < 20; i++) {
        const batch = await nodes.evaluateAll(elements => elements.map(el => ({
          id: el.getAttribute('data-id') ?? '',
          name: [el.getAttribute('data-tooltip'), ...Array.from(el.querySelectorAll('[data-tooltip]'), node => node.getAttribute('data-tooltip')),
            el.getAttribute('aria-label'), el.textContent].find(text => /\.(?:png|jpe?g|mp4|mov)\s*$/i.test(text ?? ''))?.trim() ?? '',
        })));
        for (const { id, name } of batch) if (fileId.test(id) && mimeForName(name)) rows.set(id, name);
        const previous = batch.at(-1)?.id;
        if (!previous) break;
        await nodes.last().scrollIntoViewIfNeeded({ timeout: 2_000 }).catch(() => {});
        const next = await page.waitForFunction(last => Array.from(document.querySelectorAll('[role=main] [data-id], main [data-id]'))
          .at(-1)?.getAttribute('data-id') !== last, previous, { timeout: 800 }).catch(() => null);
        if (!next) break;
        await next.dispose();
      }
      return [...rows].map(([id, name]) => ({ id, name, mimeType: mimeForName(name), browserLink: `${drive}/file/d/${id}/view` }));
    }
    await page.waitForFunction(() => / - Google Drive$/i.test(document.title) && document.title !== 'Google Drive', undefined, { timeout: 8_000 });
    if (!new URL(page.url()).pathname.includes(`/file/d/${id}/`)) throw signIn();
    const name = (await page.title()).replace(/ - Google Drive$/i, '').trim();
    const mimeType = mimeForName(name);
    if (!mimeType) throw new GoogleBrowserAccess('The project browser could not verify a JPEG, PNG, MP4 or MOV from this link. Check that the signed-in account can preview the file.');
    return [{ id, name, mimeType, browserLink: raw }];
  }, signal);
}

export async function readSheetsBrowser(wsId: string, id: string, gid: string | null, signal?: AbortSignal) {
  if (!fileId.test(id) || (gid !== null && !/^\d+$/.test(gid))) throw new Error('The Sheets link is invalid.');
  const base = `/spreadsheets/d/${id}`;
  const url = new URL(`${base}/edit${gid === null ? '' : `#gid=${gid}`}`, sheets);
  return view(wsId, url, async page => {
    const query = new URLSearchParams({ tqx: 'out:csv', headers: '0', range: 'A1:Z1000', ...(gid !== null ? { gid } : {}) });
    const text = await page.evaluate(async path => {
      const response = await fetch(path, { redirect: 'error', signal: AbortSignal.timeout(12_000) }).catch(() => null);
      if (!response?.ok || !response.body || !/^text\/csv(?:;|$)/i.test(response.headers.get('content-type') ?? '')) return null;
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let size = 0;
      let result = '';
      try {
        while (true) {
          const { value, done } = await reader.read();
          if (done) return result + decoder.decode();
          size += value.byteLength;
          if (size > 2 * 1024 * 1024) return null;
          result += decoder.decode(value, { stream: true });
        }
      } finally { await reader.cancel(); }
    }, `${base}/gviz/tq?${query}`);
    if (text === null) throw signIn();
    return text;
  }, signal);
}

export async function downloadDriveBrowser(wsId: string, raw: string, id: string) {
  const { target, folder } = driveTarget(raw, id);
  if (folder) throw new Error('Choose an individual file to download.');
  return view(wsId, target, async page => {
    const button = page.getByRole('button', { name: 'Download', exact: true }).or(page.getByRole('link', { name: 'Download', exact: true })).first();
    const [download] = await Promise.all([page.waitForEvent('download', { timeout: 60_000 }), button.click({ timeout: 8_000 })]);
    try {
      const chunks: Buffer[] = [];
      let size = 0;
      const name = download.suggestedFilename();
      if (!mimeForName(name)) throw new Error('Expected a JPEG, PNG, MP4 or MOV download.');
      for await (const chunk of await download.createReadStream()) {
        size += chunk.length;
        if (size > limit) throw new Error('Browser downloads are limited to 100 MiB.');
        chunks.push(chunk);
      }
      const bytes = Buffer.concat(chunks, size);
      const mime = mimeForName(name);
      const valid = mime === 'image/png' ? bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a'
        : mime === 'image/jpeg' ? bytes.subarray(0, 3).toString('hex') === 'ffd8ff'
          : /^(?:ftyp|moov|mdat|wide)$/i.test(bytes.subarray(4, 8).toString('ascii'));
      if (!valid) throw new Error('The downloaded file did not match its format.');
      return { bytes, name };
    } finally { await download.delete().catch(() => {}); }
  });
}

export async function uploadDriveDesign(wsId: string, raw: string, folderId: string, design: string, bytes: Buffer) {
  if (bytes.length > limit || bytes.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a')
    throw new GoogleBrowserAccess('The reviewed export must be a PNG no larger than 100 MiB.');
  const { target, folder } = driveTarget(raw, folderId);
  if (!folder) throw new Error('Choose a Google Drive folder.');
  const hash = createHash('sha256').update(bytes).digest('hex').slice(0, 20);
  const name = `${design}-${hash}.png`;
  const key = `${wsId}:${folderId}:${name}`;
  if (uploads.has(key)) throw new Error('This design is already being uploaded to that folder.');
  uploads.add(key);
  try {
    return await view(wsId, target, async page => {
      const main = page.getByRole('main').first();
      await main.waitFor({ timeout: 8_000 });
      if (!new URL(page.url()).pathname.includes(`/folders/${folderId}`)) throw signIn();
      const row = main.locator('[data-id]').filter({ has: page.getByText(name, { exact: true }) }).first();
      const prior = await row.waitFor({ timeout: 4_000 }).then(() => row.getAttribute('data-id')).catch(() => null);
      if (prior && fileId.test(prior)) return { url: `${drive}/file/d/${prior}/view`, existing: true };
      try {
        await page.getByRole('button', { name: /^(?:new|create new)$/i }).first().click({ timeout: 8_000 });
        const [chooser] = await Promise.all([
          page.waitForEvent('filechooser', { timeout: 10_000 }),
          page.getByRole('menuitem', { name: /^file upload$/i }).click({ timeout: 8_000 }),
        ]);
        if (!new URL(page.url()).pathname.includes(`/folders/${folderId}`)) throw signIn();
        await chooser.setFiles({ name, mimeType: 'image/png', buffer: bytes });
      } catch {
        throw new GoogleBrowserAccess('Drive did not start the upload. Check that the signed-in account can add files to this folder.');
      }
      const uploaded = await row.getAttribute('data-id', { timeout: 45_000 }).catch(() => null);
      if (!uploaded || !fileId.test(uploaded)) throw new GoogleBrowserAccess('Drive did not confirm the upload. Open the destination folder to check whether the file arrived.');
      return { url: `${drive}/file/d/${uploaded}/view`, existing: false };
    });
  } finally { uploads.delete(key); }
}
