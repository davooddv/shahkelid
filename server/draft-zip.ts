import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { connectorTransport } from './connector-transport.ts';
import { metaConnector } from './project-connectors.ts';
import { one, J } from './db.ts';
import { metaEntities } from './meta-entities.ts';
import { metaReadiness } from './meta-access.ts';
import { createHash } from 'node:crypto';

// Reuse the reviewed ad/creative pairs, but never replay the create-ad-set step.
export async function draftZipProposal(w:any, campaign:string, fix:{previous_action:string;ad_set_id:string;rejected?:string;omit?:string[]}) {
  const subset=!!fix.omit;
  const omit=fix.omit??[fix.rejected!];
  if (subset===!!fix.rejected || !omit.length || new Set(omit).size!==omit.length || omit.some(k=>!/^[A-Z]{2}:[A-Z0-9][A-Z0-9 -]{1,11}$/i.test(k)))
    throw new Error('Specify one rejected code or an explicit list of distinct draft codes.');
  const prev=one(`SELECT a.* FROM actions a JOIN runs r ON r.id=a.run_id AND r.workspace_id=a.workspace_id
    JOIN pipeline_runs p ON p.id=r.pipeline_run_id AND p.workspace_id=a.workspace_id
    WHERE a.id=? AND a.workspace_id=? AND a.status=? AND a.platform='meta'
    AND a.exec_run_id IS NOT NULL AND a.decided_at IS NOT NULL AND json_extract(p.params,'$.campaign_id')=?`,
    fix.previous_action,w.id,subset?'done':'failed',campaign);
  const payload=J<any>(prev?.payload,{});
  const [first,...ads]=payload.steps??[];
  const parent=payload.draft_zip_fix?.parent??first?.params?.campaign_id;
  const access=metaReadiness(w);
  const account=access.accountId;
  const connector=metaConnector(w);
  if (!access.accountVerified || !connector || !account || !payload.draft_only || !parent ||
      createHash('sha256').update(JSON.stringify(payload)).digest('hex').slice(0,16)!==prev.hash ||
      first.params.ad_account_id!==account || !['ads_create_ad_set','ads_update_entity'].includes(first.tool) ||
      (first.tool==='ads_update_entity' && first.params.entity_id!==fix.ad_set_id) ||
      ads.some((a:any)=>a.tool!=='ads_create_ad'||a.params.ad_account_id!==account||!a.params.source_ad_id))
    throw new Error('No matching previously approved draft build.');
  const client=new Client({name:'agency-os',version:'1.0.0'});
  const read=async(level:string)=>{
    const r=await client.callTool({name:'ads_get_ad_entities',arguments:{ad_account_id:account,level,object_state:'draft',fields:['id','name','status'],limit:100}});
    if (r.isError || !Array.isArray(r.content)) throw new Error('Draft read failed.');
    const data=J<any>(r.content.find(b=>b.type==='text')?.text,{});
    const rows=metaEntities(data.ad_drafts);
    if (!Array.isArray(rows) || data.next_cursor || data.has_more) throw new Error('Draft list incomplete.');
    return rows;
  };
  try {
    await client.connect(connectorTransport(connector,w.cwd));
    const campaignRow=(await read('campaign')).find(r=>r.ad_object_id===parent);
    const sets=(await read('adset')).filter(r=>r.parent_ad_object_id===parent);
    const row=sets[0];
    if (campaignRow?.action!=='add' || campaignRow.status!=='EDITING' || campaignRow.validation_status!=='VALIDATED' ||
        sets.length!==1 || row.ad_object_id!==fix.ad_set_id || row.status!=='EDITING' || row.action!=='add' ||
        (subset ? row.validation_status!=='VALIDATED' || row.active_errors?.length!==0 || row.publish_error :
        row.validation_status!=='HAS_ERRORS' || !row.active_errors?.some((e:any)=>e.error_description==='Invalid zip code: '+fix.rejected) ||
        (await read('ad')).some(r=>r.parent_ad_object_id===fix.ad_set_id)))
      throw new Error('Verify the unpublished parent, empty ad set and exact Meta ZIP error.');
    const targeting=row.values.targeting.new;
    const zips=targeting.geo_locations.zips;
    const prior=first.tool==='ads_create_ad_set'?JSON.parse(first.params.targeting):JSON.parse(first.params.fields).targeting;
    const keys=(rows:any[])=>rows.map(z=>z.key).sort().join(',');
    if (!Array.isArray(zips) || keys(zips)!==keys(prior.geo_locations.zips) || !omit.every(k=>zips.some(z=>z.key===k)) || zips.length<=omit.length)
      throw new Error('Draft postal selection changed.');
    targeting.geo_locations.zips=zips.filter(z=>!omit.includes(z.key));
    return {draft_only:true,draft_zip_fix:{parent,...(subset?{omit}:{rejected:fix.rejected}),previous_action:prev.id},
      entity:{level:'ad_set',id:fix.ad_set_id,name:row.values.name.new},
      notes:subset?'Unpublished ad set only. No ad changes.':'Unpublished draft only. Check the entire postal selection before creating any ads.',
      steps:[{order:1,description:subset?'Omit only these postal keys: '+omit.join(', '):'Omit only the rejected draft ZIP '+fix.rejected,tool:'ads_update_entity',
        params:{ad_account_id:account,entity_type:'ad_set',entity_id:fix.ad_set_id,fields:JSON.stringify({targeting})}},
        ...(subset?[]:ads.map((a:any)=>({...a,params:{...a.params,ad_set_id:fix.ad_set_id}})))]};
  } finally {await client.close();}
}
