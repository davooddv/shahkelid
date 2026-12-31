import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { RequestHandler } from 'express';

// Scripts, styles and requests come from the panel itself. Ad previews are the one thing loaded from other sites.
export const CONTENT_POLICY = ["default-src 'self'", "script-src 'self'", "style-src 'self' 'unsafe-inline'", "img-src 'self' data: blob: https:",
  "media-src 'self' blob:", "connect-src 'self'", "object-src 'none'", "base-uri 'none'", "form-action 'self'", "frame-ancestors 'none'"].join('; ');

export const hostedPanel = (env = process.env) => env.AGENCY_DEPLOYMENT === 'vps' || !!env.AGENCY_PUBLIC_ORIGIN?.trim();

export function panelAccess(port: number, env = process.env) {
  const loopback = `http://127.0.0.1:${port}`;
  const configuredOrigin = env.AGENCY_PUBLIC_ORIGIN?.trim();
  const publicUrl = configuredOrigin ? URL.parse(configuredOrigin) : null;
  if (configuredOrigin && (!publicUrl || publicUrl.protocol !== 'https:' ||
      publicUrl.username || publicUrl.password || publicUrl.pathname !== '/' || publicUrl.search || publicUrl.hash))
    throw new Error('AGENCY_PUBLIC_ORIGIN must be an HTTPS origin without a path.');
  const protectedPanel = hostedPanel(env) || !!env.AGENCY_ADMIN_PASSWORD_FILE;
  const password = protectedPanel && env.AGENCY_ADMIN_PASSWORD_FILE ? readFileSync(env.AGENCY_ADMIN_PASSWORD_FILE, 'utf8').trim() : '';
  if (protectedPanel && password.length < 24)
    throw new Error('VPS access needs AGENCY_ADMIN_PASSWORD_FILE containing a password of at least 24 characters.');

  const digest = (value: string) => createHash('sha256').update(value).digest();
  const credential = protectedPanel ? digest(`owner:${password}`) : null;
  // A phone app asks for a password on every start. After one correct sign-in over HTTPS this device is remembered for 30 days.
  // The cookie holds an expiry signed with the password, so a changed password signs every device out.
  const COOKIE = '__Host-agency', DAYS = 30;
  const seal = (until: string) => createHmac('sha256', credential!).update('device:' + until).digest('base64url');
  const remembered = (header = '') => {
    const [until, mark] = (header.split(/;\s*/).find(c => c.startsWith(COOKIE + '='))?.slice(COOKIE.length + 1) ?? '').split('.');
    return !!mark && /^\d{13}$/.test(until) && Number(until) > Date.now() && timingSafeEqual(digest(mark), digest(seal(until)));
  };
  const hosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`]);
  // With a port of zero the kernel chooses the loopback port, used by smoke tests and local tooling.
  const localHost = /^(?:127\.0\.0\.1|localhost)(?::\d+)?$/i;
  if (publicUrl) hosts.add(publicUrl.host);

  const middleware: RequestHandler = (req, res, next) => {
    const host = (req.get('host') ?? '').toLowerCase();
    const validHost = hosts.has(host) || (localHost.test(host) && !credential);
    if (!validHost) { res.status(421).json({ error: 'Use the configured Shahkelid address.' }); return; }
    res.set({ 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'same-origin', 'X-Frame-Options': 'DENY', 'Content-Security-Policy': CONTENT_POLICY });
    if (credential || req.path.startsWith('/api/')) res.set('Cache-Control', 'no-store');
    if ((req.method === 'GET' || req.method === 'HEAD') && req.path === '/healthz') {
      res.json({ ok: true }); return;
    }

    const overHttps = !!publicUrl && host === publicUrl.host;
    if (credential && !(overHttps && remembered(req.get('cookie')))) {
      const basic = /^Basic ([a-z0-9+/=]+)$/i.exec(req.get('authorization') ?? '')?.[1] ?? '';
      if (!timingSafeEqual(credential, digest(Buffer.from(basic, 'base64').toString('utf8')))) {
        res.set('WWW-Authenticate', 'Basic realm="Agency OS", charset="UTF-8"');
        res.status(401).json({ error: 'Sign in as the agency owner.' }); return;
      }
      if (overHttps) {
        const until = String(Date.now() + DAYS * 86_400_000);
        res.append('Set-Cookie', `${COOKIE}=${until}.${seal(until)}; Path=/; Max-Age=${DAYS * 86_400}; Secure; HttpOnly; SameSite=Lax`);
      }
    }
    if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
      const origin = req.get('origin');
      const source = origin ? URL.parse(origin) : null;
      const sameOrigin = !origin || !!source && (source.origin === publicUrl?.origin ||
        source.protocol === 'http:' && localHost.test(source.host) && (source.host === host || !credential && ['4317', '4318'].includes(source.port)));
      if (!sameOrigin || req.get('sec-fetch-site') === 'cross-site') {
        res.status(403).json({ error: 'Open Shahkelid directly before making changes.' }); return;
      }
    }
    next();
  };
  return { origin: publicUrl?.origin ?? loopback, loopback, middleware };
}
