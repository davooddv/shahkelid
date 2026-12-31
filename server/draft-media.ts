import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { createHash } from 'node:crypto';
import { connectorTransport } from './connector-transport.ts';
import { metaConnector } from './project-connectors.ts';
import { one, J } from './db.ts';
import { metaEntities } from './meta-entities.ts';
import { metaReadiness } from './meta-access.ts';
import type { RunTools } from './codex-tools.ts';
import { completeCopy, copyCreative, copyFields, copySourceFields, draftFingerprint, sharedIdentity, originalVariants, learnMore, type CopyFields } from './draft-copy.ts';

export type MediaTarget = {id:string; parent:string; campaign:string; source:string; creative:string; updated:number; page:string; instagram:string;
  recheck?:{name:string;feed?:string;video?:string;cover?:string};copy?:CopyFields;pixel?:string;setPixel?:boolean};

export function tracksPixel(spec:any,pixel:string){
  return Array.isArray(spec)&&spec.some(s=>s?.['action.type']?.includes('offsite_conversion')&&
    (Array.isArray(s.fb_pixel)?s.fb_pixel.map(String).includes(pixel):String(s.fb_pixel)===pixel));
}
export function copyUpdate(m:MediaTarget){
  return {creative:copyCreative(m),...(m.setPixel?{tracking_specs:[{'action.type':['offsite_conversion'],fb_pixel:m.pixel}]}:{})};
}

// Exact approved references require no model-generated arguments or retries.
export async function executeDraftMedia(tools:RunTools,account:string,targets:MediaTarget[],verified:()=>boolean) {
  const read=async(level:string,live=false)=>{
    const r=await tools.call('meta-ads__ads_get_ad_entities',{ad_account_id:account,level,limit:100,
      ...(live?{object_state:'live',object_ids:targets.map(t=>t.source),fields:['id','creative','adset_id','campaign_id']}:
        {object_state:'draft',fields:['id','name','status','effective_status']})});
    const d=J<any>(r.content.find(b=>b.type==='text')?.text,{});
    const rows=metaEntities(live?d.ad_entities:d.ad_drafts);
    if(r.isError || d.error || !Array.isArray(rows) || d.next_cursor || d.has_more) throw new Error('Incomplete Meta preflight or verification.');
    return rows;
  };
  const [cp,sets,source]=await Promise.all([read('campaign'),read('adset'),read('ad',true)]);
  const {campaign,parent}=targets[0];
  if([cp.find(r=>r.ad_object_id===campaign),sets.find(r=>r.ad_object_id===parent&&r.parent_ad_object_id===campaign)]
    .some(r=>r?.action!=='add'||r.status!=='EDITING'||r.validation_status!=='VALIDATED'||r.active_errors?.length||r.publish_error) ||
    !targets.every(t=>source.some(s=>s.id===t.source&&s.creative_id===t.creative))) throw new Error('Parent draft or original creative changed.');
  for(let i=0;i<targets.length;i++) {
    const r=await tools.call('apply_approved_draft_step',{order:i+1});
    if(r.isError) {
      const reason=String(r.content.find(b=>b.type==='text')?.text??'').slice(0,320);
      throw new Error(/^(متا دکمه|تطبیق آگهی)/.test(reason)?reason:'Draft media stopped at step '+(i+1)+'. Inspect before retry. '+reason);
    }
  }
  const rows=await read('ad');
  const ok=verified() && targets.every(t=>rows.some(r=>matchesDraftAd(r,t,true)));
  const validation=!!targets[0].recheck;
  const answer=targets[0].copy?.button ? (ok?'دکمهٔ Learn More، محتوای اصلی و شناسه‌های اینستاگرام و واتساپ'+(targets[0].pixel?' و پیکسل سایت':'')+' در '+targets.length+' پیش‌نویس متا تأیید شد. چیزی منتشر نشد.':'تأیید کامل تغییرات پیش‌نویس ممکن نشد.')
    :targets[0].copy?.identity ? (ok?'شناسه‌های اینستاگرام و واتساپ و محتوای '+targets.length+' آگهی در داده‌های پیش‌نویس متا بررسی شد. فرم ویرایش بررسی نشده و چیزی منتشر نشد.':'ذخیرهٔ هویت آگهی‌ها تأیید نشد.')
    : targets[0].copy ? (ok?'متن‌ها، تیترها، توضیحات، لینک‌ها و رسانه‌های '+targets.length+' آگهی در داده‌های پیش‌نویس متا تطبیق داده شد. نمایش فرم ویرایش جداگانه بررسی می‌شود.':'تطبیق کامل محتوای پیش‌نویس تأیید نشد.')
    : validation ? (ok ? 'متا اعتبارسنجی '+targets.length+' آگهی پیش‌نویس را تأیید کرد. چیزی منتشر نشد.'
    : 'متا هنوز اعتبارسنجی همهٔ آگهی‌ها را تأیید نکرده است.')
    : ok ? 'تصاویر اصلی '+targets.length+' آگهی در پیش‌نویس متا بازیابی شد. چیزی منتشر نشد.'
    : 'متا بازیابی همهٔ تصاویر را تأیید نکرد. پیش از تلاش مجدد پیش‌نویس را بررسی کنید.';
  await tools.call('report_execution',{success:ok,summary:answer,platform_ids:targets.filter(t=>rows.some(r=>matchesDraftAd(r,t,true))).map(t=>t.id),
    verification:targets[0].copy?'Checked explicit draft variants, media, links, identities and status. Editor rendering is independent.':
      validation ? 'Checked VALIDATED status, name, source, identities and media on unpublished drafts. No publication or activation.'
      : 'Draft ad, parent, source, identities, creative and asset feed checked after update. Delivery validation is separate.'});
  return {value:{answer},threadId:undefined,usage:{input_tokens:0,output_tokens:0}};
}
export function rejectedSeeMore(row:any){
  const ctas=row?.values?.creative?.new?.asset_feed_spec?.call_to_action_types;
  return row?.validation_status==='HAS_ERRORS' && row.active_errors?.length===1 &&
    String(row.active_errors[0].error_code)==='1885396' && ctas?.length===1 && ctas[0]==='SEE_MORE';
}
export function matchesDraftAd(row:any, m:MediaTarget, restored=false) {
  const v=row?.values, cr=v?.creative?.new, story=cr?.object_story_spec;
  const repairing=!restored && m.copy?.button==='LEARN_MORE' && rejectedSeeMore(row);
  if (!cr || row.ad_object_id!==m.id || row.ad_object_type!=='ad' || row.action!=='add' || row.status!=='EDITING' ||
      row.effective_status==='ACTIVE' || row.publish_error || !Array.isArray(row.active_errors) ||
      (!repairing&&(row.active_errors.length||!['VALIDATED','NEEDS_VALIDATION'].includes(row.validation_status))) || row.parent_ad_object_id!==m.parent ||
      v.adset_id?.new!==m.parent || v.campaign_id?.new!==m.campaign || v.source_ad_id?.new!==m.source ||
      String(story?.page_id)!==m.page || String(story?.instagram_user_id??'')!==m.instagram) return false;
  if(m.pixel && (restored||!m.setPixel ? !tracksPixel(v.tracking_specs?.new,m.pixel) : v.tracking_specs?.new?.length))return false;
  if(m.copy) return v.name?.new===m.copy.name && (restored
    ? row.validation_status==='VALIDATED' && completeCopy(cr,m.copy)
    : row.time_updated===m.updated && draftFingerprint(cr)===m.copy.prior);
  if (m.recheck) {
    const {name,feed,video,cover}=m.recheck;
    return v.name?.new===name && String(cr.creative_id)===m.creative &&
      (feed ? String(cr.asset_feed_id)===feed : !!video && !!cover &&
        String(story.video_data?.video_id)===video && story.video_data?.image_hash===cover) &&
      (restored ? row.validation_status==='VALIDATED' :
        row.validation_status==='NEEDS_VALIDATION' && row.time_updated===m.updated);
  }
  if (restored) return String(cr.creative_id)===m.creative && !!cr.asset_feed_id;
  return row.time_updated===m.updated && !cr.creative_id && !cr.asset_feed_id && !cr.object_story_id &&
    !story.video_data && !cr.asset_feed_spec?.images?.length && !cr.asset_feed_spec?.videos?.length &&
    ![cr,story.template_data,story.link_data].some(o=>o?.image_hash || o?.image_url || o?.picture || o?.child_attachments?.length);
}

// Repair only a missing placement feed on a previously approved copy. Never infer pairs by name.
export async function draftMediaProposal(w:any, campaign:string, fix:{previous_action:string;ad_set_id:string;validate_ids?:string[];copy_ids?:string[];restore_identity?:boolean;button?:'LEARN_MORE';pixel?:string}) {
  const requested=fix.validate_ids;
  const copies=fix.copy_ids;
  if((fix.button&&!fix.restore_identity)||(fix.pixel&&!fix.button))throw new Error('Review identities and website CTA first.');
  if(fix.restore_identity&&!copies)throw new Error('Specify exact draft copies.');
  if(copies && (requested||!copies.length||new Set(copies).size!==copies.length)) throw new Error('Specify distinct draft copies only.');
  const prev=one(`SELECT a.* FROM actions a JOIN runs r ON r.id=a.run_id AND r.workspace_id=a.workspace_id
    JOIN pipeline_runs p ON p.id=r.pipeline_run_id AND p.workspace_id=a.workspace_id
    WHERE a.id=? AND a.workspace_id=? AND a.status='done' AND a.platform='meta'
    AND a.exec_run_id IS NOT NULL AND a.decided_at IS NOT NULL AND json_extract(p.params,'$.campaign_id')=?`,
    fix.previous_action,w.id,campaign);
  const payload=J<any>(prev?.payload,{});
  const [first,...steps]=payload.steps??[];
  const parent=payload.draft_zip_fix?.parent??first?.params?.campaign_id;
  const {accountId:account,accountVerified}=metaReadiness(w);
  const connector=metaConnector(w);
  if (!accountVerified || !connector || !account || !payload.draft_only || !parent || !steps.length ||
      createHash('sha256').update(JSON.stringify(payload)).digest('hex').slice(0,16)!==prev.hash ||
      first.params.ad_account_id!==account || !['ads_create_ad_set','ads_update_entity'].includes(first.tool) ||
      (first.tool==='ads_update_entity' && first.params.entity_id!==fix.ad_set_id) ||
      steps.some((s:any)=>s.tool!=='ads_create_ad'||s.params.ad_account_id!==account||!s.params.source_ad_id||
        !(s.adCopy?.creative??J<any>(s.params.creative,{}).creative_id))) throw new Error('No matching approved draft copies.');
  const client=new Client({name:'agency-os',version:'1.0.0'});
  const read=async(level:string,sources?:string[])=>{
    const r=await client.callTool({name:'ads_get_ad_entities',arguments:{ad_account_id:account,level,limit:100,
      ...(sources?{object_state:'live',object_ids:sources,fields:['id','creative','adset_id','campaign_id']}:
        {object_state:'draft',fields:['id','name','status','effective_status']})}});
    if(r.isError || !Array.isArray(r.content)) throw new Error('Could not read the ads.');
    const d=J<any>(r.content.find(b=>b.type==='text')?.text,{});
    const rows=metaEntities(sources?d.ad_entities:d.ad_drafts);
    if(!Array.isArray(rows)||d.error||d.next_cursor||d.has_more) throw new Error('Incomplete Meta response.');
    return rows;
  };
  try {
    await client.connect(connectorTransport(connector,w.cwd));
    if(fix.pixel){
      const verified=await client.callTool({name:'ads_get_datasets',arguments:{ad_account_id:account}});
      if(verified.isError||!Array.isArray(verified.content)||!J<any>(verified.content.find(b=>b.type==='text')?.text,{}).datasets?.some((d:any)=>String(d.dataset_id)===fix.pixel&&d.is_active===true))
        throw new Error('Dataset unavailable for this account.');
    }
    const [campaigns,sets,ads,originals]=await Promise.all([read('campaign'),read('adset'),read('ad'),read('ad',steps.map((s:any)=>s.params.source_ad_id))]);
    const cp=campaigns.find(r=>r.ad_object_id===parent), set=sets.find(r=>r.ad_object_id===fix.ad_set_id);
    const children=ads.filter(a=>a.parent_ad_object_id===fix.ad_set_id);
    if ([cp,set].some(r=>r?.action!=='add'||r.status!=='EDITING'||r.validation_status!=='VALIDATED'||r.active_errors?.length||r.publish_error) ||
        set.parent_ad_object_id!==parent || children.length!==steps.length) throw new Error('Draft structure changed. Review copies.');
    const targets:MediaTarget[]=[];
    for(const {params:p,adCopy} of steps) {
      const creative=adCopy?.creative??JSON.parse(p.creative).creative_id;
      const matches=children.filter(a=>a.values?.source_ad_id?.new===p.source_ad_id);
      const row=matches[0];
      if(matches.length!==1 || row.values.name?.new!==p.ad_name ||
          !originals.some(o=>o.id===p.source_ad_id && o.creative_id===creative)) throw new Error('Source creative or draft changed.');
      const story=row.values.creative?.new?.object_story_spec;
      const target:MediaTarget={id:row.ad_object_id,parent:fix.ad_set_id,campaign:parent,source:p.source_ad_id,creative,
        updated:row.time_updated,page:String(set.values.promoted_object.new.page_id),instagram:String(story?.instagram_user_id??'')};
      if(copies) {
        if(copies.includes(target.id)) targets.push(target);
        continue;
      }
      if (requested) {
        if (!requested.includes(target.id)) continue;
        const feed=row.values.creative.new.asset_feed_id, video=story?.video_data;
        if (!feed && !(video?.video_id && video.image_hash)) throw new Error('Missing media. Review original assets first.');
        target.recheck={name:p.ad_name,...(feed?{feed:String(feed)}:{video:String(video.video_id),cover:video.image_hash})};
      }
      if(matchesDraftAd(row,target)) targets.push(target);
    }
    if(requested && targets.length!==requested.length) throw new Error('Validation state or creative changed. Refresh the draft.');
    if(copies && targets.length!==copies.length) throw new Error('Missing requested draft.');
    if(!targets.length) throw new Error('No missing image feeds detected. Do not duplicate ads.');
    const r=await client.callTool({name:'ads_get_creatives',arguments:{ad_account_id:account,creative_ids:targets.map(t=>t.creative),
      fields:copies?copySourceFields:['id','object_story_spec','asset_feed_spec']}});
    const creatives=!r.isError && Array.isArray(r.content) && J<any>(r.content.find(b=>b.type==='text')?.text,{}).ad_creatives;
    for(const t of targets) {
      const cr=Array.isArray(creatives)&&creatives.find(c=>c.id===t.creative);
      const story=cr?.object_story_spec;
      if(copies) {
        if(String(story?.page_id)!==t.page || !t.instagram || String(story.instagram_user_id)!==t.instagram)
          throw new Error('Source identity changed.');
        const row=children.find(a=>a.ad_object_id===t.id);
        const current=row.values.creative.new;
        t.copy=copyFields(cr,current,row.values.name.new);
        if(fix.restore_identity){
          const compare=originalVariants(current);
          if(fix.button && rejectedSeeMore(row))compare.asset_feed_spec.call_to_action_types=t.copy.feed.call_to_action_types;
          if((t.copy.video&&!fix.button)||!completeCopy(compare,t.copy)) throw new Error('Review changed copy '+t.id+' before updating.');
          t.copy.identity=sharedIdentity(children.filter(a=>a.action==='add'&&a.status==='EDITING'&&a.validation_status==='VALIDATED'&&!a.active_errors?.length)
            .map(a=>a.values.creative.new),t.page,t.instagram);
          if(fix.button)learnMore(t.copy,current,cr);
          if(fix.pixel){
            t.pixel=fix.pixel;
            t.setPixel=!tracksPixel(row.values.tracking_specs?.new,t.pixel);
          }
        }
        if(!matchesDraftAd(row,t)||completeCopy(current,t.copy)) throw new Error('Draft already matches or changed. Review requested IDs.');
        continue;
      }
      if(String(story?.page_id)!==t.page || String(story.instagram_user_id??'')!==t.instagram ||
          (t.recheck?.video ? String(story.video_data?.video_id)!==t.recheck.video || story.video_data?.image_hash!==t.recheck.cover :
          cr.asset_feed_spec?.optimization_type!=='PLACEMENT'||!cr.asset_feed_spec.images?.length ||
          !cr.asset_feed_spec.images.every((i:any)=>i.hash))) throw new Error('Cannot confirm original media and identities.');
    }
    if(copies){
      targets.sort((a,b)=>copies.indexOf(a.id)-copies.indexOf(b.id));
      return {draft_only:true,draft_media:targets,entity:{id:fix.ad_set_id,level:'ad_set',name:set.values.name.new},
        notes:fix.button?'Learn More, keep original media, website, display and UTM, restore Instagram and WhatsApp from validated siblings.'+(fix.pixel?' Website events pixel '+fix.pixel:'')+' No publication.':fix.restore_identity?'Restore Instagram asset and WhatsApp from validated siblings with the same Page and Instagram ID. Keep content and CTA. No publication.':'Match original assets, all text variants, placements and links on existing unpublished copies only.',
        steps:targets.map((m,i)=>({order:i+1,description:'Restore original editable creative for '+m.copy!.name,
          tool:'ads_update_entity',params:{ad_account_id:account,entity_type:'ad',entity_id:m.id,fields:JSON.stringify(copyUpdate(m))}}))};
    }
    return {draft_only:true,draft_media:targets,entity:{id:fix.ad_set_id,level:'ad_set',name:set.values.name.new},
      notes:requested?'Re-save unchanged draft names to request validation only. Never publish.':'Restore missing original image feeds in unpublished copies only.',
      steps:targets.map((m,i)=>({order:i+1,description:m.recheck?'Re-save unchanged draft name for validation: '+m.recheck.name:
        'Restore original images for '+children.find(c=>c.ad_object_id===m.id).values.name.new,
        tool:'ads_update_entity',params:{ad_account_id:account,entity_type:'ad',entity_id:m.id,fields:JSON.stringify(m.recheck?{name:m.recheck.name}:{creative:{creative_id:m.creative}})}}))};
  } finally {await client.close();}
}
