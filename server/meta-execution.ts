import { isDeepStrictEqual } from 'node:util';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { decide, META_APPROVAL_WRITES, type PolicyCtx } from './policy.ts';
import { metaEntities } from './meta-entities.ts';
import { explicitCreative, matchesAdCopy, type AdCopy } from './ad-copy.ts';
import { pausesNewAd, welcomeMatches } from './new-ads.ts';
import { matchesDraftAd, copyUpdate, rejectedSeeMore, type MediaTarget } from './draft-media.ts';

type Args = Record<string, unknown>;
type Step = { order: number; tool: string; params: Args; adCopy?:AdCopy; before?: Args; pauseNew?: boolean; paused?: boolean; media?:MediaTarget; repair?: {parent:string;rejected?:string;omit:string[];targeting:Args} };
const prefix = 'mcp__meta-ads__';
const writing = new Set(META_APPROVAL_WRITES);
const pausedCreate = /^ads_create_(?:campaign|ad_set|ad)$/;
const reference = /^\$(\d+)\.([a-z][a-z0-9_]*)$/i;
const isRecord = (value: unknown): value is Args => !!value && typeof value === 'object' && !Array.isArray(value);
const name = (value: string) => value.replace(/^mcp__meta-ads__|^meta-ads__/, '');

const account = (value: unknown) => String(value ?? '').replace(/^act_/, '');
const budget = /^(?:campaign_)?(?:daily|lifetime)_budget$/;
// This connector encodes budgets as integer hundredths. Leave other account units for manual review.
export function metaBudgetProblem(payload: Args, workspaceCurrency: unknown, accountCurrency?: string): string | null {
  const steps = Array.isArray(payload.steps) ? payload.steps : [];
  const amounts = steps.flatMap(step => entries(argumentObject(step.params ?? {}))
    .flatMap(row => Object.entries(row).filter(([field]) => budget.test(field))));
  if (!amounts.length) return null;
  if (amounts.some(([,v]) => !/^[1-9]\d*$/.test(String(v)) || !Number.isSafeInteger(Number(v))))
    return 'Meta budgets must be positive whole numbers in the connector’s minor units.';
  const code = String(workspaceCurrency || accountCurrency || '').trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(code) || payload.currency !== code || (accountCurrency && accountCurrency !== code))
    return 'Confirm the account currency in the workspace and request a fresh budget proposal.';
  if (new Intl.NumberFormat('en', { style: 'currency', currency: code }).resolvedOptions().maximumFractionDigits !== 2)
    return 'This connector uses hundredths. Review this currency and apply the budget manually.';
  return null;
}

export function metaCents(value: unknown): number | null {
  const m = /^(\d+)(?:\.(\d{1,2}))?$/.exec(String(value));
  if (!m) return null;
  const cents = Number(m[1] + (m[2] ?? '').padEnd(2, '0'));
  return Number.isSafeInteger(cents) && cents > 0 ? cents : null;
}

export function metaExecutionSteps(payload: { steps?: unknown; entity?: {id?: unknown}; changes?: unknown; draft_only?:boolean; draft_zip_fix?:unknown; draft_media?:unknown }, accountId?: string, actionType?: string): Step[] {
  if (!Array.isArray(payload.steps) || !payload.steps.length || payload.steps.length > 100) return [];
  const steps = [...payload.steps].sort((a, b) => Number(a?.order) - Number(b?.order));
  if (steps.some((s, i) => s?.order !== i + 1 || typeof s.tool !== 'string' || !writing.has(name(s.tool)) || !isRecord(s.params)
    || (accountId && String(s.params.ad_account_id ?? '').replace(/^act_/, '') !== accountId.replace(/^act_/, '')))) return [];
  const plan: Step[] = steps.map(s => ({ order: s.order, tool: name(s.tool), params: s.params }));
  for (const step of plan) if (payload.draft_only && !payload.draft_media && !payload.draft_zip_fix && pausesNewAd(step, plan)) step.pauseNew = true;
  if (plan.filter(s => !s.pauseNew).length > 50 || steps.some(s => !welcomeMatches(s))) return [];
  // A bad reference discovered after a parent was written leaves an incomplete build.
  for (const step of plan) {
    if (!validReferences(argumentObject(step.params),plan,step.order)) return [];
    if (step.tool!=='ads_create_ad') continue;
    const snap=steps[step.order-1].adCopy;
    if (!snap && actionType!=='duplicate_structure' && step.params.source_ad_id==null) continue;
    if (!snap?.copy?.feed || !snap.source || snap.source!==step.params.source_ad_id ||
        snap.copy.name!==step.params.ad_name || !isDeepStrictEqual(jsonArg(step.params.creative),explicitCreative(snap))) return [];
    step.adCopy=snap;
  }
  const owner = account(plan[0].params.ad_account_id);
  if (!/^\d+$/.test(owner) || plan.some(s => account(s.params.ad_account_id) !== owner ||
    (pausedCreate.test(s.tool) && s.params.status != null && s.params.status !== 'PAUSED'))) return [];
  if (actionType === 'create_ad_from_drive' && (!plan.some(s => s.tool === 'ads_create_ad')
      || plan.some(s => !['ads_creative_upload_media', 'ads_create_creative', 'ads_create_ad'].includes(s.tool) && !s.pauseNew))) return [];
  const edit = plan.find(s => s.tool === 'ads_update_entity' && !s.pauseNew);
  if (payload.draft_media) {
    const media=payload.draft_media;
    if(!Array.isArray(media)||media.length!==plan.length||payload.draft_only!==true||actionType!=='duplicate_structure'||
       payload.draft_zip_fix||payload.changes||new Set(plan.map(s=>s.params.entity_id)).size!==plan.length) return [];
    for (const step of plan) {
      const m=media[step.order-1], p=step.params;
      const check=m?.recheck;
      const identity=m?.copy?.identity;
      if(m?.pixel!==media[0]?.pixel || (m?.setPixel&&!m.pixel) || (m?.pixel && (!/^\d+$/.test(m.pixel)||m.copy?.button!=='LEARN_MORE')) ||
         m?.copy?.button!==media[0]?.copy?.button || (m?.copy?.button && (m.copy.button!=='LEARN_MORE'||!identity)))return [];
      if(!!identity!==!!media[0]?.copy?.identity || (identity && ((m.copy.video&&!m.copy.button) || identity.instagram!==m.instagram ||
        ![identity.asset,identity.whatsapp].every(v=>typeof v==='string' && /^\d+$/.test(v)) ||
        JSON.stringify(identity)!==JSON.stringify(media[0].copy.identity)))) return [];
      if (!!m?.copy!==!!media[0]?.copy || (m?.copy && (check || !m.copy.feed || !m.copy.name ||
          !/^[a-f0-9]{64}$/.test(m.copy.prior) || !/^\d+$/.test(m.instagram)))) return [];
      if (!!check!==!!media[0]?.recheck || (check && (typeof check.name!=='string' || !check.name.trim() ||
          (check.feed ? !/^\d+$/.test(check.feed) || check.video || check.cover :
          !/^\d+$/.test(check.video) || !/^[a-f0-9]{32}$/i.test(check.cover))))) return [];
      if(!m || ![m.id,m.parent,m.campaign,m.creative,m.source,m.page].every(x=>typeof x==='string' && /^\d+$/.test(x)) ||
         m.parent!==payload.entity?.id || m.campaign!==media[0].campaign || m.id===m.source || !Number.isSafeInteger(m.updated) ||
         step.tool!=='ads_update_entity'||p.entity_type!=='ad'||p.entity_id!==m.id||
         Object.keys(p).some(k=>!['ad_account_id','entity_id','entity_type','fields'].includes(k)) ||
         p.fields!==JSON.stringify(check?{name:check.name}:m.copy?copyUpdate(m):{creative:{creative_id:m.creative}})) return [];
      step.media=m;
      step.before={};
    }
    return plan;
  }
  if (payload.draft_zip_fix) {
    const fix=payload.draft_zip_fix;
    if (!isRecord(fix) || !payload.draft_only || actionType!=='duplicate_structure' || !edit || edit!==plan[0] ||
        typeof fix.parent!=='string' || !/^\d+$/.test(fix.parent) ||
        edit.params.entity_type!=='ad_set' || typeof edit.params.entity_id!=='string' || !/^\d+$/.test(edit.params.entity_id) ||
        edit.params.entity_id!==payload.entity?.id || Object.keys(edit.params).some(k=>!['ad_account_id','entity_id','entity_type','fields'].includes(k)) ||
        plan.slice(1).some(s=>s.tool!=='ads_create_ad' || s.params.ad_set_id!==edit.params.entity_id)) return [];
    const fields=jsonArg(edit.params.fields);
    if (!isRecord(fields) || Object.keys(fields).length!==1 || !isRecord(fields.targeting)) return [];
    const keys=postalKeys(fields.targeting);
    const omit=fix.rejected===undefined ? fix.omit : [fix.rejected];
    if (!keys || !Array.isArray(omit) || !omit.length || new Set(omit).size!==omit.length ||
        omit.some(k=>typeof k!=='string'|| !/^[A-Z]{2}:[A-Z0-9][A-Z0-9 -]{1,11}$/i.test(k)||keys.includes(k)) ||
        (fix.rejected===undefined ? plan.length!==1 : fix.omit!==undefined)) return [];
    edit.repair={parent:fix.parent,rejected:fix.rejected as string|undefined,omit,targeting:fields.targeting};
    edit.before={};
    return plan;
  }
  if (edit) {
    // The operator sees one entity and one change. Derive the precondition from that same pair.
    const change = Array.isArray(payload.changes) && payload.changes.length === 1 && payload.changes[0];
    const fields = jsonArg(edit.params.fields);
    if (plan.length !== 1 || !change || !isRecord(fields) || Object.keys(fields).length !== 1 ||
        typeof payload.entity?.id !== 'string' || !/^\d+$/.test(payload.entity.id) || String(edit.params.entity_id) !== payload.entity.id ||
        typeof change.field !== 'string' || !Object.hasOwn(fields,change.field) || typeof change.from !== 'string' || !change.from.trim() ||
        typeof change.to !== 'string' || !change.to.trim() || change.to === change.from ||
        /^(create|duplicate|upload|publish|build|register|new)[_-]|structure|blueprint/i.test(actionType ?? '')) return [];
    const key = change.field;
    if (budget.test(key)) {
      const from = metaCents(change.from), to = metaCents(change.to);
      if (actionType !== 'update_budget' || !from || !to || from === to || String(fields[key]) !== String(to)) return [];
      edit.before = { [key]: from };
    } else {
      if (/budget/i.test(key) || actionType === 'update_budget' || reference.test(change.to) || String(fields[key]) !== change.to ||
          !['string','number'].includes(typeof fields[key])) return [];
      if (key === 'status' || actionType === 'pause_entity' || actionType === 'activate_entity') {
        // Switching on is its own approval, never part of another edit.
        const pause = actionType === 'pause_entity' && change.from === 'ACTIVE' && change.to === 'PAUSED';
        const activate = actionType === 'activate_entity' && change.from === 'PAUSED' && change.to === 'ACTIVE';
        if (key !== 'status' || !pause && !activate) return [];
      }
      edit.before = { [key]: change.from };
    }
  } else if (actionType && !/^(?:create_|duplicate_|upload_|build_|new_)/.test(actionType)) return [];
  return plan;
}

function validReferences(value:unknown,plan:Step[],order:number):boolean {
  if(Array.isArray(value))return value.every(v=>validReferences(v,plan,order));
  if(isRecord(value))return Object.values(value).every(v=>validReferences(v,plan,order));
  if(typeof value!=='string')return true;
  const ref=reference.exec(value);
  if(!ref)return true;
  const source=plan[Number(ref[1])-1];
  if(!source||source.order>=order)return false;
  const keys:Record<string,string[]>={
    ads_create_campaign:['id','campaign_id'],ads_create_ad_set:['id','ad_set_id','adset_id'],
    ads_create_ad:['id','ad_id'],ads_create_creative:['id','creative_id'],
    ads_creative_upload_media:source.params.media_type==='VIDEO'?['video_id','id']:['hash','image_hash','id']
  };
  return !!keys[source.tool]?.includes(ref[2]);
}

function responseData(result: CallToolResult): unknown[] {
  return [result.structuredContent, ...result.content.flatMap(block => {
    if (block.type !== 'text') return [];
    try { return [JSON.parse(block.text)]; } catch { return []; }
  })].filter(Boolean);
}

function fields(data: unknown, depth = 0): Args {
  if (depth > 5 || !data || typeof data !== 'object') return {};
  const output: Args = {};
  for (const [key, value] of Object.entries(data)) {
    if (/^(?:id|[a-z_]+_id|hash|image_hash)$/i.test(key) && (typeof value === 'string' || typeof value === 'number')) output[key] = value;
    else if (value && typeof value === 'object') Object.assign(output, fields(value, depth + 1));
  }
  return output;
}

function entries(data: unknown, depth = 0): Args[] {
  if (depth > 8 || !data || typeof data !== 'object') return [];
  const nested = Object.values(data).flatMap(value => entries(value, depth + 1));
  return isRecord(data) ? [data, ...nested] : nested;
}

function jsonArg(value: unknown): unknown {
  if (typeof value !== 'string' || !/^\s*\{/.test(value)) return value;
  try { return JSON.parse(value); } catch { return value; }
}
const argumentObject = (args: Args) => Object.fromEntries(Object.entries(args).map(([key, value]) => [key, jsonArg(value)]));
const hasErrors = (value: unknown) => { const errors = metaEntities(value); return Array.isArray(errors) && errors.length > 0; };
const failedRow = (row: Args) => row.success === false || row.successful === false || row.error || row.error_category ||
  hasErrors(row.active_errors);
const matches = (row: Args, expected: Args) => Object.entries(expected).every(([key, value]) => {
  const actual = key === 'status' ? row.configured_status ?? row.status : row[key];
  return actual != null && (isDeepStrictEqual(actual,value) ||
    (typeof value !== 'object' && typeof actual !== 'object' && String(actual) === String(value)));
});
// A child row can contain its parent's campaign_id. Only the entity's own ID can verify its state.
function rowId(row: Args, read: string) {
  if (read === 'ads_get_ad_images') return row.hash ?? row.image_hash;
  if (read === 'ads_get_ad_videos') return row.id ?? row.video_id;
  if (read === 'ads_get_creatives' || read === 'ads_get_ad_creatives') return row.id ?? row.creative_id;
  if (read === 'ads_get_ad_entities') return row.id ?? row.entity_id ?? row.ad_id ?? row.ad_set_id ?? row.adset_id ?? row.campaign_id;
}

function normalizedTargeting(targeting: unknown) {
  const obj = jsonArg(targeting);
  if (!isRecord(obj) || !isRecord(obj.geo_locations)) return null;
  const geo = obj.geo_locations;
  if (Object.keys(geo).some(k=>!['zips','location_types'].includes(k))) return null;
  const z = geo.zips;
  const rows = Array.isArray(z) ? z : isRecord(z) ? Object.values(z) : [];
  const keys = rows.map(r=>isRecord(r) ? r.key : null);
  if (!keys.length || !keys.every(k=>typeof k==='string' && k) || new Set(keys).size!==keys.length) return null;
  // Meta can reorder or decorate postal rows. Keep all other audience controls intact.
  return {...obj,geo_locations:{...geo,zips:keys.sort()}};
}

function postalKeys(targeting: unknown) {
  return normalizedTargeting(targeting)?.geo_locations.zips ?? null;
}

// Only change a new, unpublished ad set. A subset request requires a valid starting draft.
// Compare the entire normalized targeting object to preserve every other control.
function invalidDraftMatches(data:unknown,step:Step,owner:string) {
  const fix=step.repair;
  if (!fix || !isRecord(data) || failedRow(data) || [data.account_id,data.ad_account_id].some(v=>v!=null && account(v)!==owner)) return false;
  const rows=metaEntities(data.ad_drafts);
  if (!Array.isArray(rows)) return false;
  const row=rows.find(r=>r?.ad_object_id===step.params.entity_id);
  if (!row || row.action!=='add' || row.status!=='EDITING' || row.publish_error ||
      row.effective_status==='ACTIVE' || row.configured_status==='ACTIVE' ||
      [row.account_id,row.ad_account_id].some(v=>v!=null && account(v)!==owner) ||
      row.ad_object_type!=='adset' || row.parent_ad_object_id!==fix.parent ||
      !Array.isArray(row.active_errors)) return false;
  if (fix.rejected ? row.validation_status!=='HAS_ERRORS' || !row.active_errors.some((e:any)=>e.error_description==='Invalid zip code: '+fix.rejected)
      : row.validation_status!=='VALIDATED' || row.active_errors.length) return false;
  const current=structuredClone(row.values?.targeting?.new);
  const keys=postalKeys(current);
  if (!keys || !fix.omit.every(k=>keys.includes(k)) || !Array.isArray(current.geo_locations.zips)) return false;
  current.geo_locations.zips=current.geo_locations.zips.filter((z:any)=>!fix.omit.includes(z.key));
  return isDeepStrictEqual(normalizedTargeting(current),normalizedTargeting(fix.targeting));
}

// An unpublished campaign made with a current objective is stored under the objective's older name, next to a flag that says so.
// Meta's published mapping, https://developers.facebook.com/docs/marketing-api/reference/ad-campaign-group#odax-mapping
const OLDER_NAMES: Record<string, string[]> = {
  OUTCOME_TRAFFIC: ['LINK_CLICKS'], OUTCOME_LEADS: ['LEAD_GENERATION','CONVERSIONS'], OUTCOME_SALES: ['CONVERSIONS','PRODUCT_CATALOG_SALES'],
  OUTCOME_ENGAGEMENT: ['POST_ENGAGEMENT','PAGE_LIKES','EVENT_RESPONSES','VIDEO_VIEWS','MESSAGES','CONVERSIONS'],
  OUTCOME_AWARENESS: ['BRAND_AWARENESS','REACH','VIDEO_VIEWS','STORE_VISITS'], OUTCOME_APP_PROMOTION: ['APP_INSTALLS'],
};
export const sameObjective = (asked: unknown, values: Args) => {
  const saved = isRecord(values.objective) ? String(values.objective.new) : '';
  return saved === String(asked) || isRecord(values.is_odax_campaign_group) && values.is_odax_campaign_group.new === true && !!OLDER_NAMES[String(asked)]?.includes(saved);
};

// Ads Manager stores the future delivery status in values.status.new. It is
// distinct from the lifecycle of the unpublished change itself.
function draftRows(data: Args, input: Args, owner: string, created: Map<string, Step>): Args[] {
  const rows = metaEntities(data.ad_drafts);
  if (account(input.ad_account_id) !== owner || !Array.isArray(rows) || failedRow(data) ||
      [data.ad_account_id,data.account_id].some(v=>v!=null && account(v)!==owner)) return [];
  return rows.flatMap((row): Args[] => {
    if (!isRecord(row)) return [];
    if (row.ad_object_id == null) {
      const step = created.get(String(rowId(row,'ads_get_ad_entities')));
      // A status-only receipt cannot attest to targeting, media, parent or budget.
      return row.status==='DRAFT' && step?.tool==='ads_create_campaign' &&
        Object.keys(step.params).every(k=>['ad_account_id','status'].includes(k)) ? [row] : [];
    }
    const id = String(row.ad_object_id);
    const step = created.get(id);
    if (step?.media) return input.level==='ad' && matchesDraftAd(row,step.media,true) ? [{...row,id,status:'DRAFT'}] : [];
    if (!step || row.action !== 'add' || row.status !== 'EDITING' || row.validation_status !== 'VALIDATED' ||
        row.publish_error || !Array.isArray(row.active_errors) || row.active_errors.length || failedRow(row) ||
        row.effective_status === 'ACTIVE' || !isRecord(row.values)) return [];
    const type = step.tool.slice('ads_create_'.length).replace('_','');
    if (String(row.ad_object_type).replace('_','') !== type) return [];
    const p = step.params;
    const parent = p.campaign_id ?? p.ad_set_id ?? p.adset_id;
    if (String(row.parent_ad_object_id ?? '') !== String(parent ?? '')) return [];
    const values = row.values;
    if (step.paused && (!isRecord(values.status) || values.status.new !== 'PAUSED')) return [];
    if (step.adCopy && !matchesAdCopy(values,step.adCopy)) return [];
    if (type==='ad' && !step.adCopy && isRecord(p.creative)) {
      const actual=isRecord(values.creative) && values.creative.new;
      if (!isRecord(actual)) return [];
      for (const [key,value] of Object.entries(p.creative)) {
        if (!isDeepStrictEqual(actual[key],value)) return [];
      }
    }
    for (const key of ['promoted_object','attribution_spec','tracking_specs','destination_type','bid_amount',
      'bid_strategy','start_time','end_time','frequency_control_specs','pacing_type']) {
      if (p[key]==null) continue;
      let expected=p[key];
      if (typeof expected==='string' && /^\s*[\[{]/.test(expected)) {
        try { expected=JSON.parse(expected); } catch { return []; }
      }
      const field=values[key];
      if (!isRecord(field) || !isDeepStrictEqual(field.new,expected)) return [];
    }
    if (type==='adset' && p.targeting!=null) {
      if (!isRecord(values.targeting)) return [];
      const requested=jsonArg(p.targeting), observed=jsonArg(values.targeting.new);
      if (!isRecord(requested) || !isRecord(observed) ||
          !isDeepStrictEqual(normalizedTargeting(requested) ?? requested, normalizedTargeting(observed) ?? observed)) return [];
    }
    const checks: Args = {name:p.campaign_name ?? p.ad_set_name ?? p.adset_name ?? p.ad_name,
      optimization_goal:p.optimization_goal, billing_event:p.billing_event,
      buying_type:p.buying_type, bid_strategy:p.campaign_bid_strategy,
      daily_budget:p.campaign_daily_budget ?? p.daily_budget, lifetime_budget:p.campaign_lifetime_budget ?? p.lifetime_budget};
    if (p.objective !== undefined && !sameObjective(p.objective,values)) return [];
    for (const [k,v] of Object.entries(checks)) {
      if (v !== undefined && (!isRecord(values[k]) || String(values[k].new) !== String(v))) return [];
    }
    if (p.special_ad_categories != null) {
      try {
        const categories = typeof p.special_ad_categories === 'string' ? JSON.parse(p.special_ad_categories) : p.special_ad_categories;
        if (!isRecord(values.special_ad_categories) || !isDeepStrictEqual(categories,values.special_ad_categories.new)) return [];
      } catch { return []; }
    }
    return [{...row,id,status:'DRAFT'}];
  });
}

/** Applies exact commands from one approved proposal, in order, and records the connector read-back. */
export function metaExecution(steps: Step[], policy: PolicyCtx, draftOnly = false) {
  const results: Args[] = [];
  const verified = new Set<string>();
  const targets = new Map<string, string>();
  const created = new Map<string,Step>();
  const checkedSets = new Set<string>();
  const owner = account(steps[0]?.params.ad_account_id);
  let precondition = false;
  let blockedDraft='';
  const edits = new Map<string, Args>();
  const pendingVideos = new Set<string>();
  const campaignGoals = new Map<string, string[]>();
  let running = false;
  let attempted = false;
  let fault = false;

  const resolveValue = (value: unknown): unknown => {
    if (typeof value === 'string') {
      const ref = reference.exec(value);
      if (!ref) return value;
      const result = results[Number(ref[1]) - 1]?.[ref[2]];
      if (result === undefined) throw new Error(`The connector did not return approved reference ${value}.`);
      return String(result);
    }
    if (Array.isArray(value)) return value.map(resolveValue);
    if (isRecord(value)) return Object.fromEntries(Object.entries(value).map(([key, val]) => [key, resolveValue(val)]));
    return value;
  };

  return {
    draftCommand(order:number) {
      const step=steps[results.length];
      if (!draftOnly || policy.mode!=='execute' || running || fault || !step || step.order!==order ||
          (!step.repair && !step.media && !step.pauseNew && !['ads_create_ad_set','ads_create_ad'].includes(step.tool))) return null;
      // A creative is stored as JSON text. Fill the returned IDs inside it and send it as text again.
      return {tool:step.tool,input:Object.fromEntries(Object.entries(step.params).map(([key,value])=>{
        const object=jsonArg(value);
        return [key,object===value?resolveValue(value):JSON.stringify(resolveValue(object))];
      }))};
    },
    async run(tool: string, input: Args, invoke: () => Promise<CallToolResult>): Promise<CallToolResult> {
      const short = tool.slice(prefix.length);
      const deny = (text: string): CallToolResult => ({ content: [{ type: 'text', text }], isError: true });
      if (!tool.startsWith(prefix)) return deny('Only the approved Meta Ads connection is available in this run.');
      if (!writing.has(short)) {
        // Only connector reads are advertised by the approval bridge besides the exact write tools.
        if (!/^(?:ads_)?(?:get|list|read|fetch|search)_[a-z0-9_]+$/.test(short)) return deny('This tool is outside the approved Meta action.');
        if (input.ad_account_id != null && account(input.ad_account_id) !== owner) return deny('Read the approved ad account only.');
        const completed = running ? -1 : results.length;
        const next = steps[completed];
        const before = short === 'ads_get_ad_entities' && next?.before;
        if (before) precondition = false;
        const result = await invoke();
        if (before && next.media) {
          blockedDraft='';
          precondition=draftOnly && !result.isError && !running && results.length===completed && input.level==='ad' &&
            input.object_state==='draft' && account(input.ad_account_id)===owner &&
            responseData(result).some(data=>{
              if (!isRecord(data) || failedRow(data) || [data.account_id,data.ad_account_id].some(v=>v!=null && account(v)!==owner)) return false;
              const rows=metaEntities(data.ad_drafts);
              if(Array.isArray(rows)){
                for(const saved of created.values()){
                  const target=saved.media!;
                  const row=rows.find(r=>r.ad_object_id===target.id);
                  if(matchesDraftAd(row,target,true))continue;
                  const label=target.copy?.name??target.id;
                  blockedDraft=rejectedSeeMore(row)
                    ? 'متا دکمهٔ See More را برای آگهی «'+label+'» نپذیرفت (۱۸۸۵۳۹۶). دکمهٔ دیگری انتخاب کنید. ادامهٔ تغییرات متوقف شد.'
                    : 'تطبیق آگهی «'+label+'» در متا کامل نشد. ادامهٔ تغییرات متوقف شد.';
                  return false;
                }
              }
              return Array.isArray(rows) && rows.some(r=>matchesDraftAd(r,next.media!));
            });
          return result;
        }
        if (before && next.repair && draftOnly) {
          precondition=!result.isError && !running && results.length===completed && input.level==='adset' &&
            input.object_state==='draft' && account(input.ad_account_id)===owner &&
            responseData(result).some(data=>invalidDraftMatches(data,next,owner));
          return result;
        }
        const responses = responseData(result);
        // A later observation of the same draft supersedes an earlier successful check.
        // Other levels and other pages can still be verified independently.
        if (draftOnly && short==='ads_get_ad_entities' && input.object_state==='draft' &&
            !running && results.length===completed) {
          for (const data of responses) {
            const drafts = isRecord(data) && metaEntities(data.ad_drafts);
            if (!Array.isArray(drafts)) continue;
            for (const draft of drafts) {
              if (!isRecord(draft)) continue;
              const id = String(draft.ad_object_id ?? rowId(draft,short));
              verified.delete(id);
              checkedSets.delete(id);
            }
          }
        }
        const rows = responses.flatMap(data => draftOnly && short === 'ads_get_ad_entities'
          ? input.object_state === 'draft' && isRecord(data) ? draftRows(data,input,owner,created) : []
          : entries(short === 'ads_get_ad_entities' && isRecord(data)
          ? { ...data, ad_entities: metaEntities(data.ad_entities) } : data));
        if (result.isError || running || results.length !== completed || rows.some(row => failedRow(row) ||
            [row.ad_account_id,row.account_id].some(value => value != null && account(value) !== owner))) return result;
        for (const row of rows) {
          const id = String(rowId(row, short) ?? '');
          if (!id) continue;
          if (before && id === String(next.params.entity_id)) {
            if (matches(row, before)) precondition = true;
            else fault = true;
          }
          if (short === 'ads_get_ad_videos' && isRecord(row.status) && row.status.video_status === 'ready') pendingVideos.delete(id);
          const target = targets.get(id);
          if (draftOnly && (target==='ads_create_ad_set' || created.get(id)?.repair) && short==='ads_get_ad_entities' &&
              row.ad_object_id === id && row.status==='DRAFT') checkedSets.add(id);
          if (!target || (completed !== steps.length && !created.get(id)?.adCopy)) continue;
          if (target === 'ads_create_creative' ? !/^ads_get_(?:ad_)?creatives$/.test(short)
            : target === 'ads_creative_upload_media' ? !/^ads_get_ad_(?:images|videos)$/.test(short)
            : short !== 'ads_get_ad_entities') continue;
          const expected = edits.get(id);
          const copy=created.get(id)?.adCopy;
          if (copy && !draftOnly) {
            verified.delete(id);
            if (!matchesAdCopy({source_ad_id:{new:row.source_ad_id},
                creative:{new:row.creative},tracking_specs:{new:row.tracking_specs}},copy)) continue;
          }
          if (draftOnly && pausedCreate.test(target) &&
              (row.status !== 'DRAFT' || row.effective_status === 'ACTIVE' || row.configured_status === 'ACTIVE')) continue;
          if (expected && !matches(row,expected)) { fault = true; continue; }
          if (pausedCreate.test(target) && (!['PAUSED','DRAFT'].includes(String(row.configured_status ?? row.status)) ||
              row.status === 'ACTIVE' || row.effective_status === 'ACTIVE')) { fault = true; continue; }
          verified.add(id);
        }
        return result;
      }

      const next = steps[results.length];
      if (fault || running || !next || next.tool !== short) return deny('Only the next approved write may run, once. Stop if a connector write fails.');
      if ([...created].some(([id,s])=>s.adCopy && !verified.has(id)))
        return deny('Read back the preceding ad and verify all editable primary texts, headlines, descriptions, media, links and identities before continuing.');
      if (next.pauseNew && (!draftOnly || created.get(String(resolveValue(next.params.entity_id)))?.tool !== 'ads_create_ad'))
        return deny('Only a draft ad created in this approval can be paused here.');
      if (short === 'ads_update_entity' && !next.pauseNew && (!next.before || !precondition || (next.repair && !draftOnly)))
        return deny(blockedDraft||'Read the target with ads_get_ad_entities and confirm the approved starting value before editing.');
      let params: Args;
      try { params = resolveValue(argumentObject(next.params)) as Args; } catch (e) { return deny((e as Error).message); }
      const expected = decide(tool, params, policy);
      if (draftOnly && short==='ads_create_ad' && created.has(String(params.ad_set_id)) &&
          !checkedSets.has(String(params.ad_set_id)))
        return deny('Read back the validated draft ad set with ads_get_ad_entities level=adset object_state=draft. Confirm the parent, optimization goal, billing event and exact approved ZIP keys before ads.');
      if (short === 'ads_create_ad_set' && campaignGoals.has(String(params.campaign_id)) &&
          !campaignGoals.get(String(params.campaign_id))!.includes(String(params.optimization_goal))) {
        fault = true;
        return deny('The campaign response did not confirm the approved optimization goal. Stop and review the paused campaign.');
      }
      if (!expected.allow || !isDeepStrictEqual(expected.updatedInput ?? params, argumentObject(input))) return deny('Use the exact approved arguments, resolving only returned step IDs.');
      if (entries(params).some(row => pendingVideos.has(String(row.video_id)))) return deny('Read the uploaded video status from Meta and wait until it is ready.');
      let changes=params.fields;
      if (typeof changes==='string') { try { changes=JSON.parse(changes); } catch { return deny('Invalid fields.'); } }
      if(short==='ads_update_entity' && (!isRecord(changes)||!Object.keys(changes).length))return deny('Explicit editable fields are required.');
      if (isRecord(changes) && (['DELETED', 'ARCHIVED'].includes(String(changes.status)) ||
         (changes.status==='ACTIVE' && (short!=='ads_update_entity'||policy.action?.type!=='activate_entity'))))
        return deny('An approved build cannot activate, archive or delete ads.');
      if (params.discard_draft_changes || params.confirmation_token) return deny('Discarding draft changes is outside this approval.');
      if (short === 'ads_creative_upload_media') {
        const url = URL.parse(String(params.media_url ?? ''));
        if (params.upload_source !== 'URL' || !url || url.protocol !== 'https:' || url.username || url.password)
          return deny('Use the approved public HTTPS media URL for this asset.');
      }
      running = true;
      attempted = true;
      try {
        const result = await invoke();
        const data = responseData(result);
        const rows = data.flatMap(x => entries(x));
        if (result.isError || ((next.repair || next.media || next.pauseNew) && !rows.some(row=>row.is_draft===true)) || rows.some(row => failedRow(row) ||
          (pausedCreate.test(short) && [row.status,row.configured_status,row.effective_status].includes('ACTIVE')))) fault = true;
        else {
          const outcome = Object.assign({}, ...data.map(x => fields(x)));
          results.push(outcome);
          if (results.length===steps.length) verified.clear();
          if (next.pauseNew) {
            const id = String(params.entity_id);
            created.set(id, { ...created.get(id)!, paused: true });
            verified.delete(id);
            return result;
          }
          const id = short === 'ads_creative_upload_media' ? outcome.image_hash ?? outcome.hash ?? outcome.video_id ?? outcome.id
            : short === 'ads_create_ad' ? outcome.ad_id ?? outcome.id
              : short === 'ads_create_ad_set' ? outcome.adset_id ?? outcome.ad_set_id ?? outcome.id
                : short === 'ads_create_campaign' ? outcome.campaign_id ?? outcome.id
                  : short === 'ads_create_creative' ? outcome.creative_id ?? outcome.id : params.entity_id;
          if ((typeof id === 'string' && id.trim() || Number.isSafeInteger(id)) && !targets.has(String(id))) {
            targets.set(String(id), short);
            if (draftOnly || next.adCopy) created.set(String(id),next.repair ? {...next,tool:'ads_create_ad_set',params:{campaign_id:next.repair.parent,targeting:next.repair.targeting}} : {...next,params});
            outcome.id = id;
            if(short==='ads_create_campaign') outcome.campaign_id=id;
            if(short==='ads_create_ad_set') outcome.ad_set_id=outcome.adset_id=id;
            if(short==='ads_create_ad') outcome.ad_id=id;
            if (short === 'ads_create_campaign') {
              // Some connectors send the list as JSON text.
              const goals = rows.map(row => metaEntities(row.valid_optimization_goals)).find(Array.isArray);
              campaignGoals.set(String(id), Array.isArray(goals) ? goals.filter(v => typeof v === 'string') : []);
            }
            if(short==='ads_update_entity'&&!next.repair&&!next.media&&isRecord(changes))edits.set(String(id),{...edits.get(String(id)),...changes});
            if (short === 'ads_creative_upload_media' && params.media_type === 'VIDEO') {
              outcome.video_id = id;
              pendingVideos.add(String(id));
            }
            if (short === 'ads_creative_upload_media' && params.media_type === 'IMAGE') outcome.hash = outcome.image_hash = id;
            if (short === 'ads_create_creative') outcome.creative_id = id;
          }
          else fault = true;
        }
        return result;
      } catch {
        fault = true;
        return deny('The Meta write result is unknown. Check Ads Manager before trying again.');
      } finally { running = false; }
    },
    get attempted() { return attempted; },
    get copyProblem() {
      const missing=[...created].filter(([id,s])=>s.adCopy && !verified.has(id));
      return missing.length ? 'تطبیق متن اصلی، تیتر، توضیحات، رسانه و تنظیمات آگهی با منبع کامل نشد. پیش از هر تلاش دوباره، این آگهی‌ها را در متا بررسی کنید: '+missing.map(([id])=>id).join(', ') : '';
    },
    get campaignOptions() {
      return [...campaignGoals].filter(([id])=>verified.has(id)).map(([id,goals])=>({
        campaign_id:id, valid_optimization_goals:goals.filter(g=>typeof g==='string' && /^[A-Z0-9_]{2,80}$/.test(g))
      }));
    },
    get verified() { return !fault && !running && results.length === steps.length && targets.size > 0 && [...targets.keys()].every(id => verified.has(id)); },
  };
}
