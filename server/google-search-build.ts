import {formatColumns,formatOperations,channel,type Format} from './google-formats.ts';
import { z } from 'zod';

const copy = (limit:number) => z.string().trim().min(1).max(limit).regex(/^[^\x00-\x1f\x7f]+$/);
const id = z.string().regex(/^[1-9]\d{0,18}$/);
const money = z.string().regex(/^(?:0|[1-9]\d{0,8})(?:\.\d{1,6})?$/).refine(v=>Number(v)>0);
const keyword = z.strictObject({ text:copy(80), match:z.enum(['EXACT','PHRASE','BROAD']) });
const ad = z.strictObject({
  final_url:z.string().max(2048).url().refine(s=>{
    try {const u=new URL(s);return u.protocol==='https:'&&!u.username&&!u.password;}catch{return false;}
  }),
  path1:copy(15).optional(),path2:copy(15).optional(),
  headlines:z.array(copy(30)).min(3).max(15), pin_first_headline:z.boolean().optional().describe('True keeps the first headline in position 1.'), descriptions:z.array(copy(90)).min(2).max(4)
});
export const searchBuild = z.strictObject({
  name:copy(100), currency:z.string().regex(/^[A-Z]{3}$/), daily_budget:money,
  start_date:z.iso.date().optional(),end_date:z.iso.date().optional(),
  eu_political_ads:z.literal(false).optional().describe('Set false only with an explicit non-political declaration from the brief or owner. Leave it out otherwise: the panel then prepares the Editor file.'),
  locations:z.array(id).min(1).max(1000).describe('Verified geo target constant IDs, presence only. Send the whole approved area, also when it is long.'),
  excluded_locations:z.array(id).max(1000).optional(),
  languages:z.array(id).min(1).max(20).describe('Verified language constant IDs.'),
  bidding:z.discriminatedUnion('strategy',[
    z.strictObject({strategy:z.literal('MAXIMIZE_CONVERSIONS'),target_cpa:money.optional()}),
    z.strictObject({strategy:z.literal('MAXIMIZE_CLICKS'),max_cpc:money})
  ]),
  negatives:z.array(keyword).max(2000),
  groups:z.array(z.strictObject({name:copy(100),keywords:z.array(keyword).min(1).max(500),ads:z.array(ad).min(1).max(3)})).min(1).max(100)
});
type Build=z.infer<typeof searchBuild>;
type Call=(tool:string,args:any,write?:boolean)=>Promise<any>;
function requireBuild(ok:unknown,reason:string):asserts ok {
  if(!ok) throw Object.assign(new Error(reason),{status:409});
}
const micros=(amount:string)=>String(Math.round(Number(amount)*1e6));
const unique=(values:string[])=>new Set(values.map(v=>v.toLowerCase())).size===values.length;
export function validateBuild(input:unknown,settings:any,direct=true):Build {
  const parsed=searchBuild.safeParse(input);
  requireBuild(parsed.success,'Invalid Search build. Check '+parsed.error?.issues[0]?.path.join('.')+'.');
  const b=parsed.data;
  requireBuild(!direct||b.eu_political_ads===false,'Confirm that this is not EU political advertising.');
  requireBuild(b.currency===settings?.currency,'Search currency differs from this workspace.');
  requireBuild(!b.start_date||!b.end_date||b.start_date<=b.end_date,'Invalid Search date range.');
  const cap=settings?.guardrails?.max_daily_budget;
  requireBuild(!cap||Number(b.daily_budget)<=Number(cap),'Search daily budget exceeds the workspace limit.');
  requireBuild(unique(b.groups.map(g=>g.name))&&unique([...b.locations,...(b.excluded_locations??[])])&&unique(b.languages),'Duplicate ad group, location or language.');
  const key=(k:Build['negatives'][number])=>k.match+' '+k.text.toLowerCase();
  const negatives=b.negatives.map(key);
  requireBuild(unique(negatives),'Duplicate negative keyword.');
  for(const g of b.groups){
    const keys=g.keywords.map(key);
    requireBuild(unique(keys)&&!keys.some(k=>negatives.includes(k)),'Duplicate or excluded keyword.');
    for(const a of g.ads) {
      requireBuild(unique(a.headlines)&&unique(a.descriptions),'Duplicate ad text.');
      requireBuild(!a.path2||!!a.path1,'Set the first display path before the second.');
    }
  }
  return b;
}

export function checkSearchBrief(config:any,b:Build,direct=true){
  requireBuild(config?.type==='search'&&config.mode!=='clone'&&(!direct||config.non_political===true),
    'Confirm the non-political Search declaration in the campaign brief or use Editor.');
  requireBuild(Number(config.daily_budget)===Number(b.daily_budget)&&!config.search_partners&&!config.display_expansion&&
    (!config.ad_schedule||/^all (day|hours)$/i.test(config.ad_schedule.trim()))&&
    (config.start_date||'')===(b.start_date||'')&&(config.end_date||'')===(b.end_date||''),
    'Budget, dates or network settings differ from the supported Search brief. Use Editor for custom schedules.');
  const destination=URL.parse(config.landing_url);
  requireBuild(destination&&b.groups.every(g=>g.ads.every(ad=>new URL(ad.final_url).hostname===destination.hostname)),
    'Review the landing domain against the Search brief.');
  if(config.match_policy)for(const g of b.groups)for(const k of g.keywords){
    requireBuild((config.match_policy!=='Exact only'||k.match==='EXACT')&&
      (k.match!=='BROAD'||config.match_policy==='Include broad match as a controlled test'),'Match type conflicts with the brief.');
  }
  const strategy=config.bidding;
  if(strategy&&strategy!=='Let the team decide from the data'){
    const bid=b.bidding;
    requireBuild((strategy==='Maximise clicks'&&bid.strategy==='MAXIMIZE_CLICKS'&&(!config.max_cpc||Number(config.max_cpc)===Number(bid.max_cpc)))||
      (strategy==='Maximise conversions'&&bid.strategy==='MAXIMIZE_CONVERSIONS'&&!bid.target_cpa)||
      (strategy==='Target CPA'&&bid.strategy==='MAXIMIZE_CONVERSIONS'&&!!bid.target_cpa&&(!config.target_cpa||Number(config.target_cpa)===Number(bid.target_cpa))),
      'Bidding differs from the brief or requires Editor.');
  }
}

// Construct a closed create-only graph. No caller-supplied operations or existing resource targets.
export function searchOperations(cid:string,b:Build){
  const prefix='customers/'+cid+'/', budget=prefix+'campaignBudgets/-1',campaign=prefix+'campaigns/-2';
  const operations:Record<string,any>[]=[];
  const add=(family:string,create:object)=>operations.push({[family+'_operation']:{create}});
  add('campaign_budget',{resource_name:budget,amount_micros:micros(b.daily_budget),explicitly_shared:false,delivery_method:'STANDARD'});
  add('campaign',{resource_name:campaign,name:b.name,advertising_channel_type:'SEARCH',status:'PAUSED',campaign_budget:budget,
    ...(b.start_date?{start_date_time:b.start_date+' 00:00:00'}:{}),
    ...(b.end_date?{end_date_time:b.end_date+' 23:59:59'}:{}),
    network_settings:{target_google_search:true,target_search_network:false,target_content_network:false,target_partner_search_network:false},
    geo_target_type_setting:{positive_geo_target_type:'PRESENCE'},
    contains_eu_political_advertising:'DOES_NOT_CONTAIN_EU_POLITICAL_ADVERTISING',
    ...(b.bidding.strategy==='MAXIMIZE_CLICKS'?{target_spend:{cpc_bid_ceiling_micros:micros(b.bidding.max_cpc)}}:
      {maximize_conversions:b.bidding.target_cpa?{target_cpa_micros:micros(b.bidding.target_cpa)}:{}})});
  for(const loc of b.locations)add('campaign_criterion',{campaign,location:{geo_target_constant:'geoTargetConstants/'+loc}});
  for(const loc of b.excluded_locations??[])add('campaign_criterion',{campaign,negative:true,location:{geo_target_constant:'geoTargetConstants/'+loc}});
  for(const lang of b.languages)add('campaign_criterion',{campaign,language:{language_constant:'languageConstants/'+lang}});
  for(const k of b.negatives)add('campaign_criterion',{campaign,negative:true,keyword:{text:k.text,match_type:k.match}});
  b.groups.forEach((g,i)=>{
    const group=prefix+'adGroups/-'+(3+i);
    add('ad_group',{resource_name:group,name:g.name,campaign,status:'PAUSED',type:'SEARCH_STANDARD'});
    for(const k of g.keywords)add('ad_group_criterion',{ad_group:group,status:'PAUSED',keyword:{text:k.text,match_type:k.match}});
    for(const a of g.ads)add('ad_group_ad',{ad_group:group,status:'PAUSED',ad:{
      final_urls:[a.final_url],responsive_search_ad:{...(a.path1?{path1:a.path1}:{}),...(a.path2?{path2:a.path2}:{}),headlines:a.headlines.map((text,i)=>({text,...(a.pin_first_headline&&!i?{pinned_field:'HEADLINE_1'}:{})})),descriptions:a.descriptions.map(text=>({text}))}
    }});
  });
  return operations;
}

// Google language constants with the code Google Ads Editor uses. Any other language is set by hand after the import.
const LANGUAGE:Record<string,string>={1000:'en',1001:'de',1002:'fr',1003:'es',1004:'it',1005:'ja',1009:'da',1010:'nl',1011:'fi',1012:'ko',1013:'no',1014:'pt',1015:'sv',1017:'zh_CN',1018:'zh_TW',1019:'ar',
  1020:'bg',1021:'cs',1022:'el',1023:'hi',1024:'hu',1025:'id',1026:'is',1027:'iw',1028:'lv',1029:'lt',1030:'pl',1031:'ru',1032:'ro',1033:'sk',1034:'sl',1035:'sr',1036:'uk',1037:'tr',1038:'ca',1039:'hr',1040:'vi',1041:'ur',1042:'tl',1043:'et',1044:'th',1064:'fa'};
/** The whole campaign as one Google Ads Editor import file, everything paused. The panel writes it, so no agent retypes a build. */
export function editorFile(b:Build){
  const word={EXACT:'Exact',PHRASE:'Phrase',BROAD:'Broad'};
  const rows:Record<string,string>[]=[{Campaign:b.name,'Campaign Type':'Search',Networks:'Google search','Campaign Status':'Paused',Budget:b.daily_budget,'Budget type':'Daily',
    'Bid Strategy Type':b.bidding.strategy==='MAXIMIZE_CLICKS'?'Maximize clicks':'Maximize conversions',
    ...(b.bidding.strategy==='MAXIMIZE_CLICKS'?{'Maximum CPC bid limit':b.bidding.max_cpc}:b.bidding.target_cpa?{'Target CPA':b.bidding.target_cpa}:{}),
    Languages:b.languages.map(l=>LANGUAGE[l]).filter(Boolean).join(';'),'Targeting method':'Location of presence',
    ...(b.start_date?{'Start Date':b.start_date}:{}),...(b.end_date?{'End Date':b.end_date}:{}),
    ...(b.eu_political_ads===false?{'EU political ads':"Doesn't have EU political ads"}:{})}];
  for(const l of b.locations)rows.push({Campaign:b.name,ID:l});
  for(const l of b.excluded_locations??[])rows.push({Campaign:b.name,ID:l,'Criterion Type':'Campaign Negative'});
  for(const k of b.negatives)rows.push({Campaign:b.name,Keyword:k.text,'Criterion Type':'Campaign Negative '+word[k.match]});
  for(const g of b.groups){
    rows.push({Campaign:b.name,'Ad Group':g.name,'Ad Group Status':'Paused'});
    for(const k of g.keywords)rows.push({Campaign:b.name,'Ad Group':g.name,Keyword:k.text,'Criterion Type':word[k.match],Status:'Paused'});
    for(const a of g.ads)rows.push({Campaign:b.name,'Ad Group':g.name,'Ad type':'Responsive search ad',Status:'Paused','Final URL':a.final_url,
      ...(a.path1?{'Path 1':a.path1}:{}),...(a.path2?{'Path 2':a.path2}:{}),
      ...Object.fromEntries(a.headlines.map((v,i)=>['Headline '+(i+1),v])),...(a.pin_first_headline?{'Headline 1 position':'1'}:{}),...Object.fromEntries(a.descriptions.map((v,i)=>['Description '+(i+1),v]))});
  }
  const columns=[...new Set(rows.flatMap(r=>Object.keys(r)))];
  const cell=(v='')=>{return /[",\n]/.test(v)?'"'+v.replaceAll('"','""')+'"':v;};
  return '\ufeff'+[columns,...rows.map(r=>columns.map(c=>r[c]))].map(r=>r.map(v=>cell(v)).join(',')).join('\r\n')+'\r\n';
}
export const unlistedLanguages=(b:Build)=>b.languages.filter(l=>!LANGUAGE[l]);

const field=(obj:any,key:string)=>obj?.[key]??obj?.[key.replace(/_([a-z])/g,(_,c)=>c.toUpperCase())];
export async function createSearch(cid:string,b:Build,call:Call,record:(id:string)=>void){
  return createCampaign(cid,b,call,record);
}
export async function createCampaign(cid:string,b:Build|Format,call:Call,record:(id:string)=>void) {
  const format='type' in b?b:null;
  const ops='type' in b?formatOperations(cid,b):searchOperations(cid,b);
  const read=async(query:string)=>{
    const result=await call('GOOGLEADS_SEARCH_GAQL',{query});
    requireBuild(Array.isArray(result.results)&&!field(result,'next_page_token'),'Incomplete Google Ads read.');
    return result.results as any[];
  };
  const checkCustomer=async()=>{
    const rows=await read('SELECT customer.id, customer.currency_code, customer.manager FROM customer LIMIT 1');
    const customer=rows[0]?.customer;
    requireBuild(rows.length===1&&String(customer?.id)===cid&&field(customer,'currency_code')===b.currency&&customer.manager===false,'Check the customer account and currency.');
  };
  const request={mutate_operations:ops,partial_failure:false,response_content_type:'RESOURCE_NAME_ONLY'};
  await checkCustomer();
  await call('GOOGLEADS_BATCH_MUTATE',{...request,validate_only:true});
  await checkCustomer();
  const result=await call('GOOGLEADS_BATCH_MUTATE',{...request,validate_only:false},true);
  const responses=field(result,'mutate_operation_responses');
  const resource=(i:number)=>field(field(responses?.[i],Object.keys(ops[i])[0].replace(/_operation$/,'_result')),'resource_name');
  const prefix='customers/'+cid+'/';
  const campaign=resource(1);
  requireBuild(typeof campaign==='string'&&campaign.startsWith(prefix+'campaigns/')&&id.safeParse(campaign.split('/')[3]).success&&campaign.split('/').length===4,'Missing campaign ID.');
  const campaignId=campaign.split('/')[3];
  record(campaignId);
  requireBuild(Array.isArray(responses)&&responses.length===ops.length,'Missing creation receipts.');
  requireBuild(typeof resource(0)==='string'&&resource(0).startsWith(prefix+'campaignBudgets/'),'Missing budget receipt.');
  const extra=format?.type==='shopping'?'campaign.shopping_setting.merchant_id, campaign.shopping_setting.feed_label, ':'';
  const rows=await read('SELECT '+extra+'customer.id, customer.currency_code, campaign.resource_name, campaign.status, campaign.name, campaign.advertising_channel_type, campaign_budget.resource_name, campaign_budget.amount_micros, campaign_budget.explicitly_shared FROM campaign WHERE campaign.id = '+campaignId);
  const row=rows[0], budget=field(row,'campaign_budget');
  requireBuild(rows.length===1&&String(row?.customer?.id)===cid&&field(row.customer,'currency_code')===b.currency&&
    field(row.campaign,'resource_name')===campaign&&row.campaign.status==='PAUSED'&&row.campaign.name===b.name&&
    field(row.campaign,'advertising_channel_type')===(format?channel[format.type]:'SEARCH')&&field(budget,'resource_name')===resource(0)&&
    String(field(budget,'amount_micros'))===micros(b.daily_budget)&&field(budget,'explicitly_shared')===false,'Campaign verification failed.');
  if(format?.type==='shopping'){
    const shopping=field(row.campaign,'shopping_setting');
    requireBuild(String(field(shopping,'merchant_id'))===format.merchant_id&&field(shopping,'feed_label')===format.feed_label,'Merchant or feed verification failed.');
  }
  const resourcesByTempId=new Map<string,string>();
  ops.forEach((op,i)=>{
    const temp=Object.values(op)[0].create.resource_name;
    if(temp)resourcesByTempId.set(temp,resource(i));
  });
  const targets:Record<string,string[]>=format?formatColumns(format):{
    campaign_criterion:['location.geo_target_constant','language.language_constant','negative','keyword.text','keyword.match_type'],
    ad_group:['name','campaign','status'],
    ad_group_criterion:['ad_group','keyword.text','keyword.match_type','status'],
    ad_group_ad:['ad_group','ad.final_urls','ad.responsive_search_ad.headlines','ad.responsive_search_ad.descriptions','status']
  };
  for(const [family,columns] of Object.entries(targets)){
    const expected=ops.flatMap((op,i)=>op[family+'_operation']?[resource(i)]:[]);
    const assets=family==='asset';
    // Google refuses a filter on a field that is not selected for link resources.
    const selection=['resource_name',...columns].map(column=>family+'.'+column.replace(/\.long_headline\.text$/,'.long_headline')).join(', ')+(assets?'':', campaign.id');
    if(assets)requireBuild(expected.every(s=>typeof s==='string'&&s.startsWith(prefix+'assets/')&&/^\d+$/.test(s.slice((prefix+'assets/').length))),'Invalid asset receipt.');
    const filter=assets?"asset.resource_name IN ("+expected.map(v=>"'"+v+"'").join(',')+")":'campaign.id = '+campaignId;
    const children=await read('SELECT '+selection+' FROM '+family+' WHERE '+filter);
    const actualByName=new Map(children.map(r=>[field(field(r,family),'resource_name'),field(r,family)]));
    requireBuild(children.length===expected.length&&new Set(expected).size===expected.length,'Incomplete child verification.');
    ops.forEach((op,i)=>{
      const approved=op[family+'_operation']?.create;
      if(!approved)return;
      const name=resource(i),child=actualByName.get(name);
      requireBuild(typeof name==='string'&&name.startsWith(prefix)&&child,'Missing child ID.');
      for(const path of columns){
        const get=(obj:any)=>path.split('.').reduce(field,obj);
        const value=get(approved)??(path==='negative'?false:undefined);
        if(value===undefined)continue;
        const actual=get(child);
        if(Array.isArray(value)){
          const texts=(items:any[])=>items.map(v=>v?.text??v?.asset??v).sort();
          requireBuild(Array.isArray(actual)&&JSON.stringify(texts(actual))===JSON.stringify(texts(value)),'Ad content mismatch.');
          const pinned=(items:any[])=>items.filter(v=>field(v,'pinned_field')==='HEADLINE_1').map(v=>v.text).join();
          requireBuild(pinned(actual)===pinned(value),'Pinned headline mismatch.');
        }else requireBuild(actual===(['campaign','ad_group','asset_group','asset'].includes(path)?resourcesByTempId.get(value)??value:value),'Child field mismatch.');
      }
    });
  }
  return campaignId;
}
