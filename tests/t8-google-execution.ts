import assert from 'node:assert/strict';
import {writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {exec,one,workspace,now,SECRETS_DIR} from '../server/db.ts';
import {googleAccess,setGoogleEdits,googleProposal,executeGoogle} from '../server/google-execution.ts';
import {hashPayload} from '../server/tools.ts';
const id='ws_mock',cid='1234567890',c='782';
exec('INSERT INTO workspaces(id,name,cwd,settings,created_at) VALUES (?,?,?,?,?)',id,'Test',process.cwd(),JSON.stringify({currency:'EUR',google_ads_customer_id:cid,guardrails:{max_budget_change_pct:20}}),now());
const w=workspace(id)!;
const grant=(account:string)=>writeFileSync(join(SECRETS_DIR,'composio-connect-'+id+'.json'),JSON.stringify({
  id:'fixture',tokens:{access_token:'fixture',token_type:'Bearer'},client:{client_id:'fixture'},accounts:{googleads:account},redirectUri:'http://localhost/cb'
}));
grant('only');
assert.equal(googleAccess(w).on,false);
let n=0,mode='',writes=0,amount='50000000',status='ENABLED',reads=0;
const original=globalThis.fetch;
globalThis.fetch=async (url,init)=>{
  assert.equal(String(url),'https://connect.composio.dev/mcp');
  const {method,id:request,params}=JSON.parse(String(init?.body));
  if(method==='notifications/initialized') return new Response(null,{status:202});
  const reply=(result:unknown)=>Response.json({jsonrpc:'2.0',id:request,result});
  if(method==='initialize') return reply({protocolVersion:params.protocolVersion,capabilities:{tools:{}},serverInfo:{name:'mock',version:'1'}});
  const respond=(data:unknown)=>reply({content:[{type:'text',text:JSON.stringify({successful:true,data:{results:[{response:{successful:true,data}}]}})}]});
  const [{tool_slug:tool,account,arguments:args}]=params.arguments.tools;
  assert.equal(account,'only');assert.equal(args.customer_id,cid);
  if(tool==='GOOGLEADS_SEARCH_GAQL'){
    reads++;
    return respond({results:[{customer:{id:mode==='wrong'?'999':cid,currencyCode:'EUR'},campaign:{id:c,status},campaignBudget:{
      amountMicros:amount,resourceName:'customers/'+cid+'/campaignBudgets/8',period:'DAILY',explicitlyShared:mode==='shared',referenceCount:1
    }}]});
  }
  assert.equal(args.operations.length,1);
  if(args.validate_only){
    if(mode==='partial')return respond({partial_failure_error:{code:3}});
    if(mode==='rejected')return respond({success:false});
    if(mode==='off')setGoogleEdits(w,false);
    if(mode==='drift')amount='51000000';
    if(mode==='switch')grant('another');
  }else{
    writes++;
    if(tool==='GOOGLEADS_MUTATE_CAMPAIGNS')status=args.operations[0].update.status.toUpperCase();
    else if(mode!=='misread')amount=args.operations[0].update.amount_micros;
  }
  return respond({results:[{}]});
};
const make=(pause=false)=>googleProposal(w,pause?'pause_entity':'update_budget',{entity:{level:'campaign',id:c},execution:'api',
  changes:[pause?{field:'status',from:'ENABLED',to:'PAUSED'}:{field:'daily_budget',from:'50',to:'55'}]});
const task=(pause=false)=>{
 const payload=make(pause),action='act_'+(++n);
 exec("INSERT INTO actions(id,workspace_id,agent_id,department,platform,type,title,rationale,risk,payload,hash,status,created_at) VALUES (?,?,'gads-optimiser','google','google_ads',?,'Example','Example','medium',?,?,'approved',?)",action,id,pause?'pause_entity':'update_budget',JSON.stringify(payload),hashPayload(payload),now());
 const a=one('SELECT * FROM actions WHERE id=?',action);
 return ()=>executeGoogle(a,payload,run=>{
  assert.equal(one('SELECT status FROM runs WHERE id=?',run.id)?.status,run.status,'the header is told the real run and status');
 });
};
try{
 await assert.rejects(task()());
 assert.throws(()=>googleProposal(w,'update_budget',{...make(),changes:[{field:'daily_budget',from:'50',to:'90'}]}));
 for(mode of ['wrong','shared','off','switch','drift','partial','rejected']){
   setGoogleEdits(w,true);grant('only');amount='50000000';
   assert.equal((await task()()).success,false,mode);
   assert.equal(writes,0,mode);
 }
 mode='';amount='50000000';reads=0;
 const run=task();
 const pair=await Promise.allSettled([run(),run()]);
 assert.equal(pair.filter(x=>x.status==='fulfilled'&&x.value.success).length,1);
 assert.equal(writes,1);assert.equal(reads,3);assert.equal(amount,'55000000');
 assert.equal((await task(true)()).success,true);assert.equal(status,'PAUSED');
 mode='misread';amount='50000000';
 assert.equal((await task()()).success,false);
 assert.equal(one("SELECT count(*) n FROM actions WHERE status='done'").n,2);
}finally{globalThis.fetch=original;}
console.log('Google Ads isolated approval, read-back, account binding and mid-flight revocation passed.');
