import assert from 'node:assert/strict';
import {workspace,exec,now} from '../server/db.ts';
import {decisions,importCampaignRows,columns} from '../server/campaign-results.ts';
import {metaBrief,recheckMeta} from '../server/meta-brief.ts';
import {validateFormat,formatOperations} from '../server/google-formats.ts';
import {createCampaign} from '../server/google-search-build.ts';
import {executeKeywords,validateKeywords} from '../server/google-keywords.ts';
import {workConnection} from '../server/agency-models.ts';
import {decisionResults} from '../server/reporting.ts';
import '../server/trust.ts';
import {pairedEvidence,spendGaps} from '../shared/paid-comparison.ts';
import {attachConversions,daysFor} from '../server/live-ads.ts';
import {shift} from '../server/performance.ts';
import {cleanFields,missingEssentials} from '../server/fields.ts';

const id='ws_test',cid='1234567890',root='customers/'+cid+'/';
const settings={currency:'EUR',google_ads_customer_id:cid,meta_account_id:'act_111',meta_lag_days:'2',guardrails:{max_daily_budget:50}};
exec('UPDATE workspaces SET settings=? WHERE id=?',JSON.stringify(settings),id);
const w=workspace(id)!;
const prefs={agency_model:{provider:'auto'},ads_reviewer:'claude'};
assert.equal(workConnection(prefs,'gads-manager').provider,'claude');
assert.equal(workConnection(prefs,'meta-manager').provider,'claude');
assert.equal(workConnection(prefs,'executor').provider,'auto');
assert.equal(workConnection(prefs,'meta-builder').provider,'auto');
exec("INSERT INTO runs(id,workspace_id,agent_id,trigger,mode,status,model,created_at) VALUES ('source',?,'meta-builder','manual','work','succeeded','demo-model',?)",id,now());
exec("INSERT INTO actions(id,workspace_id,agent_id,department,platform,type,title,hash,status,run_id,review_on,created_at) VALUES ('test1',?,'meta-builder','meta','meta','update_budget','Test','demo','done','source','2026-03-15',?)",id,now());
for(const verdict of ['too_early','kept'])exec("INSERT INTO action_outcomes(id,workspace_id,action_id,agent_id,verdict,created_at) VALUES (?,?,'test1','meta-manager',?,?)",verdict,id,verdict,now());
assert.equal(decisionResults(id)[0].kept,1);
assert.equal(decisionResults(id)[0].applied,1);
assert.equal(decisionResults('ws_quiet').length,0);
const c={id:'111',campaign:'111',name:'Test',campaignName:'Test',goal:'leads' as const,state:'ACTIVE',currency:'EUR',event:'Lead',spend:100,clicks:100,impressions:10000,results:20,leads:20,value:null,messages:null,purchases:null};
const read={at:now(),via:'test',period:'2026-03-08 – 2026-03-14 · UTC',priorPeriod:'2026-03-01 – 2026-03-07',campaigns:[c],previous:[{...c,results:10}],ads:[],adsIncomplete:false};
const lines=Array.from({length:14},(_,i)=>[shift('2026-03-01',i),'meta','111','111','EUR',4,3,2,i<7?50:20,1].join(','));
const csv=[columns,...lines].join('\n');
assert.equal(daysFor(90),90);
const quarter={...read,period:'2026-01-01 – 2026-03-31 · UTC',priorPeriod:'2025-10-03 – 2025-12-31'};
assert.equal(decisions(w,'meta',quarter,90)?.dates.matched,true);
const segment=(key:string,n:number)=>({customer:{id:cid},campaign:{id:c.id},segments:{conversionActionCategory:key},metrics:{conversions:n}});
const delivered={...c,results:7.5};
attachConversions([delivered],[segment('REQUEST_QUOTE',6.5),segment('PHONE_CALL_LEAD',1)],cid);
assert.deepEqual(delivered.conversionMix,{REQUEST_QUOTE:6.5,PHONE_CALL_LEAD:1});
for(const rejected of [[segment('REQUEST_QUOTE',6.5)],[segment('PHONE_CALL_LEAD',2),segment('PHONE_CALL_LEAD',5.5)],[{...segment('REQUEST_QUOTE',7.5),customer:{id:'999'}}]]){
  const row={...c,results:7.5};
  attachConversions([row],rejected,cid);
  assert.equal(row.conversionMix,undefined);
}
const current=[{...c,results:4,clicks:60},{...c,id:'222',results:11},{...c,id:'333'}];
const prior=current.map(r=>({...r,results:r.id==='333'?null:10,clicks:100}));
const paired={...read,campaigns:current,previous:prior,ads:[{...c,spend:85}]};
const matched=pairedEvidence('meta',paired)[0];
assert.equal(matched.matched,2);
assert.equal(matched.before.results,20);
assert.equal(matched.after.results,15);
assert.equal(matched.largestLoss?.id,c.id);
assert.equal(matched.largestLoss?.shareOfNetLoss,1.2);
assert.ok(Math.abs(matched.largestLoss!.clickContribution!+matched.largestLoss!.rateContribution!+6)<1e-8);
assert.equal(spendGaps(paired)[0].gap,15);
assert.equal(spendGaps({...paired,ads:[]}).length,0);
assert.deepEqual(pairedEvidence('meta',{...paired,accountMismatch:true}),[]);
const mixed=current.slice(0,2).map((v,i)=>({...v,event:'goal'+i,conversionMix:{REQUEST_QUOTE:v.results}}));
assert.equal(pairedEvidence('google_ads',{...read,campaigns:mixed,previous:mixed}).length,1);
assert.equal(pairedEvidence('meta',{...read,campaigns:mixed,previous:mixed}).length,2);
const item=()=>decisions(w,'meta',read,7)!.items[0];
assert.equal(importCampaignRows(w,'meta',read,7,csv,false).rows,14);
assert.equal(item().crm,null);
for(const invalid of [csv+'\n'+lines[0],csv.replace('EUR','USD'),csv.replace('111','999'),csv.replace('4,3','4,5'),csv.replace('2026-03','2025-03'),csv.replace('meta','google_ads'),csv+',name']){
 assert.throws(()=>importCampaignRows(w,'meta',read,7,invalid,true));
}
assert.equal(item().crm,null);
assert.equal(importCampaignRows(w,'meta',read,7,csv,true).replaced,0);
assert.equal(item().reason,'quality');
assert.equal(item().factors!.conversion,0.5);
assert.equal(item().crm?.metrics?.roas,1.4);
assert.equal(item().previousCRM?.metrics?.roas,3.5);
assert.equal(decisions(w,'google_ads',read,7)?.items[0].crm,null);
assert.equal(decisions({...w,id:'ws_quiet'},'meta',read,7)?.items[0].crm,null);
assert.equal(decisions(w,'meta',{...read,accountMismatch:true},7),undefined);
assert.equal(decisions(w,'meta',{...read,previous:[{...c,event:'Changed'}]},7)?.items[0].drift,null);
assert.equal(importCampaignRows(w,'meta',read,7,csv.slice(0,-1)+'0',true).replaced,14);
assert.equal(item().reason,'open');assert.equal(item().crm?.metrics,null);

exec("INSERT INTO campaigns(id,workspace_id,platform,name,config,created_at,updated_at) VALUES ('brief',?,'meta','Demo',?,?,?)",id,JSON.stringify({daily_budget:50}),now(),now());
const build={steps:[{order:1,tool:'ads_create_campaign',params:{}},...[2000,3000].map((daily_budget,i)=>({order:2+i,tool:'ads_create_ad_set',params:{campaign_id:'$1.id',daily_budget}}))]};
const bound=metaBrief(id,'brief',build,50);
assert.throws(()=>metaBrief(id,'brief',build,45));
assert.throws(()=>metaBrief(id,'brief',{steps:[...build.steps,build.steps[1]]}));
exec("UPDATE campaigns SET config=? WHERE id='brief'",JSON.stringify({daily_budget:50,notes:'Revised'}));
assert.throws(()=>recheckMeta(id,{...build,...bound}),/changed/);

const base={name:'Local',group:'Products',eu_political_ads:false,daily_budget:'45',currency:'EUR',locations:['2036']};
const images={business:'Test',final_url:'https://demo.example/shop',languages:['1000'],headlines:['First','Second','Third'],descriptions:['One','Two'],landscape_id:'701',square_id:'702',logo_id:'703'};
for(const type of ['display','demand_gen','shopping','pmax']){
 const data={...base,type,...(type==='shopping'?{merchant_id:'9123',feed_label:'GB',max_cpc:'2'}:{...images,...(type==='demand_gen'?{}:{long_headline:'Full headline'})})};
 const config={...data,non_political:true,all_products:true,landing_url:images.final_url,promoting:'Products'};
 assert.equal(cleanFields('google_ads',{type}).ok.type,type);
 assert.deepEqual(missingEssentials('google_ads',config),[]);
 const b=validateFormat(data,settings,config);
 assert.throws(()=>validateFormat(data,settings,{...config,non_political:false}));
 assert.throws(()=>validateFormat(data,settings,{...config,all_products:false,logo_id:'9'}));
 assert.throws(()=>validateFormat({...data,steps:[]},settings,config));
 const ops=formatOperations(cid,b);
 const resources=ops.map((op,i)=>root+(['campaignBudgets','campaigns'][i]??(op.asset_operation?'assets':op.ad_group_operation?'adGroups':op.asset_group_operation?'assetGroups':'children'))+'/'+(100+i));
 const names=new Map(ops.map((op,i)=>[Object.values(op)[0].create.resource_name,resources[i]]));
 for(const mismatch of [true,false]){
   let writes=0,validated=false;
   const call=async(tool:string,args:any,write?:boolean)=>{
     if(tool==='GOOGLEADS_BATCH_MUTATE'){
       assert.deepEqual(args.mutate_operations,ops);assert.equal(args.partial_failure,false);
       if(args.validate_only){validated=true;return {};}
       assert.ok(validated&&write);writes++;
       return {mutate_operation_responses:ops.map((op,i)=>({[Object.keys(op)[0].replace('_operation','_result')]:{resource_name:resources[i]}}))};
     }
     const family=args.query.match(/ FROM (\w+)/)[1],customer={id:cid,manager:false,currency_code:'EUR'};
     if(family==='customer')return {results:[{customer}]};
     if(family==='campaign')return {results:[{customer,campaign:{...ops[1].campaign_operation.create,resource_name:resources[1]},campaign_budget:{...ops[0].campaign_budget_operation.create,resource_name:resources[0]}}]};
     return {results:ops.flatMap((op,i)=>{
       const child=op[family+'_operation']?.create;
       if(!child)return [];
       const row=structuredClone(child);
       for(const k of ['campaign','asset_group','ad_group','asset'])if(names.has(row[k])&&row[k])row[k]=names.get(row[k]);
       if(['ad_group','asset_group','ad_group_ad','ad_group_criterion'].includes(family)){
         assert.equal(row.status,'PAUSED');if(mismatch)row.status='ENABLED';
       }
       return [{[family]:{...row,resource_name:resources[i]}}];
     })};
   };
   const run=createCampaign(cid,b,call,v=>assert.equal(v,'101'));
   if(mismatch)await assert.rejects(run,/mismatch/);else assert.equal(await run,'101');
   assert.equal(writes,1);
 }
}
const keyword={text:'quote',match:'EXACT'};
const plan={campaign:'101',group:'55',items:[keyword],mode:'add'};
const spec={entity:{level:'ad_group',id:'55'},google_keywords:plan,execution:'api'};
const add=validateKeywords(spec,'create_keywords');
assert.throws(()=>validateKeywords({...spec,google_keywords:{...plan,items:[keyword,keyword]}},'create_keywords'));
const pause=validateKeywords({...spec,reduction_check:{ground:'performance'},google_keywords:{...plan,mode:'pause',items:[{...keyword,id:'11'}]}},'pause_keywords');
for(const current of [add,pause]){
 let applied=false,validated=false;
 const name=root+'adGroupCriteria/55~11';
 const call=async(tool:string,args:any,write?:boolean)=>{
  if(tool==='GOOGLEADS_BATCH_MUTATE'){
    assert.equal(args.partial_failure,false);
    if(args.validate_only){validated=true;return {};}
    assert.ok(write&&validated);applied=true;
    return {mutate_operation_responses:[{ad_group_criterion_result:{resource_name:name}}]};
  }
  if(args.query.includes(' FROM ad_group WHERE'))return {results:[{customer:{id:cid},campaign:{id:'101',advertising_channel_type:'SEARCH'},ad_group:{resource_name:root+'adGroups/55',type:'SEARCH_STANDARD'}}]};
  const row=(text:string,resource_name:string,status:string)=>({ad_group_criterion:{keyword:{text,match_type:'EXACT'},resource_name,status}});
  return {results:[row('other',root+'adGroupCriteria/55~12','ENABLED'),...((applied||current.mode==='pause')?[row('quote',name,applied?'PAUSED':'ENABLED')]:[])]};
 };
 assert.match(await executeKeywords(cid,current,call),/Verified/);
 await assert.rejects(executeKeywords(cid,current,call),/changed/);
}
console.log('Campaign cohorts, Meta briefs, four Google formats and Search keyword verification passed.');
