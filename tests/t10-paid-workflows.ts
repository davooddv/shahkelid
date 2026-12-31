import {calculate,compactPage,flat,selected} from '../server/ads-lab.ts';
import {providerMessage} from '../server/composio-connect.ts';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {exec,one,workspace,now,DATA_DIR,SECRETS_DIR} from '../server/db.ts';
import {agencyToolDefinitions,hashPayload} from '../server/tools.ts';
import {comparePaid,measureCopy} from '../server/paid-analysis.ts';
import {taskAgent} from '../server/registry.ts';
import {metaCreationContract,readEachRound,readingBudget} from '../server/codex-tools.ts';
import {metaExecutionSteps} from '../server/meta-execution.ts';
import {checkGoogle,googleType,setGoogleEdits,googleProposal,executeGoogle} from '../server/google-execution.ts';
import {accountNow,buildPack,eventTotals,landing,metaIdentity,namedImages} from '../server/build-pack.ts';
import {volumeRows} from '../server/keyword-planner.ts';
import {editorFile,searchOperations,validateBuild} from '../server/google-search-build.ts';
import {z} from 'zod';

assert.deepEqual(measureCopy({variants:[{text:'سلام!',limit:4}]}),[{index:0,characters:5,limit:4,over:1}]);
const prior={start:'2026-01-01',end:'2026-01-07',impressions:10000,clicks:200,spend:200,results:10,conversion_value:400,conversion:'Lead',attribution:'7d'};
const current={...prior,start:'2026-01-08',end:'2026-01-14',clicks:100,results:5};
const sample={entity:'demo',currency:'EUR',source:'fixture',tracking_trusted:true,mature_through:current.end,previous:prior,current};
const report=comparePaid(sample);
assert.equal(report.days,7);
assert.equal(report.current.cpa,40);
assert.equal(report.change_pct.cpa,100);
assert.equal(report.current.roas,2);
assert.deepEqual(report.cpa_factors,{cpm:1,inverse_ctr:2,inverse_cvr:1});
assert.throws(()=>comparePaid({...sample,current:prior}));
assert.throws(()=>comparePaid({...sample,current:{...current,end:'2026-01-15'}}));
assert.equal(comparePaid({...sample,current:{...current,results:0}}).current.cpa,null);
for(const diff of [{tracking_trusted:false},{mature_through:prior.end},{current:{...current,attribution:'1d'}}]){
 const result=comparePaid({...sample,...diff});
 assert.ok(result.warnings.length);
 assert.equal(result.change_pct.cpa,null);assert.equal(result.cpa_factors,null);
}
// ── calculations over whole reports
{
  const row=flat({campaign:{resourceName:'customers/1/campaigns/7',id:'12345678901234567890',name:'Brand'},segments:{searchTermMatchType:'EXACT'},metrics:{costMicros:'12500000',clicks:'5'}});
  assert.deepEqual(row,{campaign_id:'12345678901234567890',campaign_name:'Brand',segments_search_term_match_type:'EXACT',metrics_cost_micros:12500000,metrics_cost:12.5,metrics_clicks:5});
  const tables=[{name:'terms',rows:[{term:'blue shoes',cost:3},{term:'free shoes',cost:9},{term:'free laces',cost:4}]}];
  assert.deepEqual((await calculate(tables,"SELECT count(*) n,sum(cost) cost FROM terms WHERE term LIKE '%free%'")).rows,[{n:2,cost:13}]);
  const gaql='SELECT search_term_view.search_term, metrics.cost_micros FROM search_term_view WHERE campaign.id = 1';
  assert.deepEqual((await calculate([{name:'none',rows:[],columns:selected(gaql)}],'SELECT count(*) n,count(search_term_view_search_term) t,sum(metrics_cost) c FROM none')).rows,[{n:0,t:0,c:null}],'an empty report answers zero');
  await assert.rejects(calculate(tables,'DELETE FROM terms'),/one SQL SELECT/);
  await assert.rejects(calculate(tables,'WITH a AS (SELECT 1) DELETE FROM terms'),/SQL:/);
  await assert.rejects(calculate(tables,'SELECT missing FROM terms'),/no such column/);
  await assert.rejects(calculate([],'WITH RECURSIVE a(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM a) SELECT count(*) FROM a',900),/too long/);
  const long=compactPage(Array.from({length:3000},(_,i)=>({campaign:{id:String(i),name:'Campaign '+i}})));
  assert.ok(long.rows_on_page===3000&&long.shown!<3000&&/analyse_ads_data/.test(long.note!));
  assert.equal(providerMessage({results:[{response:{data:{message:JSON.stringify({error:{message:'Bad request',details:[{errors:[{message:"Unrecognized field 'campaign.x'."}]}]}})}}}]}),"Unrecognized field 'campaign.x'.");
  assert.doesNotMatch(providerMessage({error:'Key abcdefghijklmnopqrstuvwxyz0123456789ABCD refused at https://example.com/a?b=1'}),/abcdef|example\.com/);
}
const wsId='demo',cid='1234567890',prefix='customers/'+cid+'/';
const settings={meta_account_id:'12',currency:'EUR',google_ads_customer_id:cid,guardrails:{max_daily_budget:50}};
exec('INSERT INTO workspaces(id,name,cwd,settings,created_at) VALUES (?,?,?,?,?)',wsId,'Demo',mkdtempSync(join(DATA_DIR,'client-')),JSON.stringify(settings),now());
const w=workspace(wsId)!;
const ctx={runId:'test',wsId,mode:'work' as const,pipelineRunId:'pipe',emit:()=>{},state:{}};
for(const channel of ['meta','gads']){
  const agentId=channel+'-builder',taskPipeline=channel+'-investigate';
  const role=taskAgent(agentId,taskPipeline)!;
  assert.ok(role.skills.includes('performance-marketer')&&role.skills.includes('paid-campaign-planning'));
  assert.ok(!role.tools.scripts&&!role.tools.write);
  const names=agencyToolDefinitions({...ctx,agentId,taskPipeline}).map(t=>t.name);
  assert.ok(names.includes('compare_paid_windows')&&names.includes('save_report'));
  assert.equal(names.includes('google_ads_query'),channel==='gads');
  assert.ok(names.includes('analyse_ads_data'));
  for(const name of ['propose_action','record_metrics','save_blueprint','report_execution','save_keywords'])assert.ok(!names.includes(name));
}
// The panel prepares the review data, so the model does not spend turns on standard reading.
{
  const {compactTable,analyseAds}=await import('../server/ads-lab.ts');
  const {emptyWords,reviewWindow,reviewPack}=await import('../server/review-pack.ts');
  assert.equal(compactTable([{a:1,cost_micros:5,cost:1.23456,b:null},{a:2,cost:3,c:'x|y'}]),'a|cost|c\n1|1.2346|\n2|3|x y');
  const span=reviewWindow({alert_ignore_days:3},'google_ads',new Date('2026-12-24T10:00:00Z'));
  assert.deepEqual([span.now,span.before],[['2026-11-21','2026-12-20'],['2026-10-22','2026-11-20']]);
  assert.equal(reviewWindow({ads_timezone:'Nowhere/Bad'},'meta',new Date('2026-12-24T10:00:00Z')).today,'2026-12-24');
  const found=emptyWords([{term:'free carpet',cost:9,clicks:3,results:0},{term:'carpet shop',cost:5,clicks:1,results:1},{term:'free tiles',cost:4,clicks:1,results:0}],['free samples','carpet']);
  assert.deepEqual(found,[{word:'free',cost:13,clicks:4,terms:2,live_keywords_with_it:1},{word:'tiles',cost:4,clicks:1,terms:1,live_keywords_with_it:0}]);
  exec("INSERT INTO workspaces(id,name,cwd,settings,created_at) VALUES ('pack','Pack',?,?,?)",process.cwd(),JSON.stringify({meta_account_id:'77',currency:'EUR'}),now());
  const w=workspace('pack')!,at=reviewWindow(w.settings,'meta');
  for(let i=0;i<64;i++){const day=new Date(Date.parse(at.end)-i*86400000).toISOString().slice(0,10);
    exec("INSERT INTO ad_daily(workspace_id,platform,account,day,campaign,name,state,goal,event,currency,spend,impressions,clicks,results,value) VALUES ('pack','meta','77',?,'1','North','ACTIVE','leads','lead','EUR',10,1000,20,?,0)",day,i<30?1:2);}
  const pack=(await reviewPack(w,'meta-review'))!;
  assert.match(pack.worse!,/5\.00 to 10\.00 EUR/);
  assert.match(pack.text,/account\|All campaigns\|lead\|30\|300\|300/);
  exec("UPDATE ad_daily SET event='purchase' WHERE workspace_id='pack' AND day=?",at.end);
  const mixed=(await reviewPack(w,'meta-review'))!;
  assert.ok(!mixed.worse&&/account\|All campaigns\|several kinds, not added\|30\|300\|300\|600\|600\|30000/.test(mixed.text));
  assert.match((await reviewPack(w,'meta-review',null,true))!.text,/verify_figures/);
  exec("INSERT INTO actions(id,workspace_id,agent_id,department,platform,type,title,hash,payload,status,created_at) VALUES ('pack_wait','pack','meta-builder','meta','meta','pause_entity','Pause North','h',?,'proposed',?)",JSON.stringify({entity:{name:'North'}}),now());
  assert.match((await reviewPack(w,'meta-review'))!.text,/Still waiting for the owner.*"Pause North" \(North\)/);
  assert.doesNotMatch((await reviewPack(w,'meta-review',null,true))!.text,/Still waiting/);
  exec("DELETE FROM actions WHERE id='pack_wait'");
  const {selectFilters}=await import('../server/paid.ts');
  assert.equal(selectFilters("SELECT asset.id, metrics.clicks FROM campaign_asset WHERE campaign.id=1 AND campaign.status = 'a.b' AND metrics.clicks > 0 AND segments.date DURING LAST_30_DAYS"),
    "SELECT asset.id, metrics.clicks, campaign.id, campaign.status FROM campaign_asset WHERE campaign.id=1 AND campaign.status = 'a.b' AND metrics.clicks > 0 AND segments.date DURING LAST_30_DAYS");
  for(const q of ['SELECT campaign.id FROM campaign','SELECT campaign.id FROM campaign WHERE campaign.id = 5'])assert.equal(selectFilters(q),q);
  const many=await analyseAds(w,{sql:['SELECT COUNT(*) n FROM campaign_days','SELECT missing_one FROM campaign_days']}) as any;
  assert.equal(many.answers[0].rows,'n\n64');assert.match(many.answers[1].error,/no such column/);
  const form=(taskPipeline:string,agentId:string)=>agencyToolDefinitions({...ctx,agentId,taskPipeline} as any).map(t=>t.name);
  assert.ok(!form('meta-review','meta-builder').includes('save_keywords')&&form('meta-review','meta-builder').includes('analyse_ads_data'));
}
// A review of a clearly worse account proposes a step or argues each hold, and does not start from the last verdict.
{
  const wid='hold-demo';
  exec('INSERT INTO workspaces(id,name,cwd,settings,created_at) VALUES (?,?,?,?,?)',wid,'Hold demo',process.cwd(),'{}',now());
  for(const [pid,rid,aid,rep] of [['pr_old','run_old','gads-builder','rep_old'],['pr_new','run_new','gads-builder',null]] as const){
    exec("INSERT INTO pipeline_runs(id,workspace_id,pipeline_id,trigger,status,params,current_step,revision_done,started_at) VALUES (?,?,'gads-review','manual','running','{}',0,0,?)",pid,wid,now());
    exec("INSERT INTO runs(id,workspace_id,agent_id,pipeline_run_id,step_index,trigger,mode,status,brief,created_at) VALUES (?,?,?,?,0,'manual','work','running','{}',?)",rid,wid,aid,pid,now());
    if(rep)exec("INSERT INTO reports(id,workspace_id,run_id,pipeline_run_id,agent_id,department,kind,title,brief,summary,markdown,data,created_at) VALUES (?,?,?,?,?,'google','report','Old','Old verdict: hold','Old verdict: hold','Old verdict: hold','{}',?)",rep,wid,rid,pid,aid,now());
  }
  const run={runId:'run_new',wsId:wid,mode:'work' as const,pipelineRunId:'pr_new',agentId:'gads-builder',taskPipeline:'gads-review',emit:()=>{},state:{} as any};
  const defs=agencyToolDefinitions(run);
  const use=async(name:string,input:any)=>{const r:any=await defs.find(t=>t.name===name)!.handler(input,undefined);return {text:r.content[0].text as string,bad:!!r.isError};};
  assert.doesNotMatch((await use('list_reports',{})).text,/Old verdict/);
  assert.ok((await use('read_report',{id:'rep_old'})).bad);
  const span=(start:string,end:string,spend:number,results:number)=>({start,end,spend,impressions:20000,clicks:1000,results,attribution:'data-driven',conversion:'quote'});
  const pair=(spend:number,results:number)=>({entity:'Account',source:'Google Ads',currency:'AUD',mature_through:'2026-12-20',tracking_trusted:true,
    previous:span('2026-10-22','2026-11-20',8000,80),current:span('2026-11-21','2026-12-20',spend,results)});
  const report={title:'Review',brief:'Cost per lead rose.',markdown:'Detail'};
  await use('compare_paid_windows',pair(8000,72));
  assert.equal(run.state.worse,undefined,'a small movement does not trigger the check');
  await use('compare_paid_windows',pair(8000,50));
  const refused=await use('save_report',report);
  assert.ok(refused.bad&&/proposes nothing/.test(refused.text));
  // A refused report keeps its text, so only the wrong field is written again.
  assert.match(refused.text,/kept your markdown/);assert.equal(run.state.heldMarkdown,'Detail');
  const hold={cause:'Competitor lost 12 credits',smallest_step:'Budget of campaign 1 from 60 to 48',why_not_now:'The budget was edited three days ago and the bidding system is still settling.',act_when:'From 27 December if cost per lead stays above 200'};
  assert.ok((await use('save_report',{...report,hold:[hold]})).bad);
  const saved=await use('save_report',{...report,markdown:'same',hold:[hold,hold,hold]});assert.ok(!saved.bad,saved.text);
  assert.equal(one("SELECT markdown FROM reports WHERE run_id='run_new'")!.markdown,'Detail');
  assert.match(String((await agencyToolDefinitions({...run,state:{}}).find(t=>t.name==='save_report')!.handler({...report,markdown:'same'},undefined) as any).content[0].text),/No earlier text/);
  // Steps written as plain sentences are numbered in the order given.
  const payload=(defs.find(t=>t.name==='propose_action')!.inputSchema as any).payload;
  assert.deepEqual(payload.parse({execution:'manual',steps:['Open the campaign',{description:'Change the bid'}]}).steps,[{order:1,description:'Open the campaign'},{order:2,description:'Change the bid'}]);
  assert.equal(payload.safeParse({execution:'manual',steps:[{order:1}]}).success,false);
  assert.match((await use('read_report',{id:'rep_old'})).text,/Old verdict/);
  run.state={worse:new Map([['Account','worse']])};
  exec("INSERT INTO actions(id,workspace_id,run_id,agent_id,department,platform,type,title,payload,hash,status,created_at) VALUES ('act_hold',?,'run_new','gads-builder','google','google_ads','update_budget','Step','{}','h','proposed',?)",wid,now());
  assert.ok(!(await use('save_report',report)).bad);
  exec("DELETE FROM actions WHERE id='act_hold'");
}
for(const name of ['ads_create_creative','ads_creative_upload_media']){
  const c=metaCreationContract({name,inputSchema:{type:'object',properties:{format:{type:'string',enum:['IMAGE']}}}});
  assert.deepEqual(c?.choices.format,['IMAGE']);
}
const steps=[{order:1,tool:'ads_create_campaign',params:{ad_account_id:'12'}},
 {order:2,tool:'ads_create_ad_set',params:{ad_account_id:'12',campaign_id:'$1.id'}}];
assert.equal(metaExecutionSteps({steps},'12','create_campaign_structure').length,2);
for(const ref of ['$0.id','$2.id','$3.id','$1.image_hash']){
 steps[1].params.campaign_id=ref;
 assert.equal(metaExecutionSteps({steps},'12','create_campaign_structure').length,0);
}

writeFileSync(join(SECRETS_DIR,'composio-connect-demo.json'),JSON.stringify({
  id:'fixture',tokens:{access_token:'fixture',token_type:'Bearer'},client:{client_id:'fixture'},accounts:{googleads:'only'},redirectUri:'http://localhost/cb'
}));
setGoogleEdits(w,true);
const config={type:'search',non_political:true,daily_budget:45,landing_url:'https://demo.example/'};
exec("INSERT INTO campaigns(id,workspace_id,platform,name,config,created_at,updated_at) VALUES ('brief',?,'google_ads','Demo',?,?,?)",wsId,JSON.stringify(config),now(),now());
const build={name:'Demo',currency:'EUR',daily_budget:'45',eu_political_ads:false,locations:['2036'],languages:['1000'],
 bidding:{strategy:'MAXIMIZE_CONVERSIONS'},negatives:[{text:'jobs',match:'PHRASE'}],
 groups:[{name:'Install',keywords:[{text:'installation',match:'EXACT'}],ads:[{final_url:config.landing_url,
 headlines:['Local team','Request a quote','Plan your installation'],descriptions:['Review our work','Meet the team']}]}]};
const plan=validateBuild(build,settings);
assert.throws(()=>validateBuild({...build,status:'ENABLED'},settings));
assert.throws(()=>validateBuild({...build,daily_budget:'51'},settings));
assert.throws(()=>validateBuild({...build,currency:'USD'},settings));
assert.throws(()=>validateBuild({...build,groups:[]},settings));
const wide=searchOperations(cid,validateBuild({...build,locations:Array.from({length:127},(_,i)=>String(9000+i)),excluded_locations:['2554'],
  groups:[{...build.groups[0],ads:[{...build.groups[0].ads[0],pin_first_headline:true}]}]},settings));
assert.equal(wide.filter(o=>o.campaign_criterion_operation?.create.location).length,128,'a local business may target every suburb it serves');
assert.equal(wide.filter(o=>o.campaign_criterion_operation?.create.negative&&o.campaign_criterion_operation.create.location).length,1);
assert.deepEqual(wide.at(-1)!.ad_group_ad_operation.create.ad.responsive_search_ad.headlines.map((h:any)=>h.pinned_field),['HEADLINE_1',undefined,undefined]);
const ops=searchOperations(cid,plan);
assert.equal(ops.length,8);
assert.equal(ops[0].campaign_budget_operation.create.amount_micros,'45000000');
assert.equal(ops[5].ad_group_operation.create.campaign,ops[1].campaign_operation.create.resource_name);
assert.equal(ops[7].ad_group_ad_operation.create.ad_group,ops[5].ad_group_operation.create.resource_name);
for(const i of [1,5,6,7])assert.equal(Object.values(ops[i])[0].create.status,'PAUSED');
const spec={execution:'api',google_search:build,search_brief:'brief'};
const type='create_campaign_structure';
assert.throws(()=>googleProposal(w,type,{...spec,steps:[]}));
assert.throws(()=>googleProposal(w,type,{...spec,google_search:{...build,daily_budget:'40'}}));
const tools=agencyToolDefinitions({...ctx,agentId:'gads-builder',taskPipeline:'gads-build',campaignId:'brief'});
const proposal=tools.find(t=>t.name==='propose_action')!;
assert.ok(tools.some(t=>t.name==='measure_ad_copy'));
assert.ok(JSON.stringify(z.toJSONSchema(z.object(proposal.inputSchema),{io:'input'})).includes('google_search'));
const request=z.object(proposal.inputSchema).parse({platform:'google_ads',type,title:'Build paused Search campaign',why:'Validated demo',outcome:'Review setup',
 rationale:'Demo brief',expected_impact:'No spend',risk:'medium',priority:'important',execution:'api',payload:{google_search:build}});
const contract=metaCreationContract({name:'ads_create_campaign',description:'Creates in PAUSED state.',inputSchema:{type:'object',
 properties:{ad_account_id:{type:'string'},objective:{type:'string',enum:['OUTCOME_LEADS']}},required:['ad_account_id','objective']}})!;
const metaTools=agencyToolDefinitions({...ctx,agentId:'meta-builder',taskPipeline:'meta-build',campaignId:'brief',metaContracts:[contract]});
const proposeMeta=metaTools.find(t=>t.name==='propose_action')!;
for(const fields of [{},{objective:'INVALID'},{objective:'OUTCOME_LEADS',extra:1}]){
 const item=await proposeMeta.handler({...request,platform:'meta',payload:{steps:[{order:1,tool:contract.tool,description:'Create',params:{ad_account_id:'12',...fields}}]}},undefined);
 assert.ok(item.isError);assert.match(item.content[0].text,/Step 1/);
}
assert.equal(one('SELECT COUNT(*) n FROM actions').n,0);
const queued=await proposal.handler(request,undefined);
assert.ok(!queued.isError,JSON.stringify(queued));
const action=one('SELECT * FROM actions WHERE workspace_id=?',wsId);
assert.equal(action.status,'proposed');
const payload=JSON.parse(action.payload);
assert.equal(payload.search_brief,'brief');
exec("UPDATE campaigns SET config=? WHERE id='brief'",JSON.stringify({...config,locations:'Other'}));
await assert.rejects(executeGoogle(action,payload,()=>{}),/brief changed/);
exec("UPDATE campaigns SET config=? WHERE id='brief'",JSON.stringify(config));
assert.equal(action.hash,hashPayload(payload));
await assert.rejects(executeGoogle(action,payload,()=>{}));
let mode='',writes=0,validation=0;
const original=globalThis.fetch;
const resources=['campaignBudgets/88','campaigns/123','campaignCriteria/123~1','campaignCriteria/123~2','campaignCriteria/123~3','adGroups/12','adGroupCriteria/12~15','adGroupAds/12~90'].map(s=>prefix+s);
const customer={id:cid,currency_code:'EUR',manager:false};
globalThis.fetch=async (url,init)=>{
 assert.equal(String(url),'https://connect.composio.dev/mcp');
 const {method,id,params}=JSON.parse(String(init?.body));
 if(method==='notifications/initialized')return new Response(null,{status:202});
 const reply=(result:unknown)=>Response.json({jsonrpc:'2.0',id,result});
 if(method==='initialize')return reply({protocolVersion:params.protocolVersion,capabilities:{tools:{}},serverInfo:{name:'mock',version:'1'}});
 const respond=(data:unknown)=>reply({content:[{type:'text',text:JSON.stringify({successful:true,data:{results:[{response:{successful:true,data}}]}})}]});
 const [{tool_slug,account,arguments:args}]=params.arguments.tools;
 assert.equal(account,'only');assert.equal(args.customer_id,cid);
 if(tool_slug==='GOOGLEADS_SEARCH_GAQL'){
   const family=args.query.match(/ FROM (\w+)/)[1];
   if(family==='customer')return respond({results:[{customer:mode==='wrong'?{...customer,currency_code:'USD'}:customer}]});
   assert.ok(args.query.includes('campaign.id = 123'));
   if(family==='campaign')return respond({results:[{customer,campaign:{name:'Demo',status:'PAUSED',resource_name:resources[1],advertising_channel_type:'SEARCH'},
     campaign_budget:{resource_name:resources[0],amount_micros:'45000000',explicitly_shared:false}}]});
   return respond({results:ops.flatMap((op,i)=>{
     if(!op[family+'_operation'])return [];
     const row=structuredClone(op[family+'_operation'].create);
     if(row.campaign)row.campaign=resources[1];
     if(row.ad_group)row.ad_group=resources[5];
     if(family==='campaign_criterion')row.negative??=false;
     if(mode==='active'&&i===7)row.status='ENABLED';
     if(mode==='copy'&&i===7)row.ad.responsive_search_ad.headlines[0].text='Different';
     return [{[family]:{...row,resource_name:resources[i]}}];
   })});
 }
 assert.equal(tool_slug,'GOOGLEADS_BATCH_MUTATE');assert.deepEqual(args.mutate_operations,ops);assert.equal(args.partial_failure,false);
 if(args.validate_only){
   validation++;
   if(mode==='revoked')setGoogleEdits(w,false);
   if(mode==='invalid')return respond({partial_failure_error:{code:3,details:[{message:'Headline too long'}]}});
   return respond({});
 }
 writes++;
 return respond({mutate_operation_responses:ops.map((op,i)=>({[Object.keys(op)[0].replace('_operation','_result')]:{resource_name:resources[i]}}))});
};
try{
 const query=tools.find(t=>t.name==='google_ads_query')!;
 assert.ok((await query.handler({query:'UPDATE campaign'},undefined)).isError);
 assert.ok(!(await query.handler({query:'SELECT customer.id FROM customer'},undefined)).isError);
 // A test with Google runs the same path and never sends the write, also while applying is off.
 setGoogleEdits(w,false);
 for(mode of ['wrong','invalid','ok']){
   const tested=await checkGoogle(action,payload);
   assert.equal(tested.ok,mode==='ok',tested.summary);
   if(mode==='wrong')assert.match(tested.summary,/currency/);
   if(mode==='invalid')assert.match(tested.summary,/Headline too long/);
 }
 assert.equal(writes,0);assert.equal(validation,2);validation=0;
 for(mode of ['wrong','invalid','revoked','active','copy','ok']){
   setGoogleEdits(w,true);
   const id='act_'+mode;
   exec("INSERT INTO actions(id,workspace_id,agent_id,department,platform,type,title,rationale,risk,payload,hash,status,created_at) VALUES (?,?,'gads-builder','google','google_ads',?,'Demo','Test','medium',?,?,'approved',?)",id,wsId,type,action.payload,action.hash,now());
   const a=one('SELECT * FROM actions WHERE id=?',id);
   const result=await executeGoogle(a,payload,()=>{});
   assert.equal(result.success,mode==='ok',mode+' '+result.summary);
   if(mode==='ok'||mode==='active'||mode==='copy')assert.deepEqual(JSON.parse(one('SELECT result FROM actions WHERE id=?',id).result).platform_ids,['123']);
   else assert.equal(writes,0);
   await assert.rejects(executeGoogle(a,payload,()=>{}));
 }
 assert.equal(writes,3);assert.equal(validation,5);
}finally{globalThis.fetch=original;}
// The agent sends one typed build. The panel writes the Editor file and decides whether one click is possible.
{
  const editor=editorFile(plan),rows=editor.split('\r\n');
  assert.match(rows[0],/^\ufeffCampaign,Campaign Type,/);assert.ok(rows.some(r=>r.includes('Campaign Negative Phrase')));
  assert.equal(rows.filter(r=>/Paused/.test(r)).length,4);assert.doesNotMatch(editor,/Enabled/);
  assert.equal(editorFile({...plan,name:'A, "B"'}).split('\r\n')[1].startsWith('"A, "'+'"B"'+'"",'),true);
  const send=async(change:any)=>{exec("DELETE FROM actions");const r=await proposal.handler({...request,...change},undefined);assert.ok(!r.isError,JSON.stringify(r));const a=one('SELECT * FROM actions');return JSON.parse(a.payload);};
  setGoogleEdits(w,false);
  const oneClick=await send({});
  assert.equal(oneClick.execution,'api');assert.match(readFileSync(join(w.cwd,oneClick.files[0]),'utf8'),/Demo/);
  assert.match((await send({payload:{google_search:{...build,name:'Password Manager - Token Search'}}})).files[0],/-search-[0-9a-f]{8}-editor\.csv$/,'a product name never blocks the build');
  exec("UPDATE campaigns SET config=? WHERE id='brief'",JSON.stringify({...config,non_political:undefined}));
  const {eu_political_ads:_eu,...undeclared}=build;
  const byHand=await send({payload:{google_search:undeclared}});
  assert.equal(byHand.execution,'manual');assert.equal(byHand.steps.length,3);assert.ok(byHand.google_search&&byHand.files.length===1&&!byHand.google_binding);
  assert.doesNotMatch(readFileSync(join(w.cwd,byHand.files[0]),'utf8'),/political/);
  assert.ok((await proposal.handler({...request,payload:{google_search:{...undeclared,daily_budget:'44'}}},undefined)).isError,'a build that differs from the brief is still refused');
  assert.ok(tools.some(t=>t.name==='keyword_volumes'));
  exec("INSERT INTO pipeline_runs(id,workspace_id,pipeline_id,trigger,status,started_at) VALUES('pr_edit',?,'gads-edit','manual','running',?)",wsId,now());
  const editing=agencyToolDefinitions({...ctx,agentId:'gads-builder',taskPipeline:'gads-edit',pipelineRunId:'pr_edit'}).find(t=>t.name==='propose_action')!;
  exec('DELETE FROM actions');
  const edit=await editing.handler({...request,type:'negative_keywords',title:'Add one negative keyword',expect:'Fewer clicks from job seekers.',measure:{name:'Clicks on jobs terms',current_value:'12',date_range:'last 30 days',source:'Google Ads',direction:'down'},review_on:new Date(Date.now()+30*86400000).toISOString().slice(0,10),reverse_if:'Leads fall.',payload:{entity:{level:'campaign',id:'101'},google_edit:{kind:'add_negatives',campaign:'101',items:[{text:'jobs',match:'PHRASE'}]}}},undefined);
  assert.ok(!edit.isError,JSON.stringify(edit));
  const ready=one('SELECT * FROM actions');
  assert.equal(ready.type,'add_negative_keywords','the edit itself decides the action type');
  assert.equal(googleType({entity:{level:'campaign',id:'1'},changes:[{field:'daily_budget',from:'60',to:'66'}]}),'update_budget');
  assert.equal(googleType({entity:{level:'campaign',id:'1'},changes:[{field:'status',from:'ENABLED',to:'PAUSED'}]}),'pause_entity');
  assert.equal(googleType({entity:{level:'campaign',id:'1'},changes:[{field:'name',from:'a',to:'b'}]}),null);
  assert.equal(JSON.parse(ready.payload).execution,'api','one edit is prepared for one click while applying is off');
  await assert.rejects(executeGoogle({...ready,status:'approved'},JSON.parse(ready.payload),()=>{}),/off|enable/i,'and still cannot be applied');
}
{
  assert.deepEqual(readEachRound([{name:'get_context'},{name:'meta-ads__ads_get_ad_entities'}]).map(t=>t.name),['get_context'],'a large connector never uses up the reading budget by being connected');
  let at=0;const b=readingBudget(20_000,()=>at);
  b.started(36_000);
  const round=(names:string[],added=0)=>{at+=5000;const r=names.map(n=>b.begin(n));const h=names.map(()=>b.end(added));return [r,h];};
  assert.deepEqual(round(['google_ads_query','read_report'])[0],[null,null]);
  assert.equal(b.spent().rounds,1,'calls sent together are one round');
  assert.match(round(['google_ads_query'],3600)[1].join(''),/More than half/);
  const [late]=round(['gsc_query','propose_action','save_report']);
  assert.match(late[0]!,/budget of this run is used/);assert.deepEqual(late.slice(1),[null,null],'finishing always stays possible');
}
assert.deepEqual(volumeRows([{text:'a',keyword_metrics:{avg_monthly_searches:'90',low_top_of_page_bid_micros:'1500000'}},{text:'b'}],'keyword_metrics').map(r=>[r.monthly,r.top_bid_low]),[['90',1.5],[null,null]]);
{
  assert.deepEqual(namedImages('Use Shop-Front_V3.png and «عکس-۲.jpg», not notes.txt or https://a.example/x'),['Shop-Front_V3.png','عکس-۲.jpg']);
  const identity=metaIdentity({pages:{pages:[{page_id:'1',page_name:'Fictional shop',leadgen_tos_accepted:true}]},
    instagram:{ig_accounts:'[{"id":17841400000000001,"username":"fictional","profile_picture_url":"https://cdn.example/x?sig=secret","page_id":1}]'},
    datasets:{datasets:[{dataset_id:'9',name:'Old',is_active:true,last_fired_time:'1969-12-31T16:00:00-0800'}]},images:[{ad_images:[{hash:'ab',name:'a.png',status:'ACTIVE',original_width:1080,original_height:1350}]},null]});
  assert.equal(identity.instagram_accounts[0].instagram_user_id,'17841400000000001','a long ID keeps every digit');
  assert.equal(identity.datasets[0].last_event,'never');assert.equal(identity.images[0].image_hash,'ab');
  assert.doesNotMatch(JSON.stringify(identity),/secret|cdn/,'signed picture addresses stay out of the prompt');
  assert.deepEqual(eventTotals({stats:[{data:[{value:'PageView',count:2}]},{data:[{value:'Lead',count:1},{value:'PageView',count:3}]}]}),{PageView:5,Lead:1});assert.equal(eventTotals(null),null);
  const current=accountNow({ad_entities:'[{"id":"11","name":"Live","effective_status":"ACTIVE","daily_budget":{"value":"9","formatted":"€9.00"}},{"id":"12","name":"Old","effective_status":"PAUSED"}]'},{ad_entities:[{id:'21',name:'Set',campaign_id:'11',effective_status:'ACTIVE'},{id:'22',name:'Old set',campaign_id:'12'}]});
  assert.deepEqual([current[0].daily_budget,current[0].ad_sets!.map(s=>s.id),'ad_sets' in current[1]],['€9.00',['21'],false]);
  assert.match(landing({url:'https://shop.example/guide',text:'From $10',links:[{}]},'https://shop.example/offer').redirects!,/opens https:\/\/shop\.example\/guide/);
  assert.equal('redirects' in landing({url:'https://shop.example/offer/'},'https://shop.example/offer?utm_source=x'),false);
  exec("INSERT INTO campaigns(id,workspace_id,platform,name,status,config,created_at,updated_at) VALUES('cmp_pack',?,'meta','Fictional','draft',?,?,?)",wsId,JSON.stringify({landing_url:'https://fictional-shop.com/offer'}),now(),now());
  const w=workspace(wsId)!,signal=AbortSignal.timeout(5000);
  const good=await buildPack(w,'meta-build','cmp_pack','Use a.png',signal,{page:async()=>({url:'https://shop.example/offer',text:'From $10 per m2'}) as any,meta:async()=>({ad_account_id:'1',...identity})});
  assert.match(good,/From \$10 per m2/);assert.match(good,/"image_hash":"ab"/);
  const offline=await buildPack(w,'meta-build','cmp_pack','',signal,{page:async()=>{throw Error('HTTP 503')},meta:async()=>null});
  assert.match(offline,/could not open[\s\S]*HTTP 503[\s\S]*do not state its prices/);assert.match(offline,/Not read by the panel/);
  assert.equal(await buildPack(w,'meta-review','cmp_pack','',signal),'','other work is left as it was');
  exec("DELETE FROM campaigns WHERE id='cmp_pack'");
}
console.log('Scoped investigations, Meta dependencies and approved Search builds passed.');
