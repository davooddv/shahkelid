import assert from 'node:assert/strict';
import {workspace,now,one} from '../server/db.ts';
import {addDays} from '../server/checks.ts';
import {activityContext,importEdits,refreshWindows,metaHistory,localStamp} from '../server/meta-history.ts';
import {saveMetaAccess} from '../server/meta-access.ts';

export async function testHistory(w:NonNullable<ReturnType<typeof workspace>>){
  assert.equal(localStamp('2/29/2024 at 12:01 AM'),'2024-02-29T00:01');
  assert.equal(localStamp('8/2/2024 at 12:10 PM'),'2024-08-02T12:10');
  assert.equal(localStamp('2/29/2025 at 1:00 PM'),'');
  const date=(n:number)=>addDays(now(),n);
  const local=(n:number)=>date(n).slice(5).replace('-','/')+'/'+date(n).slice(0,4)+' at 9:35 PM';
  const event={datetime:local(-10),object_id:'111',object_name:'Quotes',event_type:'Campaign budget updated',actor_name:'Private operator',
    actor_id:'hidden',application_name:'Power Editor',extra_data:JSON.stringify({old_value:{type:'payment_amount',old_value:5000,currency:'USD'},
      new_value:{type:'payment_amount',new_value:4000,currency:'USD'}})};
  const edit={...event,object_id:'907',event_type:'Ad updated',extra_data:'{}'};
  const rows=[event,event,edit,{...event,datetime:local(-2)},{...event,event_type:'Account billed'},{...event,event_type:'Ad delivered'},
    {...event,actor_name:'Meta',event_type:'Ad status updated'}];
  let pages=0;
  const logs=async(name:string,args:any)=>{
    assert.equal(name,'ads_account_get_activity_logs');assert.equal(args.ad_account_id,'12345');
    pages++;
    if(!args.cursor)return {result:'[]',next_cursor:'continue'};
    assert.equal(args.cursor,'continue');
    return {result:JSON.stringify(rows),next_cursor:null};
  };
  await importEdits(w,logs);
  assert.ok(pages>=2);
  assert.equal(metaHistory(w)?.count,3);
  assert.ok(!JSON.stringify(metaHistory(w)).includes('Private operator'));
  assert.doesNotMatch(one('SELECT item FROM meta_edit_log LIMIT 1').item,/Private operator|hidden/);
  const report=async(name:string,args:any)=>{
    assert.equal(name,'ads_get_ad_entities');
    assert.equal(args.ad_account_id,'12345');
    if(args.level==='ad')return {ad_entities:[{id:'907',campaign_id:'111',adset_id:'805'}]};
    const range=JSON.parse(args.time_range);
    const spend=range.since===date(-17)?500:400;
    assert.equal(range.until,addDays(range.since,Number(args.time_increment)-1));
    return {ad_entities:[{id:'111',date_start:range.since,date_stop:range.until,name:'Quote',attribution_setting:'7d_click',
      amount_spent:{unit:'USD',value:String(spend)},results:{indicator:'actions:lead',value:10},impressions:5000,link_click:90}]};
  };
  await refreshWindows(w,report);
  const past=metaHistory(w)!.effects.find(g=>g.day===date(-10)&&g.level==='campaign')!;
  assert.equal(past.edits[0].from,'50 USD');
  assert.equal(past.edits[0].to,'40 USD');
  assert.equal(past.before?.cost,50);assert.equal(past.after[0].cost,40);
  assert.equal(past.before?.end,date(-11));assert.equal(past.after[0].start,date(-9));
  assert.equal(past.state,'measured');
  assert.equal(metaHistory(w)?.effects[0].state,'pending');
  assert.equal(metaHistory(w)?.effects[0].early?.length,2);
  assert.equal(activityContext(w,'999')?.count,0);
  assert.equal(activityContext(w,'111')?.effects.find(e=>e.day===date(-10))?.before?.cost,50);
  await assert.rejects(importEdits(w,async()=>({result:[],next_cursor:'repeat'})),/Incomplete/);
  assert.equal(metaHistory(w)?.incomplete,true);
  await assert.rejects(importEdits(w,async()=>({ad_account_id:'000',result:[]})),/account/);
  await importEdits(w,logs);assert.equal(metaHistory(w)?.count,3);
  assert.equal(metaHistory(w)?.incomplete,false);
  assert.equal(metaHistory(w)!.effects.find(g=>g.day===date(-10)&&g.level==='campaign')?.after[0].cost,40);
  saveMetaAccess(w.id,'report-analyst',{read:false});
  assert.equal(metaHistory(w),undefined);
  saveMetaAccess(w.id,'report-analyst',{read:true});
  console.log('Meta history paging, attribution windows, duplicate suppression, real-ID matching and permissions passed.');
}
