// Optional Windows hosting for an existing local installation. Never accept pins
// from an API request or derive them from database rows during server startup.
import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { isIP } from 'node:net';
import { isAbsolute, join, parse, resolve } from 'node:path';
import { z } from 'zod';

export function desktopOrigin(input: string) {
  const raw = input.trim().toLowerCase();
  const host = raw.replace(/^https:\/\//, '').replace(/\/$/, '');
  if (host.length > 253 || host.split('.').length < 2 || isIP(host) ||
      !host.split('.').every(p => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(p)) ||
      !/[a-z]/.test(host.split('.').at(-1)!) || new URL('https://' + host).hostname !== host)
    throw new Error('Enter one DNS name, without a port, path or wildcard.');
  return 'https://' + host;
}

export function directFolder(path: string) {
  const absolute = resolve(path);
  if (!isAbsolute(path) || absolute === parse(absolute).root || absolute.startsWith('\\\\') ||
      !lstatSync(absolute).isDirectory() || realpathSync.native(absolute) !== absolute)
    throw new Error('Choose a local project directory, not a drive, link or network location.');
  return absolute;
}

const profile = z.strictObject({
  origin: z.string().transform(desktopOrigin),
  projects: z.array(z.strictObject({id:z.string().min(1), cwd:z.string().min(1)})).min(1),
});

export function desktopDomain(secrets: string, env: NodeJS.ProcessEnv, windows = process.platform === 'win32') {
  const pins = new Map<string,string>();
  if (!windows || env.AGENCY_DEPLOYMENT === 'vps') return pins;
  const dir = join(secrets, 'windows-domain');
  const stat = lstatSync(dir, {throwIfNoEntry:false});
  if (!stat) return pins;
  if (!stat.isDirectory() || env.AGENCY_ADMIN_PASSWORD_FILE || env.AGENCY_PUBLIC_ORIGIN)
    throw new Error('Check the Windows domain folder and remove conflicting hosting settings.');
  const config = profile.parse(JSON.parse(readFileSync(join(dir,'profile.json'),'utf8')));
  for (const item of config.projects) {
    if (pins.has(item.id)) throw new Error('Duplicate Windows domain project.');
    pins.set(item.id, directFolder(item.cwd));
  }
  env.AGENCY_PUBLIC_ORIGIN = config.origin;
  env.AGENCY_ADMIN_PASSWORD_FILE = join(dir,'owner-password');
  env.AGENCY_REQUIRE_DATABASE = '1';
  return pins;
}
