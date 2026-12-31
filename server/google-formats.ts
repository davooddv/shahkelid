import {z} from 'zod';

const copy=(max:number)=>z.string().trim().min(1).max(max).regex(/^[^\x00-\x1f\x7f]+$/);
const id=z.string().regex(/^[1-9]\d{0,18}$/);
const amount=z.string().regex(/^(?:0|[1-9]\d{0,8})(?:\.\d{1,6})?$/).refine(v=>Number(v)>0);
const common={
 name:copy(100),group:copy(100),currency:z.string().regex(/^[A-Z]{3}$/),daily_budget:amount,
 eu_political_ads:z.literal(false),locations:z.array(id).min(1).max(100),
 start_date:z.iso.date().optional(),end_date:z.iso.date().optional()
};
const media={
 ...common,languages:z.array(id).min(1).max(20),business:copy(25),
 final_url:z.string().max(2048).url().refine(s=>{const u=URL.parse(s);return u?.protocol==='https:'&&!u.username&&!u.password;}),
 headlines:z.array(copy(30)).min(3).max(5),descriptions:z.array(copy(90)).min(2).max(5),
 landscape_id:id,square_id:id,logo_id:id
};
export const formatSchema=z.discriminatedUnion('type',[
 z.strictObject({...media,type:z.literal('pmax'),long_headline:copy(90)}),
 z.strictObject({...media,type:z.literal('display'),long_headline:copy(90)}),
 z.strictObject({...media,type:z.literal('demand_gen')}),
 z.strictObject({...common,type:z.literal('shopping'),merchant_id:id,feed_label:z.string().regex(/^[A-Z0-9_-]{1,20}$/),max_cpc:amount})
]);
export type Format=z.infer<typeof formatSchema>;
export const channel={pmax:'PERFORMANCE_MAX',shopping:'SHOPPING',display:'DISPLAY',demand_gen:'DEMAND_GEN'};
function ensure(ok:unknown,message:string):asserts ok{
 if(!ok)throw Object.assign(Error(message),{status:409});
}
export function validateFormat(value:unknown,settings:any,brief:any):Format{
 const result=formatSchema.safeParse(value);
 ensure(result.success,'Invalid campaign field: '+result.error?.issues[0]?.path.join('.'));
 const b=result.data;
 ensure(brief?.mode!=='clone'&&!brief?.source_ref&&brief?.type===b.type&&brief.non_political===true,'Check campaign type and declaration.');
 ensure(b.currency===settings?.currency&&Number(b.daily_budget)===Number(brief.daily_budget)&&
   (!settings.guardrails?.max_daily_budget||Number(b.daily_budget)<=Number(settings.guardrails.max_daily_budget)),'Verify daily budget and currency.');
 ensure((b.start_date??'')===(brief.start_date||'')&&(b.end_date??'')===(brief.end_date||'')&&
   (!b.start_date||!b.end_date||b.start_date<=b.end_date)&&(!brief.ad_schedule||/^all (hours|day)$/i.test(brief.ad_schedule.trim())),'Verify dates and all-day schedule.');
 const unique=(values:string[])=>new Set(values.map(v=>v.toLowerCase())).size===values.length;
 ensure(unique(b.locations),'Duplicate location.');
 ensure(!brief.bidding||brief.bidding==='Let the team decide from the data'||brief.bidding===(b.type==='shopping'?'Manual CPC':'Maximise conversions'),'Unsupported bidding for this format.');
 if(b.type==='shopping'){
   ensure(brief.merchant_id===b.merchant_id&&brief.feed_label===b.feed_label&&Number(brief.max_cpc)===Number(b.max_cpc)&&brief.all_products===true,'Confirm Merchant Center ID, feed label, CPC and all products.');
 }else{
   const destination=URL.parse(brief.landing_url),url=new URL(b.final_url);
   ensure(destination?.protocol==='https:'&&destination.origin===url.origin&&destination.pathname===url.pathname&&
     [...destination.searchParams].every(([k,v])=>url.searchParams.get(k)===v)&&(!brief.utm_campaign||url.searchParams.get('utm_campaign')===brief.utm_campaign),'Check final URL and tracking.');
   ensure(unique(b.headlines)&&unique(b.descriptions)&&unique(b.languages)&&unique([b.landscape_id,b.square_id,b.logo_id]),'Duplicate ad copy, language or image.');
   ensure(b.type!=='pmax'||b.descriptions.some(v=>v.length<=60),'Include a short description.');
   for(const k of ['landscape_id','square_id','logo_id'] as const)ensure(brief[k]===b[k],'Review existing image asset IDs in the brief.');
 }
 return b;
}
const micros=(n:string)=>String(Math.round(Number(n)*1e6));
export function formatOperations(cid:string,b:Format){
 const root='customers/'+cid+'/',budget=root+'campaignBudgets/-1',campaign=root+'campaigns/-2',group=root+'adGroups/-3';
 const ops:Record<string,any>[]=[];
 const add=(name:string,create:object)=>ops.push({[name+'_operation']:{create}});
 const paused={status:'PAUSED'};
 add('campaign_budget',{resource_name:budget,amount_micros:micros(b.daily_budget),explicitly_shared:false,delivery_method:'STANDARD'});
 add('campaign',{resource_name:campaign,...paused,name:b.name,advertising_channel_type:channel[b.type],campaign_budget:budget,
   ...(b.start_date?{start_date_time:b.start_date+' 00:00:00'}:{}),...(b.end_date?{end_date_time:b.end_date+' 23:59:59'}:{}),
   contains_eu_political_advertising:'DOES_NOT_CONTAIN_EU_POLITICAL_ADVERTISING',
   geo_target_type_setting:{positive_geo_target_type:'PRESENCE'},
   ...(b.type==='shopping'?{manual_cpc:{},shopping_setting:{merchant_id:b.merchant_id,feed_label:b.feed_label,campaign_priority:0}}:{maximize_conversions:{}}),
   ...(b.type==='pmax'?{brand_guidelines_enabled:true}:{}),
   ...(b.type==='demand_gen'?{demand_gen_campaign_settings:{upgraded_targeting:false}}:{})});
 for(const loc of b.locations)add('campaign_criterion',{campaign,location:{geo_target_constant:'geoTargetConstants/'+loc}});
 if(b.type==='shopping'){
   add('ad_group',{resource_name:group,campaign,name:b.group,type:'SHOPPING_PRODUCT_ADS',...paused,cpc_bid_micros:micros(b.max_cpc)});
   add('ad_group_criterion',{ad_group:group,listing_group:{type:'UNIT'},cpc_bid_micros:micros(b.max_cpc),...paused});
   add('ad_group_ad',{ad_group:group,...paused,ad:{shopping_product_ad:{}}});
   return ops;
 }
 for(const lang of b.languages)add('campaign_criterion',{campaign,language:{language_constant:'languageConstants/'+lang}});
 const asset=(id:string)=>root+'assets/'+id;
 if(b.type==='pmax'){
   const asset_group=root+'assetGroups/-3';
   const links:{field_type:string;asset:string}[]=[];
   let index=4;
   function text(field_type:string,value:string){
     const resource_name=asset(String(-index++));
     add('asset',{resource_name,text_asset:{text:value}});
     links.push({field_type,asset:resource_name});
   }
   text('BUSINESS_NAME',b.business);
   for(const v of b.headlines)text('HEADLINE',v);
   text('LONG_HEADLINE',b.long_headline);
   for(const v of b.descriptions)text('DESCRIPTION',v);
   add('campaign_asset',{campaign,...links.shift()!});
   add('campaign_asset',{campaign,field_type:'LOGO',asset:asset(b.logo_id)});
   add('asset_group',{resource_name:asset_group,name:b.group,campaign,...paused,final_urls:[b.final_url]});
   links.push({field_type:'MARKETING_IMAGE',asset:asset(b.landscape_id)},{field_type:'SQUARE_MARKETING_IMAGE',asset:asset(b.square_id)});
   for(const link of links)add('asset_group_asset',{asset_group,...link});
 }else{
   const display=b.type==='display';
   add('ad_group',{resource_name:group,campaign,name:b.group,...paused,...(display?{type:'DISPLAY_STANDARD'}:{})});
   const image=(id:string)=>[{asset:asset(id)}];
   const creative={business_name:b.business,headlines:b.headlines.map(text=>({text})),descriptions:b.descriptions.map(text=>({text})),
     marketing_images:image(b.landscape_id),square_marketing_images:image(b.square_id),
     ...(display?{long_headline:{text:b.long_headline},square_logo_images:image(b.logo_id)}:{logo_images:image(b.logo_id)})};
   add('ad_group_ad',{ad_group:group,...paused,ad:{final_urls:[b.final_url],...(display?{}:{name:b.group}),
     [display?'responsive_display_ad':'demand_gen_multi_asset_ad']:creative}});
 }
 return ops;
}

export function formatColumns(b:Format){
 const cols:Record<string,string[]>={campaign_criterion:['location.geo_target_constant',...(b.type==='shopping'?[]:['language.language_constant'])]};
 if(b.type==='pmax'){
   cols.asset_group=['campaign','status','name','final_urls'];
   cols.asset=['text_asset.text'];
   cols.campaign_asset=['asset','campaign','field_type'];
   cols.asset_group_asset=['asset','asset_group','field_type'];
 }else{
   cols.ad_group=['campaign','status','name'];
   cols.ad_group_ad=['ad_group','status'];
   if(b.type==='shopping'){
     cols.ad_group.push('cpc_bid_micros');
     cols.ad_group_criterion=['ad_group','status','listing_group.type','cpc_bid_micros'];
   }else{
     const display=b.type==='display',kind=display?'responsive_display_ad':'demand_gen_multi_asset_ad';
     cols.ad_group_ad.push('ad.final_urls',...['business_name','headlines','descriptions','marketing_images','square_marketing_images',
       ...(display?['long_headline.text','square_logo_images']:['logo_images'])].map(k=>'ad.'+kind+'.'+k));
   }
 }
 return cols;
}
