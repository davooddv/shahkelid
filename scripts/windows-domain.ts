// Run by the owner at the computer. Doesn't start a tunnel, stop a running app,
// change power settings, move projects or grant any connector permissions.
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, renameSync, writeFileSync } from 'node:fs';
import { get } from 'node:http';
import { dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { desktopDomain, desktopOrigin, directFolder } from '../server/desktop-domain.ts';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const secrets = process.env.AGENCY_SECRETS_DIR || join(root,'secrets');
const folder = join(secrets, 'windows-domain');
const port = Number(process.env.PORT || 4317);
const cmd = process.argv[2];

function probe(host: string) {
  return new Promise<number | undefined>((done,fail) => {
    const req = get({ hostname:'127.0.0.1', port, path:'/api/bootstrap', headers:{Host:host} }, res => {
      res.resume();
      done(res.statusCode);
    });
    req.setTimeout(5000, () => req.destroy(new Error('Local panel timed out.')));
    req.on('error',fail);
  });
}

async function main() {
  if (process.platform !== 'win32' || process.env.AGENCY_DEPLOYMENT === 'vps')
    throw new Error('Use this setup only on the Windows computer hosting the panel.');
  if (cmd === '--verify') {
    const pins = desktopDomain(secrets,process.env);
    if (!pins.size) throw new Error('No Windows domain configured.');
    const url = new URL(process.env.AGENCY_PUBLIC_ORIGIN!);
    if (await probe(url.host) !== 401 || await probe('127.0.0.1:' + port) !== 401 ||
        await probe('unexpected-host.invalid') !== 421)
      throw new Error('The active server does not enforce the configured login and hostname. Do not publish it.');
    console.log('Local hostname and login protection passed. Cloudflare and external access still need testing.');
    return;
  }
  if (cmd && cmd !== '--check') throw new Error('Use --check, --verify or no arguments.');
  if (existsSync(folder) || process.env.AGENCY_ADMIN_PASSWORD_FILE || process.env.AGENCY_PUBLIC_ORIGIN)
    throw new Error('Hosting is already configured. Existing settings have not been overwritten.');
  const db = new DatabaseSync(join(process.env.AGENCY_DATA_DIR || join(root,'data'),'agency.db'),{readOnly:true});
  const projects = db.prepare('SELECT id,cwd FROM workspaces ORDER BY created_at').all()
    .map(w => ({ id:String(w.id), cwd:directFolder(String(w.cwd)) }));
  db.close();
  if (!projects.length || !existsSync(join(root, 'dist','index.html')))
    throw new Error('An existing business and a built panel are required.');
  console.log('Project folders checked:', projects.length);
  if (cmd === '--check') return;
  if (!process.stdin.isTTY || !process.stdout.isTTY) throw new Error('Run setup in an interactive Windows terminal.');
  const rl = createInterface({input:process.stdin,output:process.stdout});
  let origin: string;
  try {
    origin = desktopOrigin(await rl.question('Your dedicated hostname (e.g. agency.example.com): '));
    console.log('The owner login will access all businesses via',origin,'and locally.');
    console.log('Confirm only your own dedicated project directories:');
    for (const project of projects) console.log(JSON.stringify(project.cwd));
    if ((await rl.question('Type ENABLE to save for the next start: ')).trim() !== 'ENABLE') return;
  } finally { rl.close(); }
  mkdirSync(secrets,{recursive:true});
  const temp = mkdtempSync(join(secrets,'.domain-setup-'));
  const system = join(process.env.SystemRoot!, 'System32');
  const sid = execFileSync(join(system,'whoami.exe'), ['/user','/fo','csv','/nh'], {encoding:'utf8'}).match(/S-1-[\d-]+/)?.[0];
  if (!sid) throw new Error('Cannot identify the Windows owner.');
  execFileSync(join(system,'icacls.exe'),[temp,'/inheritance:r','/grant:r','*'+sid+':(OI)(CI)F']);
  writeFileSync(join(temp,'profile.json'), JSON.stringify({origin,projects},null,2),{flag:'wx'});
  writeFileSync(join(temp,'owner-password'), randomBytes(32).toString('base64url'),{flag:'wx'});
  renameSync(temp,folder);
  console.log('Account: owner. Open this file locally and save the password in a password manager:');
  console.log(join(folder,'owner-password'));
  console.log('Restart the panel once, then run npm run domain:setup -- --verify before publishing.');
}

main().catch(e=>{ console.error(e.message); process.exitCode=1; });
