// Entirely local. The public hostname is just a Host header on loopback.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, parse } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { desktopDomain, desktopOrigin, directFolder } from '../server/desktop-domain.ts';
import { isolatedEnv } from './isolated-env.mjs';

for (const name of ['http://example.org','a.test:80','*.a.test','a.test/api','user@a.test','localhost','127.0.0.1','a.test#f'])
  assert.throws(()=>desktopOrigin(name));
assert.equal(desktopOrigin('HTTPS://Panel.Example.ORG/'),'https://panel.example.org');
// The temporary folder can be a short 8.3 name such as RUNNER~1, which the panel refuses as a project folder.
const dir = realpathSync.native(mkdtempSync(join(tmpdir(),'aos-domain-')));
const env = isolatedEnv(dir);
const host = 'panel.example.org';
const origin = 'https://' + host;
const pass = randomBytes(32).toString('base64url');
const auth = 'Basic '+Buffer.from('owner:'+pass).toString('base64');
const profile = join(env.AGENCY_SECRETS_DIR,'windows-domain');
const project = join(dir,'existing');
const other = join(dir,'unlisted');
let panel;
try {
  for (const d of [project,other,profile,env.AGENCY_DATA_DIR]) mkdirSync(d,{recursive:true});
  assert.throws(()=>directFolder(parse(dir).root));
  assert.throws(()=>desktopDomain(env.AGENCY_SECRETS_DIR,{},true));
  const config = {origin,projects:[{id:'one',cwd:project}]};
  writeFileSync(join(profile,'profile.json'),JSON.stringify(config));
  writeFileSync(join(profile,'owner-password'),pass);
  assert.equal(desktopDomain(env.AGENCY_SECRETS_DIR,{AGENCY_DEPLOYMENT:'vps'},true).size,0);
  const settings = {};
  assert.equal(desktopDomain(env.AGENCY_SECRETS_DIR,settings,true).get('one'),project);
  assert.equal(settings.AGENCY_PUBLIC_ORIGIN,origin);
  assert.equal(settings.AGENCY_REQUIRE_DATABASE,'1');
  if (process.platform === 'win32') {
    const seed = spawnSync(process.execPath,['--input-type=module','-e',"import './server/db.ts'"],{
      env:{...env,AGENCY_SECRETS_DIR:join(dir,'empty')},encoding:'utf8',windowsHide:true
    });
    assert.equal(seed.status,0,seed.stderr);
    const db = new DatabaseSync(join(env.AGENCY_DATA_DIR,'agency.db'));
    db.prepare('INSERT INTO workspaces(id,name,cwd,settings,created_at) VALUES (?,?,?,?,?)')
      .run('one','Sample',project,'{}',new Date().toISOString());
    db.close();
    const reserve = createServer().listen(0,'127.0.0.1');
    await once(reserve,'listening');
    env.PORT = String(reserve.address().port);
    await new Promise(done=>reserve.close(done));
    panel = spawn(process.execPath,['server/index.ts'],{env,stdio:['ignore','pipe','inherit'],windowsHide:true});
    await new Promise((done,fail)=>{
      const timer=setTimeout(()=>fail(new Error('Domain startup timeout')),20000);
      panel.once('exit',()=>{clearTimeout(timer);fail(new Error('Server exited'));});
      panel.stdout.on('data',data=>{if(String(data).includes('Shahkelid running at '+origin)){clearTimeout(timer);done();}});
    });
    const cli = spawnSync(process.execPath,['scripts/windows-domain.ts','--verify'],{env,encoding:'utf8',timeout:15000,windowsHide:true});
    assert.equal(cli.status,0,cli.stderr);
    const send=(path,method='GET',body,from=origin)=>new Promise((done,fail)=>{
      const req=request({hostname:'127.0.0.1',port:env.PORT,path,method,
        headers:{Host:host,Authorization:auth,Origin:from,'Content-Type':'application/json'}},res=>{res.resume();done(res.statusCode);});
      req.on('error',fail);
      req.end(JSON.stringify(body));
    });
    assert.equal(await send('/api/bootstrap'),200);
    assert.equal(await send('/api/workspaces/one','PUT',{name:'Test'},'https://unknown.example'),403);
    assert.equal(await send('/api/workspaces/one','PUT',{name:'Test'}),200);
    assert.equal(await send('/api/workspaces/one','PUT',{cwd:other}),400);
    assert.equal(await send('/api/workspaces','POST',{name:'Invalid',cwd:project}),400);
    assert.equal(await send('/api/workspaces','POST',{name:'Invalid',cwd:other}),400);
    assert.equal(await send('/api/workspaces','POST',{name:'New'}),200);
    const closed=once(panel,'exit');
    panel.kill();
    await closed;
    writeFileSync(join(profile,'profile.json'),JSON.stringify({origin,projects:[{id:'two',cwd:project}]}));
    const wrong=spawnSync(process.execPath,['server/index.ts'],{env,encoding:'utf8',timeout:15000,windowsHide:true});
    assert.notEqual(wrong.status,0);
    assert.match(wrong.stderr,/VPS project missing or outside/);
    console.log('Windows hostname, login, owner actions and fixed existing project paths passed.');
  }
} finally {
  if (panel && panel.exitCode===null && !panel.signalCode) {
    const closed=once(panel,'exit');
    panel.kill();
    await closed;
  }
  rmSync(dir,{recursive:true,force:true,maxRetries:3});
}
