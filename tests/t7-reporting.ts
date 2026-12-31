import assert from 'node:assert/strict';
import { join } from 'node:path';
import { writeFileSync } from 'node:fs';
import { SECRETS_DIR,exec,now,one } from '../server/db.ts';
import { AGENTS } from '../server/registry.ts';
import { agentMemory,memoryBlock,knewFor } from '../server/trust.ts';
import { agentJournal, reportingData, reportProfile, saveCohorts, performanceSummary } from '../server/reporting.ts';
import { qualityStats,parseLeadDetails,parseCohorts,summarize } from '../server/performance.ts';
import { crmAction,crmIdentity,crmStatus } from '../server/crm.ts';
import { quickSetup } from '../server/connection-setup.ts';

const id='ws_test', other='ws_quiet', agent='meta-builder',time=now(),day='2026-01-01';
for (const [run,w,owner,status,mode] of [
  ['own',id,agent,'succeeded','work'],['team',id,'meta-manager','succeeded','work'],
  ['test',id,agent,'succeeded','test'],['failed',id,agent,'failed','work'],
  ['outside',other,agent,'succeeded','work'],['outside-review',other,'meta-manager','succeeded','work']
]){
  exec("INSERT INTO runs(id,workspace_id,agent_id,pipeline_run_id,trigger,mode,status,started_at,created_at) VALUES (?,?,?,'shared','manual',?,?,?,?)",run,w,owner,mode,status,time,time);
  exec("INSERT INTO reports(id,workspace_id,run_id,pipeline_run_id,agent_id,department,title,summary,markdown,created_at) VALUES (?,?,?,'shared',?,'meta',?,?,'body',?)",'rep_'+run,w,run,owner,'Title '+run,'Evidence '+run,time);
}
exec("INSERT INTO agent_scores(id,workspace_id,agent_id,reviewer_agent_id,score,note,created_at) VALUES ('score',?,?,'meta-manager',90,'Check the source',?)",id,agent,time);
exec("INSERT INTO working_notes(id,workspace_id,agent_id,note,created_at) VALUES ('note',?,?,'Only here',?)",id,agent,time);
const memory=agentMemory(id,agent);
assert.deepEqual(memory.own.map(r=>r.id),['rep_own']);
assert.equal(memory.review?.id,'rep_team');
assert.equal(memory.feedback[0].score,90);
assert.match(memoryBlock(id,agent),/Evidence own/);
assert.match(memoryBlock(id,agent),/Evidence team/);
assert.doesNotMatch(memoryBlock(id,agent),/Evidence outside|Evidence failed|Evidence test/);
assert.doesNotMatch(memoryBlock(other,agent),/Only here|Check the source|Evidence own/);
assert.doesNotMatch(memoryBlock(id,agent,true),/Evidence own|Evidence team/);
assert.equal(agentJournal(id,agent).jobs.length,2);
assert.equal(agentJournal(id,agent).reports.length,2);
assert.equal((await reportingData(id)).agents.find(a=>a.id===agent)?.reports,2);
assert.ok(agentJournal(id,agent).reports.every(r=>!r.id.includes('outside')));
assert.equal((await reportingData(id)).agents.length,AGENTS.length);
assert.equal((await reportingData(id)).agents.find(a=>a.id===agent)?.failed,1);
assert.throws(()=>agentJournal(id,'typo'));
for (const role of ['meta-analyst','creative-scout']) {
  exec("INSERT INTO runs(id,workspace_id,agent_id,trigger,mode,status,started_at,created_at) VALUES (?,?,?,'manual','work','succeeded',?,?)",role,id,role,time,time);
  exec("INSERT INTO reports(id,workspace_id,run_id,agent_id,department,title,summary,markdown,created_at) VALUES (?,?,?,?,'meta',?,?,'body',?)",'rep_'+role,id,role,role,role,role,time);
}
assert.equal(agentJournal(id,'creative-scout').reports.length,1);
assert.deepEqual((await reportingData(id)).archived.map(r=>r.id),['creative-scout']);
assert.equal((await reportingData(other)).archived.length,0);
assert.match(memoryBlock(id,agent),/Predecessor Meta Performance Analyst/);
assert.doesNotMatch(memoryBlock(id,agent),/creative-scout/);
assert.equal(reportProfile.safeParse({days:30,metric:'sales',target:-1}).success,false);
assert.equal(reportProfile.safeParse({days:90,metric:'revenue',target:200}).success,true);
const rows=parseCohorts('date,channel,leads,sales,revenue\n2026-01-01,meta,8,2,250\n2026-01-01,offline,9,3,750');
const detail=parseLeadDetails('date,channel,stage,value,won_on,postcode\n2026-01-01,meta,won,150,2026-01-03,1234\n2026-01-01,meta,quoted,25,,');
saveCohorts(id,'EUR',{currency:'EUR',rows:detail});
assert.equal((await reportingData(id)).cohorts[0].details[0].value,150);
assert.deepEqual(qualityStats((await reportingData(id)),day,day,'meta',['won']),{qualified:1,rate:.5,median:2});
assert.equal(qualityStats((await reportingData(id)),day,day,'meta',['quoted','won']).qualified,2);
assert.equal(qualityStats((await reportingData(id)),day,day,'meta',[]).qualified,null);
assert.equal((await reportingData(other)).cohorts.length,0);
assert.throws(()=>saveCohorts(id,'EUR',{currency:'EUR',rows:[{...detail[0],sales:0}]}));
assert.throws(()=>parseLeadDetails('date,channel,stage,value,won_on,postcode\n2026-01-01,meta,won,150,2025-01-01,1234'));
assert.equal(quickSetup('راه‌اندازی بیزینس')?.target,'directory');
assert.equal(quickSetup('Connect ExampleShop')?.target,'directory');
const batch={currency:'EUR',rows};
saveCohorts(id,'EUR',batch);
saveCohorts(id,'EUR',batch);
assert.equal((await reportingData(id)).cohorts.length,2);
assert.ok((await reportingData(id)).cohorts.every(r=>!r.details));
assert.equal((await reportingData(other)).cohorts.length,0);
for(const invalid of [{...batch,currency:'USD'},{...batch,rows:[...rows,rows[0]]},{...batch,rows:[{...rows[0],sales:42}]},{...batch,rows:[{...rows[0],day:'2026-02-31'}]}]) assert.throws(()=>saveCohorts(id,'EUR',invalid));
assert.throws(()=>parseCohorts('email,revenue\nfixture,1'));
exec("INSERT INTO metric_daily VALUES (?,'meta',?,'spend',80)",id,day);
exec("INSERT INTO metric_daily VALUES (?,'meta',?,'results',10)",id,day);
let saved=await reportingData(id);
const agg=(end=day,cur='EUR')=>summarize(saved,day,end,'all',cur);
assert.deepEqual(agg().metrics,{spend:80,results:10,platformCost:8,leads:17,sales:5,revenue:1000,roas:250/80,cpl:10,close:5/17,average:200,organic:null,impressions:null,clicks:null,ctr:null,cpc:null});
const report=performanceSummary({id,settings:{currency:'EUR',report_profile:{metric:'sales',target:3,days:7}}});
assert.match(report,/Paid ROAS 3\.13×/);
assert.match(report,/Insufficient coverage/);
assert.match(performanceSummary({id:other,settings:{}}),/No daily/);
assert.equal(agg('2026-01-02').coverageFor('sales'),'');
assert.equal(agg(day,'USD').metrics.roas,null);
exec("INSERT INTO metric_daily VALUES (?,'google_ads',?,'cost',90)",id,day);
saved=await reportingData(id);
assert.equal(agg().metrics.roas,null);
assert.equal(agg().metrics.cpl,null);
assert.equal(quickSetup('Connect GoHighLevel')?.crm,'highlevel_mcp');
assert.equal(quickSetup('سی آر ام هاب اسپات رو وصل کن')?.crm,'hubspot');
assert.equal(quickSetup('Salesforce رو وصل کن')?.crm,'salesforce');
assert.equal(quickSetup('CRM رو وصل کن')?.target,'crm');
assert.equal(quickSetup('Analyze CRM sales'),null);
assert.throws(()=>crmIdentity('highlevel_mcp',{pipelines:[]}));
assert.throws(()=>crmIdentity('highlevel_mcp',{pipelines:[{id:'p',name:'A',locationId:'a'},{id:'r',name:'B',locationId:'b'}]}));
assert.equal(crmIdentity('hubspot',{portalId:44}),'HubSpot · 44');
assert.match(crmIdentity('salesforce',{records:[{Name:'Studio',Id:'abc'}]}),/Studio/);
const provider='highlevel_mcp';
await assert.rejects(crmAction(id,{provider,action:'list'}));
for (const w of [id,other]) writeFileSync(join(SECRETS_DIR,'composio-connect-'+w+'.json'),JSON.stringify({
  id:'fixture',tokens:{access_token:'fixture',token_type:'Bearer'},client:{client_id:'fixture'},accounts:{},redirectUri:'http://localhost/cb'
}));
const original=globalThis.fetch;
let name='Sample pipeline',reads=0;
globalThis.fetch=async (url,init)=>{
  assert.equal(String(url),'https://connect.composio.dev/mcp');
  const {method,id,params}=JSON.parse(String(init?.body));
  if(method==='notifications/initialized') return new Response(null,{status:202});
  const reply=(result:unknown)=>Response.json({jsonrpc:'2.0',id,result});
  if(method==='initialize') return reply({protocolVersion:params.protocolVersion,capabilities:{tools:{}},serverInfo:{name:'mock',version:'1'}});
  const respond=(data:unknown)=>reply({content:[{type:'text',text:JSON.stringify({successful:true,data})}]});
  if(params.name==='COMPOSIO_MANAGE_CONNECTIONS'){
    return respond({results:{[provider]:{accounts:[{id:'accountA',alias:'One',status:'ACTIVE'},{id:'accountB',alias:'Two',status:'active'}]}}});
  }
  assert.equal(params.name,'COMPOSIO_MULTI_EXECUTE_TOOL');
  assert.deepEqual(params.arguments.tools,[{tool_slug:'HIGHLEVEL_MCP_OPPORTUNITIES_GET_PIPELINES',arguments:{},account:'accountB'}]);
  reads++;
  return respond({results:[{response:{successful:true,data:{pipelines:[{id:'example',name}]}}}]});
};
try{
  const request=(args:any,w=id)=>crmAction(w,{provider,...args});
  const list=await request({action:'list'});
  const ref=list.accounts[1].ref;
  await assert.rejects(request({action:'check',ref},other));
  await assert.rejects(request({action:'check',provider:'unknown',ref}));
  const checked=await request({action:'check',ref});
  assert.equal(crmStatus(id).binding,null);
  name='Changed';
  await assert.rejects(request({action:'bind',ref,proof:checked.proof}));
  name='Sample pipeline';
  await request({action:'bind',ref,proof:checked.proof});
  assert.equal(crmStatus(id).binding?.identity,name);
  assert.equal(crmStatus(other).binding,null);
  assert.equal(reads,3);
  assert.equal(one('SELECT count(*) n FROM actions').n,0);
  await request({action:'unlink'});
  assert.equal(crmStatus(id).binding,null);
}finally{globalThis.fetch=original;}
console.log('Business goals, agent reports, memory isolation, paid attribution and CRM consent passed.');
