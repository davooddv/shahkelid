// Check hosted mode on the current OS, with synthetic credentials and project files.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isolatedEnv } from './isolated-env.mjs';

const dir = mkdtempSync(join(tmpdir(),'aos-hosted-'));
const reserve = createServer().listen(0,'127.0.0.1');
await once(reserve,'listening');
const port = reserve.address().port;
await new Promise(resolve=>reserve.close(resolve));
const url = 'http://127.0.0.1:'+port;
const pass = randomBytes(32).toString('hex');
const env = { ...isolatedEnv(dir), PORT:String(port), AGENCY_PROJECTS_DIR:join(dir,'sites'),
  AGENCY_DEPLOYMENT:'vps', AGENCY_ADMIN_PASSWORD_FILE:join(dir,'owner') };
writeFileSync(env.AGENCY_ADMIN_PASSWORD_FILE,pass,{mode:0o600});
const headers = {authorization:'Basic '+Buffer.from('owner:'+pass).toString('base64'),origin:url,'content-type':'application/json'};
const panel = spawn(process.execPath,['server/index.ts'],{env,stdio:['ignore','pipe','inherit'],windowsHide:true});
try {
  await new Promise((resolve,reject) => {
    const timer = setTimeout(()=>reject(new Error('Hosted panel timeout')),25000);
    panel.once('exit',code=>{ clearTimeout(timer); reject(new Error('Hosted panel exited '+code)); });
    panel.stdout.on('data',data=>{if (String(data).includes('Shahkelid running')) { clearTimeout(timer); resolve(); }});
  });
  const result = spawnSync(process.execPath,['scripts/smoke-vps.ts',url],{env,encoding:'utf8',timeout:30000,windowsHide:true});
  assert.equal(result.status,0,result.stderr);
  console.log(result.stdout.trim());
  const storage = await (await fetch(url+'/api/ws/ws_main/storage',{headers})).json();
  assert.equal(storage.folder,join(env.AGENCY_PROJECTS_DIR,'ws_main'));
  assert.ok(storage.hosted && storage.present);
  const create = cwd=>fetch(url+'/api/workspaces',{headers,method:'POST',body:JSON.stringify({name:'Other',cwd})});
  for (const bad of [dir,env.AGENCY_PROJECTS_DIR,env.AGENCY_DATA_DIR,env.AGENCY_SECRETS_DIR,'relative']) assert.equal((await create(bad)).status,400);
  assert.equal((await create(storage.folder)).status,409);
  assert.equal((await create()).status,200);
  const {workspaces} = await (await fetch(url+'/api/bootstrap',{headers})).json();
  assert.equal(workspaces.length,2);
  assert.equal(workspaces[1].cwd,join(env.AGENCY_PROJECTS_DIR,workspaces[1].id));
} finally {
  if (panel.exitCode === null) {
    const closed = once(panel,'exit');
    panel.kill();
    await closed;
  }
  try {
    const noDB = spawnSync(process.execPath,['server/index.ts'],{env:{...env,AGENCY_DATA_DIR:join(dir,'missing'),AGENCY_REQUIRE_DATABASE:'1'},timeout:15000,encoding:'utf8',windowsHide:true});
    assert.notEqual(noDB.status,0);
    assert.match(noDB.stderr,/Expected an existing Shahkelid database/);
    const broken = spawnSync(process.execPath,['server/index.ts'],{env:{...env,AGENCY_PROJECTS_DIR:join(dir,'changed')},timeout:15000,encoding:'utf8',windowsHide:true});
    assert.notEqual(broken.status,0);
    assert.match(broken.stderr,/VPS project missing or outside/);
  } finally { rmSync(dir,{recursive:true,force:true,maxRetries:3}); }
}
console.log('Hosted path isolation, new business storage and incomplete restore checks passed.');
await import('./windows-domain.mjs');
