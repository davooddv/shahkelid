import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';

type Dict=Record<string,any>;
function supportedFeatures(features:Dict[]){
  // Old creative reads include this retired umbrella flag. Meta rejects it on write.
  return {creative_features_spec:Object.fromEntries(features.filter(x=>x.feature!=='standard_enhancements')
    .map(x=>[x.feature,{enroll_status:x.enroll_status}]))};
}
type Identity={instagram:string;asset:string;whatsapp:string};
export type CopyFields={name:string; prior:string; feed:Dict; video?:Dict; enhancements?:Dict;identity?:Identity;
  button?:'LEARN_MORE';secondary?:Dict;threads?:string};
export function learnMore(copy:CopyFields,current:Dict,source:Dict){
  copy.button='LEARN_MORE';
  if(!copy.video){copy.feed.call_to_action_types=['LEARN_MORE'];return;}
  copy.video.call_to_action.type='LEARN_MORE';
  const config=current.asset_feed_spec?.call_ads_configuration;
  if(config)copy.feed.call_ads_configuration=config;
  const features=source.degrees_of_freedom_spec?.creative_features;
  if(features?.length)copy.enhancements=supportedFeatures(features);
  if(current.media_sourcing_spec?.images?.length)copy.secondary=current.media_sourcing_spec;
  if(current.object_story_spec.threads_user_id)copy.threads=String(current.object_story_spec.threads_user_id);
}
export function sharedIdentity(stories:Dict[],page:string,instagram:string):Identity {
  const found=new Set<string>();
  for(const cr of stories){
    const st=cr?.object_story_spec;
    if(String(st?.page_id)!==page || String(st.instagram_user_id)!==instagram ||
      (cr.instagram_user_id && String(cr.instagram_user_id)!==instagram)) throw new Error('Mixed Page or Instagram accounts.');
    const asset=String(st.instagram_asset_id),whatsapp=String(cr.wamo_whatsapp_identity_spec?.wamo_whatsapp_identity_id);
    if(/^\d+$/.test(asset)&&/^\d+$/.test(whatsapp)&&String(cr.instagram_user_id)===instagram)
      found.add(JSON.stringify({instagram,asset,whatsapp}));
  }
  if(found.size!==1) throw new Error('A single confirmed Instagram asset and WhatsApp identity are required.');
  const id:Identity=JSON.parse([...found][0]);
  if(stories.some(cr=>(cr.object_story_spec.instagram_asset_id!=null && String(cr.object_story_spec.instagram_asset_id)!==id.asset)||
     (cr.wamo_whatsapp_identity_spec && String(cr.wamo_whatsapp_identity_spec.wamo_whatsapp_identity_id)!==id.whatsapp)))
    throw new Error('Conflicting draft identities.');
  return id;
}
export function sameIdentity(cr:Dict,id:Identity){
  return String(cr?.instagram_user_id)===id.instagram && String(cr?.object_story_spec?.instagram_user_id)===id.instagram &&
    String(cr?.object_story_spec?.instagram_asset_id)===id.asset &&
    String(cr?.wamo_whatsapp_identity_spec?.wamo_whatsapp_identity_id)===id.whatsapp;
}
export function originalVariants(cr:Dict){
  const feed=cr.asset_feed_spec;
  if(!feed)return cr;
  const original=(a:Dict)=>!(a.action_type==='DEFAULT_ADD' && /^TEXT_GEN_SUGGESTION_.*_UNEDITED$/.test(a.asset_source));
  return {...cr,asset_feed_spec:{...feed,bodies:feed.bodies?.filter(original),titles:feed.titles?.filter(original),descriptions:feed.descriptions?.filter(original)}};
}
export const copySourceFields=['id','object_story_spec','asset_feed_spec','link_url','display_link','url_tags','body','title','description','degrees_of_freedom_spec'];
export function draftFingerprint(cr:Dict) {
  function stable(o:any):any {
    if(Array.isArray(o)) return o.map(stable);
    if(!o || typeof o!=='object') return o;
    return Object.fromEntries(Object.keys(o).sort().filter(k=>!['image_url','thumbnail_url'].includes(k)).map(k=>[k,stable(o[k])]));
  }
  return createHash('sha256').update(JSON.stringify(stable(cr))).digest('hex');
}
const labels=[
  ['images','hash','image_hash','image_label'],['bodies','text','body','body_label'],
  ['descriptions','text','description','description_label'],
  ['titles','text','title','title_label'],['link_urls','website_url','link_url','link_url_label']
];
const placementKey=(k:string)=>k==='publisher_platforms'||k.endsWith('_positions');
const sorted=(rows:any[],key:string)=>rows.map(a=>String(a[key])).sort();

// The connector flattens labels to names and resolves the chosen values on read.
// Reconnect them to the actual assets instead of putting a feed ID in the draft.
export function copyFields(source:Dict,current:Dict,name:string):CopyFields {
  const {asset_feed_spec:f,object_story_spec:story}=source;
  if(!f || source.url_tags || !source.link_url || !source.display_link ||
      ['titles','bodies','descriptions'].some(k=>!f[k]?.length||f[k].some((x:Dict)=>!x.text?.trim())))
    throw new Error('Missing source text or links, or separate URL tags need review.');
  const copy:CopyFields={name,prior:draftFingerprint(current),feed:{}};
  const feed=copy.feed;
  for(const key of ['bodies','titles','descriptions']) feed[key]=f[key].map(({text}:Dict)=>({text}));
  if(f.optimization_type==='DEGREES_OF_FREEDOM' && story?.video_data){
    const v=story.video_data;
    if(!v.video_id||!v.image_hash||!v.call_to_action?.type||v.call_to_action.value?.link!==source.link_url)
      throw new Error('Unconfirmed original video.');
    copy.video={video_id:String(v.video_id),image_hash:v.image_hash,message:source.body,title:source.title,
      link_description:source.description,call_to_action:{type:v.call_to_action.type,value:{link:source.link_url,link_caption:source.display_link}}};
    if(!copy.video.message||!copy.video.title||!copy.video.link_description) throw new Error('Missing original video text.');
    feed.optimization_type=f.optimization_type;
    return copy;
  }
  if(f.optimization_type!=='PLACEMENT'||!f.images?.length||f.images.some((i:Dict)=>!i?.hash)||f.videos?.length||!f.asset_customization_rules?.length||
     f.link_urls?.length!==1 || f.link_urls[0].website_url!==source.link_url || f.link_urls[0].display_url!==source.display_link ||
     !f.call_to_action_types?.length || !f.ad_formats?.length) throw new Error('Unsupported original placement configuration.');
  Object.assign(feed,{optimization_type:f.optimization_type,images:f.images.map(({hash}:Dict)=>({hash})),
    link_urls:[{website_url:source.link_url,display_url:source.display_link}],call_to_action_types:f.call_to_action_types,ad_formats:f.ad_formats});
  feed.asset_customization_rules=f.asset_customization_rules.map((r:Dict)=>{
    const rule:Dict={priority:r.priority,customization_spec:Object.fromEntries(Object.entries(r).filter(([k])=>placementKey(k)))};
    if(Object.keys(r).some(k=>k!=='priority'&&!placementKey(k)&&!labels.some(l=>l[2]===k||l[3]===k)))
      throw new Error('Additional placement fields need review.');
    for(const [list,key,field,label] of labels){
      if(!r[label]&&!r[field]&&list!=='images') continue;
      const matches=feed[list].filter((x:Dict)=>x[key]===r[field]);
      if(matches.length!==1||!r[label]||!r[field]) throw new Error('Unresolved placement label.');
      const item=matches[0];
      if(!(item.adlabels??=[]).some((l:Dict)=>l.name===r[label])) item.adlabels.push({name:r[label]});
      rule[label]={name:r[label]};
    }
    return rule;
  });
  if(feed.images.some((i:Dict)=>!i.adlabels?.length)||feed.asset_customization_rules.filter((r:Dict)=>!r.customization_spec.publisher_platforms).length!==1)
    throw new Error('Placement image or fallback missing.');
  const features=source.degrees_of_freedom_spec?.creative_features;
  if(features?.length) copy.enhancements=supportedFeatures(features);
  return copy;
}

export function copyCreative(m:{creative:string;page:string;instagram:string;copy?:CopyFields},explicit=false){
  const copy=m.copy!;
  // Original video references materialize the full video_data and variants,
  // including the approved cover and any secondary media.
  if(copy.video&&!copy.button&&!explicit) return {creative_id:m.creative};
  const id=copy.identity;
  return {object_story_spec:{page_id:m.page,instagram_user_id:m.instagram,...(id?{instagram_asset_id:id.asset}:{}),
      ...(copy.threads?{threads_user_id:copy.threads}:{}),...(copy.video?{video_data:copy.video}:{})},asset_feed_spec:copy.feed,
    ...(copy.threads?{threads_user_id:copy.threads}:{}),...(copy.secondary?{media_sourcing_spec:copy.secondary}:{}),
    ...(id?{instagram_user_id:id.instagram,wamo_whatsapp_identity_spec:{wamo_whatsapp_identity_id:id.whatsapp}}:{}),
    ...(copy.enhancements?{degrees_of_freedom_spec:copy.enhancements}:{})};
}

function placements(feed:Dict) {
  return feed.asset_customization_rules.map((rule:Dict)=>{
    const spec=rule.customization_spec??rule;
    const positions=Object.fromEntries(Object.entries(spec).filter(([k,v])=>placementKey(k)&&Array.isArray(v)&&v.length)
      .map(([k,v])=>[k,[...(v as string[])].sort()]));
    const selected=labels.map(([list,key,field,label])=>{
      const tag=rule[label]?.name??rule[label];
      if(!tag) return rule[field]??null;
      return feed[list]?.find((x:Dict)=>x.adlabels?.some((l:Dict)=>l.name===tag))?.[key]??rule[field]??null;
    });
    return {priority:rule.priority,positions,selected};
  });
}
export function completeCopy(cr:Dict,copy:CopyFields) {
  if(!cr || !copy?.feed) return false;
  if(copy.enhancements) {
    const actual=cr.degrees_of_freedom_spec;
    const features=actual?.creative_features;
    if(!isDeepStrictEqual(Array.isArray(features)?supportedFeatures(features):actual,copy.enhancements)) return false;
  }
  if(copy.identity&&!sameIdentity(cr,copy.identity))return false;
  if(copy.button && cr.call_to_action_type && cr.call_to_action_type!==copy.button)return false;
  if(copy.threads && String(cr.object_story_spec?.threads_user_id)!==copy.threads)return false;
  if(copy.secondary && !isDeepStrictEqual(cr.media_sourcing_spec?.images?.map((x:Dict)=>x.hash),copy.secondary.images.map((x:Dict)=>x.hash)))return false;
  if(copy.feed.call_ads_configuration&&!isDeepStrictEqual(copy.feed.call_ads_configuration,cr.asset_feed_spec?.call_ads_configuration))return false;
  const actual=cr?.asset_feed_spec, f=copy.feed;
  if(!actual||actual.optimization_type!==f.optimization_type) return false;
  for(const k of ['titles','bodies','descriptions']){
    if(!Array.isArray(actual[k])||!Array.isArray(f[k])||!f[k].length ||
      [...actual[k],...f[k]].some(x=>typeof x?.text!=='string'||!x.text.trim()) ||
      !isDeepStrictEqual(sorted(actual[k],'text'),sorted(f[k],'text'))) return false;
  }
  if(copy.video){
    const v=cr.object_story_spec?.video_data, expected=copy.video,cta=v?.call_to_action;
    return !!v && ['video_id','image_hash','message','title','link_description'].every(k=>
      expected[k]!=null && String(expected[k]).trim()!=='' && String(v[k])===String(expected[k])) &&
      cta?.type===expected.call_to_action.type && cta?.value?.link===expected.call_to_action.value.link &&
      cta?.value?.link_caption===expected.call_to_action.value.link_caption;
  }
  const link=actual.link_urls?.[0],expected=f.link_urls[0];
  return isDeepStrictEqual(actual.ad_formats,f.ad_formats) &&
    Array.isArray(actual.images)&&isDeepStrictEqual(sorted(actual.images,'hash'),sorted(f.images,'hash')) &&
    actual.link_urls?.length===1 && link?.website_url===expected.website_url && link?.display_url===expected.display_url &&
    isDeepStrictEqual(actual.call_to_action_types,f.call_to_action_types) && Array.isArray(actual.asset_customization_rules) &&
    isDeepStrictEqual(placements(actual),placements(f));
}
