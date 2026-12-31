import { isDeepStrictEqual } from 'node:util';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { connectorTransport } from './connector-transport.ts';
import { metaConnector } from './project-connectors.ts';
import { metaReadiness } from './meta-access.ts';
import { metaEntities } from './meta-entities.ts';
import { completeCopy, copyCreative, copyFields, copySourceFields, originalVariants, type CopyFields } from './draft-copy.ts';

type Row = Record<string,any>;
export type AdCopy = {source:string;creative:string;page:string;instagram:string;copy:CopyFields;tracking?:unknown;urlTags?:string};

// Only the server can attach this snapshot. It becomes part of the proposal hash.
export function snapshotAd(p:Row, ad:Row, cr:Row):AdCopy {
  const page=String(cr?.object_story_spec?.page_id), instagram=String(cr?.object_story_spec?.instagram_user_id);
  if(!ad || !cr || !p.ad_name?.trim() || ad.id!==p.source_ad_id || ad.creative_id!==cr.id ||
      ![page,instagram,ad.id,cr.id].every(v=>typeof v==='string' && /^\d+$/.test(v)))
    throw Error('Cannot match the source ad, creative, Page and Instagram account.');
  const {url_tags,...original}=cr;
  if (url_tags!=null && typeof url_tags!=='string') throw Error('Unsupported source URL tags.');
  const copy=copyFields(originalVariants(original),{},p.ad_name);
  const story=cr.object_story_spec;
  if(story.instagram_asset_id || cr.wamo_whatsapp_identity_spec) {
    const asset=String(story.instagram_asset_id), whatsapp=String(cr.wamo_whatsapp_identity_spec?.wamo_whatsapp_identity_id);
    if(!/^\d+$/.test(asset)||!/^\d+$/.test(whatsapp)) throw Error('Incomplete source identity.');
    copy.identity={instagram,asset,whatsapp};
  }
  if(story.threads_user_id) copy.threads=String(story.threads_user_id);
  if(cr.media_sourcing_spec?.images?.length) copy.secondary=cr.media_sourcing_spec;
  if(cr.asset_feed_spec.call_ads_configuration) copy.feed.call_ads_configuration=cr.asset_feed_spec.call_ads_configuration;
  return {source:ad.id,creative:cr.id,page,instagram,copy,...(url_tags?{urlTags:url_tags}:{}),
    ...(ad.tracking_specs?.length?{tracking:ad.tracking_specs}:{})};
}

export function explicitCreative(snapshot:AdCopy) {
  // A video reference alone may leave the editable text empty.
  return structuredClone({...copyCreative(snapshot,true),...(snapshot.urlTags?{url_tags:snapshot.urlTags}:{})});
}

export function matchesAdCopy(values:Row,s:AdCopy) {
  const cr=values.creative?.new, story=cr?.object_story_spec;
  return values.source_ad_id?.new===s.source && String(story?.page_id)===s.page &&
    String(story?.instagram_user_id)===s.instagram &&
    (cr?.url_tags||'')===(s.urlTags||'') &&
    isDeepStrictEqual(values.tracking_specs?.new??[],s.tracking??[]) &&
    completeCopy(cr,s.copy);
}

export async function prepareAdCopies(w:any,steps:Row[],clone:boolean,recheck=false) {
  const ads=steps.filter(s=>/^(?:mcp__meta-ads__|meta-ads__)?ads_create_ad$/.test(s.tool) &&
    (clone || s.params?.source_ad_id!=null || s.adCopy));
  if(!ads.length) return;
  const connector=metaConnector(w), access=metaReadiness(w), account=access.accountId;
  const ids=ads.map(s=>s.params?.source_ad_id);
  if(!connector || !access.readEnabled || !access.accountVerified || !account || ids.some(id=>typeof id!=='string'||!/^\d+$/.test(id)) ||
    ads.some(s=>String(s.params.ad_account_id).replace(/^act_/,'')!==account.replace(/^act_/,'')))
    throw Error('Each copied ad needs source_ad_id and the verified ad account.');
  const client=new Client({name:'agency-os',version:'1.0.0'});
  async function read(name:string,args:Row,key:string) {
    const r=await client.callTool({name,arguments:{ad_account_id:account,...args}});
    const structured=r.structuredContent as Row|undefined;
    const d=structured?.[key]!=null?structured:
      JSON.parse(Array.isArray(r.content)?r.content.find(b=>b.type==='text')?.text??'{}':'{}');
    const rows=metaEntities(d[key]);
    if(r.isError || d.error || d.success===false || d.next_cursor || d.has_more || !Array.isArray(rows) ||
      [d,...rows].some(row=>!row || [row.account_id,row.ad_account_id].some(v=>v!=null &&
        String(v).replace(/^act_/,'')!==account!.replace(/^act_/,'')))) throw Error('Incomplete source ad data.');
    return rows;
  }
  try {
    await client.connect(connectorTransport(connector,w.cwd));
    const originals=await read('ads_get_ad_entities',{level:'ad',object_state:'live',limit:100,
      object_ids:[...new Set(ids)],fields:['id','creative','tracking_specs']},'ad_entities');
    const sources=ids.map(id=>{
      const found=originals.filter(r=>r.id===id);
      if(found.length!==1 || !/^\d+$/.test(found[0].creative_id)) throw Error('Source ad unavailable or ambiguous: '+id);
      return found[0];
    });
    const creatives=await read('ads_get_creatives',{creative_ids:[...new Set(sources.map(a=>a.creative_id))],
      fields:[...copySourceFields,'wamo_whatsapp_identity_spec','media_sourcing_spec']},'ad_creatives');
    for(const [i,step] of ads.entries()) {
      const p=step.params, source=sources[i], found=creatives.filter(c=>c.id===source.creative_id);
      if(found.length!==1) throw Error('Missing or ambiguous source creative for '+source.id);
      const snap=snapshotAd(p,source,found[0]);
      const creative=explicitCreative(snap);
      const supplied=typeof p.creative==='string'?JSON.parse(p.creative):p.creative;
      if(recheck || step.adCopy) {
        if(!isDeepStrictEqual(step.adCopy,snap) || !isDeepStrictEqual(supplied,creative))
          throw Error('Source ad changed since review. Request a fresh proposal for '+source.id);
      } else {
        if(!isDeepStrictEqual(supplied,{creative_id:snap.creative}) && !isDeepStrictEqual(supplied,creative))
          throw Error('Creative differs from the source. Review the requested changes separately for '+source.id);
        step.adCopy=snap;
        p.creative=typeof p.creative==='string'?JSON.stringify(creative):creative;
      }
    }
  } finally { await client.close(); }
}
