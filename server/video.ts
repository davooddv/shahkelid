// Lets agents watch a video: download a public video file (or open a local one), take frames at set times plus one
// contact sheet, extract the audio, and transcribe it when a speech-to-text program is installed on this computer.
// Main use: competitor video ads (Meta Ad Library video files are direct fbcdn .mp4 addresses).
// Nothing here is installed by the panel. ffmpeg must be on PATH; yt-dlp (page links) and faster-whisper or whisper
// (speech-to-text) are used only when this computer already has them, and the result says plainly what was not done.
import http from 'node:http';
import https from 'node:https';
import { lookup as findAddress } from 'node:dns';
import tls from 'node:tls';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createWriteStream, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { extname, join, resolve, sep } from 'node:path';
import { DATA_DIR, ROOT, workspace } from './db.ts';
import { proxyUrl } from './google.ts';
import { publicIPv4 } from './local-browser.ts';

export const VIDEO_DIR = join(DATA_DIR, 'work', 'video');
const MAX_BYTES = 200 * 1024 * 1024;
const DOWNLOAD_TIMEOUT_MS = 5 * 60_000;
const KEEP_SOURCE_DAYS = 14;
const FONT = 'C:/Windows/Fonts/arial.ttf';

// ───────────────────────── pure helpers (tested in tests/t1-pure.ts)
export type UrlKind = { kind: 'direct' | 'page' | 'local' | 'unknown' | 'invalid'; platform?: string; reason?: string };
const PAGE_HOSTS: [RegExp, string][] = [
  [/(^|\.)youtube\.com$|(^|\.)youtu\.be$|(^|\.)youtube-nocookie\.com$/, 'YouTube'],
  [/(^|\.)tiktok\.com$/, 'TikTok'],
  [/(^|\.)instagram\.com$/, 'Instagram'],
  [/(^|\.)facebook\.com$|(^|\.)fb\.watch$|(^|\.)fb\.com$/, 'Facebook'],
  [/(^|\.)vimeo\.com$/, 'Vimeo'],
];
const MEDIA_EXT = /\.(mp4|m4v|webm|mov|mkv)$/i;
const MEDIA_CDN = /(^|\.)(fbcdn\.net|cdninstagram\.com|tiktokcdn\.com|tiktokcdn-us\.com|googlevideo\.com)$/i;
const PRIVATE_HOST = /^(localhost|0\.0\.0\.0|127\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|\[?::1\]?$|\[?f[cd][0-9a-f]{2}:)/i;

/** What kind of address a link is: a video file, a page that holds a video, a file on this computer, or neither. */
export function classifyUrl(input: string): UrlKind {
  const s = String(input ?? '').trim();
  if (!s) return { kind: 'invalid', reason: 'No address given.' };
  if (/^[a-zA-Z]:[\\/]/.test(s) || s.startsWith('\\\\') || s.startsWith('/')) return { kind: 'local' };
  let u: URL;
  try { u = new URL(s); } catch { return { kind: 'invalid', reason: 'Not a web address or a file path.' }; }
  if (!/^https?:$/.test(u.protocol)) return { kind: 'invalid', reason: 'Only http and https addresses are accepted.' };
  const host = u.hostname.toLowerCase();
  if (PRIVATE_HOST.test(host)) return { kind: 'invalid', reason: 'Addresses on this computer or the local network are not fetched.' };
  if (MEDIA_CDN.test(host) || MEDIA_EXT.test(u.pathname)) return { kind: 'direct' };
  for (const [re, platform] of PAGE_HOSTS) if (re.test(host)) return { kind: 'page', platform };
  return { kind: 'unknown' };
}

/** Duration, size and streams read from the text `ffmpeg -i <file>` prints (ffprobe is not installed here). */
export function parseProbe(stderr: string): { duration_s: number | null; width: number | null; height: number | null; has_video: boolean; has_audio: boolean } {
  const d = stderr.match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/);
  const duration_s = d ? Math.round((Number(d[1]) * 3600 + Number(d[2]) * 60 + Number(d[3])) * 100) / 100 : null;
  const vline = stderr.split(/\r?\n/).find((l) => /Stream #\S+.*: Video:/.test(l)) ?? '';
  const wh = vline.match(/,\s*(\d{2,5})x(\d{2,5})(?=[\s,\[]|$)/);
  let width = wh ? Number(wh[1]) : null; let height = wh ? Number(wh[2]) : null;
  const rot = stderr.match(/rotate\s*:\s*(-?\d+)/);
  if (rot && Math.abs(Number(rot[1])) % 180 === 90 && width && height) [width, height] = [height, width];
  return { duration_s, width, height, has_video: !!vline, has_audio: /Stream #\S+.*: Audio:/.test(stderr) };
}

const r1 = (t: number) => Math.round(t * 10) / 10;
/**
 * The times to take frames at. Default: every second for the first three seconds (the hook), then about every three
 * seconds, and a frame near the end (where the call to action usually is). With more than `max`, the frames after the
 * first three are spread evenly to the end. `every` replaces the default rhythm.
 */
export function frameTimes(duration: number | null, every?: number | null, max = 16): number[] {
  const d = duration && duration > 0 ? duration : 60;
  const cap = Math.max(1, Math.min(40, Math.round(max)));
  const last = Math.max(0, r1(d - 0.3));
  const head: number[] = []; let tail: number[] = [];
  if (every && every > 0) { for (let t = 0; t <= last + 1e-9; t += every) tail.push(r1(t)); }
  else { for (const t of [0, 1, 2]) if (t <= last) head.push(t); for (let t = 3; t <= last + 1e-9; t += 3) tail.push(r1(t)); }
  const room = cap - head.length;
  if (room <= 0) return head.slice(0, cap);
  const from = tail[0] ?? last; const span = last - from;
  if (tail.length > room) tail = room === 1 ? [from] : Array.from({ length: room }, (_, i) => r1(from + (i * span) / (room - 1)));
  const taken = [...head, ...tail];
  if (taken.length < cap && last - Math.max(-1, ...taken) >= 1) tail.push(last);
  return [...new Set([...head, ...tail])].sort((a, b) => a - b).slice(0, cap);
}

/** 75.4 → "1:15.4"; whole seconds have no decimal. */
export const fmtT = (t: number) => { const m = Math.floor(t / 60); const s = t - m * 60; const ss = Number.isInteger(r1(s)) ? String(Math.round(s)).padStart(2, '0') : r1(s).toFixed(1).padStart(4, '0'); return `${m}:${ss}`; };

/** WebVTT subtitles (including YouTube's rolling auto-captions) as plain lines, each with the time it starts. */
export function vttToText(vtt: string): string {
  const out: string[] = []; const recent: string[] = [];
  let start: number | null = null;
  for (const raw of vtt.split(/\r?\n/)) {
    const line = raw.trim();
    const cue = line.match(/^(?:(\d+):)?(\d{1,2}):(\d{2})[.,](\d{3})\s*-->/);
    if (cue) { start = Number(cue[1] ?? 0) * 3600 + Number(cue[2]) * 60 + Number(cue[3]) + Number(cue[4]) / 1000; continue; }
    if (!line || start === null || /^(WEBVTT|NOTE|Kind:|Language:|STYLE|REGION)/.test(line) || /^\d+$/.test(line)) continue;
    const text = line.replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/\s+/g, ' ').trim();
    if (!text || recent.includes(text)) continue;
    recent.push(text); if (recent.length > 3) recent.shift();
    out.push(`[${fmtT(Math.floor(start))}] ${text}`);
  }
  return out.join('\n');
}

// ───────────────────────── what this computer can do
type Run = { code: number | null; stdout: string; stderr: string };
const run = (cmd: string, args: string[], opts: { timeout?: number; cwd?: string; env?: Record<string, string> } = {}) => new Promise<Run>((res) => {
  execFile(cmd, args, { timeout: opts.timeout ?? 60_000, cwd: opts.cwd, env: { ...process.env, ...(opts.env ?? {}) }, maxBuffer: 32 * 1024 * 1024, windowsHide: true }, (e: any, stdout, stderr) =>
    res({ code: e ? (typeof e.code === 'number' ? e.code : -1) : 0, stdout: String(stdout ?? ''), stderr: String(stderr ?? '') || (e && typeof e.code !== 'number' ? String(e.message) : '') }));
});

export type VideoAbilities = { ffmpeg: boolean; ytdlp: null | { cmd: string; args: string[] }; stt: null | 'faster_whisper' | 'whisper' | 'whisper-cli'; drawtext: boolean; checked_at: number };
let abilities: VideoAbilities | null = null;
/** Checked at most once a minute, so a program installed while the panel runs is found without a restart. */
export async function videoAbilities(force = false): Promise<VideoAbilities> {
  if (abilities && !force && Date.now() - abilities.checked_at < 60_000) return abilities;
  const ff = (await run('ffmpeg', ['-hide_banner', '-version'], { timeout: 15_000 })).code === 0;
  let ytdlp: VideoAbilities['ytdlp'] = null;
  if ((await run('yt-dlp', ['--version'], { timeout: 15_000 })).code === 0) ytdlp = { cmd: 'yt-dlp', args: [] };
  else if ((await run('python', ['-m', 'yt_dlp', '--version'], { timeout: 20_000 })).code === 0) ytdlp = { cmd: 'python', args: ['-m', 'yt_dlp'] };
  const mods = (await run('python', ['-c', "import importlib.util as u;print(','.join(m for m in ['faster_whisper','whisper'] if u.find_spec(m)))"], { timeout: 20_000 })).stdout.trim().split(',').filter(Boolean);
  let stt: VideoAbilities['stt'] = mods.includes('faster_whisper') ? 'faster_whisper' : mods.includes('whisper') ? 'whisper' : null;
  if (!stt && (await run('whisper', ['--help'], { timeout: 15_000 })).code === 0) stt = 'whisper-cli';
  abilities = { ffmpeg: ff, ytdlp, stt, drawtext: ff && existsSync(FONT), checked_at: Date.now() };
  return abilities;
}

/** For the Connections page: which parts work, each with one line on how to turn it on when it is off. */
export async function videoStatus() {
  const a = await videoAbilities(true);
  return {
    download: { on: true, line: 'Video files (.mp4, .webm, .mov and Meta Ad Library video links) are downloaded, up to 200 MB.' },
    frames: { on: a.ffmpeg, line: a.ffmpeg ? 'Frames and one contact sheet per video, with ffmpeg.' : 'Off: ffmpeg was not found. Install ffmpeg and make sure "ffmpeg" runs in a terminal.' },
    page_links: { on: !!a.ytdlp, line: a.ytdlp ? 'YouTube, TikTok, Instagram and Facebook page links are opened with yt-dlp, with captions where the page has them.' : 'Off. To turn on, run: python -m pip install yt-dlp' },
    speech_to_text: { on: !!a.stt, line: a.stt ? `Spoken words are transcribed on this computer (${a.stt === 'faster_whisper' ? 'faster-whisper' : 'whisper'}).` : 'Off. To turn on, run: python -m pip install faster-whisper' },
  };
}

// ───────────────────────── download
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';
/** 198.18.0.0/15 is where some VPN clients map public names, so it counts as public here. */
export const fetchableAddress = (address: string) => publicIPv4(address) || /^198\.1[89]\./.test(address);
/** A public name can still point at this computer or the local network, so the address in use is the one that was checked. */
const publicLookup = (name: string, _options: unknown, done: (error: Error | null, address: any, family?: number) => void) =>
  findAddress(name, { family: 4 }, (error, address) => error ? done(error, '')
    : fetchableAddress(address) ? done(null, address, 4) : done(new Error('Addresses on this computer or the local network are not fetched.'), ''));
/** One GET as a stream, through the configured proxy when there is one (the same proxy setting google.ts uses). */
function openStream(url: string, signal: AbortSignal): Promise<http.IncomingMessage> {
  const u = new URL(url); const proxy = proxyUrl();
  const headers = { 'User-Agent': UA, Accept: 'video/*,*/*;q=0.8' };
  const lib = u.protocol === 'https:' ? https : http;
  if (!proxy) return new Promise((res, rej) => { const req = lib.get(url, { headers, signal, family: 4, lookup: publicLookup as any, autoSelectFamily: false } as any, res); req.once('error', rej); });
  const p = new URL(proxy);
  if (u.protocol === 'http:') return new Promise((res, rej) => {
    const req = http.get({ host: p.hostname, port: Number(p.port) || 80, path: url, headers: { ...headers, Host: u.host }, signal }, res); req.once('error', rej);
  });
  return new Promise((res, rej) => {
    const target = `${u.hostname}:${u.port || 443}`;
    const c = http.request({ host: p.hostname, port: Number(p.port) || 80, method: 'CONNECT', path: target, headers: { Host: target }, signal });
    c.once('connect', (r, socket) => {
      if (r.statusCode !== 200) { socket.destroy(); return rej(new Error(`The proxy refused the connection (${r.statusCode}).`)); }
      const req = https.get({ host: u.hostname, path: u.pathname + u.search, headers, agent: false, signal, createConnection: () => tls.connect({ socket, servername: u.hostname }) } as any, res);
      req.once('error', rej);
    });
    c.once('error', (e) => rej(new Error(`The proxy ${proxy} could not be reached: ${e.message}`)));
    c.end();
  });
}

async function download(url: string, dir: string, redirects = 5): Promise<{ file: string; bytes: number; content_type: string }> {
  const ac = new AbortController(); const timer = setTimeout(() => ac.abort(), DOWNLOAD_TIMEOUT_MS);
  try {
    let current = url;
    for (let hop = 0; ; hop++) {
      const res = await openStream(current, ac.signal);
      const status = res.statusCode ?? 0;
      if (status >= 300 && status < 400 && res.headers.location && hop < redirects) {
        res.resume(); const next = new URL(res.headers.location, current).toString();
        const k = classifyUrl(next);
        if (k.kind === 'invalid') throw new Error(`The address redirected somewhere that is not fetched (${k.reason})`);
        current = next; continue;
      }
      if (status !== 200) { res.resume(); throw new Error(status === 403 || status === 410 ? `The server refused the file (${status}). Meta and TikTok video links are signed and expire after a few hours: open the ad again and copy a fresh link.` : `The server answered ${status}.`); }
      const ct = String(res.headers['content-type'] ?? '').toLowerCase();
      if (/text\/html|application\/json|text\/plain|image\//.test(ct)) { res.resume(); throw new Error(`That address is ${ct.startsWith('image/') ? 'an image' : 'a web page'}, not a video file (${ct.split(';')[0]}).`); }
      const len = Number(res.headers['content-length'] ?? 0);
      if (len > MAX_BYTES) { res.resume(); throw new Error(`The file is ${Math.round(len / 1048576)} MB; the limit is 200 MB.`); }
      const ext = MEDIA_EXT.test(new URL(current).pathname) ? extname(new URL(current).pathname).toLowerCase() : /webm/.test(ct) ? '.webm' : /quicktime/.test(ct) ? '.mov' : '.mp4';
      const file = join(dir, `source${ext}`);
      const bytes = await new Promise<number>((ok, bad) => {
        let n = 0; const out = createWriteStream(file);
        res.on('data', (c: Buffer) => { n += c.length; if (n > MAX_BYTES) { res.destroy(new Error('The file is larger than 200 MB, so the download was stopped.')); } });
        res.once('error', (e) => { out.destroy(); bad(e); });
        out.once('error', bad);
        out.once('finish', () => ok(n));
        res.pipe(out);
      }).catch((e) => { try { unlinkSync(file); } catch { /* not written */ } throw e; });
      return { file, bytes, content_type: ct };
    }
  } catch (e: any) {
    if (ac.signal.aborted) throw new Error('The download took longer than 5 minutes and was stopped.');
    throw e;
  } finally { clearTimeout(timer); }
}

// ───────────────────────── frames, sheet, audio, transcript
const ffmpeg = (args: string[], timeout = 120_000) => run('ffmpeg', ['-hide_banner', '-nostdin', '-y', ...args], { timeout });

async function grabFrames(src: string, dir: string, times: number[]) {
  const frames: { t: number; path: string }[] = [];
  for (const [i, t] of times.entries()) {
    const out = join(dir, `frame_${String(i).padStart(2, '0')}_${String(Math.round(t * 10)).padStart(5, '0')}.jpg`);
    // -ss before -i seeks fast to the nearest keyframe and decodes forward, so the time is exact.
    await ffmpeg(['-loglevel', 'error', '-ss', String(t), '-i', src, '-frames:v', '1', '-vf', "scale='min(720,iw)':-2", '-q:v', '3', out]);
    if (existsSync(out) && statSync(out).size > 0) frames.push({ t, path: out });
  }
  return frames;
}

/** One image with every frame in time order, so an agent can see the whole ad with one Read. */
async function contactSheet(frames: { t: number; path: string }[], dir: string, portrait: boolean, drawtext: boolean): Promise<{ path: string | null; labelled: boolean; note?: string }> {
  if (!frames.length) return { path: null, labelled: false, note: 'No frames, so no contact sheet.' };
  const tiles = join(dir, 'tiles'); rmSync(tiles, { recursive: true, force: true }); mkdirSync(tiles, { recursive: true });
  const box = portrait ? 'scale=w=240:h=426:force_original_aspect_ratio=decrease' : 'scale=w=360:h=360:force_original_aspect_ratio=decrease';
  const even = 'scale=trunc(iw/2)*2:trunc(ih/2)*2';
  const tile = (i: number, f: { t: number; path: string }, label: boolean) => {
    // "0m03s" rather than "0:03": a colon is the option separator inside an ffmpeg filter.
    const text = `${fmtT(f.t).replace(':', 'm')}s`;
    const vf = label ? `${box},${even},drawtext=fontfile=C\\:/Windows/Fonts/arial.ttf:text=${text}:x=6:y=h-th-8:fontsize=20:fontcolor=white:box=1:boxcolor=black@0.65:boxborderw=5` : `${box},${even}`;
    const out = join(tiles, `t_${String(i).padStart(2, '0')}.jpg`);
    return ffmpeg(['-loglevel', 'error', '-i', f.path, '-vf', vf, '-q:v', '3', out]).then((r) => r.code === 0 && existsSync(out));
  };
  // Labels are tried on the first tile; if drawtext fails there, the whole sheet is made without labels so it is consistent.
  const labelled = drawtext && (await tile(0, frames[0], true));
  for (const [i, f] of frames.entries()) if (i > 0 || !labelled) await tile(i, f, labelled);
  const cols = Math.min(frames.length, portrait ? 6 : 4); const rows = Math.ceil(frames.length / cols);
  // The tile filter only emits a full grid, so the empty cells are filled with blank tiles of the same size.
  for (let i = frames.length; i < cols * rows; i++) await ffmpeg(['-loglevel', 'error', '-i', join(tiles, 't_00.jpg'), '-vf', 'drawbox=c=white:t=fill', '-q:v', '3', join(tiles, `t_${String(i).padStart(2, '0')}.jpg`)]);
  const sheet = join(dir, 'contact_sheet.jpg');
  const r = await ffmpeg(['-loglevel', 'error', '-framerate', '1', '-start_number', '0', '-i', join(tiles, 't_%02d.jpg'), '-vf', `tile=${cols}x${rows}:padding=6:margin=6:color=white`, '-frames:v', '1', '-q:v', '3', sheet]);
  rmSync(tiles, { recursive: true, force: true });
  if (r.code !== 0 || !existsSync(sheet)) return { path: null, labelled: false, note: `The contact sheet could not be made: ${r.stderr.trim().split(/\r?\n/).pop() ?? 'ffmpeg failed'}` };
  return { path: sheet, labelled };
}

async function audioLevel(src: string): Promise<{ mean_db: number | null; max_db: number | null }> {
  const r = await ffmpeg(['-i', src, '-vn', '-af', 'volumedetect', '-f', 'null', '-'], 180_000);
  const num = (re: RegExp) => { const m = r.stderr.match(re); return m ? Number(m[1]) : null; };
  return { mean_db: num(/mean_volume:\s*(-?[\d.]+) dB/), max_db: num(/max_volume:\s*(-?[\d.]+) dB/) };
}

const STT_PY: Record<string, string> = {
  faster_whisper: `import sys, json
from faster_whisper import WhisperModel
m = WhisperModel("base", device="cpu", compute_type="int8")
segs, info = m.transcribe(sys.argv[1], vad_filter=True)
print(json.dumps({"language": info.language, "segments": [{"start": s.start, "end": s.end, "text": s.text.strip()} for s in segs]}))`,
  whisper: `import sys, json, whisper
r = whisper.load_model("base").transcribe(sys.argv[1], fp16=False)
print(json.dumps({"language": r.get("language"), "segments": [{"start": s["start"], "end": s["end"], "text": s["text"].strip()} for s in r["segments"]]}))`,
};
async function transcribe(wav: string, dir: string, stt: NonNullable<VideoAbilities['stt']>): Promise<{ text: string | null; language?: string; error?: string }> {
  const env: Record<string, string> = proxyUrl() ? { HTTPS_PROXY: proxyUrl(), HTTP_PROXY: proxyUrl() } : {}; // the first run downloads the model
  if (stt === 'whisper-cli') {
    const r = await run('whisper', [wav, '--model', 'base', '--output_format', 'json', '--output_dir', dir, '--fp16', 'False'], { timeout: 15 * 60_000, env });
    const f = join(dir, 'audio.json');
    if (r.code !== 0 || !existsSync(f)) return { text: null, error: `whisper failed: ${r.stderr.trim().split(/\r?\n/).pop() ?? ''}` };
    const j = JSON.parse(readFileSync(f, 'utf8'));
    return { text: (j.segments ?? []).map((s: any) => `[${fmtT(Math.floor(s.start))}] ${String(s.text).trim()}`).join('\n'), language: j.language };
  }
  const script = join(dir, 'stt.py'); writeFileSync(script, STT_PY[stt]);
  const r = await run('python', ['-I', script, wav], { timeout: 15 * 60_000, env });
  try { unlinkSync(script); } catch { /* gone */ }
  const line = r.stdout.trim().split(/\r?\n/).pop() ?? '';
  try { const j = JSON.parse(line); return { text: j.segments.map((s: any) => `[${fmtT(Math.floor(s.start))}] ${s.text}`).join('\n'), language: j.language }; }
  catch { return { text: null, error: `${stt} failed: ${r.stderr.trim().split(/\r?\n/).pop() ?? 'no output'}` }; }
}

// ───────────────────────── page links through yt-dlp
async function viaYtdlp(url: string, dir: string, y: NonNullable<VideoAbilities['ytdlp']>) {
  const args = [...y.args, '--no-playlist', '--no-progress', '--max-filesize', '200M', '--socket-timeout', '30',
    '-S', 'res:480', '-f', 'bv*[height<=480]+ba/b[height<=480]/bv*+ba/b', '--merge-output-format', 'mp4',
    '--write-subs', '--write-auto-subs', '--sub-langs', 'en.*,en', '--sub-format', 'vtt/best', '--write-info-json',
    ...(proxyUrl() ? ['--proxy', proxyUrl()] : []), '-o', join(dir, 'source.%(ext)s'), url];
  const r = await run(y.cmd, args, { timeout: 10 * 60_000 });
  const files = readdirSync(dir);
  const src = files.find((f) => /^source\.(mp4|webm|mkv|mov|m4v)$/i.test(f));
  if (!src) throw new Error(`yt-dlp could not get the video: ${r.stderr.trim().split(/\r?\n/).filter((l) => /ERROR/.test(l)).pop() ?? r.stderr.trim().split(/\r?\n/).pop() ?? 'no file'}`);
  const vtt = files.filter((f) => f.endsWith('.vtt')).sort((a, b) => (/\.en\.vtt$/.test(a) ? -1 : /\.en\.vtt$/.test(b) ? 1 : 0))[0];
  let info: any = {}; try { info = JSON.parse(readFileSync(join(dir, files.find((f) => f.endsWith('.info.json'))!), 'utf8')); } catch { /* none */ }
  return { file: join(dir, src), captions: vtt ? vttToText(readFileSync(join(dir, vtt), 'utf8')) : null, captions_auto: vtt ? !info?.subtitles?.en : false,
    meta: { title: info.title ?? null, uploader: info.uploader ?? info.channel ?? null, upload_date: info.upload_date ?? null, page: info.webpage_url ?? url } };
}

function pageFallback(platform: string) {
  return [
    `Page links (${platform}) need yt-dlp, which is not installed on this computer. The owner can turn it on with: python -m pip install yt-dlp`,
    'Until then, get the video file itself: open the page with the browser tools (mcp__chrome-devtools__navigate_page), play or wait for the video, then call mcp__chrome-devtools__list_network_requests and look for a request ending in .mp4 or from video.*.fbcdn.net, *.cdninstagram.com or *.tiktokcdn.com. Call watch_video again with that https address. An address starting with blob: is not a file and cannot be used.',
    'If no video file can be found, take screenshots with mcp__chrome-devtools__take_screenshot at the start and every few seconds, and say in your report that the video was seen as screenshots only, without sound.',
    ...(platform === 'YouTube' ? ['For YouTube, the captions may be in a network request to youtube.com/api/timedtext after captions are switched on; that address can be read with WebFetch. YouTube streams are split into separate pieces, so a single .mp4 file is usually not available.'] : []),
  ];
}

// ───────────────────────── the main call
export type WatchResult = {
  id: string; status: 'watched' | 'needs_fallback' | 'failed'; source: string; kind: UrlKind['kind']; platform?: string; meta?: any;
  duration_s: number | null; width: number | null; height: number | null; orientation?: string; has_audio: boolean; audio_level?: { mean_db: number | null; max_db: number | null };
  frames: { t: number; label: string; path: string }[]; contact_sheet: string | null; contact_sheet_labelled?: boolean;
  transcript: string | null; transcript_source: 'captions' | 'auto-captions' | 'speech-to-text' | null; transcript_reason?: string; transcript_language?: string;
  limits: string[]; next_steps?: string[]; cached?: boolean; watched_at: string;
};

const inflight = new Map<string, Promise<WatchResult>>();
const idFor = (source: string) => createHash('sha1').update(source).digest('hex').slice(0, 16);
const insideAny = (p: string, roots: string[]) => { const x = resolve(p).toLowerCase(); return roots.some((r) => { const root = resolve(r).toLowerCase(); return x === root || x.startsWith(root + sep); }); };

/** Removes downloaded video files older than 14 days; the frames, sheet and transcript stay (they are small and reports point at them). */
export function cleanOldSources(days = KEEP_SOURCE_DAYS) {
  if (!existsSync(VIDEO_DIR)) return 0;
  const cutoff = Date.now() - days * 86_400_000; let n = 0;
  for (const id of readdirSync(VIDEO_DIR)) {
    const dir = join(VIDEO_DIR, id);
    try { for (const f of readdirSync(dir)) if (/^source\./.test(f) || f === 'audio.wav') { const p = join(dir, f); if (statSync(p).mtimeMs < cutoff) { unlinkSync(p); n++; } } } catch { /* not a folder */ }
  }
  return n;
}

export function watchVideo(opts: { url: string; wsId?: string; everySeconds?: number | null; maxFrames?: number | null; transcribe?: boolean }): Promise<WatchResult> {
  const source = String(opts.url ?? '').trim();
  const key = `${source}|${opts.everySeconds ?? ''}|${opts.maxFrames ?? ''}`;
  const busy = inflight.get(key); if (busy) return busy;
  const p = watch(source, opts).finally(() => inflight.delete(key));
  inflight.set(key, p);
  return p;
}

async function watch(source: string, opts: { wsId?: string; everySeconds?: number | null; maxFrames?: number | null; transcribe?: boolean }): Promise<WatchResult> {
  try { cleanOldSources(); } catch { /* cleaning never blocks watching */ }
  const k = classifyUrl(source);
  // A local file is keyed by its path and its last change, so an edited file is watched again.
  const id = idFor(k.kind === 'local' && existsSync(source) ? `${resolve(source)}|${statSync(source).mtimeMs}` : source); const dir = join(VIDEO_DIR, id);
  const base: WatchResult = { id, status: 'failed', source, kind: k.kind, ...(k.platform ? { platform: k.platform } : {}), duration_s: null, width: null, height: null, has_audio: false, frames: [], contact_sheet: null, transcript: null, transcript_source: null, limits: [], watched_at: new Date().toISOString() };
  if (k.kind === 'invalid') return { ...base, limits: [k.reason ?? 'Not a usable address.'] };
  const every = opts.everySeconds && opts.everySeconds > 0 ? Math.min(60, opts.everySeconds) : null;
  const max = Math.max(1, Math.min(40, Math.round(opts.maxFrames ?? 16)));
  const resultFile = join(dir, 'result.json');
  // Same address, same frame settings, and the frames are still there: answer from the cache without downloading again.
  if (existsSync(resultFile)) {
    try {
      const prev: WatchResult & { opts?: any } = JSON.parse(readFileSync(resultFile, 'utf8'));
      if (prev.status === 'watched' && prev.opts?.every === every && prev.opts?.max === max && prev.frames.every((f) => existsSync(f.path)) && (!prev.contact_sheet || existsSync(prev.contact_sheet))) { const { opts: _o, ...rest } = prev; return { ...rest, cached: true }; }
    } catch { /* unreadable: watch again */ }
  }
  const a = await videoAbilities();
  if (!a.ffmpeg) return { ...base, limits: ['ffmpeg is not installed or not on PATH, so no frames can be taken. The owner must install ffmpeg.'] };
  mkdirSync(dir, { recursive: true });
  const limits: string[] = []; let file = ''; let captions: string | null = null; let captionsAuto = false; let meta: any;

  if (k.kind === 'local') {
    const roots = [resolve(ROOT, '..'), ...(opts.wsId && workspace(opts.wsId)?.cwd ? [workspace(opts.wsId)!.cwd] : [])];
    if (!insideAny(source, roots) || /[\\/](secrets?|\.ssh|mcp-auth)([\\/]|$)/i.test(source)) return { ...base, limits: [`Only files inside ${roots[0]} can be watched, and never anything in a secrets folder.`] };
    if (!existsSync(source) || !statSync(source).isFile()) return { ...base, limits: ['That file does not exist.'] };
    if (statSync(source).size > MAX_BYTES * 5) return { ...base, limits: ['That file is larger than 1 GB.'] };
    file = source;
  } else if (k.kind === 'page') {
    if (!a.ytdlp) return { ...base, status: 'needs_fallback', limits: [`This is a ${k.platform} page, not a video file, and page links are off on this computer (yt-dlp is not installed). Nothing was watched.`], next_steps: pageFallback(k.platform!) };
    try { const y = await viaYtdlp(source, dir, a.ytdlp); file = y.file; captions = y.captions; captionsAuto = y.captions_auto; meta = y.meta; limits.push('Downloaded at 480p or lower: very small on-screen text may be hard to read.'); }
    catch (e: any) { return { ...base, status: 'needs_fallback', limits: [e.message], next_steps: pageFallback(k.platform!) }; }
  } else {
    const existing = existsSync(dir) ? readdirSync(dir).find((f) => /^source\./.test(f)) : undefined;
    if (existing) file = join(dir, existing);
    else {
      try { const d = await download(source, dir); file = d.file; }
      catch (e: any) { return { ...base, ...(k.kind === 'unknown' ? { status: 'needs_fallback' as const, next_steps: ['If this is a page that holds a video, open it with the browser tools, find the video file address with mcp__chrome-devtools__list_network_requests (a request ending in .mp4, or from a video CDN) and call watch_video with that address.'] } : {}), limits: [e.message] }; }
    }
  }

  const probe = parseProbe((await ffmpeg(['-i', file], 60_000)).stderr);
  if (!probe.has_video) return { ...base, limits: [...limits, 'The file has no video stream that ffmpeg can read (it may be audio only, damaged, or not a video).'] };
  if (probe.duration_s === null) limits.push('The length could not be read; frames were taken for up to 60 seconds.');

  // Frames go in their own folder per setting, so a later call with other settings does not mix them.
  const fdir = join(dir, every || max !== 16 ? `frames_e${every ?? 'd'}_m${max}` : 'frames');
  rmSync(fdir, { recursive: true, force: true }); mkdirSync(fdir, { recursive: true });
  const times = frameTimes(probe.duration_s, every, max);
  const frames = await grabFrames(file, fdir, times);
  if (frames.length < times.length) limits.push(`${times.length - frames.length} of ${times.length} planned frames could not be taken.`);
  const portrait = !!(probe.width && probe.height && probe.height > probe.width);
  const sheet = await contactSheet(frames, fdir, portrait, a.drawtext);
  if (sheet.note) limits.push(sheet.note);
  if (sheet.path && !sheet.labelled) limits.push('The contact sheet has no time labels; frames run left to right, top to bottom, at the times listed in frames.');

  let transcript: string | null = null; let tsource: WatchResult['transcript_source'] = null; let reason: string | undefined; let language: string | undefined; let level;
  if (probe.has_audio) level = await audioLevel(file);
  if (captions) { transcript = captions; tsource = captionsAuto ? 'auto-captions' : 'captions'; }
  else if (!probe.has_audio) reason = 'The video has no audio stream: it is silent, so any words are on screen only.';
  else if (level?.max_db != null && level.max_db < -60) reason = 'The audio track is silent (max volume below -60 dB).';
  else if (opts.transcribe === false) reason = 'Transcription was not asked for.';
  else if (!a.stt) reason = 'speech-to-text not installed. The video has sound, so it may have spoken words this result cannot give; say so in the report. The owner can turn it on with: python -m pip install faster-whisper';
  else {
    const wav = join(dir, 'audio.wav');
    const x = await ffmpeg(['-loglevel', 'error', '-i', file, '-vn', '-ac', '1', '-ar', '16000', wav], 300_000);
    if (x.code !== 0 || !existsSync(wav)) reason = 'The audio could not be extracted.';
    else { const t = await transcribe(wav, dir, a.stt); transcript = t.text; language = t.language; if (t.text !== null) tsource = 'speech-to-text'; else reason = t.error; if (t.text === '') reason = 'No speech was detected.'; }
  }

  const out: WatchResult = {
    ...base, status: 'watched', ...(meta ? { meta } : {}), duration_s: probe.duration_s, width: probe.width, height: probe.height,
    orientation: probe.width && probe.height ? (probe.height > probe.width ? 'vertical' : probe.height === probe.width ? 'square' : 'horizontal') : undefined,
    has_audio: probe.has_audio, ...(level ? { audio_level: level } : {}),
    frames: frames.map((f) => ({ t: f.t, label: fmtT(f.t), path: f.path })), contact_sheet: sheet.path, contact_sheet_labelled: sheet.labelled,
    transcript, transcript_source: tsource, ...(reason ? { transcript_reason: reason } : {}), ...(language ? { transcript_language: language } : {}),
    limits, watched_at: new Date().toISOString(),
  };
  writeFileSync(resultFile, JSON.stringify({ ...out, opts: { every, max } }, null, 1));
  return out;
}

/** Path of a file under data/work/video, or null when the request points anywhere else. For the panel's image route. */
export function videoFile(id: string, rel: string): string | null {
  if (!/^[a-f0-9]{16}$/.test(id) || !/^[\w./-]+\.(jpg|jpeg|png)$/i.test(rel) || rel.includes('..')) return null;
  const p = resolve(VIDEO_DIR, id, rel);
  return p.toLowerCase().startsWith(resolve(VIDEO_DIR).toLowerCase() + sep) && existsSync(p) ? p : null;
}

/** HTTP routes: what works, and a way for the owner to try a link from the Connections page. */
export function mountVideo(app: any, h: (fn: (req: any, res: any) => any) => any, err: (status: number, message: string) => Error, wsOr404: (id: string) => any) {
  app.get('/api/video/status', h(() => videoStatus()));
  app.post('/api/ws/:ws/video/watch', h(async (req: any) => {
    const w = wsOr404(req.params.ws);
    const url = String(req.body?.url ?? '').trim();
    if (!url) throw err(400, 'Paste a video link first.');
    const r = await watchVideo({ url, wsId: w.id });
    const web = (p: string | null) => (p ? `/api/video/file/${r.id}/${p.slice(join(VIDEO_DIR, r.id).length + 1).replace(/\\/g, '/')}` : null);
    return { ...r, contact_sheet_url: web(r.contact_sheet), frames: r.frames.map((f) => ({ ...f, url: web(f.path) })) };
  }));
  app.get(/^\/api\/video\/file\/([a-f0-9]{16})\/(.+)$/, (req: any, res: any) => {
    const p = videoFile(req.params[0], req.params[1]);
    if (!p) return res.status(404).json({ error: 'Not found.' });
    res.sendFile(p);
  });
}
