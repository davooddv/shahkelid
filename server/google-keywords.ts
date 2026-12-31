import {z} from 'zod';

const id=z.string().regex(/^[1-9]\d{0,18}$/);
const base={text:z.string().trim().min(1).max(80).regex(/^[^\x00-\x1f\x7f]+$/),match:z.enum(['EXACT','PHRASE','BROAD'])};
const target={campaign:id,group:id};
export const keywordSchema=z.discriminatedUnion('mode',[
 z.strictObject({...target,mode:z.literal('add'),items:z.array(z.strictObject(base)).min(1).max(100)}),
 z.strictObject({...target,mode:z.literal('pause'),items:z.array(z.strictObject({...base,id})).min(1).max(100)})
]);
type Plan=z.infer<typeof keywordSchema>;
function requirePlan(ok:unknown,message:string):asserts ok{
 if(!ok)throw Object.assign(Error(message),{status:409});
}
const key=(text:string,match:string)=>match+' '+text.toLowerCase().trim().replace(/\s+/g,' ');
export function validateKeywords(payload:any,type:string){
 const result=keywordSchema.safeParse(payload.google_keywords);
 requirePlan(result.success&&payload.execution==='api'&&Object.keys(payload).every(k=>
   ['google_keywords','execution','google_customer','google_binding','currency','notes','rollback','reduction_check','entity'].includes(k)),'Use a single Search keyword plan.');
 const p=result.data;
 requirePlan(type===(p.mode==='add'?'create_keywords':'pause_keywords')&&payload.entity?.level==='ad_group'&&payload.entity?.id===p.group,'Check the ad group and operation.');
 if(p.mode==='pause')requirePlan(payload.reduction_check&&(p.items.length===1||payload.reduction_check.ground==='owner_request')&&new Set(p.items.map(i=>i.id)).size===p.items.length,'A pause needs unique keyword IDs and reduction evidence.');
 requirePlan(new Set(p.items.map(i=>key(i.text,i.match))).size===p.items.length,'Duplicate keyword.');
 return p;
}
type Call=(tool:string,args:any,write?:boolean)=>Promise<any>;
const get=(o:any,k:string)=>o?.[k]??o?.[k.replace(/_([a-z])/g,(_,s)=>s.toUpperCase())];
export async function executeKeywords(cid:string,p:Plan,call:Call){
 const prefix='customers/'+cid+'/',group=prefix+'adGroups/'+p.group,resource=prefix+'adGroupCriteria/'+p.group+'~';
 const read=async(query:string)=>{
   const response=await call('GOOGLEADS_SEARCH_GAQL',{query});
   requirePlan(Array.isArray(response.results)&&!get(response,'next_page_token')&&!response.truncated,'Incomplete keyword read.');
   return response.results as any[];
 };
 const where=" WHERE campaign.id = "+p.campaign+" AND ad_group.id = "+p.group+" AND campaign.status != 'REMOVED' AND ad_group.status != 'REMOVED'";
 const inspect=async()=>{
   const parent=await read('SELECT customer.id, campaign.id, campaign.advertising_channel_type, ad_group.resource_name, ad_group.type FROM ad_group'+where);
   const r=parent[0],g=get(r,'ad_group');
   requirePlan(parent.length===1&&String(r?.customer?.id)===cid&&String(r.campaign?.id)===p.campaign&&get(r.campaign,'advertising_channel_type')==='SEARCH'&&get(g,'resource_name')===group&&g.type==='SEARCH_STANDARD','Verify the Search campaign and ad group.');
   const rows=await read('SELECT ad_group_criterion.resource_name, ad_group_criterion.status, ad_group_criterion.keyword.text, ad_group_criterion.keyword.match_type FROM ad_group_criterion'+where+" AND ad_group_criterion.status != 'REMOVED' AND ad_group_criterion.type = 'KEYWORD' AND ad_group_criterion.negative = FALSE");
   const map=new Map<string,{name:string;status:string}>();
   for(const row of rows){
     const c=get(row,'ad_group_criterion'),name=get(c,'resource_name'),k=c?.keyword;
     requirePlan(typeof name==='string'&&name.startsWith(resource)&&id.safeParse(name.slice(resource.length)).success&&k?.text&&get(k,'match_type'),'Mismatched keyword row.');
     const label=key(k.text,get(k,'match_type'));
     requirePlan(!map.has(label),'Ambiguous keyword.');
     map.set(label,{name,status:c.status});
   }
   return map;
 };
 const before=async()=>{
   const map=await inspect();
   for(const k of p.items){
     const existing=map.get(key(k.text,k.match));
     requirePlan('id' in k?existing?.name===resource+k.id&&existing.status==='ENABLED':!existing,'Existing keywords changed. Review again.');
   }
   if(p.mode==='pause')requirePlan([...map.values()].filter(v=>v.status==='ENABLED').length>p.items.length,'Cannot pause the final enabled keyword in a group.');
 };
 const operations=p.items.map(k=>({ad_group_criterion_operation:'id' in k?
   {update:{resource_name:resource+k.id,status:'PAUSED'},update_mask:'status'}:
   {create:{ad_group:group,keyword:{text:k.text,match_type:k.match},status:'PAUSED'}}}));
 const args={mutate_operations:operations,partial_failure:false,response_content_type:'RESOURCE_NAME_ONLY'};
 await before();
 await call('GOOGLEADS_BATCH_MUTATE',{...args,validate_only:true});
 await before();
 const result=await call('GOOGLEADS_BATCH_MUTATE',{...args,validate_only:false},true);
 const receipts=get(result,'mutate_operation_responses');
 requirePlan(Array.isArray(receipts)&&receipts.length===operations.length,'Incomplete keyword receipts.');
 const after=await inspect();
 for(const [i,k] of p.items.entries()){
   const name=get(get(receipts[i],'ad_group_criterion_result'),'resource_name'),row=after.get(key(k.text,k.match));
   requirePlan(row&&row.name===name&&row.status==='PAUSED'&&(!('id'in k)||name===resource+k.id),'Keyword verification failed.');
 }
 return 'Verified '+operations.length+' PAUSED keywords · Search group '+p.group;
}
