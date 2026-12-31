import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { DATA_DIR, exec, one, workspace, now } from '../server/db.ts';
import { duePaidReads, normalizeCampaigns, paidBoard, paidSummary, setPaidWatch, syncPaid } from '../server/paid.ts';
import { saveMetaAccess } from '../server/meta-access.ts';
import { requireProject } from '../server/storage.ts';
import { reportPaidWatch } from '../server/desk.ts';

const google = { customer:{id:'1234567890',currencyCode:'USD'}, campaign:{id:'902',name:'Search',status:'ENABLED'},
  metrics:{costMicros:'2200000',impressions:'158',clicks:'7',conversions:2.5} };
assert.equal(normalizeCampaigns([google],'google_ads','1234567890')[0].spend,2.2);
assert.throws(() => normalizeCampaigns([google],'google_ads','1234567899'),/mismatch/);
assert.throws(() => normalizeCampaigns([google,google],'google_ads','1234567890'),/complete/);
const row = { id:'9007199254740993000', name:'Spring', effective_status:'ACTIVE',amount_spent:'35.60',results:0,account_id:'12345' };
assert.equal(normalizeCampaigns([{...row,results:'-'}],'meta','12345')[0].results,null);
assert.throws(() => normalizeCampaigns([{...row,id:Number(row.id)}],'meta','12345'),/complete/);
const nested = { ...row, amount_spent: {value:'12.75',unit:'CAD'}, impressions:'240',link_click:'12',
  results: {indicator:'actions:lead',values:[{attribution_windows:['default'],value:'3'}]} };
const [decoded] = normalizeCampaigns([nested],'meta','12345');
assert.deepEqual([decoded.spend,decoded.currency,decoded.results,decoded.result_type,decoded.clicks],[12.75,'CAD',3,'actions:lead',12]);
const resultOf = (results:any) => normalizeCampaigns([{...nested,results}],'meta','12345')[0].results;
assert.equal(resultOf({value:'Not available'}),null);
assert.equal(resultOf({values:[{value:'0'}]}),0);
assert.equal(resultOf({values:[{value:'2'},{value:'4'}]}),null);
assert.equal(resultOf({values:[{value:'2'},...nested.results.values]}),3);
assert.throws(()=>normalizeCampaigns([{...nested,account_currency:'EUR'}],'meta','12345'),/complete/);

const root = dirname(DATA_DIR);
const projects = join(root,'sites');
const folder = join(projects,'a');
const other = join(projects,'b');
for (const p of [folder,other]) mkdirSync(p,{recursive:true});
requireProject(projects,folder);
for (const bad of [projects,DATA_DIR,join(folder,'absent')]) assert.throws(() => requireProject(projects,bad));
const first = 'ws_test';
const current = () => workspace(first)!;
const url = 'http://127.0.0.1:8765/mcp';
const config = {meta_account_id:'act_12345',google_ads_customer_id:'123-456-7890',
  connectors:['meta-ads','google-ads'].map(name=>({name,type:'http',url}))};
exec('UPDATE workspaces SET cwd=?,settings=? WHERE id=?',folder,JSON.stringify(config),first);
exec('UPDATE workspaces SET cwd=?,settings=? WHERE id=?',other,JSON.stringify(config),'ws_quiet');
const original = globalThis.fetch;
let calls = 0;
let payload: any = {data:[row]};
globalThis.fetch = async (input,init) => {
  assert.equal(String(input),url);
  const {method,id,params} = JSON.parse(String(init?.body));
  const reply = (result:any) => Response.json({jsonrpc:'2.0',id,result});
  if (method === 'initialize') return reply({protocolVersion:params.protocolVersion,capabilities:{tools:{}},serverInfo:{name:'mock',version:'1'}});
  if (method === 'notifications/initialized') return new Response(null,{status:202});
  if (method === 'tools/list') return reply({ tools:['ads_get_ad_entities','search_search'].map(name=>({name,inputSchema:{type:'object'}})) });
  assert.equal(method,'tools/call');
  calls++;
  if (params.name === 'search_search') {
    assert.equal(params.arguments.customer_id,'1234567890');
    assert.match(params.arguments.query,/FROM campaign .*LAST_7_DAYS/);
    return reply({structuredContent:{results:[google]},content:[]});
  }
  assert.equal(params.name,'ads_get_ad_entities');
  assert.equal(params.arguments.ad_account_id,'12345');
  assert.equal(params.arguments.level,'campaign');
  return reply({content:[{type:'text',text:JSON.stringify(payload)}]});
};
try {
  assert.throws(()=> setPaidWatch(current(),'meta',true),/Refresh/);
  const refresh = () => syncPaid(current(),'meta');
  await Promise.all([refresh(),refresh()]);
  assert.equal(calls,1);
  const initial = paidBoard(current(),'meta').snapshot!;
  assert.equal(initial.rows[0].id,row.id);
  assert.match(paidSummary(current(),'meta',true),/صفر/);
  payload = { ad_entities: JSON.stringify([nested]) };
  await refresh();
  const snap = paidBoard(current(),'meta').snapshot!;
  assert.equal(snap.rows[0].id,row.id);
  assert.deepEqual(snap.rows[0],decoded);
  assert.equal(paidBoard(workspace('ws_quiet')!,'meta').snapshot,null);
  assert.equal(paidBoard({...current(),settings:{...config,meta_account_id:'98765'}},'meta').snapshot,null);
  await syncPaid(current(),'google_ads');
  assert.equal(paidBoard(current(),'google_ads').snapshot!.rows[0].results,2.5);
  for (const bad of [{ad_entities:'[{'},{ad_entities:'{}'},{data:[row],paging:{next:'more'}},{data:[{...row,account_id:'12346'}]},{failure:true},{data:[row,row]}]) {
    payload = bad;
    await assert.rejects(refresh());
    assert.deepEqual(paidBoard(current(),'meta').snapshot,snap);
  }
  setPaidWatch(current(),'meta',true);
  exec("UPDATE paid_watches SET next_at='2000-01-01'");
  const before = calls;
  await Promise.all([duePaidReads(reportPaidWatch),duePaidReads(reportPaidWatch)]);
  assert.equal(calls,before+1);
  assert.ok(paidBoard(current(),'meta').watch.last_error);
  payload = {data:[row]};
  exec("UPDATE paid_watches SET next_at='2000-01-01'");
  await duePaidReads(reportPaidWatch);
  assert.equal(paidBoard(current(),'meta').watch.last_error,null);
  assert.equal(one("SELECT count(*) n FROM desk_messages WHERE thread_id='desk_activity_ws_test'").n,2);
  saveMetaAccess(first,null,{read:false});
  assert.equal(paidBoard(current(),'meta').snapshot,null);
  await assert.rejects(refresh(),/read connection/);
  assert.equal(one('SELECT count(*) n FROM actions').n,0);
} finally { globalThis.fetch = original; }

const asset = join(DATA_DIR,'art.png');
const privateFile = join(folder,'.env');
writeFileSync(privateFile,'example');
exec("INSERT INTO assets (id,workspace_id,platform,name,local_path,created_at) VALUES ('item',?,'meta','fixture',?,?)",first,asset,now());
exec("INSERT INTO schedules (id,workspace_id,pipeline_id,every_days,enabled) VALUES ('test',?,'meta-pulse',1,1)",first);
const stage = (name:string) => spawnSync(process.execPath,['scripts/ubuntu-storage.ts','--stage',join(root,name)],{encoding:'utf8'});
assert.notEqual(stage('missing').status,0);
writeFileSync(asset,'sample');
saveMetaAccess(first,null,{write:true});
exec("INSERT INTO kv(key,value) VALUES ('approved_google_writes_ws_test','true')");
const copy = stage('new');
assert.equal(copy.status,0,copy.stderr);
assert.notEqual(stage('new').status,0);
assert.equal(current().cwd,folder);
assert.equal(one("SELECT enabled FROM schedules WHERE id='test'").enabled,1);
assert.ok(paidBoard(current(),'meta').watch);
const plan = JSON.parse(readFileSync(join(root,'new','transfer.json'),'utf8'));
assert.equal(plan.projects[0].external,1);
assert.equal(plan.projects[0].privateFiles,true);
assert.equal(JSON.stringify(plan).includes('example'),false);
const target = new DatabaseSync(join(root,'new','agency.db'),{readOnly:true});
assert.equal(target.prepare("SELECT cwd FROM workspaces WHERE id='ws_test'").get()?.cwd,'/srv/agency-os/projects/ws_test');
assert.equal(target.prepare("SELECT local_path FROM assets WHERE id='item'").get()?.local_path,'/var/lib/agency-os/data/art.png');
assert.equal(target.prepare("SELECT can_write FROM meta_access WHERE workspace_id='ws_test' AND agent_id=''").get()?.can_write,0);
assert.equal(target.prepare("SELECT * FROM kv WHERE key='approved_google_writes_ws_test'").get(),undefined);
assert.equal(one("SELECT can_write FROM meta_access WHERE workspace_id='ws_test' AND agent_id=''").can_write,1);
assert.equal(target.prepare("SELECT enabled FROM schedules WHERE id='test'").get()?.enabled,0);
assert.equal(target.prepare('SELECT count(*) n FROM paid_watches').get()?.n,0);
assert.equal(target.prepare('SELECT count(*) n FROM desk_messages').get()?.n,2);
target.close();
setPaidWatch(current(),'meta',false);
console.log('Paid reads, watch isolation, storage mapping and staged backup passed.');
