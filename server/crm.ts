// CRM authorization stays in the project's existing Composio OAuth session.
// Only account metadata can be requested. Neither a tool name nor a query comes from chat.
import { createHash } from 'node:crypto';
import { kvGet, kvSet, now } from './db.ts';
import { callComposioConnect, connectAuthorization, runComposioTool } from './composio-connect.ts';

const checks = {
  highlevel_mcp: { tool_slug:'HIGHLEVEL_MCP_OPPORTUNITIES_GET_PIPELINES', arguments:{} },
  hubspot: { tool_slug:'HUBSPOT_GET_ACCOUNT_INFO', arguments:{} },
  salesforce: { tool_slug:'SALESFORCE_RUN_SOQL_QUERY', arguments:{query:'SELECT Id, Name FROM Organization LIMIT 1'} }
};
type Provider = keyof typeof checks;
type Binding = {provider: Provider; account: string; identity:string; checkedAt:string; auth:string};
const hash = (...parts:string[])=>createHash('sha256').update(JSON.stringify(parts)).digest('hex');
const key = (wsId:string)=>'crm_link_'+wsId;

export function crmStatus(wsId:string) {
  const auth = connectAuthorization(wsId);
  const binding = kvGet<Binding|null>(key(wsId),null);
  const current = auth && binding && binding.auth===hash(auth.id) ? binding : null;
  return { signedIn:!!auth, binding:current ? { provider:current.provider, identity:current.identity, checkedAt:current.checkedAt } : null };
}

export function crmIdentity(provider:Provider, payload:any) {
  let data=payload?.data ?? payload;
  if (typeof data?.content?.[0]?.text==='string') {
    try { data=JSON.parse(data.content[0].text); } catch { throw new Error('Unrecognized CRM response.'); }
  }
  if (data?.error || data?.success===false) throw new Error('CRM read failed.');
  if (provider==='highlevel_mcp') {
    const pipelines=data?.pipelines ?? data?.data?.pipelines;
    if (Array.isArray(pipelines) && pipelines.length && pipelines.every(p=>p?.id && p?.name)) {
      const locations=new Set(pipelines.map(p=>p.locationId).filter(Boolean));
      if (locations.size>1) throw new Error('Select one location before continuing.');
      return (locations.size ? 'Location …'+String([...locations][0]).slice(-5)+' · ' : '') +
        pipelines.slice(0,3).map(p=>String(p.name).slice(0,55)).join(' / ');
    }
  } else if (provider==='hubspot' && /^\d+$/.test(String(data?.portalId))) {
    return 'HubSpot · '+data.portalId;
  } else if (provider==='salesforce' && data?.records?.length===1 && data.records[0]?.Id && data.records[0]?.Name) {
    return String(data.records[0].Name).slice(0,100)+' · …'+String(data.records[0].Id).slice(-5);
  }
  throw new Error('No identifiable CRM account or pipeline was returned. Check permissions.');
}

export async function crmAction(wsId:string,input:any) {
  const provider:Provider=input?.provider;
  if (typeof provider!=='string' || !Object.hasOwn(checks,provider)) throw new Error('Choose a supported CRM.');
  const auth=connectAuthorization(wsId);
  if (!auth) throw new Error('Sign in to Composio for this business.');
  const same = () => {
    if (connectAuthorization(wsId)?.id!==auth.id) throw new Error('The project sign-in changed. Check again.');
  };
  if (input.action==='unlink') {
    if (crmStatus(wsId).binding?.provider!==provider) throw new Error('The linked CRM changed.');
    kvSet(key(wsId),null);
    return crmStatus(wsId);
  }
  const manage = async (action:'add'|'list') => {
    same();
    const response=await callComposioConnect(wsId,'COMPOSIO_MANAGE_CONNECTIONS',{toolkits:[{name:provider,action}]});
    same();
    return response.results?.[provider];
  };
  if (input.action==='add') {
    const url=URL.parse((await manage('add'))?.redirect_url);
    if (!url || url.protocol!=='https:' || !['app.composio.dev','connect.composio.dev','dashboard.composio.dev'].includes(url.host) || url.username || url.password)
      throw new Error('An authorization link was not available.');
    return {url:url.href};
  }
  const list=await manage('list');
  if(input.action==='list' && list && list.accounts==null && !list.error && list.successful!==false && list.success!==false)
    return { accounts:[] };
  if (!Array.isArray(list?.accounts)) throw new Error('Could not check CRM access.');
  const active = list.accounts.filter((a:any)=>typeof a.id==='string' && a.status?.toLowerCase()==='active');
  const ref = (a:any)=>hash(wsId,auth.id,provider,a.id);
  if (input.action==='list') return { accounts:active.map((a:any)=>({
    ref:ref(a), label:String(a.alias || provider).slice(0,80)+' · …'+a.id.slice(-6)
  })) };
  const account=active.find((a:any)=>ref(a)===input.ref);
  if (!account || !['check','bind'].includes(input.action)) throw new Error('Choose an active account for this business.');
  const data = await runComposioTool(wsId,{...checks[provider],account:account.id});
  same();
  const result=data?.results?.[0], response=result?.response ?? result;
  if (!response || result?.error || result?.successful===false || response.successful===false || response.error)
    throw new Error('CRM access could not be verified.');
  const identity=crmIdentity(provider,response.data ?? response);
  const proof=hash(ref(account),identity);
  if (input.action==='check') return {identity,proof};
  if (proof!==input.proof) throw new Error('The account changed. Verify its identity again.');
  kvSet(key(wsId),{provider,account:account.id,identity,auth:hash(auth.id),checkedAt:now()} satisfies Binding);
  return crmStatus(wsId);
}
