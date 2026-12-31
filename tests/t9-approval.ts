import assert from 'node:assert/strict';
import { DATA_DIR, exec, now } from '../server/db.ts';
import { editableFields, applyEdits, proposalChecks, expectationProblem, today, addDays } from '../server/checks.ts';
import { metaBudgetProblem, metaExecution, metaExecutionSteps } from '../server/meta-execution.ts';
import { budgetGuard } from '../server/policy.ts';
import { decideAction } from '../server/decisions.ts';
import { preparePanelChange } from '../server/panel-operations.ts';
import { approvalHold } from '../server/approval-hold.ts';
import { completeCopy, copyFields, copyCreative, sharedIdentity, learnMore, originalVariants } from '../server/draft-copy.ts';
import { tracksPixel, copyUpdate, rejectedSeeMore } from '../server/draft-media.ts';
import { deskImage, withDeskImage } from '../server/desk-image.ts';
import { existsSync } from 'node:fs';
import { snapshotAd, explicitCreative, matchesAdCopy } from '../server/ad-copy.ts';

{
  assert.throws(()=>deskImage('data:image/svg+xml;base64,AAAA'));
  assert.throws(()=>deskImage('file:///example.png'));
  assert.throws(()=>deskImage('data:image/png;base64,AAAA'));
  const picture=deskImage('data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=');
  let path='';
  await assert.rejects(withDeskImage(picture,async ([file])=>{path=file;assert.ok(existsSync(file));throw Error('test cleanup');}),/test cleanup/);
  assert.ok(path&&!existsSync(path));
}

{
  const url='https://shop.example/?utm_source=test',display='https://shop.example/';
  const source={link_url:url,display_link:display,asset_feed_spec:{
    optimization_type:'PLACEMENT',images:[{hash:'first'},{hash:'second'}],link_urls:[{website_url:url,display_url:display}],
    titles:[{text:'One'},{text:'Two'}],bodies:[{text:'Body one'},{text:'Body two'}],descriptions:[{text:'Description'}],
    call_to_action_types:['ORDER_NOW'],ad_formats:['AUTOMATIC_FORMAT'],asset_customization_rules:[
      {priority:1,publisher_platforms:['instagram'],instagram_positions:['story'],image_label:'vertical',image_hash:'second',body_label:'text',body:'Body two'},
      {priority:2,image_label:'standard',image_hash:'first',body_label:'primary',body:'Body two'}]}};
  const m={id:'5',parent:'2',source:'1',campaign:'45',updated:122,creative:'8',page:'9',instagram:'6',copy:copyFields(source,{},'Copy')};
  const cr=copyCreative(m);
  const sourceAd={id:'1',creative_id:'8',tracking_specs:[{fb_pixel:'57'}]};
  const sourceCreative={...source,id:'8',object_story_spec:{page_id:'9',instagram_user_id:'6'}};
  const params={ad_account_id:'7',ad_set_id:'2',source_ad_id:'1',ad_name:'Copy'};
  const snap=snapshotAd(params,sourceAd,sourceCreative);
  const tagged=snapshotAd(params,sourceAd,{...sourceCreative,url_tags:'utm_source=sample'});
  const values={creative:{new:explicitCreative(tagged)},source_ad_id:{new:'1'},tracking_specs:{new:sourceAd.tracking_specs}};
  assert.ok(matchesAdCopy(values,tagged));
  assert.ok(!matchesAdCopy({...values,tracking_specs:{new:[]}},tagged));
  assert.ok(!matchesAdCopy({...values,creative:{new:cr}},tagged));
  const movie=snapshotAd(params,sourceAd,{...sourceCreative,body:'Video primary',title:'Video headline',description:'Video description',
    asset_feed_spec:{...source.asset_feed_spec,optimization_type:'DEGREES_OF_FREEDOM'},
    object_story_spec:{...sourceCreative.object_story_spec,video_data:{video_id:'42',image_hash:'cover',call_to_action:{type:'LEARN_MORE',value:{link:url}}}}});
  const videoAd:any=explicitCreative(movie);
  assert.ok(matchesAdCopy({...values,creative:{new:videoAd}},movie));
  delete videoAd.object_story_spec.video_data.link_description;
  assert.ok(!matchesAdCopy({...values,creative:{new:videoAd}},movie));
  assert.throws(()=>snapshotAd(params,sourceAd,{...sourceCreative,asset_feed_spec:{...source.asset_feed_spec,titles:[]}}));
  const first={order:1,tool:'ads_create_ad',params:{...params,creative:JSON.stringify(explicitCreative(snap))},adCopy:snap};
  const second={...first,order:2};
  const plan=(steps:any[])=>metaExecutionSteps({steps,draft_only:true},'7','duplicate_structure');
  assert.equal(plan([{...first,adCopy:undefined}]).length,0);
  assert.equal(plan([{...first,params:{...params,creative:'{"creative_id":"8"}'}}]).length,0);
  const copied=metaExecution(plan([first,second]),{mode:'execute',cwd:DATA_DIR,action:{platform:'meta',type:'duplicate_structure'}},true);
  const response=(data:any)=>({content:[{type:'text' as const,text:JSON.stringify(data)}]});
  let writes=0;
  const send=()=>copied.run('mcp__meta-ads__ads_create_ad',{...first.params,status:'PAUSED'},async()=>response({ad_id:String(++writes+20),status:'DRAFT'}));
  const inspect=(creative:any,id='21',source='1')=>copied.run('mcp__meta-ads__ads_get_ad_entities',
    {ad_account_id:'7',object_state:'draft',level:'ad'},async()=>response({ad_drafts:[{
      ad_object_id:id,ad_object_type:'ad',parent_ad_object_id:'2',action:'add',status:'EDITING',validation_status:'VALIDATED',active_errors:[],
      values:{name:{new:'Copy'},source_ad_id:{new:source},creative:{new:creative},tracking_specs:{new:sourceAd.tracking_specs}}
    }]}));
  await send();
  assert.equal(writes,1);
  for(const key of ['bodies','titles','descriptions','ad_formats','images','link_urls']){
    const wrong:any=structuredClone(cr);
    wrong.asset_feed_spec[key].pop();
    await inspect(wrong); await send();
    assert.equal(writes,1);
    assert.ok(copied.copyProblem);
  }
  await inspect({creative_id:'8',asset_feed_id:'99'}); await send(); assert.equal(writes,1);
  await inspect(cr,'21','88'); await send(); assert.equal(writes,1);
  await inspect(cr); await send(); assert.equal(writes,2);
  assert.equal(copied.verified,false);
  await inspect(cr,'22'); assert.equal(copied.verified,false); await inspect(cr);
  assert.equal(copied.verified,true);
  await inspect({...cr,asset_feed_spec:{...cr.asset_feed_spec,descriptions:[{text:'Wrong'}]}});
  assert.equal(copied.verified,false);
  const peer={instagram_user_id:'6',object_story_spec:{page_id:9,instagram_user_id:'6',instagram_asset_id:12},wamo_whatsapp_identity_spec:{wamo_whatsapp_identity_id:24}};
  const identity=sharedIdentity([cr,peer],'9','6');
  const bound={...m.copy,identity};
  assert.equal(completeCopy(cr,bound),false);
  const fixed=copyCreative({...m,copy:bound});
  assert.equal(completeCopy(fixed,bound),true);
  const edited=structuredClone(bound);
  learnMore(edited,fixed,source);
  const update=copyUpdate({...m,copy:edited,pixel:'53',setPixel:true});
  const invalidButton={validation_status:'HAS_ERRORS',active_errors:[{error_code:1885396}],values:{creative:{new:{asset_feed_spec:{call_to_action_types:['SEE_MORE']}}}}};
  assert.ok(rejectedSeeMore(invalidButton));
  assert.ok(!rejectedSeeMore({...invalidButton,active_errors:[{error_code:1885396},{error_code:4}]}));
  assert.ok(!rejectedSeeMore({...invalidButton,validation_status:'VALIDATED'}));
  assert.equal(edited.feed.call_to_action_types[0],'LEARN_MORE');
  const video={...edited,video:{call_to_action:{type:'ORDER_NOW'}}};
  learnMore(video,{object_story_spec:{}},{degrees_of_freedom_spec:{creative_features:[
    {feature:'standard_enhancements',enroll_status:'OPT_IN'},{feature:'advantage_plus_creative',enroll_status:'OPT_OUT'}]}});
  assert.equal(video.video.call_to_action.type,'LEARN_MORE');
  assert.deepEqual(video.enhancements?.creative_features_spec,{advantage_plus_creative:{enroll_status:'OPT_OUT'}});
  assert.ok(tracksPixel(update.tracking_specs,'53'));
  assert.ok(!tracksPixel(update.tracking_specs,'54'));
  assert.equal(completeCopy(fixed,edited),false);
  assert.equal(completeCopy(update.creative,edited),true);
  assert.equal(completeCopy({...update.creative,call_to_action_type:'ORDER_NOW'},edited),false);
  const auto:any=structuredClone(update.creative);
  auto.asset_feed_spec.bodies.push({text:'variant',action_type:'DEFAULT_ADD',asset_source:'TEXT_GEN_SUGGESTION_LLM_UNEDITED'});
  assert.equal(completeCopy(auto,edited),false);
  assert.equal(completeCopy(originalVariants(auto),edited),true);
  auto.asset_feed_spec.bodies.at(-1).action_type='EDIT';
  assert.equal(completeCopy(originalVariants(auto),edited),false);
  assert.equal(completeCopy({...fixed,instagram_user_id:'88'},bound),false);
  assert.throws(()=>sharedIdentity([cr],'9','6'));
  assert.throws(()=>sharedIdentity([peer,{...peer,wamo_whatsapp_identity_spec:{wamo_whatsapp_identity_id:25}}],'9','6'));
  assert.throws(()=>sharedIdentity([peer],'8','6'));
  assert.equal(completeCopy(cr,m.copy),true);
  assert.equal(completeCopy({creative_id:'8',asset_feed_id:12},m.copy),false);
  for(const key of ['images','bodies','titles','descriptions','link_urls','asset_customization_rules']){
    const changed:any=structuredClone(cr);
    changed.asset_feed_spec[key].pop();
    assert.equal(completeCopy(changed,m.copy),false);
  }
  const changed:any=structuredClone(cr);
  changed.asset_feed_spec.link_urls[0].display_url='';
  assert.equal(completeCopy(changed,m.copy),false);
  changed.asset_feed_spec.link_urls[0].display_url=display;
  changed.asset_feed_spec.asset_customization_rules[0].image_label={name:'standard'};
  assert.equal(completeCopy(changed,m.copy),false);
  const p={draft_only:true,draft_media:[m],entity:{id:m.parent},steps:[{order:1,tool:'ads_update_entity',params:{
    entity_id:m.id,entity_type:'ad',ad_account_id:'7',fields:JSON.stringify({creative:cr})}}]};
  assert.equal(metaExecutionSteps(p,'7','duplicate_structure').length,1);
  p.steps[0].params.fields=JSON.stringify({creative:cr,status:'ACTIVE'});
  assert.equal(metaExecutionSteps(p,'7','duplicate_structure').length,0);
}

const account = {ad_account_id:'act_12345'};
{
  const check=(current_value:string)=>expectationProblem('meta','duplicate_structure',{
    expect:'Check the draft',review_on:addDays(today(),7),reverse_if:'If a draft fails',
    measure:{name:'Pending',current_value,date_range:today(),source:'Draft list',direction:'down'}
  });
  assert.equal(check('۳ آگهی'),null);
  assert.equal(check('٣ إعلانات'),null);
  assert.ok(check('نامعلوم'));
}
const params = {...account,entity_id:'42',fields:{daily_budget:7200}};
const spec = {execution:'api',entity:{level:'campaign',id:'42'},changes:[{field:'daily_budget',from:'60',to:'72'}],
  steps:[{order:1,tool:'ads_update_entity',params}]};
const plan = (p:any) => metaExecutionSteps(p,'12345','update_budget');
assert.equal(plan(spec).length,1);
assert.ok(metaBudgetProblem(spec,'EUR'));
assert.ok(metaBudgetProblem({...spec,currency:'EUR'},'EUR','USD'));
assert.ok(metaBudgetProblem({...spec,currency:'JPY'},'JPY'));
assert.equal(metaBudgetProblem({...spec,currency:'EUR'},'EUR','EUR'),null);
assert.equal(metaBudgetProblem({...spec,currency:'EUR'},undefined,'EUR'),null);
assert.ok(metaBudgetProblem({...spec,currency:'EUR'},undefined,'USD'));
assert.equal(metaBudgetProblem({steps:[{params:{status:'PAUSED'}}]},undefined),null);
for (const patch of [{entity_id:'43'},{fields:{daily_budget:9000}},{fields:{daily_budget:7200,status:'ACTIVE'}},{fields:'{"daily_budget":72}'}])
  assert.deepEqual(plan({...spec,steps:[{...spec.steps[0],params:{...params,...patch}}]}),[]);
assert.deepEqual(plan({...spec,steps:[...spec.steps,{...spec.steps[0],order:2}]}),[]);
assert.deepEqual(plan({...spec,changes:[]}),[]);
{
  // A waiting change of one setting does not hold up a different one the owner asks for.
  exec("INSERT INTO actions(id,workspace_id,agent_id,department,platform,type,title,payload,hash,status,created_at) VALUES('act_wait','ws_test','gads-builder','google','google_ads','pause_assets','Pause callouts',?,'h','proposed',?)",
    JSON.stringify({entity:{level:'campaign',id:'771'},changes:[{field:'campaign_asset.status',from:'ENABLED',to:'PAUSED'}]}),new Date().toISOString());
  const cut=(field:string,ground:string)=>proposalChecks({wsId:'ws_test',platform:'google_ads',type:'update_budget',title:'Lower it',payload:{entity:{level:'campaign',id:'771'},changes:[{field,from:'60',to:'50'}]},
    reduction_check:{ground,live_value_read_this_run:true,measurement_trusted:true},guardrails:{},expectation:null} as any,'propose')??'';
  assert.doesNotMatch(cut('daily_budget','owner_request'),/earlier change/);
  assert.match(cut('campaign_asset.status','owner_request'),/earlier change/,'the same setting still waits its turn');
  assert.match(cut('daily_budget','performance'),/earlier change/,'an agent’s own idea never stacks');
  exec("DELETE FROM actions WHERE id='act_wait'");
}
const pausedBuild=(child?:string)=>proposalChecks({wsId:'ws_test',platform:'meta',type:'create_campaign_structure',
  title:'Create paused test',guardrails:{},payload:{execution:'api',steps:[
    {order:1,tool:'ads_create_campaign',params:{ad_account_id:'123',status:'PAUSED'}},
    {order:2,tool:'ads_create_ad_set',params:{ad_account_id:child,status:'PAUSED',campaign_id:'$1.id'}}
  ]}},'edit');
assert.match(pausedBuild()!,/Step 2 needs params.ad_account_id/);
assert.match(pausedBuild('456')!,/Conflicting ad accounts/);
assert.equal(pausedBuild('123'),null);
assert.match(proposalChecks({wsId:'ws_test',platform:'meta',type:'create_campaign_structure',title:'Example',
  payload:{execution:'api',steps:[{order:1,tool:'ads_create_adset',params:{ad_account_id:'123'}}]}},'edit')!,/Step 1 .*ads_create_ad_set/);
const proposal = (p:any) => proposalChecks({wsId:'ws_test',platform:'meta',type:'update_budget',title:'تغییر بودجه',payload:p,
  guardrails:{max_budget_change_pct:20}},'edit');
for (const fields of [params.fields,JSON.stringify(params.fields)]) {
  const p = {...spec,steps:[{...spec.steps[0],params:{...params,fields}}]};
  assert.deepEqual(editableFields(p,'meta').map(f=>f.path),['changes/0/to']);
  const edit = (value:string) => applyEdits(p,'meta',[{path:'changes/0/to',value}]);
  assert.equal(proposal(edit('65.19')),null);
  const updated = edit('65.19').steps[0].params.fields;
  assert.equal((typeof updated==='string'?JSON.parse(updated):updated).daily_budget,6519);
  assert.match(proposal(edit('55'))!,/reduction_check/);
  assert.match(proposal(edit('72.01'))!,/limit/);
  assert.throws(()=>edit('65.191'));
}
for(const from of ['-2','0','60 to 70','60e2']) assert.ok(budgetGuard({platform:'meta',type:'update_budget',
  payload:{changes:[{field:'daily_budget',from,to:'72'}]}},{max_budget_change_pct:20}));
const result = (row:any) => ({content:[{type:'text' as const,text:JSON.stringify(row)}]});
const get = 'mcp__meta-ads__ads_get_ad_entities';
for (const value of [6000,6600]) {
  const bridge = metaExecution(plan(spec),{mode:'execute',cwd:DATA_DIR,action:{platform:'meta',type:'update_budget'}});
  let writes=0;
  const write = () => bridge.run('mcp__meta-ads__ads_update_entity',params,async()=>{writes++; return result({success:true});});
  const read = (row:any) => bridge.run(get, account,async()=>result(row));
  await read({id:'77',campaign_id:'42',daily_budget:6000});
  await write();
  assert.equal(writes,0);
  await read({id:'42',daily_budget:value});
  await write();
  assert.equal(bridge.verified,false);
  await write();
  assert.equal(writes,value===6000?1:0);
  await read({error:'provider error',data:[{id:'42',daily_budget:7200}]});
  assert.equal(bridge.verified,false);
  await read({id:'42',daily_budget:'7200'});
  assert.equal(bridge.verified,value===6000);
}
for (const goals of [undefined,['IMPRESSIONS'],['REACH']]) {
  const campaign={...account,objective:'OUTCOME_AWARENESS'};
  const adset={...account,campaign_id:'$1.id',optimization_goal:'REACH'};
  const bridge=metaExecution([{order:1,tool:'ads_create_campaign',params:campaign},{order:2,tool:'ads_create_ad_set',params:adset}],
    {mode:'execute',cwd:DATA_DIR,action:{platform:'meta',type:'duplicate_structure'}});
  let called=false;
  await bridge.run('mcp__meta-ads__ads_create_campaign',{...campaign,status:'PAUSED'},async()=>result({campaign_id:'42',valid_optimization_goals:goals}));
  await bridge.run('mcp__meta-ads__ads_create_ad_set',{...adset,campaign_id:'42',status:'PAUSED'},async()=>{called=true;return result({adset_id:'43'});});
  assert.equal(called,goals?.includes('REACH')??false);
}
{
  const create = {...account,status:'PAUSED'};
  const bridge = metaExecution([{order:1,tool:'ads_create_campaign',params:create}],
    {mode:'execute',cwd:DATA_DIR,action:{platform:'meta',type:'create_campaign_structure'}},true);
  assert.equal(bridge.attempted,false);
  await bridge.run('mcp__meta-ads__ads_create_campaign',create,async()=>result({campaign_id:'42',status:'DRAFT'}));
  assert.equal(bridge.attempted,true);
  assert.deepEqual(bridge.campaignOptions,[]);
  const draft = {ad_drafts:JSON.stringify([{campaign_id:'42',status:'DRAFT'}])};
  await bridge.run(get,account,async()=>result(draft));
  assert.equal(bridge.verified,false);
  await bridge.run(get,{...account,object_state:'draft'},async()=>result({ad_drafts:[{id:'42',status:'ACTIVE'}]}));
  assert.equal(bridge.verified,false);
  await bridge.run(get,{...account,object_state:'draft'},async()=>result(draft));
  assert.equal(bridge.verified,true);
  assert.deepEqual(bridge.campaignOptions,[{campaign_id:'42',valid_optimization_goals:[]}]);
}
{
  const create = {...account,status:'PAUSED',campaign_name:'Example',campaign_daily_budget:1200};
  const bridge = metaExecution([{order:1,tool:'ads_create_campaign',params:create}],
    {mode:'execute',cwd:DATA_DIR,action:{platform:'meta',type:'create_campaign_structure'}},true);
  await bridge.run('mcp__meta-ads__ads_create_campaign',create,async()=>result({campaign_id:'42',status:'DRAFT'}));
  const row = {ad_object_id:'42',ad_object_type:'campaign',action:'add',status:'EDITING',validation_status:'VALIDATED',
    values:{status:{new:'ACTIVE'},name:{new:'Example'},daily_budget:{new:1200}},active_errors:[]};
  for (const change of [{ad_object_id:'43'},{status:'ACTIVE'},{validation_status:'INVALID'},{active_errors:['bad']},
    {action:'edit'},{values:{...row.values,daily_budget:{new:5000}}},{}]) {
    await bridge.run(get,{...account,object_state:'draft'},async()=>result({ad_drafts:JSON.stringify([{...row,...change}])}));
    assert.equal(bridge.verified,Object.keys(change).length===0);
  }
}
// Meta stores a new unpublished campaign under the older name of its objective.
for (const [objective,saved,odax,ok] of [['OUTCOME_TRAFFIC','LINK_CLICKS',true,true],['OUTCOME_TRAFFIC','OUTCOME_TRAFFIC',true,true],['OUTCOME_LEADS','LEAD_GENERATION',true,true],
  ['OUTCOME_TRAFFIC','LINK_CLICKS',false,false],['OUTCOME_TRAFFIC','CONVERSIONS',true,false],['OUTCOME_LEADS','LINK_CLICKS',true,false]] as const) {
  const create = {...account,status:'PAUSED',campaign_name:'Example',objective};
  const bridge = metaExecution([{order:1,tool:'ads_create_campaign',params:create}],
    {mode:'execute',cwd:DATA_DIR,action:{platform:'meta',type:'create_campaign_structure'}},true);
  await bridge.run('mcp__meta-ads__ads_create_campaign',create,async()=>result({campaign_id:'42',status:'DRAFT'}));
  await bridge.run(get,{...account,object_state:'draft'},async()=>result({ad_drafts:JSON.stringify([{ad_object_id:'42',ad_object_type:'campaign',action:'add',status:'EDITING',
    validation_status:'VALIDATED',active_errors:[],values:{name:{new:'Example'},objective:{new:saved},is_odax_campaign_group:{new:odax}}}])}));
  assert.equal(bridge.verified,ok,`${objective} read back as ${saved}`);
}
{
  const zip=(key:string)=>({geo_locations:{zips:[{key}]}});
  const set={...account,campaign_id:'10',ad_set_name:'Local',targeting:JSON.stringify(zip('AU:0001')),optimization_goal:'REACH',billing_event:'IMPRESSIONS'};
  const ad={...account,ad_set_id:'$1.id',ad_name:'Example'};
  const bridge=metaExecution([{order:1,tool:'ads_create_ad_set',params:set},{order:2,tool:'ads_create_ad',params:ad}],
    {mode:'execute',cwd:DATA_DIR,action:{platform:'meta',type:'duplicate_structure'}},true);
  assert.deepEqual(bridge.draftCommand(1)?.input,set);
  assert.equal(bridge.draftCommand(2),null);
  await bridge.run('mcp__meta-ads__ads_create_ad_set',{...set,status:'PAUSED'},async()=>result({ad_set_id:'42',status:'DRAFT'}));
  assert.equal(bridge.draftCommand(1),null);
  assert.equal(bridge.draftCommand(2)?.input.ad_set_id,'42');
  let called=0;
  const add=()=>bridge.run('mcp__meta-ads__ads_create_ad',{...ad,ad_set_id:'42',status:'PAUSED'},async()=>{called++;return result({ad_id:'43',status:'DRAFT'});});
  await add();
  assert.equal(called,0);
  for (const key of ['AU:0002','AU:0001']) {
    const row={ad_object_id:'42',ad_object_type:'adset',parent_ad_object_id:'10',action:'add',status:'EDITING',validation_status:'VALIDATED',active_errors:[],
      values:{name:{new:'Local'},targeting:{new:zip(key)},optimization_goal:{new:'REACH'},billing_event:{new:'IMPRESSIONS'}}};
    await bridge.run(get,{...account,object_state:'draft',level:'adset'},async()=>result({ad_drafts:[row]}));
    await add();
    assert.equal(called,key==='AU:0001'?1:0);
  }
  assert.equal(bridge.verified,false);
}
{
  // New ads from a sheet: greeting and FAQ inside the ad, drafts switched off, everything read back.
  const { prepareNewAds, welcomeMessage } = await import('../server/new-ads.ts');
  const { editableFields, applyEdits } = await import('../server/checks.ts');
  const story=(button='WHATSAPP_MESSAGE')=>({page_id:'5',instagram_user_id:'6',video_data:{video_id:'$1.video_id',image_hash:'$2.hash',title:'Headline',link_description:'Description',
    message:'Text with "quotes"\nand a second line',call_to_action:{type:button,value:{link:'https://api.whatsapp.com/send'}}}});
  const welcome={greeting:'سلام 👋\nخوش آمدید',faq:[{question:'چطور شروع کنم؟',answer:'پیام بدهید.'},{question:'هزینه؟',answer:'رایگان است.'}]};
  const upload=(order:number,media_type:string)=>({order,description:'upload',tool:'ads_creative_upload_media',params:{...account,upload_source:'URL',media_type,
    media_url:'https://drive.usercontent.google.com/download?id=fixture-file-id&export=download&confirm=t'}});
  const ad=(order:number,set:string,creative:unknown,extra={})=>({order,description:'ad',tool:'ads_create_ad',params:{...account,ad_set_id:set,ad_name:'New '+set,creative:JSON.stringify(creative)},...extra});
  const raw=[upload(1,'VIDEO'),upload(2,'IMAGE'),ad(3,'20',{object_story_spec:story()},{welcome_message:welcome}),ad(4,'21',{object_story_spec:story()},{welcome_message:welcome})];
  const steps=prepareNewAds(raw,true);
  assert.deepEqual(steps.map(s=>s.tool),['ads_creative_upload_media','ads_creative_upload_media','ads_create_ad','ads_create_ad','ads_update_entity','ads_update_entity']);
  assert.match(steps[0].params.media_url,/usercontent\.google\.com/);
  assert.equal(steps[1].params.media_url,'https://lh3.googleusercontent.com/d/fixture-file-id=s0');
  assert.equal(JSON.parse(steps[2].params.creative).object_story_spec.video_data.page_welcome_message,welcomeMessage(welcome));
  assert.equal(prepareNewAds(steps,true).length,6,'pauses are not added twice');
  assert.equal(prepareNewAds(raw,false).length,4,'a connector that creates paused ads needs no extra step');
  assert.throws(()=>prepareNewAds([ad(1,'20',{object_story_spec:story('LEARN_MORE')},{welcome_message:welcome})],true),/opens a chat/);
  assert.throws(()=>prepareNewAds([ad(1,'20',{object_story_spec:story()},{welcome_message:{greeting:'Hi',questions:welcome.faq}})],true),/faq/);
  assert.throws(()=>prepareNewAds([ad(1,'20',{creative_id:'$1.creative_id'})],true),/full object_story_spec/);
  const payload={draft_only:true,execution:'api',steps};
  const plan=(change={})=>metaExecutionSteps({...payload,...change},undefined,'create_ad_from_drive');
  assert.equal(plan().length,6);
  assert.equal(plan({draft_only:false}).length,0,'pausing is only for drafts made in the same approval');
  assert.equal(plan({steps:steps.map(s=>s.order===5?{...s,params:{...s.params,entity_id:'999'}}:s)}).length,0,'an existing ad cannot be slipped in');
  assert.equal(plan({steps:steps.map(s=>s.order===5?{...s,params:{...s.params,fields:'{"status":"ACTIVE"}'}}:s)}).length,0);
  assert.equal(plan({steps:steps.map(s=>s.order===3?{...s,welcome_message:{...welcome,greeting:'Other'}}:s)}).length,0,'the greeting shown must be the one sent');
  const greeting=editableFields(payload,'meta').find(f=>f.path==='steps/2/welcome_message/greeting')!;
  const edited=applyEdits(payload,'meta',[{path:greeting.path,value:'Hello'}]);
  assert.match(JSON.parse(edited.steps[2].params.creative).object_story_spec.video_data.page_welcome_message,/"text":"Hello"/);
  assert.equal(plan({steps:edited.steps}).length,6);

  const bridge=metaExecution(plan(),{mode:'execute',cwd:DATA_DIR,action:{platform:'meta',type:'create_ad_from_drive'}},true);
  const apply=async(order:number,reply:any)=>{ const step=bridge.draftCommand(order)!; assert.ok(step,'step '+order); return bridge.run('mcp__meta-ads__'+step.tool,{...step.input,...(step.tool==='ads_create_ad'?{status:'PAUSED'}:{})},async()=>result(reply)); };
  await bridge.run('mcp__meta-ads__ads_creative_upload_media',steps[0].params,async()=>result({video_id:'701'}));
  await bridge.run('mcp__meta-ads__ads_creative_upload_media',steps[1].params,async()=>result({hash:'abc123'}));
  await bridge.run('mcp__meta-ads__ads_get_ad_videos',account,async()=>result({data:[{id:'701',status:{video_status:'ready'}}]}));
  const sent=JSON.parse(String(bridge.draftCommand(3)!.input.creative));
  assert.equal(sent.object_story_spec.video_data.video_id,'701');
  assert.equal(sent.object_story_spec.video_data.message,'Text with "quotes"\nand a second line');
  await apply(3,{ad_id:'801',status:'DRAFT'});
  await apply(4,{ad_id:'802',status:'DRAFT'});
  assert.deepEqual(bridge.draftCommand(5)?.input,{...account,entity_type:'ad',entity_id:'801',fields:'{"status":"PAUSED"}'});
  await apply(5,{success:true,is_draft:true,active_errors:'[]'});
  await apply(6,{success:true,is_draft:true,active_errors:'[]'});
  assert.equal(bridge.verified,false);
  const row=(id:string,set:string,status='PAUSED',creative:any=sent)=>({ad_object_id:id,ad_object_type:'ad',parent_ad_object_id:set,action:'add',status:'EDITING',validation_status:'VALIDATED',
    active_errors:[],values:{name:{new:'New '+set},status:{new:status},creative:{new:{...creative,object_type:'VIDEO'}}}});
  const readBack=(rows:any[])=>bridge.run(get,{...account,object_state:'draft',level:'ad'},async()=>result({ad_drafts:JSON.stringify(rows)}));
  await bridge.run('mcp__meta-ads__ads_get_ad_videos',account,async()=>result({data:[{id:'701',status:{video_status:'ready'}}]}));
  await bridge.run('mcp__meta-ads__ads_get_ad_images',account,async()=>result({data:[{hash:'abc123'}]}));
  await readBack([row('801','20'),row('802','21','ACTIVE')]);
  assert.equal(bridge.verified,false,'a draft still switched on is not done');
  const bare=structuredClone(sent); delete bare.object_story_spec.video_data.page_welcome_message;
  await readBack([row('801','20'),row('802','21','PAUSED',bare)]);
  assert.equal(bridge.verified,false,'a missing greeting is not done');
  await readBack([row('801','20'),row('802','21')]);
  assert.equal(bridge.verified,true);
}
{
  const targeting={geo_locations:{zips:[{key:'AU:0001'}]},age_min:18,age_max:55,excluded_geo_locations:{cities:[{key:'9'}]}};
  const update={...account,entity_id:'42',entity_type:'ad_set',fields:JSON.stringify({targeting})};
  const payload={draft_only:true,draft_zip_fix:{parent:'10',rejected:'AU:0002'},entity:{id:'42'},
    steps:[{order:1,tool:'ads_update_entity',params:update}]};
  const plan=metaExecutionSteps(payload,undefined,'duplicate_structure');
  const subset={...payload,draft_zip_fix:{parent:'10',omit:['AU:0002']}};
  const narrowed=metaExecutionSteps(subset,undefined,'duplicate_structure');
  assert.equal(narrowed.length,1);
  assert.equal(metaExecutionSteps({...subset,draft_zip_fix:{parent:'10',omit:['AU:0001']}},undefined,'duplicate_structure').length,0);
  const guard=metaExecution(narrowed,{mode:'execute',cwd:DATA_DIR,action:{platform:'meta',type:'duplicate_structure'}},true);
  const valid={ad_object_id:'42',ad_object_type:'adset',parent_ad_object_id:'10',action:'add',status:'EDITING',validation_status:'VALIDATED',
    values:{targeting:{new:{...targeting,geo_locations:{zips:[{key:'AU:0001'},{key:'AU:0002'}]}}}},active_errors:[]};
  for (const change of [{action:'edit'},{parent_ad_object_id:'11'},{validation_status:'HAS_ERRORS'},{account_id:'999'},{effective_status:'ACTIVE'},{}]) {
    await guard.run(get,{...account,object_state:'draft',level:'adset'},async()=>result({ad_drafts:[{...valid,...change}]}));
    await guard.run('mcp__meta-ads__ads_update_entity',update,async()=>result({is_draft:true}));
    assert.equal(guard.attempted,!Object.keys(change).length);
  }
  await guard.run(get,{...account,object_state:'draft',level:'adset'},async()=>result({ad_drafts:[{...valid,values:{targeting:{new:targeting}}}]}));
  assert.equal(guard.verified,true);
  for (const diff of [{age_max:undefined},{age_min:20},{excluded_geo_locations:undefined},{geo_locations:{countries:['AU']}}]) {
    const changed={...valid,values:{targeting:{new:{...targeting,...diff}}}};
    await guard.run(get,{...account,object_state:'draft',level:'adset'},async()=>result({ad_drafts:[changed]}));
    assert.equal(guard.verified,false);
  }
  await guard.run(get,{...account,object_state:'draft',level:'adset'},async()=>result({ad_drafts:[{id:'42',status:'DRAFT'}]}));
  assert.equal(guard.verified,false);
  assert.equal(plan.length,1);
  assert.equal(metaExecutionSteps({...payload,draft_only:false},undefined,'duplicate_structure').length,0);
  const bridge=metaExecution(plan,{mode:'execute',cwd:DATA_DIR,action:{platform:'meta',type:'duplicate_structure'}},true);
  const row={ad_object_id:'42',ad_object_type:'adset',parent_ad_object_id:'10',action:'add',status:'EDITING',validation_status:'HAS_ERRORS',
    values:valid.values,active_errors:[{error_description:'Invalid zip code: AU:0002'}]};
  let called=0;
  for (const change of [{action:'edit'},{parent_ad_object_id:'11'},{active_errors:[]},{}]) {
    await bridge.run(get,{...account,object_state:'draft',level:'adset'},async()=>result({ad_drafts:[{...row,...change}]}));
    await bridge.run('mcp__meta-ads__ads_update_entity',update,async()=>{called++;return result({is_draft:true});});
    assert.equal(called,Object.keys(change).length?0:1);
  }
  assert.equal(bridge.verified,false);
  await bridge.run(get,{...account,object_state:'draft',level:'adset'},async()=>result({ad_drafts:[{...row,validation_status:'VALIDATED',active_errors:[],values:{targeting:{new:targeting}}}]}));
  assert.equal(bridge.verified,true);
}
{
  const m={id:'45',parent:'42',campaign:'123456789012345679',source:'22',creative:'77',updated:40,page:'4',instagram:'6'};
  const update={...account,entity_id:'45',entity_type:'ad',fields:JSON.stringify({creative:{creative_id:'77'}})};
  const payload={draft_only:true,draft_media:[m],entity:{id:'42'},steps:[{order:1,tool:'ads_update_entity',params:update}]};
  const plan=metaExecutionSteps(payload,undefined,'duplicate_structure');
  assert.equal(plan.length,1);
  for (const change of [{draft_only:false},{steps:[{...payload.steps[0],params:{...update,fields:'{"status":"ACTIVE"}'}}]},
    {draft_media:[{...m,creative:'82'}]}]) assert.equal(metaExecutionSteps({...payload,...change},undefined,'duplicate_structure').length,0);
  const bridge=metaExecution(plan,{mode:'execute',cwd:DATA_DIR,action:{platform:'meta',type:'duplicate_structure'}},true);
  const read=(diff={},creative={})=>bridge.run(get,{...account,level:'ad',object_state:'draft'},async()=>result({
    ad_drafts:JSON.stringify([{ad_object_id:'45',parent_ad_object_id:'42',ad_object_type:'ad',action:'add',status:'EDITING',
      validation_status:'NEEDS_VALIDATION',active_errors:[],time_updated:40,values:{adset_id:{new:'42'},campaign_id:{new:m.campaign},
      source_ad_id:{new:'22'},creative:{new:{object_story_spec:{page_id:4,instagram_user_id:'6'},...creative}}},...diff}]).replace('"'+m.campaign+'"',m.campaign)}));
  const write=()=>bridge.run('mcp__meta-ads__ads_update_entity',update,async()=>result({is_draft:true}));
  for (const diff of [{action:'edit'},{time_updated:42},{parent_ad_object_id:'43'}]) {
    await read(diff); await write(); assert.equal(bridge.attempted,false);
  }
  await read({},{asset_feed_id:22}); await write(); assert.equal(bridge.attempted,false);
  await read(); await write(); assert.equal(bridge.attempted,true);
  await read({},{creative_id:'77'}); assert.equal(bridge.verified,false);
  await read({},{creative_id:'77',asset_feed_id:22}); assert.equal(bridge.verified,true);
  await read({parent_ad_object_id:'43'},{creative_id:'77',asset_feed_id:22}); assert.equal(bridge.verified,false);
  for (const recheck of [{name:'Original',feed:'23'},{name:'Original',video:'99',cover:'a'.repeat(32)}]) {
    const params={...update,fields:JSON.stringify({name:recheck.name})};
    const spec={...payload,draft_media:[{...m,recheck}],steps:[{...payload.steps[0],params}]};
    const steps=metaExecutionSteps(spec,undefined,'duplicate_structure');
    assert.equal(steps.length,1);
    for (const fields of ['{"name":"Other"}','{"name":"Original","status":"ACTIVE"}',update.fields]) {
      assert.equal(metaExecutionSteps({...spec,steps:[{...spec.steps[0],params:{...params,fields}}]},undefined,'duplicate_structure').length,0);
    }
    const check=metaExecution(steps,{mode:'execute',cwd:DATA_DIR,action:{platform:'meta',type:'duplicate_structure'}},true);
    const inspect=(name='Original',validation_status='NEEDS_VALIDATION',creative_id='77')=>check.run(get,{...account,level:'ad',object_state:'draft'},async()=>result({
      ad_drafts:[{ad_object_id:m.id,parent_ad_object_id:m.parent,ad_object_type:'ad',action:'add',status:'EDITING',validation_status,
        active_errors:[],time_updated:m.updated,values:{adset_id:{new:m.parent},campaign_id:{new:m.campaign},source_ad_id:{new:m.source},
          name:{new:name},creative:{new:{creative_id,asset_feed_id:recheck.feed,object_story_spec:{page_id:4,instagram_user_id:'6',
            video_data:{video_id:recheck.video,image_hash:recheck.cover}}}}}}]}));
    const send=()=>check.run('mcp__meta-ads__ads_update_entity',params,async()=>result({is_draft:true}));
    await inspect('Changed'); await send(); assert.equal(check.attempted,false);
    await inspect('Original','VALIDATED'); await send(); assert.equal(check.attempted,false);
    await inspect(); await send(); assert.equal(check.attempted,true);
    await inspect(); assert.equal(check.verified,false);
    await inspect('Original','VALIDATED','66'); assert.equal(check.verified,false);
    await inspect('Original','VALIDATED'); assert.equal(check.verified,true);
  }
}
{
  const create={...account,status:'PAUSED'};
  const bridge=metaExecution([{order:1,tool:'ads_create_campaign',params:create}],
    {mode:'execute',cwd:DATA_DIR,action:{platform:'meta',type:'create_campaign_structure'}});
  await bridge.run('mcp__meta-ads__ads_create_campaign',create,async()=>result({id:'42',effective_status:'ACTIVE'}));
  await bridge.run(get,account,async()=>result({id:'42',status:'PAUSED'}));
  assert.equal(bridge.verified,false);
}
for (const status of ['PAUSED','DRAFT']) {
  const create = {...account,status:'PAUSED'};
  const bridge = metaExecution([{order:1,tool:'ads_create_campaign',params:create}],
    {mode:'execute',cwd:DATA_DIR,action:{platform:'meta',type:'create_campaign_structure'}});
  const early=Promise.withResolvers<ReturnType<typeof result>>();
  const pending=bridge.run(get,account,()=>early.promise);
  await bridge.run('mcp__meta-ads__ads_create_campaign',create,async()=>result({id:'42'}));
  early.resolve(result({id:'42',status:'PAUSED'}));
  await pending;
  assert.equal(bridge.verified,false);
  await bridge.run(get,account,async()=>result({ad_entities:'[invalid'}));
  assert.equal(bridge.verified,false);
  await bridge.run(get,account,async()=>result({ad_entities:JSON.stringify([{id:'42',status}])}));
  assert.equal(bridge.verified,true);
}
exec("INSERT INTO actions(id,workspace_id,department,platform,type,title,hash,created_at,edited_at) VALUES('sample','ws_test','meta','meta','update_budget','Test','new',?,?)",now(),now());
assert.throws(()=>decideAction('sample',{via:'panel',decision:'approve',hash:'old'}),/edited/);
assert.throws(()=>decideAction('sample',{via:'phone',decision:'approve'}),/edited/);
assert.equal(decideAction('sample',{via:'panel',decision:'approve',hash:'new'}).status,'approved');
exec("INSERT INTO pipeline_runs(id,workspace_id,pipeline_id,trigger,status,started_at) VALUES('cycle','ws_test','meta-review','manual','running',?)",now());
exec("INSERT INTO runs(id,workspace_id,agent_id,pipeline_run_id,trigger,status,created_at) VALUES('source','ws_test','meta-optimiser','cycle','manual','succeeded',?)",now());
exec("INSERT INTO actions(id,workspace_id,run_id,department,platform,type,title,hash,created_at,payload) VALUES('review','ws_test','source','meta','meta','update_budget','Test','first',?,?)",now(),JSON.stringify(spec));
const pending = {platform:'meta',workspace_id:'ws_test',run_id:'source'};
const staged = () => preparePanelChange('ws_test',{type:'decision',id:'review',outcome:'approve'});
assert.equal(approvalHold(pending),'pending');
assert.equal(approvalHold({...pending,platform:'website'}),'pending');
assert.equal(approvalHold({...pending,platform:'content'}),'pending');
assert.equal(approvalHold({...pending,workspace_id:'ws_quiet'}),'incomplete');
assert.throws(()=>staged().apply(),/finish/);
exec("UPDATE pipeline_runs SET status='partial' WHERE id='cycle'");
assert.throws(()=>decideAction('review',{via:'phone',decision:'approve'}),/not complete/);
exec("UPDATE pipeline_runs SET status='succeeded' WHERE id='cycle'");
assert.equal(approvalHold(pending),null);
const first=staged();
assert.equal(first.fields[0].after,'72');
exec("UPDATE actions SET hash='second' WHERE id='review'");
assert.throws(()=>first.apply(),/edited/);
assert.doesNotThrow(()=>staged().apply());
assert.throws(()=>staged(),/not found/);
console.log('Versioned approvals, exact Meta commands, currency, drift and independent read-back passed.');
