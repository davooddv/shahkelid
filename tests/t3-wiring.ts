// Module wiring against a temporary database: prompts, tool sets per mode, costs, the digest, the keeps-running card, the poller loop.
// Starts no run and makes no network call (the poller uses a stubbed fetch).
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { z } from 'zod';
import { skillInstructions } from '../server/skills.ts';
import { fileURLToPath } from 'node:url';
const SRV = new URL('../server/', import.meta.url).href;
const db = await import(SRV + 'db.ts');
assert.ok(!db.DATA_DIR.toLowerCase().includes('agency-os') && !db.SECRETS_DIR.toLowerCase().includes('agency-os'));
const { exec, one, all, now, uid, workspace, kvGet, kvSet } = db;
const engine = await import(SRV + 'engine.ts');
const tools = await import(SRV + 'tools.ts');
const { planCosts } = await import(SRV + 'costs.ts');
const { digestFor } = await import(SRV + 'hq.ts');
const { keepsRunning } = await import(SRV + 'uptime.ts');
const { AGENTS,taskAgent } = await import(SRV + 'registry.ts');
let n = 0; const ok = (name: string) => { n++; console.log('ok  ', name); };
const ws = one('SELECT id FROM workspaces ORDER BY created_at LIMIT 1');
{
  const base = join(db.DATA_DIR,'desktop-fixture');
  assert.equal(engine.desktopClaudePath(base),undefined);
  for (const v of ['2.1.9','2.1.10']) {
    await mkdir(join(base,v,'build'),{recursive:true});
    await writeFile(join(base,v,'build','claude.exe'),'fixture only');
  }
  await writeFile(join(base,'predownload-version'),'2.1.11');
  assert.equal(engine.desktopClaudePath(base),join(base,'2.1.10','build','claude.exe'));
  ok('Claude Desktop detection skips version markers and selects the newest complete installation');
}

const { agentModelChoice, agentModelOverride, resolveAgencyModel, supportedApiModels } = await import(SRV + 'agency-models.ts');
const agent = (id: string) => AGENTS.find(a => a.id === id)!;
const { connectCustomApi, customConnection, customConnectionStatus, customBaseUrl } = await import(SRV + 'custom-model-api.ts');
const { apiStructured: customStructured } = await import(SRV + 'model-api.ts');
const customEndpoint = 'https://api.provider.com/v1';
for (const unsafe of ['http://api.provider.com/v1', 'https://127.0.0.1/v1', 'https://custom.local/v1', 'https://secret@api.provider.com/v1', customEndpoint + '?key=fake', customEndpoint + '/chat/completions']) {
  assert.throws(() => customBaseUrl(unsafe));
}
const setupGateway = async (_connection: any, route: string) => {
  assert.equal(route, 'models');
  return { data: ['fixture/agent-opus', 'fixture/agent-sonnet', 'fixture/agent-mini', 'fixture/embed-small'].map(id => ({
    id, supported_parameters: [id.includes('embed') ? 'embedding' : 'tools'],
  })) };
};
const customInput = { baseUrl: customEndpoint + '/', key: 'example-fixture-key' };
const customSetup = await connectCustomApi(ws.id, customInput, setupGateway);
assert.deepEqual(customSetup, { baseUrl: customEndpoint, model: undefined, models: 3 });
assert.deepEqual(customConnectionStatus(ws.id), { baseUrl: customEndpoint, model: undefined });
assert.equal(customConnectionStatus('ws_quiet'), null);
const customSettings = { provider: 'custom', auth: 'api', endpoint: customEndpoint } as const;
const pickCustom = (id: string, workload?: 'fast' | 'deep') => resolveAgencyModel(ws.id, customSettings, '', agent(id), { workload });
assert.equal((await pickCustom('meta-manager')).choice.model, 'fixture/agent-opus');
assert.equal((await pickCustom('meta-builder')).choice.model, 'fixture/agent-sonnet');
assert.equal((await pickCustom('meta-builder', 'fast')).choice.model, 'fixture/agent-mini');
const { settings: customRoute } = await pickCustom('meta-builder', 'fast');
assert.equal(customRoute.provider, 'custom');
let rounds = 0;
const answerSchema = z.object({ answer: z.string() });
const gatewayReply = await customStructured(ws.id, customRoute, answerSchema, 'Synthetic fixture', new AbortController().signal, {
  maxTurns: 2,
  tools: {
    list: () => [{ name: 'read_fixture', inputSchema: { type: 'object' } }],
    call: async (name: string, args: unknown) => { assert.equal(name, 'read_fixture'); assert.deepEqual(args, {}); return { counter: 1 }; },
  },
  customGateway: async (connection: any, route: string, _signal: AbortSignal, body: any) => {
    assert.equal(connection.baseUrl, customEndpoint);
    assert.equal(route, 'chat/completions');
    assert.equal(body.model, 'fixture/agent-mini');
    assert.equal(body.tools[0].function.name, 'read_fixture');
    if (++rounds === 1) return {
      choices: [{ message: { content: null, tool_calls: [{ type: 'function', id: 'tool_fixture', function: { name: 'read_fixture', arguments: '{}' } }] } }],
      usage: { prompt_tokens: 10, completion_tokens: 2 },
    };
    assert.deepEqual(body.messages.at(-1), { role: 'tool', tool_call_id: 'tool_fixture', content: '{"counter":1}' });
    return { choices: [{ message: { content: '{"answer":"OK"}' } }], usage: { prompt_tokens: 12, completion_tokens: 3 } };
  },
});
assert.deepEqual(gatewayReply.usage, { input_tokens: 22, output_tokens: 5 });
assert.equal(gatewayReply.value.answer, 'OK');
const savedCustom = customConnection(ws.id);
await assert.rejects(()=>resolveAgencyModel(ws.id,{provider:'unsupported'},'',agent('meta-builder')),/Invalid model settings/);
await assert.rejects(()=>connectCustomApi(ws.id,{...customInput,model:'fixture/text-only'},
  async()=>({choices:[{message:{content:'OK'}}]})),/valid function call/);
assert.deepEqual(customConnection(ws.id),savedCustom);
await assert.rejects(() => connectCustomApi(ws.id, { ...customInput, key: 'replacement' }, async () => { throw new Error('Rejected'); }), /Rejected/);
assert.deepEqual(customConnection(ws.id), savedCustom);
await connectCustomApi(ws.id, { ...customInput, baseUrl: 'https://replacement.provider.com/v1', model: 'fixture/manual' }, async (_connection: any, route: string, _signal: AbortSignal, body: any) => {
  assert.equal(route, 'chat/completions');
  assert.equal(body.model, 'fixture/manual');
  assert.equal(body.tools[0].function.name,'read_sample');
  return { choices: [{ message: { tool_calls:[{type:'function',id:'fixture1',function:{name:'read_sample',arguments:'{"period":"week"}'}}] } }] };
});
await assert.rejects(() => pickCustom('meta-manager'), /Select the connection again/);
await assert.rejects(() => customStructured(ws.id, customRoute, answerSchema, 'Synthetic fixture', new AbortController().signal,
  { customGateway: async () => assert.fail('A queued job must not send data to a different endpoint') }), /connection changed/);
ok('Custom model routing respects job tiers, relays scoped tools and usage, and binds saved keys to the selected endpoint');
assert.equal(agentModelChoice({ provider: 'mixed' }, agent('meta-manager')).model, 'opus');
assert.equal(agentModelChoice({ provider: 'mixed' }, agent('meta-builder')).model, 'sonnet');
const catalogue = ['gpt-6.2-luna', 'gpt-6.2-sol', 'gpt-6.2-astra'].map(model => ({ model, displayName: model, description: '', isDefault: false }));
const chatGpt = { provider: 'chatgpt' as const, routing: { mode: 'auto' as const, models: [] } };
assert.equal(agentModelChoice(chatGpt, agent('meta-builder'), { available: catalogue }).model, 'gpt-6.2-sol');
assert.equal(agentModelChoice(chatGpt, agent('cmo'), { available: catalogue }).model, 'gpt-6.2-astra');
assert.equal(agentModelChoice(chatGpt, agent('ops-integrations'), { available: catalogue }).model, 'gpt-6.2-luna');
exec('INSERT INTO agent_models VALUES (?, ?, ?, ?)', ws.id, 'meta-builder', 'chatgpt', 'gpt-6.2-astra');
assert.equal(agentModelOverride(ws.id, 'meta-builder', chatGpt), 'gpt-6.2-astra');
assert.equal(agentModelOverride(ws.id, 'meta-builder', { provider: 'mixed' }), undefined);
const mixedCapability = [...catalogue, { ...catalogue[2], model: 'gpt-6.3-astra', inputModalities: ['text'] },
  { ...catalogue[2], model: 'gpt-6.4-astra', hidden: true }];
assert.equal(agentModelChoice(chatGpt, agent('meta-manager'), { available: mixedCapability, images: true }).model, 'gpt-6.2-astra');
ok('agent model choices follow the connected provider and keep provider-specific overrides');

const { metaExecution, metaExecutionSteps } = await import(SRV + 'meta-execution.ts');
const { publicDriveMediaUrl } = await import(SRV + 'google.ts');
const driveFile = 'https://drive.google.com/file/d/example_media_01/view?resourcekey=allowed-key';
const mediaUrl = publicDriveMediaUrl(driveFile)!.href;
assert.match(mediaUrl, /^https:\/\/drive\.usercontent\.google\.com\/download\?/);
assert.equal(new URL(mediaUrl).searchParams.get('resourcekey'), 'allowed-key');
assert.equal(publicDriveMediaUrl('https://drive.google.com.fake/file/d/example_media_01/view'), null);
assert.equal(publicDriveMediaUrl('https://drive.google.com/drive/folders/example_media_01'), null);
const account = { ad_account_id: '12345' };
const upload = { ...account, media_url: mediaUrl, media_type: 'IMAGE', upload_source: 'URL' };
const creative = { ...account, image_hash: '$1.image_hash', page_id: '67890', link_url: 'https://fixture.example/offer' };
const ad = { ...account, ad_set_id: '4321', ad_name: 'Fictional offer', creative: '{"creative_id":"$2.creative_id"}' };
const payload = { steps: [
  { order: 1, tool: 'ads_creative_upload_media', params: upload },
  { order: 2, tool: 'ads_create_creative', params: creative },
  { order: 3, tool: 'ads_create_ad', params: ad },
] };
assert.equal(metaExecutionSteps(payload, 'act_99887').length, 0);
const apply = metaExecution(metaExecutionSteps(payload, 'act_12345'), { mode: 'execute', cwd: db.DATA_DIR, action: { platform: 'meta', type: 'create_campaign_structure' } });
let calls = 0;
const runMeta = (tool: string, args: Record<string, unknown>, data: Record<string, unknown>) => apply.run(`mcp__meta-ads__${tool}`, args, async () => {
  calls++;
  return { content: [{ type: 'text', text: JSON.stringify(data) }] };
});
assert.equal((await runMeta('ads_create_ad', ad, {})).isError, true);
assert.equal((await runMeta('ads_creative_upload_media', { ...upload, media_url: 'https://fixture.example/other.jpg' }, {})).isError, true);
assert.equal(calls, 0);
await runMeta('ads_creative_upload_media', upload, { image_hash: 'fixture-hash' });
assert.equal((await runMeta('ads_creative_upload_media', upload, {})).isError, true);
await runMeta('ads_create_creative', { ...creative, image_hash: 'fixture-hash' }, { creative_id: '301' });
await runMeta('ads_create_ad', { ...ad, status: 'PAUSED', creative: '{"creative_id":"301"}' }, { ad_id: '401', status: 'PAUSED' });
assert.equal(apply.verified, false);
await runMeta('ads_get_ad_images', account, { data: [{ hash: 'fixture-hash' }] });
await runMeta('ads_get_creatives', account, { data: [{ id: '301' }] });
await runMeta('ads_get_ad_entities', account, { data: [{ id: '401', status: 'ACTIVE' }] });
assert.equal(apply.verified, false);
await runMeta('ads_get_ad_entities', account, {data:[{id:'402',campaign_id:'401',status:'PAUSED'},{id:'401',configured_status:'ACTIVE',status:'PAUSED'}]});
await runMeta('ads_get_ad_entities', account, {data:[{id:'401',account_id:'76543',status:'PAUSED'}]});
assert.equal(apply.verified,false);
await runMeta('ads_get_ad_entities', account, { data: [{ id: '401', status: 'DRAFT' }] });
assert.equal(apply.verified, false, 'a later draft cannot clear a report that a new ad was active');
{
  const args={ad_account_id:'act_12345',entity_id:'23',fields:{status:'PAUSED'}};
  const policy={mode:'execute' as const,cwd:db.DATA_DIR,action:{platform:'meta',type:'pause_entity'}};
  const spec = {entity:{id:'23'},changes:[{field:'status',from:'ACTIVE',to:'PAUSED'}],steps:[{order:1,tool:'ads_update_entity',params:args}]};
  const edit=metaExecution(metaExecutionSteps(spec,'12345','pause_entity'),policy);
  const result=(data:any)=>async()=>({content:[{type:'text' as const,text:JSON.stringify(data)}]});
  const write = () => edit.run('mcp__meta-ads__ads_update_entity',args,result({success:true}));
  assert.equal((await write()).isError,true);
  await edit.run('mcp__meta-ads__ads_get_ad_entities',account,result({id:'23',status:'ACTIVE'}));
  assert.ok(!(await write()).isError);
  await edit.run('mcp__meta-ads__ads_get_ad_entities',{},result({id:'23',status:'ACTIVE'}));
  assert.equal(edit.verified,false);
  await edit.run('mcp__meta-ads__ads_get_ad_entities',{},result({id:'23',status:'PAUSED'}));
  assert.equal(edit.verified,false,'a contradictory result requires inspection');
}
ok('approved Meta commands are bound to one account and one sequence and require a paused or draft read-back');

const { agentMetaAccess, metaApplyLocks, metaReadEnabled, metaReadiness, saveMetaAccess, projectMetaAccess, withMetaAccess, writeLocks } = await import(SRV + 'meta-access.ts');
const { decide } = await import(SRV + 'policy.ts');
const aclFolder = join(db.DATA_DIR, 'meta-acl');
await mkdir(join(aclFolder, '.claude'), { recursive: true });
const legacyPath = join(aclFolder, '.claude', 'settings.json');
const legacyMeta = JSON.stringify({ permissions: { deny: ['mcp__meta-ads__ads_create_ad', 'Bash'] } });
await writeFile(legacyPath, legacyMeta);
const policyWorkspace = uid('ws');
exec('INSERT INTO workspaces (id, name, cwd, created_at) VALUES (?, ?, ?, ?)', policyWorkspace, 'Meta permission fixture', aclFolder, now());
const builder = agent('meta-builder');
const writer = taskAgent('seo-onpage-auditor',undefined,'seo-article-writer/fixture')!;
assert.equal(agentMetaAccess(policyWorkspace, builder.id, builder.tools).read, true);
assert.equal(agentMetaAccess(policyWorkspace, writer.id, writer.tools).read, false);
assert.equal(writeLocks(policyWorkspace, aclFolder).meta, true);
saveMetaAccess(policyWorkspace, null, { write: true });
assert.equal(projectMetaAccess(policyWorkspace, aclFolder).panelManaged, true);
assert.equal(writeLocks(policyWorkspace, aclFolder).meta, false);
saveMetaAccess(policyWorkspace, writer.id, { read: true, write: false });
assert.deepEqual(agentMetaAccess(policyWorkspace, writer.id, writer.tools), { read: true, write: false });
const policy = { mode: 'work' as const, cwd: aclFolder, connectors: ['composio'], tools: withMetaAccess(writer.tools, true),
  metaAccess: () => ({ read: metaReadEnabled(policyWorkspace, writer.id, writer.tools), write: true }) };
assert.equal(decide('mcp__meta-ads__ads_get_ad_entities', {}, policy).allow, true);
assert.equal(decide('mcp__meta-ads__ads_create_ad', {}, policy).allow, false);
assert.equal(decide('mcp__meta-ads__ads_create_ads', {}, { ...policy, metaAccess: undefined }).allow, false);
saveMetaAccess(policyWorkspace, null, { read: false });
assert.equal(decide('mcp__meta-ads__ads_get_ad_entities', {}, policy).allow, false);
assert.equal(decide('mcp__composio__METAADS_GET_INSIGHTS', {}, policy).allow, false);
assert.equal(writeLocks(policyWorkspace, aclFolder).meta, true);
saveMetaAccess(policyWorkspace, null, { read: true });
saveMetaAccess(policyWorkspace, 'executor', { write: false });
assert.match(writeLocks(policyWorkspace, aclFolder).metaReason ?? '', /Execution Operator/);
saveMetaAccess(policyWorkspace, 'executor', { write: true });
assert.equal(writeLocks(policyWorkspace, aclFolder).meta, false);
await writeFile(join(aclFolder, '.claude', 'settings.local.json'), JSON.stringify({ permissions: { deny: ['mcp__meta-ads__ads_create_*'] } }));
assert.equal(writeLocks(policyWorkspace, aclFolder).meta, true);
assert.equal(projectMetaAccess(policyWorkspace, aclFolder).legacy.broad, true);
assert.equal(projectMetaAccess(ws.id, aclFolder).panelManaged, false);
{
  const { setEditAccess } = await import(SRV + 'meta-access.ts');
  const shared = setEditAccess(workspace(policyWorkspace), true);
  assert.deepEqual([shared.metaOn, shared.metaBroad, shared.googleOn], [false, true, true], 'a project rule blocks Meta alone');
  assert.throws(() => setEditAccess(workspace(policyWorkspace), true, 'meta'), /broad or conditional/);
  await writeFile(join(aclFolder, '.claude', 'settings.local.json'), '{}');
  saveMetaAccess(policyWorkspace, null, { read: false, write: false });
  saveMetaAccess(policyWorkspace, 'executor', { read: false, write: false });
  exec("INSERT INTO agent_config (workspace_id, agent_id, enabled) VALUES (?, 'executor', 0) ON CONFLICT(workspace_id, agent_id) DO UPDATE SET enabled = 0", policyWorkspace);
  assert.equal(setEditAccess(workspace(policyWorkspace), true).metaOn, true);
  assert.equal(writeLocks(policyWorkspace, aclFolder).metaReason, null, 'one tick clears every lock inside the panel');
  const off = setEditAccess(workspace(policyWorkspace), false);
  assert.deepEqual([off.metaOn, off.googleOn], [false, false]);
  assert.equal(metaReadEnabled(policyWorkspace), true, 'closing edits keeps reading');
  saveMetaAccess(policyWorkspace, null, { write: true });
  await writeFile(join(aclFolder, '.claude', 'settings.local.json'), JSON.stringify({ permissions: { deny: ['mcp__meta-ads__ads_create_*'] } }));
}
ok('Meta permissions persist per workspace and agent, enforce read/write independently, and honour broad legacy denies');

{
  // The growth plan is the CMO's own report and reaches later builds as context; the CMO's weekly review still needs a verdict.
  const names = (taskPipeline: string, agentId = 'cmo') => tools.agencyToolDefinitions({ wsId: ws.id, agentId, runId: 'run_plan', mode: 'work', state: {}, emit() {}, taskPipeline }).map((t: any) => t.name);
  const plan = names('growth-plan');
  for (const name of ['read_business_report', 'google_ads_query', 'analyse_ads_data', 'compare_paid_windows', 'save_report']) assert.ok(plan.includes(name), name);
  for (const name of ['submit_review', 'propose_action', 'verify_figures']) assert.ok(!plan.includes(name), name);
  assert.ok(names('cmo-review').includes('submit_review') && !names('cmo-review').includes('read_business_report'));
  assert.deepEqual(tools.growthPlan(ws.id), {});
  exec("INSERT INTO pipeline_runs (id,workspace_id,pipeline_id,trigger,status,started_at) VALUES ('pr_plan',?,'growth-plan','test','succeeded',?)", ws.id, new Date().toISOString());
  exec("INSERT INTO reports (id,workspace_id,pipeline_run_id,agent_id,department,kind,title,brief,markdown,created_at) VALUES ('rep_plan',?,'pr_plan','cmo','exec','report','Plan','Fix follow-up first',?,?)", ws.id, 'x'.repeat(tools.PLAN_MAX + 500) + '\n\n## Evidence\nraw table', new Date().toISOString());
  const read = async (taskPipeline: string, agentId: string) => JSON.parse((await tools.agencyToolDefinitions({ wsId: ws.id, agentId, runId: 'run_plan', mode: 'work', state: {}, emit() {}, taskPipeline }).find((t: any) => t.name === 'get_context').handler({}, {})).content[0].text).growth_plan;
  const given = await read('meta-build', 'meta-builder');
  assert.deepEqual([given.id, given.plan.length, /read_report/.test(given.note)], ['rep_plan', tools.PLAN_MAX, true]);
  assert.equal((await read('gads-build', 'gads-builder')).id, 'rep_plan');
  assert.equal(await read('gads-edit', 'gads-builder'), undefined, 'a requested change stays light');
  assert.equal(await read('growth-plan', 'cmo'), undefined);
  exec("UPDATE reports SET markdown=? WHERE id='rep_plan'", '## Offer\nA\n\n## Evidence\nraw table');
  assert.equal((await read('meta-build', 'meta-builder')).plan, '## Offer\nA', 'builders get the plan without its tables');
  const save = await tools.agencyToolDefinitions({ wsId: ws.id, agentId: 'cmo', runId: 'run_plan', mode: 'work', state: {}, emit() {}, taskPipeline: 'growth-plan' }).find((t: any) => t.name === 'save_report').handler({ title: 'Plan', brief: 'One', markdown: 'x'.repeat(tools.PLAN_MAX + 1) }, {});
  assert.match(save.content[0].text, /limit is 11000/);
  exec("DELETE FROM reports WHERE id='rep_plan'"); exec("DELETE FROM pipeline_runs WHERE id='pr_plan'");
}
ok('growth plan: report-only tools for the CMO, handed to later builds and reviews');

const assignedSkills = [...new Set(AGENTS.flatMap((agent: { skills: string[] }) => agent.skills))].sort();
const bundledSkills = readdirSync(new URL('../skills/', import.meta.url), { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort();
assert.deepEqual(assignedSkills, bundledSkills);
for (const skill of assignedSkills) assert.ok(skillInstructions([skill]).trim());
ok('skills: every assigned shared skill loads, and every bundled skill is assigned');

// additive columns exist in a fresh database
const cols = (t: string) => all(`PRAGMA table_info(${t})`).map((c: any) => c.name);
assert.ok(cols('runs').includes('parent_run_id') && cols('actions').includes('decided_via'));
ok('database: the two new columns exist after database initialization');

// tool sets per mode
const ctx = (mode: string, agentId = 'meta-builder') => ({ runId: 'run_test', wsId: ws.id, agentId, mode, emit: () => {}, state: {} });
for (const mode of ['work', 'execute', 'consult']) assert.ok(tools.agencyTools(ctx(mode)), mode);
const names = ['get_context', 'list_reports', 'read_report', 'save_report', 'record_metrics', 'propose_action', 'list_cycle_actions', 'withdraw_action', 'gsc_query', 'drive_download', 'register_asset', 'save_content', 'save_keywords', 'save_blueprint',
  'ga4_report', 'save_lesson', 'list_lessons', 'record_outcome', 'verify_figures', 'save_working_note', 'ask_colleague', 'submit_review', 'set_connection', 'report_execution'];
assert.deepEqual(tools.toolNamesFor('work', names), names);
assert.deepEqual(tools.toolNamesFor('execute', names), names.filter((x) => x !== 'ask_colleague'));
const consult = tools.toolNamesFor('consult', names);
assert.deepEqual(consult, ['get_context', 'list_reports', 'read_report', 'list_cycle_actions', 'gsc_query', 'ga4_report', 'list_lessons']);
for (const bad of ['save_report', 'propose_action', 'save_lesson', 'save_working_note', 'ask_colleague', 'record_outcome', 'withdraw_action', 'submit_review', 'drive_download']) assert.ok(!consult.includes(bad), bad);
ok('agency tools by mode: work has ask_colleague, execute does not, a consultation has reads only');

const { modelSettings, agencyModelSettings } = await import('../server/agency-models.ts');
assert.deepEqual(modelSettings(undefined), { provider: 'mixed' });
assert.equal(agencyModelSettings.safeParse({ provider: 'chatgpt', routing: { mode: 'fixed', model: 'some model --config' } }).success, false);
assert.deepEqual(modelSettings({ provider: 'chatgpt', routing: { mode: 'auto', models: ['fast', 'careful', 'fast'] } }), { provider: 'chatgpt', routing:
  { mode: 'auto', models: ['fast', 'careful'] } });
assert.equal(agencyModelSettings.safeParse({ provider: 'gemini', auth: 'oauth', model: 'gemini-test' }).success, false);
assert.equal(agencyModelSettings.safeParse({ provider: 'gemini', auth: 'oauth', project: 'sample-cloud-project', model: 'gemini-test' }).success, true);
assert.equal(agencyModelSettings.safeParse({ provider: 'openai', auth: 'api', model: 'sample-model', key: 'stub' }).success, true);
assert.deepEqual(agencyModelSettings.parse({ provider: 'openai', auth: 'api', model: 'sample-model', key: 'stub' }), { provider: 'openai', auth: 'api', model: 'sample-model' });
assert.equal(agentModelChoice({ provider: 'chatgpt', routing: { mode: 'fixed', model: 'custom-model' } }, agent('meta-builder')).model, 'custom-model');
assert.equal(agencyModelSettings.safeParse({ provider: 'openai', auth: 'api' }).success, true);
assert.equal(agencyModelSettings.safeParse({ provider: 'gemini', auth: 'oauth', project: 'sample-cloud-project' }).success, true);
assert.equal(agencyModelSettings.safeParse({ provider: 'openrouter', auth: 'api', model: 'anthropic/claude-opus-5.5' }).success, true);
assert.equal(agencyModelSettings.safeParse({ provider: 'openrouter', auth: 'api', model: 'https://example.test/model' }).success, false);
ok('agency models: legacy settings, custom Codex model, and validated automatic model list');

const { initialWorkContext, projectReadTools, projectWriteTool, runWithCodexTools } = await import('../server/codex-tools.ts');
{
  const namesFor = (options:any) => tools.agencyToolDefinitions(options).map(t=>t.name);
  const builder = namesFor({...ctx('work'),taskPipeline:'meta-build',pipelineRunId:'job',campaignId:'brief',consult:()=>{}});
  const manager = namesFor({...ctx('work','meta-manager'),taskPipeline:'meta-build',pipelineRunId:'job'});
  for (const name of ['submit_review','verify_figures']) {
    assert.ok(!builder.includes(name));
    assert.ok(manager.includes(name));
  }
  for (const name of ['ask_colleague','save_blueprint','propose_action','save_report']) assert.ok(builder.includes(name));
  assert.ok(!manager.includes('propose_action') && !manager.includes('save_blueprint'));
  assert.ok(!builder.includes('set_connection') && !builder.includes('report_execution'));
  assert.ok(namesFor(ctx('work','ops-integrations')).includes('set_connection'));
  assert.ok(namesFor({...ctx('execute','executor'),actionId:'action'}).includes('report_execution'));
  const {toolEvidence} = await import('../server/model-api.ts');
  const value = JSON.stringify({ad_id:'12345678901234567890',copy:'خط اول\n"Line two"'});
  const plain = {content:[{type:'text',text:value}]};
  assert.equal(toolEvidence(plain), value);
  for (const raw of [{...plain,isError:true},{...plain,structuredContent:{verified:true}},
    {content:[...plain.content,...plain.content]},{content:[{...plain.content[0],annotations:{priority:1}}]}])
    assert.deepEqual(toolEvidence(raw),raw);
  const calls:string[]=[];
  const native=await initialWorkContext({call:async(name,args)=>{
    calls.push(name);
    assert.deepEqual(args,{handoff_ids:['handoff']});
    return plain;
  }},['handoff'],false,true);
  assert.deepEqual(calls,['get_context']);
  assert.ok(native.includes(value));
  {
    const seen:string[]=[], text=(v:unknown)=>({content:[{type:'text' as const,text:JSON.stringify(v)}]});
    const first=await initialWorkContext({call:async(name,args)=>{
      seen.push(name+(args.id??''));
      if(name==='list_lessons')throw new Error('no');
      return text(name==='get_context'?{handoffs:[{id:'rep_long',requires_read_report:true}]}:{from:name});
    }},['rep_long'],false,true,[['list_cycle_actions',{}],['list_lessons',{}]]);
    assert.deepEqual(seen,['get_context','list_cycle_actions','list_lessons','read_reportrep_long']);
    assert.match(first,/list_cycle_actions, read_report already ran too/);
    const {askedFor}=await import('../server/codex-tools.ts');
    assert.match(askedFor('google_ads_query',{query:'SELECT campaign.id FROM campaign'}),/SELECT campaign.id/);
    assert.equal(askedFor('propose_action',{title:'x'}),'');
    assert.equal(askedFor('read_project_file',{path:'knowledge/a.md',additional_paths:['CLAUDE.md']}),'knowledge/a.md, CLAUDE.md');
    const {sectionsAbout}=await import('../server/project-files.ts');
    const doc='# Facts\nIntro\n## Warranty\nTen years\n## Prices\n'+'x '.repeat(3000)+'\n## Hours\nNine to five';
    const some=sectionsAbout(doc,['WARRANTY']);
    assert.ok(some.includes('Ten years')&&some.includes('Intro')&&!some.includes('x x')&&/Prices; Hours/.test(some));
    assert.equal(sectionsAbout(doc,['absent']),doc);
    assert.equal(sectionsAbout('# A\nshort',['a1']),'# A\nshort');
    const {checkBrief}=await import('../server/tools.ts');
    assert.equal(checkBrief('a'.repeat(113)).length,113);
    assert.throws(()=>checkBrief('a'.repeat(140)),/limit is 110/);
    const {startedOnce}=await import('../server/engine.ts');
    let n=0, told=0; const drop=()=>{ if(++n===1)throw new Error('Codex CLI did not complete.'); return Promise.resolve('ok'); };
    assert.equal(await startedOnce(async()=>drop(),()=>true,()=>{told++;},1),'ok');
    assert.deepEqual([n,told],[2,1]);
    n=0; await assert.rejects(startedOnce(async()=>drop(),()=>false,()=>{told++;},1)); assert.deepEqual([n,told],[1,1]);
    n=0; await assert.rejects(startedOnce(async()=>{n++;throw new Error('ChatGPT usage limit reached.');},()=>true,()=>{told++;},1)); assert.deepEqual([n,told],[1,1]);
  }
  await runWithCodexTools({tools:tools.agencyToolDefinitions(ctx('consult')),signal:AbortSignal.timeout(10000),directApi:true},async(url,bridge)=>{
    assert.equal(url,'');
    assert.ok(bridge.list().every(t=>!('$schema' in t.inputSchema)));
    assert.equal((await bridge.call('propose_action',{})).isError,true);
  });
  ok('Compact model inputs keep exact ad IDs, copy, errors, rich responses, review tools and execution boundaries');
}
{
  const { metaCreationContract } = await import('../server/codex-tools.ts');
  const spec = {name:'ads_create_campaign',description:'Creates a campaign in PAUSED state.',inputSchema:{type:'object' as const,properties:{campaign_name:{type:'string'}}}};
  assert.equal(metaCreationContract(spec)?.implicitPause,true);
  assert.equal(metaCreationContract(spec)?.draftOnly,false);
  assert.equal(metaCreationContract({...spec,description:spec.description+' Draft mode is enabled. Returns status=DRAFT.'})?.draftOnly,true);
  assert.equal(metaCreationContract({...spec,description:''})?.implicitPause,false);
  assert.equal(metaCreationContract({...spec,name:'ads_update_entity'}),null);
  assert.equal(metaCreationContract({...spec,inputSchema:{type:'object',properties:{status:{type:'string'}}}})?.implicitPause,false);
}
{
  // Some businesses already have the connector that creates ads as a list. The team and every check keep one ad per approved step.
  const { createServer } = await import('node:http');
  const { Server } = await import('@modelcontextprotocol/sdk/server/index.js');
  const { StreamableHTTPServerTransport } = await import('@modelcontextprotocol/sdk/server/streamableHttp.js');
  const { CallToolRequestSchema, ListToolsRequestSchema } = await import('@modelcontextprotocol/sdk/types.js');
  const { metaPlanningContracts, singleAdTool } = await import('../server/codex-tools.ts');
  const text = { type: 'string' }, sent: any[] = [];
  let outcome: Record<string, unknown> = {};
  const parent = (name: string, field: string) => ({ name, description: 'Created in PAUSED state. Draft mode is enabled for you: returns status=DRAFT.',
    inputSchema: { type: 'object' as const, properties: { ad_account_id: text, [field]: text }, required: ['ad_account_id', field] } });
  const listTool = { name: 'ads_create_ads', description: 'Creates ads in PAUSED state or stages them in DRAFT mode.', inputSchema: { type: 'object' as const,
    properties: { ad_account_id: text, hide_ui: { type: 'boolean' }, ads: { type: 'array', items: { type: 'object', properties: { ad_set_id: text, ad_name: text, creative: text }, required: ['ad_set_id', 'ad_name'] } } },
    required: ['ad_account_id', 'ads'] } };
  const web = createServer(async (req, res) => {
    const server = new Server({ name: 'fixture', version: '1' }, { capabilities: { tools: {} } });
    server.setRequestHandler(ListToolsRequestSchema, () => ({ tools: [parent('ads_create_campaign', 'campaign_name'), parent('ads_create_ad_set', 'ad_set_name'), listTool] }));
    server.setRequestHandler(CallToolRequestSchema, ({ params }) => { sent.push(params); return { content: [{ type: 'text', text: JSON.stringify({ results: [outcome] }) }] }; });
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    await server.connect(transport); await transport.handleRequest(req, res);
  });
  await new Promise<void>(done => web.listen(0, '127.0.0.1', done));
  const connector = { type: 'http', url: `http://127.0.0.1:${(web.address() as any).port}/` };
  try {
    const contracts = await metaPlanningContracts(connector, db.DATA_DIR, AbortSignal.timeout(10_000));
    const one = contracts.find(c => c.tool === 'ads_create_ad')!;
    assert.deepEqual([one.draftOnly, one.implicitPause, one.required], [true, true, ['ad_account_id', 'ad_set_id', 'ad_name']]);
    assert.ok(!contracts.some(c => c.tool === 'ads_create_ads'));
    assert.equal(singleAdTool({ ...listTool, name: 'ads_create_ad' }), null, 'a connector that still has the single tool is left as it is');
    const input = { ad_account_id: '12345', ad_set_id: '42', ad_name: 'Fictional offer', creative: { object_story_spec: { page_id: '67890' } } };
    const policy = { mode: 'execute' as const, cwd: db.DATA_DIR, action: { platform: 'meta', type: 'create_campaign_structure' }, connectors: ['meta-ads'] };
    await runWithCodexTools({ tools: [], policy, connectors: { 'meta-ads': connector }, draftOnly: true, directApi: true, signal: AbortSignal.timeout(10_000) }, async (_url, bridge) => {
      assert.ok(!bridge.list().some(t => t.name.endsWith('ads_create_ads')));
      outcome = { index: 0, outcome: 'SUCCEEDED', ad_id: '43', status: 'DRAFT', active_errors: [] };
      const made = await bridge.call('meta-ads__ads_create_ad', input);
      assert.equal(JSON.parse((made.content[0] as any).text).ad_id, '43');
      assert.deepEqual(sent.at(-1), { name: 'ads_create_ads', arguments: { ad_account_id: '12345', ads: [{ ad_set_id: '42', ad_name: 'Fictional offer', creative: JSON.stringify(input.creative) }] } });
      for (const bad of [{ index: 0, outcome: 'FAILED', error: 'Invalid creative' }, { index: 0, outcome: 'UNKNOWN' }]) {
        outcome = bad; assert.equal((await bridge.call('meta-ads__ads_create_ad', input)).isError, true, 'an ad Meta did not confirm stops the build');
      }
    });
  } finally { web.close(); web.closeAllConnections(); }
  ok('A Meta connector that creates ads as a list still gets exactly one approved ad per step');
}
{
  // An approved new draft campaign is applied without a model, with the answers in the exact shapes Meta sends them.
  const { metaExecution, metaExecutionSteps } = await import('../server/meta-execution.ts');
  const { executeDraftBuild, missingFrom, newDraftBuild } = await import('../server/draft-build.ts');
  const { decide } = await import('../server/policy.ts');
  const A = '12345', creative = JSON.stringify({ url_tags: 'utm_source=x', object_story_spec: { page_id: '7', link_data: { link: 'https://shop.example/a', message: 'From $10 per m²', name: 'Offer' } } });
  const plan = [
    { order: 1, tool: 'ads_create_campaign', params: { ad_account_id: A, campaign_name: 'Fictional', objective: 'OUTCOME_TRAFFIC', buying_type: 'AUCTION', special_ad_categories: '[]', campaign_daily_budget: 500 } },
    { order: 2, tool: 'ads_create_ad_set', params: { ad_account_id: A, campaign_id: '$1.id', ad_set_name: 'Set', optimization_goal: 'LANDING_PAGE_VIEWS', billing_event: 'IMPRESSIONS', targeting: '{"geo_locations":{"zips":[{"key":"AU:0001"}]},"age_min":25}' } },
    { order: 3, tool: 'ads_create_ad', params: { ad_account_id: A, ad_set_id: '$2.id', ad_name: 'Ad', creative } },
    { order: 4, tool: 'ads_update_entity', params: { ad_account_id: A, entity_type: 'ad', entity_id: '$3.ad_id', fields: '{"status":"PAUSED"}' } },
  ];
  const run = async (o: { exists?: string; goals?: string; text?: string; error?: boolean; slow?: number } = {}) => {
    const steps = metaExecutionSteps({ steps: plan, draft_only: true }, A, 'create_campaign_structure'), policy = { mode: 'execute' as const, cwd: db.DATA_DIR, action: { platform: 'meta', type: 'create_campaign_structure' } };
    assert.equal(newDraftBuild(steps), true);
    const bridge = metaExecution(steps, policy, true), saved = new Map<string, any>(), writes: string[] = []; let report: any, waits = o.slow ?? 0;
    const reply = (value: unknown, isError = false) => ({ content: [{ type: 'text' as const, text: JSON.stringify(value) }], isError });
    const add = (id: string, type: string, parentId: string | null, values: any) => saved.set(id, { ad_object_id: id, ad_object_type: type, parent_ad_object_id: parentId, action: 'add', status: 'EDITING', validation_status: 'VALIDATED', active_errors: [], publish_error: null,
      values: Object.fromEntries(Object.entries({ status: 'ACTIVE', ...values }).map(([k, v]) => [k, { new: v }])) });
    const meta = (tool: string, p: any) => {
      if (tool === 'ads_get_ad_entities') {
        if (p.object_state === 'live') return reply({ ad_entities: JSON.stringify(o.exists ? [{ id: '9', name: o.exists }] : []) });
        const rows = [...saved.values()].filter(r => p.object_ids ? p.object_ids.includes(r.ad_object_id) : r.ad_object_type === p.level).map(r => r.ad_object_type === 'ad' && waits-- > 0 ? { ...r, validation_status: 'NEEDS_VALIDATION' } : r);
        return reply({ ad_drafts: JSON.stringify(rows) });
      }
      writes.push(tool);
      if (tool === 'ads_create_campaign') { add('42', 'campaign', null, { name: 'Fictional', objective: 'LINK_CLICKS', is_odax_campaign_group: true, buying_type: 'AUCTION', special_ad_categories: [], daily_budget: 500 });
        return reply({ campaign_id: '42', status: 'DRAFT', active_errors: '[]', valid_optimization_goals: o.goals ?? '["LINK_CLICKS","LANDING_PAGE_VIEWS"]', recommended_optimization_goal: 'LINK_CLICKS' }); }
      if (tool === 'ads_create_ad_set') { add('43', 'adset', '42', { name: 'Set', optimization_goal: 'LANDING_PAGE_VIEWS', billing_event: 'IMPRESSIONS', targeting: { geo_locations: { zips: [{ key: 'AU:0001' }] }, age_min: 25 } }); return reply({ ad_set_id: '43', status: 'DRAFT', active_errors: '[]' }); }
      if (tool === 'ads_create_ad') { const c = JSON.parse(creative); if (o.text) c.object_story_spec.link_data.message = o.text; add('44', 'ad', '43', { name: 'Ad', creative: { ...c, object_type: 'SHARE' } });
        return reply({ ad_id: '44', status: 'DRAFT', active_errors: o.error ? '[{"error_code":1}]' : '[]' }); }
      saved.get('44').values.status = { new: 'PAUSED' }; return reply({ success: true, entity_id: '44', is_draft: true, active_errors: '[]' });
    };
    const call = async (name: string, input: any): Promise<any> => {
      if (name === 'report_execution') { report = input; return reply({ recorded: true }); }
      if (name === 'apply_approved_draft_step') { const c = bridge.draftCommand(input.order); return c ? call('meta-ads__' + c.tool, c.input) : reply('refused', true); }
      const tool = name.slice('meta-ads__'.length), d = decide('mcp__meta-ads__' + tool, input, policy); assert.ok(d.allow, d.reason);
      const args: any = d.updatedInput ?? input; return bridge.run('mcp__meta-ads__' + tool, args, async () => meta(tool, args));
    };
    const outcome = await executeDraftBuild({ list: () => [], call } as any, A, steps, () => bridge.verified, false, 1).then(r => r.value.answer, e => (e as Error).message);
    return { outcome, writes, report };
  };
  const good = await run({ slow: 2 });
  assert.equal(good.report?.success, true, good.outcome); assert.deepEqual(good.report.platform_ids, ['42', '43', '44']); assert.equal(good.writes.length, 4);
  const twice = await run({ exists: 'Fictional' }); assert.match(twice.outcome, /^No write sent to Meta\. .*already exists: 9/); assert.equal(twice.writes.length, 0);
  const goal = await run({ goals: '["REACH"]' }); assert.match(goal.outcome, /stopped at step 2 of 4.*optimization goal.*campaign 42/); assert.equal(goal.report, undefined);
  const changed = await run({ text: 'From $99' }); assert.match(changed.outcome, /different object_story_spec\.link_data\.message.*ad 44/); assert.equal(changed.report, undefined);
  const refused = await run({ error: true }); assert.equal(refused.report, undefined, 'errors sent as text are errors too'); assert.equal(refused.writes.length, 3);
  assert.equal(missingFrom({ a: [1, 2] }, { a: [1] }), 'a'); assert.equal(newDraftBuild([{ order: 1, tool: 'ads_create_ad_set', params: {} }]), false);
  ok('An approved new Meta draft is built, read back and reported without a model, and stops at the first difference');
}
const project = join(db.DATA_DIR, 'project');
await mkdir(join(project, 'knowledge'), { recursive: true });
await writeFile(join(project, 'knowledge', 'profile.md'), 'Example brand');
const signal = AbortSignal.timeout(10_000);
await runWithCodexTools({ tools: [...tools.agencyToolDefinitions(ctx('consult')), ...projectReadTools(project), projectWriteTool(project)], signal }, async (url,bridge) => {
  const client = new Client({ name: 'agency-bridge-test', version: '1.0.0' });
  try {
    await client.connect(new StreamableHTTPClientTransport(new URL(url)), { signal });
    const listed = (await client.listTools()).tools.map(t => t.name);
    assert.ok(listed.includes('list_reports'));
    assert.ok(!listed.includes('propose_action') && !listed.includes('report_execution'));
    const call = (name: string, args: Record<string, unknown>) => client.callTool({ name, arguments: args });
    const read = await call('read_project_file', { path: 'knowledge/profile.md' });
    assert.deepEqual(read.content, [{ type: 'text', text: 'Example brand' }]);
    const batch=await call('read_project_file',{path:'knowledge/profile.md',additional_paths:['knowledge/../.env','knowledge/profile.md']});
    assert.deepEqual(JSON.parse((batch.content as any)[0].text),[{path:'knowledge/profile.md',text:'Example brand'},{path:'knowledge/../.env',unavailable:true}]);
    const requests:string[]=[];
    const context=await initialWorkContext({...bridge,call:async(name,args)=>{
      requests.push(name);
      if(name==='get_context')assert.deepEqual(args.handoff_ids,['1','2','3','4']);
      return {content:[{type:'text',text:name==='get_context'?'{"workspace":"Demo"}':'Fixture project rules'}]};
    }},['1','2','3','4','5'],false);
    assert.match(context,/Fixture project rules/);
    assert.match(context,/Demo/);
    assert.deepEqual(requests,['get_context','read_project_file']);
    assert.equal(await initialWorkContext({...bridge,call:async()=>({isError:true,content:[]})},[],true),'');
    assert.equal((await call('read_project_file', { path: 'knowledge/../.env' })).isError, true);
    assert.equal((await call('write_project_file', { path: 'outputs/brief.md', content: 'Verified output' })).isError, undefined);
    assert.equal((await call('write_project_file', { path: 'knowledge/profile.md', content: 'Changed' })).isError, true);
  } finally { await client.close(); }
});
ok('Codex tool bridge exposes scoped panel tools and confines project file access');

await writeFile(join(project, 'knowledge', 'credentials.json'), '{"fixture":"private"}');
const stdio = new Client({ name: 'project-mcp-test', version: '1' });
try {
  await stdio.connect(new StdioClientTransport({ command: process.execPath, args: [fileURLToPath(new URL('../scripts/project-mcp.ts', import.meta.url)), project], stderr: 'ignore' }));
  const resources = (await stdio.listResources()).resources;
  assert.ok(resources.some(resource => resource.uri === 'skill://delivery-quality/SKILL.md'));
  assert.ok(resources.some(resource => resource.uri === 'agency://project/knowledge/profile.md'));
  assert.ok(!resources.some(resource => resource.uri.includes('credentials')));
  assert.deepEqual((await stdio.readResource({ uri: 'agency://project/knowledge/profile.md' })).contents[0].text, 'Example brand');
  const search = await stdio.callTool({ name: 'search_project', arguments: { query: 'example brand' } });
  assert.match(JSON.stringify(search.content), /knowledge\/profile\.md:1 Example brand/);
  assert.ok(!(await stdio.listTools()).tools.some(tool => /write|execute/.test(tool.name)));
  await assert.rejects(stdio.readResource({ uri: 'agency://project/knowledge/credentials.json' }), /unavailable/);
} finally { await stdio.close(); }
ok('mcpfs-compatible stdio endpoint exposes only allowed project text, bundled skills and read tools');

const { apiStructured, verifyModelKey, listApiModels, clearApiModels } = await import('../server/model-api.ts');
const { modelKey, storeModelKey, removeModelKey } = await import('../server/model-credentials.ts');
const mockKey = 'fake-api-key-for-tests-only';
const originalFetch = globalThis.fetch;
{
  const {checkModel}=await import('../server/model-check.ts');
  const provider='openai';
  const settings={provider,auth:'api',model:'fixture'} as const;
  storeModelKey(ws.id,provider,mockKey);
  try {
    let requests=0, wrong=false;
    globalThis.fetch=async(url,init)=>{
      const body=JSON.parse(String(init?.body));
      requests++;
      assert.deepEqual(body.tools.map((t:any)=>t.name),['read_sample']);
      assert.doesNotMatch(JSON.stringify(body),/Example workspace|Quiet workspace|ws_test/);
      const output=body.input.at(-1);
      if(output.type!=='function_call_output') return Response.json({output:[{type:'function_call',name:'read_sample',call_id:'sample',arguments:'{"period":"week"}'}]});
      const {reference}=JSON.parse(output.output);
      return Response.json({output:[{type:'message',content:[{type:'output_text',text:JSON.stringify({reference,cost_per_lead:wrong?31:30})}]}],
        usage:{input_tokens:123,output_tokens:14}});
    };
    const result=await checkModel(ws.id,settings,settings.model);
    assert.equal(result.input,123);
    assert.equal(result.output,14);
    assert.equal(requests,2);
    wrong=true;
    await assert.rejects(()=>checkModel(ws.id,settings,settings.model),/did not match/);
    let called=0;
    const run=()=>apiStructured(ws.id,settings,answerSchema,'Fixture',AbortSignal.timeout(4000),{
      maxTurns:2,tools:{list:()=>[{name:'save_sample',inputSchema:{type:'object'}}],call:async()=>{called++;return {content:[]};}},
    });
    const call={type:'function_call',name:'save_sample',call_id:'first',arguments:'{}'};
    globalThis.fetch=async()=>Response.json({output:[call,{...call}]});
    await assert.rejects(run,/repeated/);
    globalThis.fetch=async()=>Response.json({output:[call,{...call,call_id:'next',name:'missing'}]});
    await assert.rejects(run,/invalid tool/);
    globalThis.fetch=async()=>Response.json({status:'incomplete',output:[call]});
    await assert.rejects(run,/did not complete/);
    globalThis.fetch=async()=>{removeModelKey(ws.id,provider);return Response.json({output:[call]});};
    await assert.rejects(run,/connection changed/);
    assert.equal(called,0);
  } finally {globalThis.fetch=originalFetch;removeModelKey(ws.id,provider);}
  ok('Model check verifies a real tool result and calculation. Stale, incomplete or malformed responses do not dispatch tools');
}
for (const provider of ['openai', 'gemini'] as const) {
  storeModelKey(ws.id, provider, mockKey);
  assert.equal(modelKey(ws.id, provider), mockKey);
  let turns = 0;
  globalThis.fetch = async (url, init) => {
    assert.match(String(url), provider === 'openai' ? /^https:\/\/api\.openai\.com\// : /^https:\/\/generativelanguage\.googleapis\.com\//);
    const headers = new Headers(init?.headers);
    assert.equal(headers.get(provider === 'openai' ? 'Authorization' : 'x-goog-api-key'), provider === 'openai' ? `Bearer ${mockKey}` : mockKey);
    if (init?.method === 'GET') return Response.json({ models: [] });
    const request = JSON.parse(String(init?.body));
    if (++turns === 1) {
      assert.equal(provider === 'openai' ? request.tools[0].name : request.tools[0].functionDeclarations[0].name, 'fixture_read');
      return Response.json(provider === 'openai' ? { output: [{ type: 'function_call', name: 'fixture_read', call_id: 'fc_test', arguments: '{"name":"brand"}' }] }
        : { candidates: [{ content: { role: 'model', parts: [{ functionCall: { name: 'fixture_read', args: { name: 'brand' } }, thoughtSignature: 'fixture-signature' }] } }] });
    }
    if (provider === 'gemini') assert.equal(request.contents[1].parts[0].thoughtSignature, 'fixture-signature');
    assert.equal(provider === 'gemini' ? request.contents[2].parts[0].functionResponse.response.output : request.input.at(-1).output,'Example brand');
    assert.match(JSON.stringify(request), /Example brand/);
    return Response.json(provider === 'openai' ? { output: [{ type: 'message', content: [{ type: 'output_text', text: '{"answer":"checked"}' }] }] }
      : { candidates: [{ content: { parts: [{ text: '{"answer":"checked"}' }] } }] });
  };
  try {
    await verifyModelKey(provider, mockKey);
    const result = await apiStructured(ws.id, { provider, auth: 'api', model: 'fixture-model' }, z.object({ answer: z.string() }), 'Read a fact', AbortSignal.timeout(5000), {
      maxTurns: 2,
      tools: {
        list: () => [{ name: 'fixture_read', inputSchema: { type: 'object', properties: { name: { type: 'string' } } } }],
        call: async (name, args) => {
          assert.equal(name, 'fixture_read');
          assert.deepEqual(args, { name: 'brand' });
          return { content: [{ type: 'text', text: 'Example brand' }] };
        },
      },
    });
    assert.deepEqual(result.value, { answer: 'checked' });
    assert.equal(turns, 2);
  } finally { globalThis.fetch = originalFetch; removeModelKey(ws.id, provider); }
}
ok('OpenAI and Gemini verify workspace credentials and complete a scoped tool call');

storeModelKey(ws.id, 'openrouter', mockKey);
const gatewayModel = 'openai/gpt-6.2-sol';
let routedTurns = 0;
globalThis.fetch = async (target, init) => {
  const url = new URL(String(target));
  assert.equal(url.origin, 'https://openrouter.ai');
  assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer ' + mockKey);
  if (url.pathname === '/api/v1/key') return Response.json({ data: { is_management_key: false } });
  if (url.pathname === '/api/v1/models') return Response.json({ data: [
    { id: gatewayModel, name: 'GPT Sol', supported_parameters: ['tools'], architecture: { input_modalities: ['text', 'image'], output_modalities: ['text'] } },
    { id: 'vendor/no-tools', supported_parameters: [], architecture: { output_modalities: ['text'] } },
  ] });
  assert.equal(url.pathname, '/api/v1/responses');
  const body = JSON.parse(String(init?.body));
  assert.equal(body.model, gatewayModel);
  assert.equal(body.parallel_tool_calls, false);
  assert.equal(body.provider.data_collection, 'deny');
  if (++routedTurns === 1) return Response.json({ output: [{ type: 'function_call', name: 'fixture_read', call_id: 'fc_gateway', arguments: '{}' }] });
  assert.ok(body.input.some((item: any) => item.type === 'function_call_output' && item.call_id === 'fc_gateway'));
  return Response.json({ output: [{ type: 'message', content: [{ type: 'output_text', text: '{"answer":"checked"}' }] }], usage: { input_tokens: 91, output_tokens: 12 } });
};
try {
  await verifyModelKey('openrouter', mockKey);
  assert.deepEqual((await listApiModels(ws.id, 'openrouter')).map(m => m.model), [gatewayModel]);
  const route = await resolveAgencyModel(ws.id, { provider: 'openrouter', auth: 'api' }, '', agent('meta-builder'));
  assert.equal(route.choice.model, gatewayModel);
  const result = await apiStructured(ws.id, { provider: 'openrouter', auth: 'api', model: gatewayModel },
    z.object({ answer: z.string() }), 'Read one fact', AbortSignal.timeout(5000), {
      maxTurns: 2, tools: { list: () => [{ name: 'fixture_read', inputSchema: { type: 'object' } }],
        call: async () => ({ content: [{ type: 'text', text: 'Fixture fact' }] }) },
    });
  assert.deepEqual(result.value, { answer: 'checked' });
  assert.equal(result.usage.input_tokens, 91);
} finally {
  globalThis.fetch = originalFetch;
  removeModelKey(ws.id, 'openrouter');
  clearApiModels(ws.id, 'openrouter');
}
ok('OpenRouter independently verifies an inference key and scopes the model catalogue and tool loop');

const { setGeminiClient, geminiAuthUrl, geminiAuthStatus, finishGeminiAuth, disconnectGemini, oauthClient } = await import('../server/google.ts');
const { verifyGeminiProject } = await import('../server/model-api.ts');
const oauthFixture = { installed: { client_id: 'agency-fixture.apps.googleusercontent.com', client_secret: 'fixture-oauth-secret' } };
const priorSettings = kvGet('app_settings', {});
kvSet('app_settings', { ...priorSettings, proxy: '' });
setGeminiClient(ws.id, oauthFixture);
assert.deepEqual(geminiAuthStatus(ws.id), { client: true, connected: false });
assert.deepEqual(geminiAuthStatus('ws_quiet'), { client: false, connected: false });
assert.equal(oauthClient(ws.id), null, 'Gemini credentials do not replace the client for Search Console or Drive');
const redirect = 'http://127.0.0.1:4317/api/oauth/gemini/callback';
const authUrl = new URL(geminiAuthUrl(ws.id, redirect));
assert.equal(authUrl.origin, 'https://accounts.google.com');
assert.equal(authUrl.searchParams.get('redirect_uri'), redirect);
assert.equal(authUrl.searchParams.get('code_challenge_method'), 'S256');
globalThis.fetch = async (target, init) => {
  const url = new URL(String(target));
  if (url.hostname === 'oauth2.googleapis.com') {
    const body = new URLSearchParams(String(init?.body));
    assert.ok(body.get('code_verifier'));
    return Response.json({ refresh_token: 'fixture-refresh', access_token: 'fixture-access', expires_in: 3600, scope: authUrl.searchParams.get('scope') });
  }
  assert.equal(url.href, 'https://aiplatform.googleapis.com/v1/projects/sample-cloud-project/locations/global/publishers/google/models/gemini-3.8-flash:countTokens');
  assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer fixture-access');
  assert.equal(new Headers(init?.headers).get('x-goog-user-project'), 'sample-cloud-project');
  return Response.json({ totalTokens: 6 });
};
try {
  const state = authUrl.searchParams.get('state')!;
  await finishGeminiAuth(state, 'fixture-code');
  await assert.rejects(finishGeminiAuth(state, 'fixture-code'), /Start a new Gemini sign-in/);
  const route = await resolveAgencyModel(ws.id, { provider: 'gemini', auth: 'oauth', project: 'sample-cloud-project' }, '', agent('meta-builder'));
  assert.equal(route.choice.model, 'gemini-3.8-flash');
  await verifyGeminiProject(ws.id, 'sample-cloud-project', route.choice.model);
} finally {
  globalThis.fetch = originalFetch;
  disconnectGemini(ws.id);
  kvSet('app_settings', priorSettings);
}
ok('Gemini Desktop OAuth scopes credentials per workspace, verifies state and checks Vertex access');

for (const provider of ['openai', 'claude', 'gemini'] as const) storeModelKey(ws.id, provider, mockKey);
assert.notEqual(modelKey('ws_quiet', 'openai'), mockKey);
const modelRequests: string[] = [];
globalThis.fetch = async (target, init) => {
  const url = new URL(String(target));
  assert.equal(init?.method, 'GET', 'Automatic selection only makes catalogue requests');
  modelRequests.push(url.hostname);
  if (url.hostname === 'api.openai.com') return Response.json({ data: ['gpt-6.2-astra', 'gpt-6.2-sol', 'gpt-6-luna', 'gpt-image-2.5-sunburst'].map(id => ({ id })) });
  if (url.hostname === 'api.anthropic.com') {
    assert.equal(new Headers(init.headers).get('x-api-key'), mockKey);
    return Response.json({ data: [{ id: 'claude-opus-5-5' }] });
  }
  assert.equal(url.hostname, 'generativelanguage.googleapis.com');
  const entry = (name: string, method = 'generateContent') => ({ name: `models/${name}`, supportedGenerationMethods: [method] });
  return url.searchParams.has('pageToken')
    ? Response.json({ models: [entry('gemini-3.5-flash-lite'), entry('gemini-3.8-flash-tts')] })
    : Response.json({ models: [entry('gemini-3.8-flash'), entry('gemini-embedding-001', 'embedContent')], nextPageToken: 'next' });
};
try {
  const choose = (id: string, settings: unknown = null) => resolveAgencyModel(ws.id, settings, '', id==='seo-onpage-auditor'?taskAgent(id,'seo-research')!:agent(id));
  assert.equal((await choose('seo-onpage-auditor')).choice.model, 'claude-opus-5-5');
  assert.equal((await choose('meta-builder')).choice.model, 'gpt-6.2-sol');
  assert.equal((await choose('ops-integrations')).choice.model, 'gemini-3.5-flash-lite');
  assert.deepEqual(supportedApiModels('gemini', await listApiModels(ws.id, 'gemini')).map(m => m.model), ['gemini-3.8-flash', 'gemini-3.5-flash-lite']);
  assert.deepEqual(modelRequests.sort(), ['api.anthropic.com', 'api.openai.com', 'generativelanguage.googleapis.com', 'generativelanguage.googleapis.com'].sort());
  const { rankedCatalogue, ownerModelRanking, rankingKey } = await import('../server/agency-models.ts');
  const fresh = await rankedCatalogue(ws.id, '', true);
  assert.equal(modelRequests.length, 8, 'refresh bypasses the underlying provider caches');
  const preferred = fresh.find(m => m.model === 'gpt-6-luna')!;
  kvSet(rankingKey(ws.id), { fast: [preferred.key] });
  assert.equal((await choose('ops-integrations')).choice.model, preferred.model);
  assert.deepEqual(ownerModelRanking('ws_quiet'), {});
  kvSet(rankingKey(ws.id), {});
  removeModelKey(ws.id, 'claude');
  assert.equal((await choose('seo-onpage-auditor')).choice.model, 'gpt-6.2-astra');
  assert.equal((await choose('seo-onpage-auditor', { provider: 'openai', auth: 'api', model: 'saved-custom-id' })).choice.model, 'saved-custom-id');
  storeModelKey(ws.id, 'gemini', 'replacement-fixture-key');
  globalThis.fetch = async (url, init) => {
    assert.match(String(url), /^https:\/\/generativelanguage\.googleapis\.com\//);
    assert.equal(new Headers(init?.headers).get('x-goog-api-key'), 'replacement-fixture-key');
    return new Response(null, { status: 401 });
  };
  assert.equal((await choose('ops-integrations')).choice.model, 'gpt-6-luna');
  await assert.rejects(choose('ops-integrations', { provider: 'gemini', auth: 'api' }), /Gemini returned HTTP 401/);
} finally {
  globalThis.fetch = originalFetch;
  for (const provider of ['openai', 'claude', 'gemini'] as const) {
    removeModelKey(ws.id, provider);
    clearApiModels(ws.id, provider);
  }
}
ok('automatic routing uses verified workspace catalogues by role, excludes media-only models, and falls back before starting work');

const gatewayWorkspace = 'ws_quiet';
const fixtureEndpoint = 'https://models.provider.com/v1';
await connectCustomApi(gatewayWorkspace, { baseUrl: fixtureEndpoint, key: 'example-fixture-key' }, async () => ({ data: [
  { id: 'vendor/private-mini', pricing: { prompt: '0.0000001', completion: '0.0000002' } },
] }));
storeModelKey(gatewayWorkspace, 'openrouter', mockKey);
globalThis.fetch = async (target, init) => {
  assert.equal(String(target), 'https://openrouter.ai/api/v1/models?supported_parameters=tools');
  assert.equal(init?.method, 'GET');
  return Response.json({ data: ['vendor/costly-mini', 'vendor/economy-mini'].map((id, i) => ({
    id, supported_parameters: ['tools'], architecture: { input_modalities: ['text'], output_modalities: ['text'] },
    pricing: { prompt: i ? '0.000001' : '0.000002', completion: '0.000002' },
  })) });
};
try {
  const pick = (config: unknown) => resolveAgencyModel(gatewayWorkspace, config, '', agent('ops-integrations'), { workload: 'fast' });
  assert.equal((await pick({ provider: 'auto' })).choice.model, 'vendor/private-mini', 'a connected API joins without a second switch');
  assert.equal((await pick(null)).choice.model, 'vendor/private-mini');
  assert.equal((await pick({ provider: 'auto', custom: false })).choice.model, 'vendor/economy-mini', 'the owner can leave a connection out');
  await assert.rejects(pick({ provider: 'auto', custom: false, openrouter: false }), /Agency models/);
  const pooled = await pick({ provider: 'auto', openrouter: true, custom_endpoint: fixtureEndpoint });
  assert.equal(pooled.choice.model, 'vendor/private-mini');
  assert.match(pooled.choice.reason, /#1 in the model ranking for quick tasks/);
  // The connection that refuses work steps aside, and comes back when nothing else is left.
  const { restConnection, restingConnections, modelAccessProblem } = await import('../server/agency-models.ts');
  assert.ok(modelAccessProblem('ChatGPT usage limit reached. Check Connections → ChatGPT.') && modelAccessProblem('Custom API returned HTTP 429.') && !modelAccessProblem('The agent ended without saving a report.'));
  restConnection(gatewayWorkspace, pooled.settings);
  assert.deepEqual(restingConnections(gatewayWorkspace).map(row => row.provider), ['custom']);
  assert.deepEqual(restingConnections(ws.id), [], 'another business keeps its own key');
  assert.equal((await pick({ provider: 'auto' })).choice.model, 'vendor/economy-mini');
  assert.equal((await pick({ provider: 'auto', openrouter: false })).choice.model, 'vendor/private-mini');
  assert.equal((await pick({ provider: 'auto', openrouter: true, custom_endpoint: 'https://other.provider.com/v1' })).choice.provider, 'openrouter');
  assert.equal(agentModelChoice({ provider: 'openai', auth: 'api' }, agent('ops-integrations'),
    { available: [...catalogue, { model: 'gpt-6.1-terra', displayName: 'Terra' }], browser: true, workload: 'standard' }).model, 'gpt-6.1-terra');
} finally {
  globalThis.fetch = originalFetch;
  for (const provider of ['openrouter', 'custom'] as const) removeModelKey(gatewayWorkspace, provider);
  clearApiModels(gatewayWorkspace, 'openrouter');
}
ok('automatic selection uses every API the business connected, moves on when one refuses, compares published rates, and recognizes a browser-suitable model');

// Run an actual cycle through the engine and report tools with a local provider fixture.
const handoffWs = 'ws_handoff_test';
const handoffDir = join(db.DATA_DIR, 'handoff-workspace');
await mkdir(handoffDir);
exec('INSERT INTO workspaces (id, name, cwd, created_at, settings) VALUES (?,?,?,?,?)', handoffWs, 'Handoff fixtures', handoffDir, now(),
  JSON.stringify({ agency_model: { provider: 'openai', auth: 'api', model: 'fixture-model' } }));
storeModelKey(handoffWs, 'openai', mockKey);
const record = (name: string, args: object) => ({ type: 'function_call', name, call_id: `fixture_${name}`, arguments: JSON.stringify(args) });
const handoffReport = (takeaway: string) => record('save_report', { title: 'Search research', brief: takeaway, markdown: takeaway });
const reviewed = (verdict: 'revise' | 'approved') => record('submit_review', { verdict, score: 85,
  ...(verdict === 'revise' ? { revise_agent_id: 'seo-onpage-auditor', revision_notes: 'Check the destination page again.' } : {}) });
const finalMessage = { type: 'message', content: [{ type: 'output_text', text: '{"answer":"Finished."}' }] };

async function handoffCycle(mode: 'missing' | 'revised' | 'unresolved' | 'inspected' | 'unchecked') {
  const prompts: string[] = [];
  globalThis.fetch = async (url, init) => {
    if (String(url) === 'https://api.openai.com/v1/models') return Response.json({ data: [{ id: 'gpt-6.2-astra' }] });
    assert.equal(String(url), 'https://api.openai.com/v1/responses');
    const body = JSON.parse(String(init?.body));
    if (body.input.length > 1) return Response.json({ output: [finalMessage] });
    const prompt = body.input[0].content[0].text as string;
    prompts.push(prompt);
    if (mode === 'missing') return Response.json({ output: [finalMessage] });
    if(mode==='inspected'||mode==='unchecked'){
      const author=prompt.includes('You are step 1 of 2');
      assert.equal(body.tools.some((t:any)=>t.name==='propose_action'),author);
      if(author)return Response.json({output:[record('propose_action',{
        platform:'content',type:'create_article',title:'Create article draft',why:'Research confirms demand',outcome:'Draft for owner review',
        risk:'low',priority:'important',rationale:'Fixture evidence',expected_impact:'No automatic publishing',
        execution:'manual',payload:{notes:'Draft only'}
      }),handoffReport('Research complete')]});
      return Response.json({output:[...(mode==='inspected'?[record('list_cycle_actions',{})]:[]),reviewed('approved'),handoffReport('Final review')]});
    }
    if (prompt.includes('You are step 1 of 2')) return Response.json({ output: [handoffReport(prompt.includes('Check the destination page again.') ? 'Revised evidence' : 'Original evidence')] });
    const reread = prompt.includes('Recheck SEO Specialist');
    return Response.json({ output: [reviewed(reread && mode === 'revised' ? 'approved' : 'revise'), handoffReport('Reviewer verdict')] });
  };
  const id = engine.startPipeline({ wsId: handoffWs, pipelineId: 'seo-research', trigger: 'manual', owner: { words: 'یک فرصت سئو پیدا کن' } });
  assert.equal(engine.startPipeline({ wsId: handoffWs, pipelineId: 'seo-research', trigger: 'manual', owner: { words: 'یک فرصت سئو پیدا کن' } }),id);
  const deadline = Date.now() + 8_000;
  let state;
  do {
    await new Promise(resolve => setTimeout(resolve, 10));
    state = one('SELECT status, note FROM pipeline_runs WHERE id = ?', id);
  } while (state.status === 'running' && Date.now() < deadline);
  return { id, ...state, prompts, runs: all('SELECT id, agent_id, status, error, knew, model FROM runs WHERE pipeline_run_id = ? ORDER BY rowid', id) };
}

try {
  const missing = await handoffCycle('missing');
  assert.equal(missing.status, 'failed');
  assert.equal(missing.runs.length, 1);
  assert.match(missing.runs[0].error, /without saving a report/);
  exec('UPDATE workspaces SET settings = ? WHERE id = ?', JSON.stringify({ agency_model: null }), handoffWs);
  const revised = await handoffCycle('revised');
  assert.equal(revised.status, 'succeeded');
  assert.match(revised.note, /checked the revised work/);
  assert.deepEqual(revised.runs.map((r: any) => r.agent_id), ['seo-onpage-auditor', 'seo-manager', 'seo-onpage-auditor', 'seo-manager']);
  assert.ok(revised.runs.every((run: any) => run.model === 'gpt-6.2-astra'));
  assert.ok(revised.prompts.every((prompt: string) => prompt.includes('یک فرصت سئو پیدا کن')));
  const revisedReport = one('SELECT id FROM reports WHERE run_id = ?', revised.runs[2].id).id;
  assert.equal(one('SELECT summary FROM reports WHERE id=?',revisedReport).summary,'Revised evidence');
  assert.deepEqual(JSON.parse(revised.runs[3].knew).handoffs, [revisedReport]);
  assert.match(revised.prompts[3], /Revised evidence/);
  assert.doesNotMatch(revised.prompts[3], /Original evidence/);
  const unresolved = await handoffCycle('unresolved');
  assert.equal(unresolved.status, 'partial');
  assert.match(unresolved.note, /outstanding issues/);
  assert.equal(unresolved.runs.length, 4);
  const {approvalHold}=await import(SRV+'approval-hold.ts');
  for(const mode of ['unchecked','inspected'] as const){
    const cycle=await handoffCycle(mode);
    assert.equal(cycle.runs.length,2);
    const proposal=one("SELECT * FROM actions WHERE run_id=?",cycle.runs[0].id);
    assert.ok(proposal);
    assert.equal(proposal.status,'proposed');
    assert.equal(cycle.status,mode==='inspected'?'succeeded':'partial');
    assert.equal(approvalHold(proposal),mode==='inspected'?null:'incomplete');
  }
} finally {
  globalThis.fetch = originalFetch;
  removeModelKey(handoffWs, 'openai');
  for (const table of ['actions','reports', 'runs', 'pipeline_runs']) exec(`DELETE FROM ${table} WHERE workspace_id = ?`, handoffWs);
  exec('DELETE FROM workspaces WHERE id = ?', handoffWs);
}
ok('a pipeline requires a saved report and rechecks the latest handoff exactly once after a requested revision');

const { beginComposioLink, composioEndpoint, composioSetupStatus, refreshComposioAccounts, saveComposio, removeComposio, listComposioTools } = await import('../server/connection-setup.ts');
const { gscSites, gscQuery, driveList, googleSourceLinks, inspectGoogleSource, sheetRows, askedRows } = await import('../server/google.ts');
const { refreshSearchConsole } = await import('../server/scheduler.ts');
{
  const project = 'ws_quiet';
  const old = workspace(project).settings;
  const site = 'https://site.example/';
  exec('UPDATE workspaces SET settings = ? WHERE id = ?', JSON.stringify({ ...old, gsc_site: site }), project);
  let calls = 0;
  const read = async () => { calls++; return { site, days: 90, synced_to: '2026-01-02' }; };
  await Promise.all([refreshSearchConsole(project, read), refreshSearchConsole(project, read)]);
  assert.equal(calls, 1);
  const previous = kvGet(`gsc_sync_${project}`, '');
  assert.ok(previous);
  await assert.rejects(refreshSearchConsole(project, async () => { throw new Error('test sync error'); }), /test sync error/);
  assert.ok(kvGet(`gsc_failed_${project}`, ''));
  assert.equal(kvGet(`gsc_sync_${project}`, ''), previous);
  await refreshSearchConsole(project, read);
  assert.equal(kvGet(`gsc_failed_${project}`, ''), '');
  exec('UPDATE workspaces SET settings = ? WHERE id = ?', JSON.stringify(old), project);
  await assert.rejects(refreshSearchConsole(project, read), /Choose a Search Console property/);
}
ok('Search Console shares concurrent syncs and records success only after data is saved');
saveComposio(ws.id, 'https://app.composio.dev/tool_router/v3/fixture/mcp', 'x-api-key', mockKey);
globalThis.fetch = async (url, init) => {
  assert.equal(String(url), 'https://app.composio.dev/tool_router/v3/fixture/mcp');
  assert.equal(new Headers(init?.headers).get('x-api-key'), mockKey);
  const { method, id, params } = JSON.parse(String(init?.body));
  if (method === 'notifications/initialized') return new Response(null, { status: 202 });
  const reply = (result: unknown) => Response.json({ jsonrpc: '2.0', id, result });
  if (method === 'initialize') return reply({ protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'fixture', version: '1' } });
  if (method === 'tools/list') return reply({ tools: [{ name: 'GOOGLE_SEARCH_CONSOLE_LIST_SITES', inputSchema: { type: 'object' } }] });
  assert.equal(method, 'tools/call');
  const toolResult = (data: unknown) => reply({ content: [{ type: 'text', text: JSON.stringify({ successful: true, data }) }] });
  switch (params.name) {
    case 'GOOGLE_SEARCH_CONSOLE_LIST_SITES': return toolResult({ siteEntry: [{ siteUrl: 'https://example.test/' }] });
    case 'GOOGLE_SEARCH_CONSOLE_SEARCH_ANALYTICS_QUERY':
      assert.equal(params.arguments.site_url, 'https://example.test/');
      assert.equal(params.arguments.start_date, '2026-01-01');
      return toolResult({ rows: [{ keys: ['2026-01-01'], clicks: 4 }] });
    case 'GOOGLEDRIVE_GET_FILE_METADATA': return toolResult({ id: 'folder-fixture', mimeType: 'application/vnd.google-apps.folder' });
    case 'GOOGLEDRIVE_FIND_FILE':
      assert.equal(params.arguments.folder_id, 'folder-fixture');
      return toolResult({ files: [{ id: 'file-fixture' }] });
    default: throw new Error('Unexpected tool');
  }
};
try {
  assert.deepEqual(await listComposioTools(ws.id), ['GOOGLE_SEARCH_CONSOLE_LIST_SITES']);
  assert.deepEqual(await gscSites(ws.id), [{ siteUrl: 'https://example.test/' }]);
  assert.deepEqual(await gscQuery(ws.id, 'https://example.test/', { startDate: '2026-01-01', endDate: '2026-01-01' }), [{ keys: ['2026-01-01'], clicks: 4 }]);
  assert.deepEqual(await driveList(ws.id, 'folder-fixture'), [{ id: 'file-fixture' }]);
} finally { globalThis.fetch = originalFetch; removeComposio(ws.id); }
ok('the workspace Composio session supplies Search Console and Drive reads without direct Google OAuth');

const previousComposioKey = process.env.COMPOSIO_API_KEY;
process.env.COMPOSIO_API_KEY = mockKey;
const routerPath = '/api/v3.1/tool_router/session';
const sessionUrl = 'https://app.composio.dev/tool_router/v3/trs_fixture/mcp';
let authorized = false;
let created = 0;
globalThis.fetch = async (input, init) => {
  const url = new URL(String(input));
  assert.equal(url.origin, 'https://backend.composio.dev');
  assert.equal(new Headers(init?.headers).get('x-api-key'), mockKey);
  if (url.pathname === routerPath) {
    created++;
    const body = JSON.parse(String(init?.body));
    assert.match(body.user_id, new RegExp(`^agency-os-${ws.id}-`));
    assert.equal(body.instant, false);
    assert.ok(body.preload.tools.includes('GOOGLEDRIVE_GET_FILE_METADATA'));
    assert.ok(body.preload.tools.every((tool: string) => !tool.includes('MUTATE')));
    return Response.json({ session_id: 'trs_fixture', mcp: { url: sessionUrl } });
  }
  if (url.pathname === `${routerPath}/trs_fixture/toolkits`) {
    return Response.json({ items: [{ slug: 'googledrive', connected_account: { status: authorized ? 'ACTIVE' : 'INITIATED' } }] });
  }
  assert.equal(url.pathname, `${routerPath}/trs_fixture/link`);
  assert.deepEqual(JSON.parse(String(init?.body)), { toolkit: 'googledrive' });
  return Response.json({ redirect_url: 'https://app.composio.dev/link/fixture' });
};
try {
  assert.deepEqual(await beginComposioLink(ws.id, 'googledrive'), { connected: false, url: 'https://app.composio.dev/link/fixture', changed: false });
  assert.equal(composioEndpoint(ws.id), null);
  assert.equal(await refreshComposioAccounts(ws.id), false);
  authorized = true;
  assert.equal(await refreshComposioAccounts(ws.id), true);
  assert.deepEqual(composioSetupStatus(ws.id).connected, ['googledrive']);
  assert.deepEqual(composioEndpoint(ws.id), { url: sessionUrl, headers: { 'x-api-key': mockKey } });
  assert.deepEqual(await beginComposioLink(ws.id, 'googledrive'), { connected: true, changed: false });
  assert.equal(created, 1);
  assert.equal(composioEndpoint('ws_unrelated'), null);
} finally {
  removeComposio(ws.id);
  globalThis.fetch = originalFetch;
  if (previousComposioKey === undefined) delete process.env.COMPOSIO_API_KEY;
  else process.env.COMPOSIO_API_KEY = previousComposioKey;
}
ok('Composio authorization creates a project session and enables reads only after provider approval');

const { beginConnectAuthorization, finishConnectAuthorization } = await import('../server/composio-connect.ts');
const { composioRead, COMPOSIO_TOOLS } = await import('../server/connection-setup.ts');
const consumerOrigin = 'https://connect.composio.dev';
const consumerLogin = 'https://login.composio.dev';
const callbackUri = 'http://127.0.0.1:4317/api/oauth/composio/callback';
let adsFixture = false;
const adsAttempts: string[] = [];
const consumerFetch: typeof fetch = async (input, init) => {
  const url = new URL(String(input));
  if (url.pathname === '/.well-known/oauth-protected-resource') {
    return Response.json({ resource: `${consumerOrigin}/mcp`, authorization_servers: [consumerOrigin] });
  }
  if (url.pathname === '/.well-known/oauth-authorization-server') {
    return Response.json({
      issuer: consumerOrigin, authorization_endpoint: `${consumerOrigin}/oauth/authorize`, token_endpoint: `${consumerLogin}/oauth2/token`,
      registration_endpoint: `${consumerLogin}/oauth2/register`, response_types_supported: ['code'], code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ['none'],
    });
  }
  if (url.pathname === '/oauth2/register') {
    const requested = JSON.parse(String(init?.body));
    assert.deepEqual(requested.redirect_uris, [callbackUri]);
    return Response.json({ ...requested, client_id: 'test_client' });
  }
  if (url.pathname === '/oauth2/token') {
    const form = new URLSearchParams(String(init?.body));
    assert.equal(form.get('code'), 'test_auth_code');
    assert.ok(form.get('code_verifier'));
    return Response.json({ token_type: 'Bearer', access_token: 'test_access_token', refresh_token: 'test_refresh_token' });
  }
  assert.equal(url.href, `${consumerOrigin}/mcp`);
  assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer test_access_token');
  const { method, id, params } = JSON.parse(String(init?.body));
  if (method === 'notifications/initialized') return new Response(null, { status: 202 });
  const reply = (result: unknown) => Response.json({ jsonrpc: '2.0', id, result });
  if (method === 'initialize') return reply({ protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'fixture', version: '1' } });
  const answer = (data: unknown) => reply({ content: [{ type: 'text', text: JSON.stringify({ successful: true, data }) }] });
  if (params.name === 'COMPOSIO_MANAGE_CONNECTIONS') {
    assert.ok(params.arguments.toolkits.every((item: any) => item.action === 'list'));
    if (adsFixture) return answer({ results: { googleads: { accounts: [
      { id: 'default_fixture', status: 'active', is_default: true }, { id: 'matched_fixture', status: 'active' },
    ] } } });
    return answer({ results: { googledrive: { accounts: [{ id: 'googledrive_fixture', status: 'active', is_default: true }] } } });
  }
  assert.equal(params.name, 'COMPOSIO_MULTI_EXECUTE_TOOL');
  if (adsFixture) {
    const [request] = params.arguments.tools;
    assert.equal(request.tool_slug, 'GOOGLEADS_SEARCH_GAQL');
    assert.deepEqual(request.arguments, { customer_id: '1234567890', query: adsAttempts.length<2?'SELECT customer.id, campaign.id FROM campaign LIMIT 1':'SELECT customer.id FROM customer LIMIT 1' });
    adsAttempts.push(request.account);
    return answer({ results: [{ response: { successful: true, data: { results: [
      { campaign:{id:'10'},customer: { id: request.account === 'matched_fixture' ? '1234567890' : '1111111111' } },
    ] } } }] });
  }
  assert.deepEqual(params.arguments.tools, [{ tool_slug: COMPOSIO_TOOLS.driveMeta, account: 'googledrive_fixture', arguments: { fileId: 'fixture' } }]);
  return answer({ results: [{ response: { successful: true, data: { id: 'fixture' } } }] });
};
globalThis.fetch = consumerFetch;
try {
  const link = new URL(await beginConnectAuthorization(ws.id, callbackUri));
  assert.equal(link.origin, consumerOrigin);
  assert.equal(link.searchParams.get('code_challenge_method'), 'S256');
  assert.equal(composioSetupStatus(ws.id).needsSignIn, true);
  const state = link.searchParams.get('state')!;
  assert.equal(await finishConnectAuthorization(state, 'test_auth_code', id => id === ws.id), ws.id);
  await assert.rejects(finishConnectAuthorization(state, 'test_auth_code', () => true));
  await refreshComposioAccounts(ws.id);
  assert.deepEqual(composioSetupStatus(ws.id).connected, ['googledrive']);
  assert.deepEqual(await composioRead(ws.id, COMPOSIO_TOOLS.driveMeta, { fileId: 'fixture' }), { id: 'fixture' });
  assert.equal(composioSetupStatus('unrelated_project').oauthConnected, false);
  const originalSettings = one('SELECT settings FROM workspaces WHERE id=?', ws.id).settings;
  try {
    adsFixture = true;
    exec("UPDATE workspaces SET settings=json_set(settings,'$.google_ads_customer_id','123-456-7890') WHERE id=?", ws.id);
    const { verifyAccess } = await import('../server/desk-access.ts');
    const result = await verifyAccess(workspace(ws.id)!, new AbortController().signal);
    assert.deepEqual(adsAttempts, ['default_fixture', 'matched_fixture', 'matched_fixture']);
    assert.equal(result.ads, 'verified');
    assert.doesNotMatch(JSON.stringify(result), /matched_fixture|1234567890|test_access_token/);
  } finally { exec('UPDATE workspaces SET settings=? WHERE id=?', originalSettings, ws.id); }

  // Another business may use this sign-in, only for the exact account chosen there, and never holds the tokens itself.
  const { shareComposio, refreshSignedIn } = await import('../server/connection-setup.ts');
  const { connectAuthorization } = await import('../server/composio-connect.ts');
  const { gzipSync } = await import('node:zlib');
  const twin = 'ws_twin', third = 'ws_third';
  for (const id of [twin, third]) exec('INSERT INTO workspaces(id,name,cwd,settings,created_at) VALUES(?,?,?,?,?)', id, id, `${db.DATA_DIR}/${id}`, '{}', now());
  const choose = (id: string, settings: object) => exec('UPDATE workspaces SET settings=? WHERE id=?', JSON.stringify(settings), id);
  assert.deepEqual(composioSetupStatus(twin).available.map((o: any) => o.id), [ws.id]);
  await assert.rejects(shareComposio(twin, ws.id), /first/);
  let sites = ['https://twin.example/'], replies = 0, broken = false;
  const rows = Array.from({ length: 4000 }, (_, i) => ({ keys: ['q' + i + Math.random()], clicks: i }));
  const packed = gzipSync(JSON.stringify({ rows })).toString('base64');
  globalThis.fetch = async (input, init) => {
    const { method, id, params } = JSON.parse(String(init?.body));
    if (method === 'notifications/initialized') return new Response(null, { status: 202 });
    const reply = (result: unknown) => Response.json({ jsonrpc: '2.0', id, result });
    if (method === 'initialize') return reply({ protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'fixture', version: '1' } });
    const answer = (data: unknown) => reply({ content: [{ type: 'text', text: JSON.stringify({ successful: true, data }) }] });
    if (params.name === 'COMPOSIO_MANAGE_CONNECTIONS') return answer({ results: Object.fromEntries(['googleads', 'google_search_console', 'googledrive'].map(slug => [slug, { accounts: [{ id: slug + '_one', status: 'active', is_default: true }] }])) });
    if (params.name === 'COMPOSIO_REMOTE_BASH_TOOL') {
      assert.equal(params.arguments.session_id, 'sess');
      const [, offset] = /\/mnt\/files\/a\/reply\.json 0 (\d+)$/.exec(params.arguments.command)!;
      replies++;
      return answer({ stdout: broken ? 'cut' : packed.length + ':' + packed.slice(+offset, +offset + 16000) + '\n' });
    }
    const [request] = params.arguments.tools;
    if (request.tool_slug === COMPOSIO_TOOLS.sites) return answer({ results: [{ response: { successful: true, data: { siteEntry: sites.map(siteUrl => ({ siteUrl })) } } }] });
    if (request.tool_slug === COMPOSIO_TOOLS.search) return answer({ results: [{ response: { successful: true, data_preview: { rows: [rows[0], '...3999 more items'] } } }], session: { id: 'sess' }, remote_file_info: { file_path: '/mnt/files/a/reply.json' } });
    return answer({ results: [{ response: { successful: true, data: { results: [{ campaign: { id: '1' }, customer: { id: '9999999999' } }] } } }] });
  };
  choose(twin, { gsc_site: 'https://elsewhere.example/', google_ads_customer_id: '1234567890' });
  await assert.rejects(shareComposio(twin, ws.id), /does not reach/);
  assert.equal(composioSetupStatus(twin).needsSignIn, true); // a sign-in that does not fit leaves nothing behind
  choose(twin, { gsc_site: 'https://twin.example/', google_ads_customer_id: '1234567890' });
  const shared = await shareComposio(twin, ws.id);
  assert.deepEqual([shared.connected, shared.needsSignIn], [['google_search_console'], false]); // the ads customer and Drive are not this business's
  assert.equal(shared.sharedFrom, workspace(ws.id)!.name);
  assert.doesNotMatch(readFileSync(join(db.SECRETS_DIR, 'composio-connect-' + twin + '.json'), 'utf8'), /access_token|refresh/);
  await assert.rejects(composioRead(twin, COMPOSIO_TOOLS.driveMeta, { fileId: 'x' }));

  // Composio sends a sample of a long answer. The whole is fetched, or the read fails; the sample is never used.
  assert.deepEqual((await composioRead(twin, COMPOSIO_TOOLS.search, {})).rows, rows);
  assert.ok(replies > 1);
  broken = true;
  await assert.rejects(composioRead(twin, COMPOSIO_TOOLS.search, {}), /only part/);

  choose(third, { gsc_site: 'https://twin.example/' });
  await shareComposio(third, ws.id);
  removeComposio(ws.id); // the others keep working: one of them takes the sign-in over
  assert.equal(composioSetupStatus(ws.id).oauthConnected, false);
  assert.deepEqual([twin, third].map(id => composioSetupStatus(id).connected), [['google_search_console'], ['google_search_console']]);
  assert.equal([twin, third].filter(id => connectAuthorization(id)!.from).length, 1);
  const owner = [twin, third].find(id => !connectAuthorization(id)!.from)!, other = owner === twin ? third : twin;
  const before = connectAuthorization(other)!.id;
  globalThis.fetch = ((next) => async (input: any, init: any) => String(input).includes('/mcp') && String(init?.body ?? '').startsWith('{"') ? next(input, init) : consumerFetch(input, init))(globalThis.fetch);
  const again = new URL(await beginConnectAuthorization(owner, callbackUri)).searchParams.get('state')!;
  await finishConnectAuthorization(again, 'test_auth_code', () => true);
  assert.deepEqual(composioSetupStatus(other).connected, []); // another identity may have signed in, so nothing is assumed
  assert.deepEqual((await refreshSignedIn(owner)).changed.sort(), [twin, third].sort());
  assert.deepEqual(composioSetupStatus(other).connected, ['google_search_console']);
  assert.notEqual(connectAuthorization(other)!.id, before);
  for (const id of [twin, third]) { removeComposio(id); exec('DELETE FROM workspaces WHERE id=?', id); }
} finally {
  removeComposio(ws.id);
  globalThis.fetch = originalFetch;
}
ok('Composio Connect uses a one-time OAuth callback and reuses the authorized workspace account for Drive reads');

// prompts (text only; nothing is started)
const mk = (agent: string, mode: string, trigger: string, brief: any = {}, parent: string | null = null) => { const id = uid('run');
  exec('INSERT INTO runs (id, workspace_id, agent_id, trigger, mode, status, brief, parent_run_id, created_at) VALUES (?,?,?,?,?,?,?,?,?)', id, ws.id, agent, trigger, mode, 'succeeded', JSON.stringify(brief), parent, now()); return id; };
const mediaId = mk('meta-builder','work','manual',{task:'Check the media.'});
exec("INSERT INTO pipeline_runs(id,workspace_id,pipeline_id,trigger,status,started_at) VALUES('media-only',?,'meta-creative','manual','succeeded',?)",ws.id,now());
exec("UPDATE runs SET pipeline_run_id='media-only',step_index=0 WHERE id=?",mediaId);
const work=engine.runPrompt(mediaId);
assert.match(work.system, /11\. Complete your assigned work yourself/); assert.match(work.system, /# What you can use\nYou can read the client's files/);
assert.match(work.system, /Not part of your role: Meta Ads \(read only\), Google Ads \(read only\), the browser, the competitor teardown tool, treg \(ad libraries, TikTok, Google results, social and SEO data\) and web fetch and search/);
console.log('     asset reviewer is told:', work.system.split('# What you can use\n')[1].split('\n')[0]);
const exe = engine.runPrompt(mk('executor', 'execute', 'approval'));
assert.ok(!exe.system.includes('ask_colleague') && !exe.system.includes('# What you can use'));
const asker = mk('meta-builder', 'work', 'manual');
const con = engine.runPrompt(mk('seo-onpage-auditor', 'consult', 'consult', { consult: { asker_agent_id: 'meta-builder', asker_run_id: asker, cycle: 'Campaign build', question: 'Which hooks are proven for hybrid flooring?', why: 'To choose the angles for the new campaign.' } }, asker));
assert.match(con.system, /# This run is a consultation, not a job/); assert.match(con.system, /at most 200 words/); assert.ok(!con.system.includes('11. Ask a colleague'));
assert.match(con.system, /Not part of this run: [^\n]*writing files and running scripts/);
assert.match(con.brief, /The Meta Ads Specialist \(Strategy, creative, builds and performance\) is in the middle of the "Campaign build" cycle/); assert.match(con.brief, /Which hooks are proven for hybrid flooring\?/); assert.match(con.brief, /To choose the angles/);
console.log('     consultation brief:\n' + con.brief.split('\n').map((l: string) => '       ' + l).join('\n'));
const late = engine.runPrompt(mk('meta-builder', 'work', 'catch-up', { task: 't' }));
assert.match(late.brief, /It is running late, because the computer was off at its planned time/);
ok('prompts: rule 11 and "What you can use" in work runs; none in execute; the consultation section and brief; the late note');

const pulseId = uid('pr');
const pulseAgent = mk('meta-builder', 'work', 'schedule', { task: 'Compare mature periods and save one monitoring report.' });
exec('INSERT INTO pipeline_runs (id, workspace_id, pipeline_id, trigger, status, started_at) VALUES (?,?,?,?,?,?)', pulseId, ws.id, 'meta-pulse', 'schedule', 'succeeded', now());
exec('UPDATE runs SET pipeline_run_id = ? WHERE id = ?', pulseId, pulseAgent);
const pulsePrompt = engine.runPrompt(pulseAgent);
assert.match(pulsePrompt.system, /daily monitoring procedure/);
assert.match(pulsePrompt.brief, /Compare mature periods/);
assert.doesNotMatch(pulsePrompt.system + pulsePrompt.brief, /# Performance marketer|11\. Ask a colleague|mcp__agency__propose_action|agency reports, newest first/);
assert.deepEqual(tools.agencyToolDefinitions({ ...ctx('work'), dailyAdsCheck: true }).map(tool => tool.name).sort(),
  ['get_context', 'record_metrics', 'record_outcome', 'save_report']);
{
  const {reviewGate}=await import(SRV+'trust.ts');
  const work={...ctx('work'),taskPipeline:'meta-review',pipelineRunId:pulseId};
  const manager={...work,agentId:'meta-manager',runId:'qa-fixture'};
  const canPropose=(options:any)=>tools.agencyToolDefinitions(options).some(t=>t.name==='propose_action');
  assert.ok(canPropose(work));
  assert.ok(!canPropose(manager)&&!canPropose(ctx('work'))&&!canPropose({...work,taskPipeline:'competitor-ads'}));
  // A build without a proposal cannot be signed off as finished unless a real build blocker is named.
  exec("INSERT INTO pipeline_runs(id,workspace_id,pipeline_id,trigger,status,started_at) VALUES('qa-build',?,'meta-clone','desk','running',?)",ws.id,now());
  const stopped={...manager,taskPipeline:'meta-clone',pipelineRunId:'qa-build'};
  assert.match(reviewGate(stopped,'approved')!,/no proposal/);
  assert.equal(reviewGate(stopped,'approved','source_or_account'),null);
  assert.equal(reviewGate(stopped,'revise'),null);
  exec("DELETE FROM pipeline_runs WHERE id='qa-build'");
  const payload={execution:'manual',notes:'Check test settings'};
  exec(`INSERT INTO actions (id,workspace_id,run_id,agent_id,department,platform,type,title,rationale,risk,payload,hash,status,created_at)
    VALUES('qa-action',?,?,'meta-builder','meta','meta','duplicate_structure','Test','Test','low',?,?,'proposed',?)`,
    ws.id,pulseAgent,JSON.stringify(payload),tools.hashPayload(payload),now());
  assert.match(reviewGate(manager,'approved')!,/list_cycle_actions/);
  const inspect=tools.agencyToolDefinitions(manager).find(t=>t.name==='list_cycle_actions')!;
  await inspect.handler({},{});
  assert.equal(reviewGate(manager,'approved'),null);
  exec(`INSERT INTO figure_checks(id,workspace_id,run_id,agent_id,claim,reported_value,reread_value,date_range,source,matches,created_at)
    VALUES ('qa-mismatch',?,'qa-fixture','meta-manager','Test','2','3','Today','Test',0,?)`,ws.id,now());
  assert.match(reviewGate(manager,'approved')!,/disagrees/);
  assert.equal(reviewGate(manager,'revise'),null);
  exec("DELETE FROM figure_checks WHERE id='qa-mismatch'");
  exec("UPDATE actions SET hash='replacement' WHERE id='qa-action'");
  assert.match(reviewGate(manager,'approved')!,/list_cycle_actions/);
  exec("DELETE FROM actions WHERE id='qa-action'");
}
exec('DELETE FROM runs WHERE id = ?', pulseAgent);
exec('DELETE FROM pipeline_runs WHERE id = ?', pulseId);
ok('the daily ad check keeps due outcome checks and reporting while excluding the full review method and proposal tools');

// costs: measured only
const before = planCosts(ws.id);
const pr = uid('pr'); const t = now();
exec('INSERT INTO pipeline_runs (id, workspace_id, pipeline_id, trigger, status, started_at, finished_at) VALUES (?,?,?,?,?,?,?)', pr, ws.id, 'meta-review', 'catch-up', 'succeeded', t, t);
const step = (agent: string, cost: number | null, parent: string | null = null, inCycle = true) => { const id = uid('run');
  exec('INSERT INTO runs (id, workspace_id, agent_id, pipeline_run_id, trigger, mode, status, brief, parent_run_id, created_at, finished_at, cost_usd) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)', id, ws.id, agent, inCycle ? pr : null, parent ? 'consult' : 'catch-up', parent ? 'consult' : 'work', 'succeeded', '{}', parent, t, t, cost); return id; };
const s1 = step('meta-builder', 3); step('meta-manager', 1); step('seo-onpage-auditor', 0.5, s1, false); step('meta-analyst', 0.5); step('meta-builder', null);
const after = planCosts(ws.id);
assert.equal(after.cycles, before.cycles + 1); assert.ok(Math.abs(after.total_usd - before.total_usd - 5) < 1e-9); assert.equal(after.runs_without_cost, before.runs_without_cost + 1);
const g = (id: string, c: any) => c.groups.find((x: any) => x.id === id)?.usd ?? 0;
assert.ok(Math.abs(g('makers', after) - g('makers', before) - 3.5) < 1e-9, 'a retired role counts under the agent that does its work now');
assert.ok(Math.abs(g('managers', after) - g('managers', before) - 1) < 1e-9); assert.ok(Math.abs(g('auditors', after) - g('auditors', before) - 0.5) < 1e-9, 'a consultation counts in the asking run\'s cycle');
assert.ok(Math.abs(after.groups.reduce((s: number, x: any) => s + x.share, 0) - 1) < 1e-9);
ok('model plan costs: average per finished cycle and share by role group, from runs.cost_usd only; unknown costs counted apart');

// digest: late marks; a failed consultation is not listed as stuck work
{
  const { orderedTools } = await import(SRV + 'model-api.ts');
  let active = 0, peak = 0;
  const calls = ['read_report','gsc_query','ga4_report','save_report','read_project_file'].map(name => ({name}));
  const output = await orderedTools(calls, new AbortController().signal, async ({name}: {name:string}) => {
    if (name === 'save_report') assert.equal(active,0);
    peak = Math.max(peak,++active);
    await new Promise(resolve => setTimeout(resolve, name==='read_report'?15:1));
    active--;
    return name;
  });
  assert.equal(peak,3);
  assert.deepEqual(output, calls.map(x=>x.name));
}
const rep = uid('rep'); const runLate = all('SELECT id FROM runs WHERE pipeline_run_id = ? LIMIT 1', pr)[0].id;
exec('INSERT INTO reports (id, workspace_id, run_id, pipeline_run_id, agent_id, department, kind, title, summary, markdown, data, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)', rep, ws.id, runLate, pr, 'meta-builder', 'meta', 'report', 'Late review', 's', 'm', '{}', now());
const failedPr = uid('pr'); exec('INSERT INTO pipeline_runs (id, workspace_id, pipeline_id, trigger, status, started_at, finished_at, note) VALUES (?,?,?,?,?,?,?,?)', failedPr, ws.id, 'gads-pulse', 'catch-up', 'failed', now(), now(), 'It stopped.');
exec('INSERT INTO runs (id, workspace_id, agent_id, trigger, mode, status, brief, parent_run_id, created_at, finished_at, error) VALUES (?,?,?,?,?,?,?,?,?,?,?)', uid('run'), ws.id, 'seo-onpage-auditor', 'consult', 'consult', 'failed', '{}', s1, now(), now(), 'It did not reach an answer within 12 steps.');
const d = await digestFor(workspace(ws.id));
{
  const read = async (pipelineRunId:string) => {
    const get = tools.agencyToolDefinitions({...ctx('work'),wsId:ws.id, pipelineRunId}).find(t=>t.name==='get_context');
    return JSON.parse((await get.handler({handoff_ids:[rep]})).content[0].text).handoffs[0];
  };
  assert.equal((await read(pr)).markdown,'m');
  assert.equal((await read('different')).unavailable,true);
}
assert.equal(d.done.items.find((x: any) => x.id === rep).late, true); assert.ok(d.done.items.filter((x: any) => x.id !== rep).every((x: any) => x.late === false));
assert.equal(d.stuck.find((x: any) => x.id === failedPr).late, true); assert.ok(!d.stuck.some((x: any) => x.name === 'Editor & QA'));
ok('digest: work started late is marked on Done and Stuck lines; a failed consultation is not listed as stuck');

// A cycle of the retired Creative team stays readable in the chat that started it.
const deskMod = await import(SRV + 'desk.ts');
{
  const brief = 'The first two weeks. '.repeat(8);
  const source = {brief,summary:brief,markdown:'Evidence',data:JSON.stringify({brief,highlights:['Exact label']})};
  const compact = tools.reportEvidence(source);
  assert.deepEqual(compact,{brief,markdown:source.markdown,data:{highlights:['Exact label']}});
  assert.equal(tools.reportEvidence({...source,summary:'Different'}).summary,'Different');
  assert.equal(tools.reportEvidence({...source,data:'{"brief":"Different"}'}).data.brief,'Different');
  const [other,large] = [uid('rep'),uid('rep')];
  for (const [id,business,markdown] of [[other,'ws_quiet','Private report'],[large,ws.id,'z'.repeat(26000)]])
    exec(`INSERT INTO reports(id,workspace_id,agent_id,department,title,markdown,created_at)
      VALUES(?,?,'meta-builder','meta','Sample',?,?)`,id,business,markdown,now());
  const reader=tools.agencyToolDefinitions(ctx('work')).find(t=>t.name==='read_report')!;
  const multi=JSON.parse((await reader.handler({id:rep,additional_ids:[rep,other,large]})).content[0].text);
  assert.equal(multi[0].markdown,'m');
  assert.deepEqual(multi.slice(1),[{id:other,unavailable:true},{id:large,requires_read_report:true}]);
  assert.equal(JSON.parse((await reader.handler({id:large})).content[0].text).markdown.length,26000);
  assert.equal(deskMod.directorEvidence(ws.id,'Review '+other),'');
  assert.equal(deskMod.directorEvidence(ws.id,'Review '+large),'');
  assert.match(deskMod.directorEvidence(ws.id,'Review '+rep),/Late review/);
  assert.equal(deskMod.directorEvidence(ws.id,'Review Meta campaign results'),'');
  assert.match(deskMod.directorEvidence(ws.id,'کمپین متا بساز'),/"platform":"meta"/);
  assert.match(deskMod.directorEvidence(ws.id,'Build a Google Ads campaign'),/"platform":"google_ads"/);
  assert.equal(deskMod.directorEvidence(ws.id,'Compare new Meta and Google campaign results'),'');
  const feedback=await import('../server/tools-extra.ts');
  const lesson='Use the approved demonstration wording.';
  feedback.ownerLesson('ws_quiet','meta',lesson);
  feedback.ownerLesson('ws_quiet','meta',lesson);
  const matching=feedback.listLessons('ws_quiet').filter(m=>m.text===lesson);
  assert.equal(matching.length,1);
  assert.ok(deskMod.directorEvidence('ws_quiet','Review Meta ads').includes(lesson));
  assert.ok(!deskMod.directorEvidence(ws.id,'Review Meta ads').includes(lesson));
  assert.ok(!deskMod.directorEvidence('ws_quiet','Review Google ads').includes(lesson));
  feedback.changeLesson('ws_quiet',matching[0].id,{remove:true});
  assert.ok(!deskMod.directorEvidence('ws_quiet','Review Meta ads').includes(lesson));
  exec('DELETE FROM reports WHERE id IN (?,?)',other,large);
  ok('Batched reports preserve evidence, isolate businesses, flag oversized reports and prefill only the requested campaign platform');
}
{
  const practice = engine.createRun({wsId:ws.id,mode:'test',trigger:'test',agentId:'meta-builder'});
  const request = engine.createRun({wsId:ws.id,mode:'work',trigger:'desk',agentId:'gads-builder'});
  const next = engine.createRun({wsId:ws.id,mode:'work',trigger:'desk',agentId:'meta-builder'});
  assert.deepEqual(engine.engineState().queued.filter(id=>[practice,request,next].includes(id)),[request,next,practice]);
  for(const id of [request,next,practice])assert.equal(engine.cancelRun(id),true);
  for(const prefix of ['meta','gads']){
    const role=agent(prefix+'-builder');
    const fresh=engine.roleMethod(role,prefix+'-build'), clone=engine.roleMethod(role,prefix+'-clone');
    assert.ok(fresh.includes(role.production!)&&fresh.includes('register_asset'));
    assert.ok(!clone.includes('Fresh build.')&&clone.includes('Copy mode.')&&clone.length<fresh.length);
  }
  const seo=agent('seo-onpage-auditor');
  assert.ok(engine.roleMethod(seo,'seo-audit').includes('robots.txt'));
  assert.ok(!engine.roleMethod(seo,'seo-refresh').includes(seo.production!));
  assert.match(deskMod.describeDraftAction('failed',{summary:'Draft media stopped at step 7.'},true)!,/۷/);
  assert.match(deskMod.describeDraftAction('failed',{summary:'1885396'},true)!,/دکمه/);
  assert.match(deskMod.describeDraftAction('done',{success:true,summary:'OK'},false)!,/unconfirmed/);
  for(const record of [{manual:true,platform_ids:['42']},{platform_ids:['']},{platform_ids:'42'}])
    assert.match(deskMod.describeDraftAction('done',{success:true,summary:'OK',...record},false)!,/unconfirmed/);
  assert.match(deskMod.describeDraftAction('done',{success:true,platform_ids:['42'],summary:'OK'},false)!,/Unpublished Meta draft/);
}
const { createThread, mountDesk, recoverDeskUpdates, sendDesk } = deskMod;
const thread = createThread(ws.id, 'chatgpt');
const creativeCycle = uid('pr');
const director = uid('run');
exec('INSERT INTO pipeline_runs (id, workspace_id, pipeline_id, trigger, status, started_at, finished_at) VALUES (?,?,?,?,?,?,?)', creativeCycle, ws.id, 'creative-create', 'manual', 'partial', t, t);
exec('INSERT INTO runs (id, workspace_id, agent_id, pipeline_run_id, trigger, status, created_at) VALUES (?,?,?,?,?,?,?)', director, ws.id, 'creative-director', creativeCycle, 'manual', 'succeeded', t);
exec('UPDATE desk_threads SET state = ? WHERE id = ?', JSON.stringify({ runs: [{ id: creativeCycle, pipeline_id: 'creative-create' }] }), thread);
let deskThread: any;
let linkedCampaign: any;
let scopedDeskThread: any;
let stopDeskThread: any;
let listDeskThreads: any;
let markDeskRead: any;
let scheduleInChat: any;
let listBusinesses: any;
let readDirector: any;
let messageDirector: any;
let dispatchDirector: any;
let portfolioFeed: any;
let renameRoom: any, deleteRoom: any, rooms: any, createRoom: any, roomFeed: any, stopRoom: any;
let submitDirectorControl: any;
let runDirectorCheck: any;
let retryDirectorModel: any;
mountDesk({
  get: (path: string, handler: any) => {
    if (path === '/api/desk/threads/:id') deskThread = handler;
    if (path === '/api/ws/:ws/desk/threads/:id') scopedDeskThread = handler;
    if (path === '/api/ws/:ws/desk/threads') listDeskThreads = handler;
    if (path === '/api/desk/businesses') listBusinesses = handler;
    if (path === '/api/ws/:ws/desk/director') readDirector = handler;
    if (path === '/api/desk/conversations') rooms = handler;
    if (path === '/api/desk/conversations/:room') roomFeed = handler;
    if (path === '/api/desk/director-feed') portfolioFeed = handler;
  },
  post: (path: string, handler: any) => {
    if (path === '/api/ws/:ws/desk/campaigns/:campaign') linkedCampaign = handler;
    if (path === '/api/ws/:ws/desk/threads/:id/stop') stopDeskThread = handler;
    if (path === '/api/ws/:ws/desk/threads/:id/read') markDeskRead = handler;
    if (path === '/api/ws/:ws/desk/director/messages') messageDirector = handler;
    if (path === '/api/desk/conversations') createRoom = handler;
    if (path === '/api/desk/conversations/:room/stop') stopRoom = handler;
    if (path === '/api/desk/dispatch') dispatchDirector = handler;
    if (path === '/api/ws/:ws/desk/threads/:id/controls/:control') submitDirectorControl = handler;
    if (path === '/api/ws/:ws/desk/threads/:id/run-check') runDirectorCheck = handler;
    if (path === '/api/ws/:ws/desk/threads/:id/retry-model') retryDirectorModel = handler;
  },
  put: (path: string, handler: any) => { if (path === '/api/desk/conversations/:room') renameRoom = handler; else scheduleInChat = handler; },
  delete: (path: string, handler: any) => { if (path === '/api/desk/conversations/:room') deleteRoom = handler; },
}, (fn) => fn, (_status, message) => new Error(message), (id) => workspace(id));
const fixtureConnector = { name: 'meta-ads', type: 'http', url: 'http://127.0.0.1:8765/mcp' };
const configuredMetaProject = { meta_account_id: 'act_12345', connectors: [fixtureConnector] };
exec('UPDATE workspaces SET settings = ? WHERE id = ?', JSON.stringify(configuredMetaProject), policyWorkspace);
const permissionsChat = createThread(policyWorkspace, 'chatgpt');
await sendDesk(permissionsChat, 'چرا دسترسی نوشتن متا بسته است؟');
assert.equal(deskThread({ params: { id: permissionsChat } }).messages.at(-1).meta.setup, 'meta-ads');
await writeFile(join(aclFolder, '.claude', 'settings.local.json'), JSON.stringify({ permissions: { deny: ['Bash'] } }));
await sendDesk(permissionsChat, 'الان مجوز نوشتن متا فعاله؟');
const currentPermission = deskThread({ params: { id: permissionsChat } }).messages.at(-1);
assert.match(currentPermission.text, /تأیید نشده/);
assert.equal(currentPermission.meta.setup, 'meta-ads');
ok('Desk reports the current Meta permission in the same conversation after a change');
const composioChat = createThread(policyWorkspace, 'chatgpt');
const savedProjectKey = process.env.COMPOSIO_API_KEY;
delete process.env.COMPOSIO_API_KEY;
try {
  globalThis.fetch = async () => { throw new Error('offline'); };
  await sendDesk(composioChat, 'گوگل درایو رو وصل کن');
  const last = () => deskThread({ params: { id: composioChat } }).messages.at(-1);
  // Without a network the owner still gets the card and its explanation.
  assert.equal(last().meta.toolkit, 'googledrive');
  assert.equal(last().meta.setup, 'composio');
  assert.match(last().text, /ورود به Composio/);
  globalThis.fetch = consumerFetch;
  adsFixture = false;
  const linkIn = (text: string) => new URL(text.match(/\]\((https:[^)]+)\)/)![1]);
  await sendDesk(composioChat, 'لینک ورود گوگل درایو رو بده');
  const stale = linkIn(last().text);
  assert.equal(stale.origin, consumerOrigin);
  assert.equal(last().meta.google_signin, true);
  await sendDesk(composioChat, 'به گوگل درایو وصل نیستم');
  const link = linkIn(last().text);
  // The address of an older link is refused; the newest one connects, and the code is never kept in the chat.
  await sendDesk(composioChat, `${callbackUri}?code=test_auth_code&state=${stale.searchParams.get('state')}`);
  assert.match(last().text, /منقضی/);
  await sendDesk(composioChat, `${callbackUri}?code=test_auth_code&state=${link.searchParams.get('state')}`);
  assert.match(last().text, /ورود انجام شد.*Google Drive وصل شد/);
  assert.doesNotMatch(JSON.stringify(deskThread({ params: { id: composioChat } }).messages), /test_auth_code/);
  assert.deepEqual(composioSetupStatus(policyWorkspace).connected, ['googledrive']);
  removeComposio(policyWorkspace);
  globalThis.fetch = async () => { throw new Error('offline'); };
  await sendDesk(composioChat, 'گوگل درایو رو وصل کن');
  await sendDesk(composioChat, 'مدیر پنل باید اتصال Composio را یک بار روی سرور فعال کند. یعنی چی؟');
  assert.match(deskThread({ params: { id: composioChat } }).messages.at(-1).text, /مرورگر همان حسابی را تأیید کن/);
  await sendDesk(composioChat, 'حالا چیکار کنم؟');
  const followup = deskThread({ params: { id: composioChat } }).messages.at(-1);
  assert.equal(followup.meta.toolkit, 'googledrive');
  assert.match(followup.text, /ورود به Composio/);
} finally {
  globalThis.fetch = originalFetch;
  if (savedProjectKey === undefined) delete process.env.COMPOSIO_API_KEY;
  else process.env.COMPOSIO_API_KEY = savedProjectKey;
}
ok('Desk answers Composio setup and follow-up questions from the current status without starting a model');
const otherProject = uid('ws');
exec('INSERT INTO workspaces (id, name, cwd, settings, created_at) VALUES (?, ?, ?, ?, ?)', otherProject, 'Other Meta fixture', aclFolder,
  JSON.stringify({ connectors: [fixtureConnector] }), now());
saveMetaAccess(otherProject, null, { write: true });
assert.match(metaApplyLocks(workspace(otherProject)).metaReason ?? '', /Save the Meta ad account ID/);
const otherThread = createThread(otherProject, 'chatgpt');
await sendDesk(otherThread, 'الان مجوز نوشتن متا فعاله؟');
assert.match(deskThread({ params: { id: otherThread } }).messages.at(-1).text, /حساب تبلیغاتی این کسب‌وکار را.*انتخاب کن/);
await writeFile(join(aclFolder, '.mcp.json'), JSON.stringify({ mcpServers: { 'meta-ads': fixtureConnector } }));
exec('UPDATE workspaces SET settings = ? WHERE id = ?', JSON.stringify({ meta_account_id: 67890, connectors: [{ ...fixtureConnector, enabled: false }] }), otherProject);
assert.match(metaApplyLocks(workspace(otherProject)).metaReason ?? '', /Set up the Meta Ads connection/);
assert.equal(metaReadiness(workspace(otherProject)).accountId, '67890');
assert.equal(metaReadiness(workspace(policyWorkspace)).canApply, false,'a saved connector is unchecked');
assert.equal(metaExecutionSteps(payload, metaReadiness(workspace(otherProject)).accountId!).length, 0);
const configuredOther = { meta_account_id: 'act_67890', connectors: [fixtureConnector] };
exec('UPDATE workspaces SET settings = ? WHERE id = ?', JSON.stringify(configuredOther), otherProject);
assert.equal(metaReadiness(workspace(otherProject)).canApply, false);
saveMetaAccess(otherProject, 'executor', { write: false });
assert.equal(metaApplyLocks(workspace(otherProject)).meta, true);
assert.equal(metaApplyLocks(workspace(policyWorkspace)).meta, true);
ok('Meta readiness uses the selected account and connector in each project and keeps operator settings isolated');

const stopThread = createThread(otherProject);
const stopRequest = { params: { ws: otherProject, id: stopThread } };
const { promise: requestStarted, resolve: captureSignal } = Promise.withResolvers<AbortSignal>();
const { promise: lateReply, resolve: finishRequest } = Promise.withResolvers<Response>();
const modelReply = () => Response.json({ output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify({
  message: 'Fixture reply', choices: [], setup: null, campaign_id: null, pipeline_id: null, brief_json: null, params_json: null, instruction: null, jobs: null,
}) }] }] });
exec('UPDATE workspaces SET settings = ? WHERE id = ?', JSON.stringify({ agency_model: { provider: 'openai', auth: 'api', model: 'fixture-model' } }), otherProject);
storeModelKey(otherProject, 'openai', mockKey);
let requests = 0;
globalThis.fetch = async (url, init) => {
  assert.match(String(url), /^https:\/\/api\.openai\.com\//);
  if (++requests > 1) return modelReply();
  captureSignal(init!.signal!);
  return lateReply;
};
try {
  await sendDesk(stopThread, 'محصولات ما را معرفی کن');
  const signal = await requestStarted;
  assert.equal(scopedDeskThread(stopRequest).busy, true);
  assert.throws(() => stopDeskThread({ params: { ws: ws.id, id: stopThread } }), /not found in this project/);
  assert.equal(signal.aborted, false);
  stopDeskThread(stopRequest);
  stopDeskThread(stopRequest);
  assert.equal(signal.aborted, true);
  assert.equal(scopedDeskThread(stopRequest).busy, false);
  await sendDesk(stopThread, 'یک سؤال دیگر');
  finishRequest(modelReply());
  await new Promise<void>(resolve => setImmediate(resolve));
  const stoppedChat = scopedDeskThread(stopRequest);
  assert.equal(stoppedChat.busy, false);
  assert.deepEqual(stoppedChat.messages.map((m: any) => m.meta.stopped ?? m.text), ['محصولات ما را معرفی کن', 'پاسخ متوقف شد.', 'یک سؤال دیگر', 'Fixture reply']);
} finally {
  finishRequest(modelReply());
  globalThis.fetch = originalFetch;
  removeModelKey(otherProject, 'openai');
  exec('UPDATE workspaces SET settings = ? WHERE id = ?', JSON.stringify(configuredOther), otherProject);
}
ok('Desk stops its scoped model request, ignores a late reply and accepts the next message');

const { publicPageUrl, pageInScope, publicIPv4, hostAddresses, windowsProxy } = await import('../server/local-browser.ts');
assert.equal(windowsProxy('ProxyEnable    REG_DWORD    0x1\r\nProxyServer    REG_SZ    127.0.0.1:8080\r\n'), 'http://127.0.0.1:8080');
assert.equal(windowsProxy('ProxyEnable    REG_DWORD    0x1\r\nProxyServer    REG_SZ    http=10.0.0.2:80;https=10.0.0.3:81\r\n'), 'http://10.0.0.3:81');
assert.equal(windowsProxy('ProxyEnable    REG_DWORD    0x0\r\nProxyServer    REG_SZ    127.0.0.1:8080\r\n'), '');
assert.deepEqual(await hostAddresses('localhost', async () => { throw new Error('ECONNREFUSED'); }), ['127.0.0.1'], 'the system resolver answers when Node has no DNS server');
assert.deepEqual(await hostAddresses('example.com', async () => ['8.8.8.8']), ['8.8.8.8']);
assert.equal(pageInScope(publicPageUrl('https://www.example.com/offer')!, [publicPageUrl('https://example.com')!]), true);
assert.equal(pageInScope(publicPageUrl('https://example.com.other.com')!, [publicPageUrl('https://example.com')!]), false);
for (const url of ['http://127.1', 'http://user:pass@example.com', 'https://test.example.com:8443', 'http://metadata.internal', 'file:///C:/Windows']) {
  assert.equal(publicPageUrl(url), null);
}
for (const ip of ['127.0.0.1', '169.254.169.254', '192.168.3.2', '100.64.0.8', '172.20.44.2', '10.0.0.1', '198.18.1.1']) assert.equal(publicIPv4(ip), false);
assert.equal(publicIPv4('8.8.8.8'), true);
ok('Desk browser confines requests to explicitly shared public websites and rejects private network targets');

const browserSignal = AbortSignal.timeout(10_000);
const browserRun: import('../server/tools.ts').RunCtx = { ...ctx('work'), wsId: ws.id, agentId: 'seo-onpage-auditor', taskPipeline:'seo-research', browser: { signal: browserSignal } };
const browserTools = (patch: Partial<typeof browserRun> = {}) => tools.agencyToolDefinitions({ ...browserRun, ...patch });
assert.ok(browserTools().some(tool => tool.name === 'browser_read_page'));
for (const mode of ['test', 'consult', 'execute'] as const) assert.ok(!browserTools({ mode }).some(tool => tool.name.startsWith('browser_')));
assert.ok(!browserTools({ agentId: 'meta-builder' }).some(tool => tool.name.startsWith('browser_')));
assert.ok(browserTools({ agentId: 'ops-integrations', browser: { signal: browserSignal, trackingPage: 'http://127.0.0.1/' } })
  .some(tool => tool.name === 'browser_inspect_tracking'));
await runWithCodexTools({ tools: browserTools(), signal: browserSignal }, async (_url, available) => {
  const response = await available.call('browser_read_page', { url: 'http://127.0.0.1/' });
  assert.equal(response.isError, true);
  assert.match(JSON.stringify(response.content), /public HTTP or HTTPS/);
});
ok('Browser tools reach eligible specialists through the provider bridge and reject private pages and non-work modes');

const { panelAccess, CONTENT_POLICY } = await import('../server/panel-access.ts');
const passwordFile = join(db.SECRETS_DIR, 'fixture-owner');
const fixturePassword = 'temporary-unit-test-password-2026';
await writeFile(passwordFile, fixturePassword);
assert.throws(() => panelAccess(4317, { AGENCY_DEPLOYMENT: 'vps' }), /password of at least/);
assert.throws(() => panelAccess(4317, { AGENCY_PUBLIC_ORIGIN: 'http://agency.example.com' }), /HTTPS origin/);
const access = panelAccess(4317, { AGENCY_DEPLOYMENT: 'vps', AGENCY_PUBLIC_ORIGIN: 'https://agency.example.com', AGENCY_ADMIN_PASSWORD_FILE: passwordFile });
const auth = 'Basic ' + Buffer.from('owner:' + fixturePassword).toString('base64');
let cookie = '';
let sentPolicy = '';
const gate = (method: string, path: string, headers: Record<string, string>) => {
  let code = 404;
  const res = { status: (status: number) => { code = status; return res; }, set: (values: any) => { sentPolicy = values?.['Content-Security-Policy'] ?? sentPolicy; return res; }, append: (_: string, value: string) => { cookie = value; return res; }, json: () => { if (code === 404) code = 200; } };
  access.middleware({ method, path, get: (name: string) => headers[name] ?? (name === 'host' ? 'agency.example.com' : undefined) } as any,
    res as any, () => { code = 204; });
  return code;
};
assert.equal(access.origin, 'https://agency.example.com');
assert.equal(gate('GET', '/healthz', {}), 200);
assert.equal(sentPolicy, CONTENT_POLICY); assert.match(sentPolicy, /script-src 'self';/); assert.match(sentPolicy, /frame-ancestors 'none'/);
assert.equal(gate('GET', '/api/stream', {}), 401);
assert.equal(gate('GET', '/api/bootstrap', { authorization: auth }), 204);
assert.match(cookie, /^__Host-agency=\d{13}\.[\w-]{43}; Path=\/; Max-Age=2592000; Secure; HttpOnly; SameSite=Lax$/);
const device = cookie.split(';')[0];
assert.equal(gate('GET', '/api/bootstrap', { cookie: 'x=1; ' + device }), 204, 'a remembered phone opens without the password');
assert.equal(gate('GET', '/api/bootstrap', { cookie: device.slice(0, -2) + 'zz' }), 401);
assert.equal(gate('GET', '/api/bootstrap', { cookie: device.replace(/=\d/, '=9') }), 401, 'a longer expiry breaks the seal');
assert.equal(gate('GET', '/api/bootstrap', { cookie: device, host: '127.0.0.1:4317' }), 401, 'only over the public HTTPS address');
assert.equal(gate('POST', '/api/actions/fixture/execute', { cookie: device, origin: 'https://another.example.com' }), 403);
assert.equal(gate('GET', '/', { authorization: auth, host: 'another.example.com' }), 421);
assert.equal(gate('POST', '/api/actions/fixture/execute', { authorization: auth, origin: 'https://another.example.com' }), 403);
assert.equal(gate('POST', '/api/actions/fixture/execute', { authorization: auth, origin: access.origin }), 204);
const previousMode = process.env.AGENCY_DEPLOYMENT;
try {
  process.env.AGENCY_DEPLOYMENT = 'vps';
  const { decide } = await import('../server/policy.ts');
  const scope = { mode: 'work' as const, cwd: db.DATA_DIR };
  assert.equal(decide('Bash', { command: 'echo fixture' }, scope).allow, false);
  assert.equal(decide('Read', { file_path: 'sample.txt' }, scope).allow, false);
  assert.equal(decide('mcp__agency__read_project_file', { path: 'knowledge/fixture.md' }, scope).allow, true);
} finally {
  if (previousMode === undefined) delete process.env.AGENCY_DEPLOYMENT;
  else process.env.AGENCY_DEPLOYMENT = previousMode;
}
ok('VPS readiness fails closed without credentials, protects the event stream and stops cross-origin writes and host shell access');

const { asksForWeb, searchPublicWeb } = await import('../server/web-research.ts');
assert.equal(asksForWeb('توی وب در مورد این مشکل تحقیق کن'), true);
assert.equal(asksForWeb('این مورد را سرچ نکن'), false);
const priorBrave = process.env.BRAVE_SEARCH_API_KEY;
try {
  process.env.BRAVE_SEARCH_API_KEY = 'fixture-search-key';
  globalThis.fetch = async (input, config) => {
    const url = new URL(String(input));
    assert.equal(url.host, 'api.search.brave.com');
    assert.equal(url.searchParams.get('count'), '6');
    assert.equal((config?.headers as Record<string, string>)['X-Subscription-Token'], 'fixture-search-key');
    return Response.json({ web: { results: [
      { url: 'https://example.com', title: 'Source', description: '<mark>Public evidence</mark>' },
      { url: 'http://127.0.0.1', title: 'Private' },
    ] } });
  };
  assert.deepEqual(await searchPublicWeb('public fixture', new AbortController().signal), [{ url: 'https://example.com', title: 'Source', snippet: 'Public evidence' }]);
} finally {
  globalThis.fetch = originalFetch;
  if (priorBrave === undefined) delete process.env.BRAVE_SEARCH_API_KEY;
  else process.env.BRAVE_SEARCH_API_KEY = priorBrave;
}
ok('Public research returns bounded search results and omits private addresses');

const splitThread = createThread(otherProject);
exec('UPDATE workspaces SET settings = ? WHERE id = ?', JSON.stringify({ agency_model: { provider: 'openai', auth: 'api', model: 'fixture-model' } }), otherProject);
storeModelKey(otherProject, 'openai', mockKey);
for (const id of ['ops-integrations', 'meta-builder']) exec('INSERT INTO agent_config (workspace_id, agent_id, enabled) VALUES (?, ?, 0)', otherProject, id);
exec(`INSERT INTO pipeline_runs (id, workspace_id, pipeline_id, trigger, status, started_at, desk_thread_id)
  VALUES (?, ?, 'meta-pulse', 'desk', 'running', ?, ?)`, uid('pr'), otherProject, now(), splitThread);
let ownerCalls = 0;
globalThis.fetch = async (url, init) => {
  assert.match(String(url), /^https:\/\/api\.openai\.com\//);
  const request = JSON.parse(String(init?.body));
  assert.ok(request.tools.some((tool: any) => tool.name === 'open_public_page'));
  assert.ok(request.tools.some((tool: any) => tool.name === 'agency_context'));
  assert.doesNotMatch(request.input[0].content[0].text, /Campaign field keys|campaign_drafts/);
  ownerCalls++;
  return Response.json({ output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify({
    message: '', choices: [], setup: null, campaign_id: null, pipeline_id: null, brief_json: null, params_json: null, instruction: null,
    jobs: [['connections-check', 'Check connections'], ['competitor-ads', 'Find competitor ads']].map(([pipeline_id, owner_request]) => ({
      pipeline_id, owner_request, instruction: null, summary: owner_request, campaign_id: null, brief_json: null, params_json: null,
    })),
  }) }] }] });
};
try {
  await sendDesk(splitThread, 'Check connections and Find competitor ads');
  await new Promise<void>(resolve => setImmediate(resolve));
  const jobs = all("SELECT pipeline_id, params FROM pipeline_runs WHERE desk_thread_id = ? AND pipeline_id <> 'meta-pulse' ORDER BY rowid", splitThread);
  assert.deepEqual(jobs.map(job => [job.pipeline_id, JSON.parse(job.params).__owner.words]), [
    ['connections-check', 'Check connections'], ['competitor-ads', 'Find competitor ads'],
  ]);
  assert.equal(ownerCalls, 1);
  await sendDesk(splitThread, 'Any updates?');
  assert.equal(ownerCalls, 1);
  assert.match(deskThread({ params: { id: splitThread } }).messages.at(-1).text, /Daily ads check · in progress/);
  // Other work may finish and post a separate notification after the Director replies.
  const lastReply = (id: string) => deskThread({ params: { id } }).messages
    .findLast((m: any) => m.role === 'assistant' && !m.meta.kind);
  await sendDesk(splitThread, 'خب چی شد الان؟ وصلی یا نه؟ پس چرا چیزی نمی‌گی؟');
  assert.equal(lastReply(splitThread).meta.local, true);
  assert.match(lastReply(splitThread).text, /حساب تبلیغاتی این کسب‌وکار را.*انتخاب کن/);
  assert.match(lastReply(splitThread).text, /تبلیغات متا.*در حال انجام.*همین‌جا/);
  await sendDesk(splitThread, 'Still working?');
  assert.match(lastReply(splitThread).text, /Meta Ads · Daily ads check is still in progress/);
  assert.equal(ownerCalls, 1);

  // Simulate a model trying to dispatch the same job from this chat and a different chat.
  globalThis.fetch = async () => {
    ownerCalls++;
    return Response.json({ output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify({
      message: 'Starting again', choices: [], setup: null, campaign_id: null, pipeline_id: 'meta-pulse',
      brief_json: null, params_json: null, instruction: null, jobs: null,
    }) }] }] });
  };
  await sendDesk(splitThread, 'چی شد؟ بررسی تبلیغات متا را دوباره اجرا کن');
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.match(lastReply(splitThread).text, /تبلیغات متا.*همین‌جا/);
  assert.doesNotMatch(lastReply(splitThread).text, /started elsewhere|tell the owner/i);
  const separate = createThread(otherProject);
  await sendDesk(separate, 'Run the Meta ads check again');
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.match(lastReply(separate).text, /Meta Ads · Daily ads check is already running for this business/);
  assert.doesNotMatch(lastReply(separate).text, /this chat|started elsewhere|tell the owner/i);
  assert.equal(ownerCalls, 3);
  assert.equal(all("SELECT id FROM pipeline_runs WHERE workspace_id=? AND pipeline_id='meta-pulse' AND status='running'", otherProject).length, 1);
  ok('Follow-ups report local progress and duplicate requests keep the original run in its own conversation');

  const copyChat = createThread(otherProject);
  const draftId = uid('cmp');
  const copyRun = uid('pr');
  const original = JSON.stringify({ mode: 'clone', source_ref: 'Fixture launch', locations: 'Zone A' });
  exec(`INSERT INTO campaigns(id,workspace_id,platform,name,status,config,created_at,updated_at)
    VALUES (?,?,'meta','Local test','in_progress',?,?,?)`, draftId, otherProject, original, now(), now());
  exec('UPDATE desk_threads SET state=? WHERE id=?', JSON.stringify({campaign_id:draftId}), copyChat);
  exec(`INSERT INTO pipeline_runs(id,workspace_id,pipeline_id,trigger,status,started_at,desk_thread_id,params)
    VALUES (?,?,'meta-clone','desk','running',?,?,?)`,copyRun,otherProject,now(),copyChat,JSON.stringify({campaign_id:draftId}));
  const countBriefs = () => one('SELECT count(*) n FROM campaigns WHERE workspace_id=?', otherProject).n;
  const before = countBriefs();
  const edit = async (id: string, pipeline_id: string | null, fields: Record<string, unknown>, campaign_id: string | null = null) => {
    globalThis.fetch = async () => Response.json({ output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify({
      message: 'Fixture reply', choices: [], setup: null, campaign_id, pipeline_id,
      brief_json: JSON.stringify({platform:'meta', fields}), params_json: null, instruction: null, jobs: null,
    }) }] }] });
    await sendDesk(id, 'محدوده طرح را به منطقه دوم تغییر بده');
    await new Promise<void>(resolve => setImmediate(resolve));
    return lastReply(id).text;
  };
  const fields = { mode: 'clone', source_ref: 'Fixture launch', changes: { objective:'Awareness', daily_budget:17, locations:'Zone B' } };
  // A change to work running in this chat is kept once and can be dropped. Another chat keeps nothing.
  assert.match(await edit(copyChat, 'meta-clone', fields), /این اصلاح را نگه داشتم/);
  assert.match(await edit(copyChat, null, fields), /این اصلاح را نگه داشتم/);
  assert.deepEqual(deskThread({params:{id:copyChat}}).state.followup, { pipeline_id: 'meta-clone', texts: ['محدوده طرح را به منطقه دوم تغییر بده'] });
  await sendDesk(copyChat, 'اصلاح را لغو کن');
  assert.equal(deskThread({params:{id:copyChat}}).state.followup, null);
  assert.match(await edit(separate, 'meta-clone', fields), /به طرح در حال اجرا اضافه نشد/);
  assert.equal(countBriefs(), before);
  assert.equal(one('SELECT config FROM campaigns WHERE id=?', draftId).config, original);
  assert.equal(deskThread({params:{id:copyChat}}).state.campaign_id,draftId);
  exec("UPDATE pipeline_runs SET status='cancelled',finished_at=? WHERE id=?",now(),copyRun);
  exec("UPDATE campaigns SET status='draft' WHERE id=?",draftId);
  assert.match(await edit(copyChat, null, {...fields, locations:'Zone C'}), /دو مقدار متفاوت/);
  assert.equal(one('SELECT config FROM campaigns WHERE id=?', draftId).config, original);
  await edit(copyChat, null, fields);
  const savedCopy = JSON.parse(one('SELECT config FROM campaigns WHERE id=?', draftId).config);
  assert.deepEqual([savedCopy.objective,savedCopy.daily_budget,savedCopy.locations],['Awareness',17,'Zone B']);
  // What a copy already implies, or has no field for, does not refuse the request.
  await edit(copyChat, null, {...fields, status:'PAUSED', radius_rule:'3 to 30 km'});
  const noted = JSON.parse(one('SELECT config FROM campaigns WHERE id=?', draftId).config);
  assert.equal(noted.status_instruction, 'PAUSED');
  assert.deepEqual(noted.changes.other_requests, ['radius_rule: 3 to 30 km']);
  assert.match(await edit(copyChat, null, {...fields, status:'ACTIVE'}), /متوقف/);
  await edit(copyChat, null, {locations:'Zone C'});
  const updatedCopy = JSON.parse(one('SELECT config FROM campaigns WHERE id=?', draftId).config);
  assert.equal(updatedCopy.changes.locations, 'Zone C');
  assert.equal(updatedCopy.locations, 'Zone C');
  exec("UPDATE campaigns SET status='blueprint_ready' WHERE id=?",draftId);
  await edit(copyChat,null,{exclude_ads:['A','B','B'],status_instruction:'PAUSED'});
  const revised = JSON.parse(one('SELECT config FROM campaigns WHERE id=?',draftId).config);
  assert.deepEqual(revised.exclude_ads,['A','B']);
  assert.equal(revised.status_instruction,'PAUSED');
  assert.equal(revised.source_ref,'Fixture launch');
  assert.equal(revised.daily_budget,17);
  assert.match(await edit(copyChat,null,{exclude_ads:['C'],status_instruction:'ACTIVE'}),/متوقف/);
  assert.deepEqual(JSON.parse(one('SELECT config FROM campaigns WHERE id=?',draftId).config),revised);
  assert.equal(countBriefs(), before);
  {
    const reportId = uid('rep');
    const choice = 'هر دو را فقط از نسخه جدید کنار بگذارید.';
    const question = {question:'با دو آگهی چه کنیم؟', choices:[choice,'منتظر بمانید']};
    exec("UPDATE pipeline_runs SET status='succeeded', params=? WHERE id=?",JSON.stringify({campaign_id:draftId,__owner:{words:'Previous exclusion'}}),copyRun);
    exec(`INSERT INTO reports(id,workspace_id,pipeline_run_id,agent_id,department,title,markdown,data,created_at)
      VALUES(?,?,?,'meta-manager','meta','Review','Fixture',?,?)`,reportId,otherProject,copyRun,JSON.stringify({owner_question:question}),now());
    exec("INSERT INTO desk_messages(thread_id,role,text,ts,meta) VALUES(?,'assistant',?,?,?)",copyChat,question.question,now(),
      JSON.stringify({kind:'finished',pipeline_id:'meta-clone',pipeline_run_id:copyRun,report_id:reportId,choices:question.choices}));
    // The competitor scan and copy now share a worker. Re-enable it for the continuation.
    exec("DELETE FROM agent_config WHERE workspace_id=? AND agent_id='meta-builder'",otherProject);
    await sendDesk(copyChat,choice);
    const resumed = one("SELECT * FROM pipeline_runs WHERE desk_thread_id=? ORDER BY rowid DESC LIMIT 1",copyChat);
    const params = JSON.parse(resumed.params);
    assert.notEqual(resumed.id,copyRun);
    assert.equal(params.campaign_id,draftId);
    assert.deepEqual(params.owner_answers,[{previous_request:'Previous exclusion',question:question.question,answer:choice,report_id:reportId}]);
    const queued = one("SELECT id,mode FROM runs WHERE pipeline_run_id=?",resumed.id);
    assert.equal(queued.mode,'work');
    engine.cancelRun(queued.id);
    assert.equal(countBriefs(),before);
  }
  ok('In-flight revisions never fork, overwrite or relink a draft. Copy overrides are validated on explicit resubmission');
} finally {
  globalThis.fetch = originalFetch;
  removeModelKey(otherProject, 'openai');
  exec('UPDATE workspaces SET settings = ? WHERE id = ?', JSON.stringify(configuredOther), otherProject);
  exec('DELETE FROM agent_config WHERE workspace_id = ? AND agent_id IN (?, ?)', otherProject, 'ops-integrations', 'meta-builder');
}
ok('One Director response delegates independent jobs alongside existing work and status consumes no model call');

const fixtureSheet = 'https://docs.google.com/spreadsheets/d/fixture-sheet-id/edit?gid=42#gid=42';
const fixtureAssets = 'https://drive.google.com/drive/folders/fixture-assets-id';
exec('UPDATE workspaces SET settings = ? WHERE id = ?', JSON.stringify({ ...configuredMetaProject,
  agency_model: { provider: 'openai', auth: 'api', model: 'fixture-model' },
}), policyWorkspace);
storeModelKey(policyWorkspace, 'openai', mockKey);
saveComposio(policyWorkspace, 'https://mcp.composio.dev/mcp/fixture', '', '');
let driveParam = fixtureSheet;
let sheetReads = 0;
globalThis.fetch = async (url, init) => {
  if (String(url).startsWith('https://mcp.composio.dev/')) {
    const { method, id, params } = JSON.parse(String(init?.body));
    const reply = (result: unknown) => Response.json({ jsonrpc: '2.0', id, result });
    if (method === 'notifications/initialized') return new Response(null, { status: 202 });
    if (method === 'initialize') return reply({ protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'fixture', version: '1' } });
    assert.equal(method, 'tools/call');
    const result = (data: unknown) => reply({ content: [{ type: 'text', text: JSON.stringify({ data }) }] });
    if (params.name === 'GOOGLESHEETS_GET_SPREADSHEET_INFO') {
      assert.equal(params.arguments.spreadsheet_id, 'fixture-sheet-id');
      if (!params.arguments.ranges) return result({ sheets: [
        { properties: { sheetId: 0, title: 'Other tab', gridProperties: { rowCount: 20, columnCount: 10 } } },
        { properties: { sheetId: 42, title: "Assets' Tab", gridProperties: { rowCount: 20, columnCount: 10 } } },
      ] });
      assert.deepEqual(params.arguments.ranges, ["'Assets'' Tab'!A1:J20"]);
      sheetReads++;
      return result({ sheets: [{ data: [{ rowData: [{ values: [
        { hyperlink: fixtureAssets },
        { userEnteredValue: { formulaValue: '=HYPERLINK("https://drive.google.com/file/d/fixture-video-id/view","video")' } },
        { hyperlink: 'https://external.example/file.jpg' },
      ] }] }] }] });
    }
    if (params.name === 'GOOGLEDRIVE_GET_FILE_METADATA') return result({ mimeType: 'application/vnd.google-apps.folder' });
    assert.equal(params.name, 'GOOGLEDRIVE_FIND_FILE');
    return result({ files: [{ id: 'fixture-photo-id', mimeType: 'image/png' }] });
  }
  assert.match(String(url), /^https:\/\/api\.openai\.com\//);
  return Response.json({ output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify({
    message: '', choices: [], setup: null, campaign_id: null, pipeline_id: 'meta-add-ads', brief_json: null, jobs: null,
    params_json: JSON.stringify({ drive_url: driveParam }), instruction: null,
  }) }] }] });
};
try {
  const id = createThread(policyWorkspace);
  const readChat = () => scopedDeskThread({ params: { ws: policyWorkspace, id } });
  await sendDesk(id, 'این فایل را برای افزودن تبلیغ استفاده کن');
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(sheetReads, 0);
  await sendDesk(id, fixtureSheet);
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(sheetReads, 1);
  assert.deepEqual(readChat().messages.find((m: any) => m.meta.googleSource)?.meta.googleSource.assets, [fixtureAssets, 'https://drive.google.com/file/d/fixture-video-id/view']);
  assert.match(readChat().messages.at(-1).text, /Which existing Meta ad set/);
  await sendDesk(id, 'دوباره بررسی کن');
  assert.equal(sheetReads, 2);
  assert.match(readChat().messages.at(-1).text, /تب Google Sheets را باز کردم/);
  driveParam = fixtureAssets;
  await sendDesk(id, fixtureAssets);
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.match(readChat().messages.at(-1).text, /Which existing Meta ad set/);
  assert.deepEqual(readChat().work, []);
} finally {
  globalThis.fetch = originalFetch;
  removeComposio(policyWorkspace);
  removeModelKey(policyWorkspace, 'openai');
  exec('UPDATE workspaces SET settings = ? WHERE id = ?', JSON.stringify(configuredMetaProject), policyWorkspace);
}
ok('Desk reads the selected Sheets tab, extracts Drive links, retries in chat and reads Drive folders');
const [publicSource] = googleSourceLinks(fixtureSheet);
globalThis.fetch = async (input, init) => {
  const url = new URL(String(input));
  assert.equal(url.origin, 'https://docs.google.com');
  assert.equal(url.searchParams.get('gid'), '42');
  assert.equal(init?.redirect, 'manual');
  return new Response(`"Clip","${fixtureAssets}"`, { headers: { 'Content-Type': 'text/csv' } });
};
try {
  assert.deepEqual(await inspectGoogleSource('ws_quiet', publicSource), { assetLinks: [fixtureAssets], mediaCount: null, publicRead: true });
  globalThis.fetch = async () => new Response('"","",""\n"Topic","Country","FAQ 1"\n"One","USA","Line one\nsaid ""yes"", then"\n"","",""\n"Two","' + 'x'.repeat(300) + '",""', { headers: { 'Content-Type': 'text/csv' } });
  assert.deepEqual((await sheetRows('ws_quiet', fixtureSheet, [3, 4])), { headings: ['Topic', 'Country', 'FAQ 1'], last_row: 5, filled_rows: 2,
    rows: [{ row: 3, Topic: 'One', Country: 'USA', 'FAQ 1': 'Line one\nsaid "yes", then' }], empty_or_missing: [4] });
  assert.deepEqual([askedRows('ردیف ۳۳ و ۳۴ را اضافه کن'), askedRows('rows 5-7, 9 only'), askedRows('ردیف‌های ۲ تا ۴'), askedRows('شیت را ببین https://x.test/rows 12'), askedRows('row 7 has 3 FAQs')],
    [[33, 34], [5, 6, 7, 9], [2, 3, 4], [], [7]]);
  assert.equal((await sheetRows('ws_quiet', fixtureSheet)).rows[1].Country.length, 121);
  assert.equal((await sheetRows('ws_quiet', fixtureSheet, [5])).rows[0].Country.length, 300);
  globalThis.fetch = async () => new Response(null, { status: 403 });
  await assert.rejects(inspectGoogleSource('ws_quiet', publicSource), /requires viewer access/);
} finally { globalThis.fetch = originalFetch; }
ok('A public Sheets tab can be read without a connector, and a private tab requires viewer access');

globalThis.fetch = async () => new Response(null, { status: 403 });
const { interactiveBrowser } = await import('../server/google-browser.ts');
try {
  const id = createThread(ws.id);
  await sendDesk(id, `این لینک را باز کن ${fixtureSheet}`);
  const chat = scopedDeskThread({ params: { ws: ws.id, id } });
  const fallback = chat.messages.at(-1).meta;
  assert.equal(fallback.googleBrowser, interactiveBrowser() ? fixtureSheet : undefined);
  assert.equal(fallback.setup, interactiveBrowser() ? undefined : 'composio');
  assert.equal(chat.busy, false);
} finally { globalThis.fetch = originalFetch; }
ok('A blocked Google link offers the project browser or hosted Google connection for the current environment');


assert.deepEqual(deskMod.timedDeskRequest('متا ادز را هر ۳ روز ساعت ۹ برای پیشنهادهای بهینه‌سازی بررسی کن'),
  { pipelineId: 'meta-review', every_days: 3, at_time: '09:00', enabled: true });
assert.equal(deskMod.timedDeskRequest('Check Google Ads for optimization proposals every 5 days at 10:30')?.pipelineId, 'gads-review');
assert.equal(deskMod.timedDeskRequest('سئو را هر هفته ساعت ۱۰ بررسی کن')?.pipelineId, 'seo-pulse');
assert.deepEqual(deskMod.timedDeskRequest('Check Google Ads weekly on Monday at 9am'), { pipelineId: 'gads-pulse', every_days: 7, at_time: '09:00', enabled: true, weekday: 1 });
assert.deepEqual(deskMod.timedDeskRequest('هر سه‌شنبه ساعت ۹ متا ادز را بررسی کن'), { pipelineId: 'meta-pulse', every_days: 7, at_time: '09:00', enabled: true, weekday: 2 });
assert.equal(deskMod.timedDeskRequest('هر شنبه ساعت ۹ ریپورت بده')?.weekday, 6);
assert.equal(deskMod.timedDeskRequest('Check Meta Ads daily at 5 pm')?.at_time, '17:00');
assert.equal(deskMod.timedDeskRequest('Schedule a weekly CMO review at 14:30')?.pipelineId, 'cmo-review');
for (const request of ['Do not check Meta Ads daily at 08:00', 'Check SEO daily at 08:00 and 10:00', 'Check SEO daily at 08:00 GMT',
  'Check Google Ads daily at 24:00', 'Check Google Ads on Monday and Friday at 09:00', 'Check Google Ads every 3 days on Monday at 09:00', 'Check Google Ads daily at 13pm', 'متا ادز را هر روز ساعت ۸ بررسی نکن',
  'متا ادز و گوگل ادز را هر روز ساعت ۸ بررسی کن', 'سئو را هر روز ساعت ۸ و ۱۰ بررسی کن', 'سئو را هر روز یا هر هفته ساعت ۹ بررسی کن']) {
  assert.equal(deskMod.timedDeskRequest(request), null, request);
}
ok('Director separates ad alerts from optimisation reviews and avoids saving ambiguous schedules');
const routineThread = createThread(ws.id, 'chatgpt');
exec("UPDATE desk_threads SET title = 'بررسی روزانه' WHERE id = ?", routineThread);
const routineId = uid('pr');
const routineSchedule = uid('sch');
exec('INSERT INTO schedules (id, workspace_id, pipeline_id, every_days, at_time, enabled) VALUES (?, ?, ?, ?, ?, 0)',
  routineSchedule, ws.id, 'meta-pulse', 1, '06:30');
await sendDesk(routineThread, 'تبلیغات متا را هر روز ساعت ۰۸:۳۰ بررسی کن');
const fromChat = one('SELECT * FROM schedules WHERE id = ?', routineSchedule);
assert.deepEqual([fromChat.every_days, fromChat.at_time, fromChat.enabled, fromChat.desk_thread_id], [1, '08:30', 1, routineThread]);
assert.match(deskThread({ params: { id: routineThread } }).messages.at(-1).text, /نتیجه همین‌جا می‌آید/);
exec('DELETE FROM desk_messages WHERE thread_id = ?', routineThread);
exec(`INSERT INTO pipeline_runs (id, workspace_id, pipeline_id, trigger, status, started_at, schedule_id, desk_thread_id)
  VALUES (?,?,?,?,?,?,?,?)`, routineId, ws.id, 'meta-pulse', 'schedule', 'running', now(), routineSchedule, routineThread);
engine.bus.emit('event', { type: 'pipeline', id: routineId, wsId: ws.id });
await new Promise<void>(resolve => setImmediate(resolve));
assert.equal(deskThread({ params: { id: routineThread } }).messages.at(-1).meta.kind, 'started');
exec("UPDATE pipeline_runs SET status = 'failed', note = 'Interrupted by a restart.', finished_at = ? WHERE id = ?", now(), routineId);
recoverDeskUpdates();
recoverDeskUpdates();
engine.bus.emit('event', { type: 'pipeline', id: routineId, status: 'failed', wsId: ws.id });
await new Promise<void>(resolve => setImmediate(resolve));
const activity = deskThread({ params: { id: routineThread } }).messages;
assert.deepEqual(activity.map((m: any) => m.meta.kind), ['started', 'finished']);
assert.match(activity[1].text, /انجام نشد/);
const unread = () => listDeskThreads({ params: { ws: ws.id } }).find((item: any) => item.id === routineThread).unread;
assert.equal(unread(), true);
markDeskRead({ params: { ws: ws.id, id: routineThread }, body: { message_id: activity[1].id + 1 } });
assert.equal(unread(), true);
markDeskRead({ params: { ws: ws.id, id: routineThread }, body: { message_id: activity[1].id } });
assert.equal(unread(), false);
const inboxRun = uid('pr');
exec(`INSERT INTO pipeline_runs (id, workspace_id, pipeline_id, trigger, status, started_at, finished_at, schedule_id)
  VALUES (?,?,?,?,?,?,?,?)`, inboxRun, ws.id, 'gads-pulse', 'catch-up', 'succeeded', now(), now(), routineSchedule);
recoverDeskUpdates();
assert.equal(deskThread({ params: { id: `desk_activity_${ws.id}` } }).messages.at(-1).meta.pipeline_run_id, inboxRun);
for (const id of [routineId, inboxRun]) {
  const updates = portfolioFeed().recent.filter((m: any) => m.meta.pipeline_run_id === id);
  assert.deepEqual(updates.map((m: any) => m.meta.kind), ['finished']);
  assert.equal(updates[0].workspace_id, ws.id);
}
const { pipelineById } = await import(SRV + 'registry.ts');
assert.deepEqual(pipelineById('meta-pulse')?.steps, ['meta-builder']);
assert.deepEqual(pipelineById('gads-pulse')?.steps, ['gads-builder']);
assert.equal(pipelineById('meta-review')?.steps.at(-1), 'meta-manager');
ok('Scheduled progress and unread results persist exactly once across events and restarts, with one run per daily ad check');

const progressThread = createThread(ws.id);
const progressPipeline = uid('pr');
const completedStage = uid('run');
const activeStage = uid('run');
exec(`INSERT INTO pipeline_runs (id, workspace_id, pipeline_id, trigger, status, started_at, desk_thread_id)
  VALUES (?,?,?,?,?,?,?)`, progressPipeline, ws.id, 'meta-review', 'desk', 'running', now(), progressThread);
const progressSteps = pipelineById('meta-review').steps;
exec(`INSERT INTO runs (id, workspace_id, pipeline_run_id, agent_id, step_index, status, trigger, created_at, input_tokens, output_tokens, cost_usd)
  VALUES (?,?,?,?,?,?,?,?,?,?,?)`, completedStage, ws.id, progressPipeline, progressSteps[0], 0, 'succeeded', 'desk', now(), 170, 35, 0.02);
exec(`INSERT INTO runs (id, workspace_id, pipeline_run_id, agent_id, step_index, status, trigger, created_at, model)
  VALUES (?,?,?,?,?,?,?,?,?)`, activeStage, ws.id, progressPipeline, progressSteps[1], 1, 'running', 'desk', now(), 'fixture-running-model');
exec('INSERT INTO run_events (run_id, ts, kind, data) VALUES (?,?,?,?)', completedStage, now(), 'tool', '{}');
engine.bus.emit('event', { type: 'pipeline', id: progressPipeline, wsId: ws.id });
for (let i = 0; i < 2; i++) engine.bus.emit('event', { type: 'run', id: completedStage, status: 'succeeded', wsId: ws.id });
await new Promise<void>(resolve => setImmediate(resolve));
let progress = deskThread({ params: { id: progressThread } });
assert.deepEqual(progress.messages.map((m: any) => m.meta.kind), ['started', 'progress']);
assert.equal(progress.work[0].current_model, 'fixture-running-model');
assert.deepEqual(progress.work[0].stats, { complete: 1, total: progressSteps.length, reports: 0, failed: 0, tool_calls: 1,
  input_tokens: 170, output_tokens: 35, cost_usd: 0.02 });
await sendDesk(progressThread, 'any progress');
progress = deskThread({ params: { id: progressThread } });
assert.match(progress.messages.at(-1).text, /1 of \d+ steps completed/);
ok('Agency Director reports actual stage and usage data while a pipeline runs and deduplicates milestone messages');

const quietBusiness = { ws: 'ws_quiet' };
const workingBusiness = { ws: ws.id };
assert.equal(readDirector({ params: quietBusiness }), null);
const askDirector = (params: { ws: string }, text: string) => messageDirector({ params, body: { text } });
const oneDirector = await askDirector(workingBusiness, 'any progress');
const otherDirector = await askDirector(quietBusiness, 'وضعیت');
assert.notEqual(oneDirector.id, otherDirector.id);
assert.deepEqual(await askDirector(workingBusiness, 'pending approvals'), oneDirector);
assert.deepEqual(readDirector({ params: workingBusiness }), oneDirector);
assert.throws(() => scopedDeskThread({ params: { ...quietBusiness, id: oneDirector.id } }), /not found in this project/);
assert.deepEqual(scopedDeskThread({ params: { ...quietBusiness, id: otherDirector.id } }).messages
  .filter((m: any) => m.role === 'user').map((m: any) => m.text), ['وضعیت']);
// A failed change that a later successful one replaced is history; an unanswered failure still counts.
{
  const ws = policyWorkspace, failed = () => listBusinesses().find((b: any) => b.id === ws).failed, before = failed();
  const add = (id: string, status: string, day: string, entity: string) => exec(`INSERT INTO actions(id,workspace_id,agent_id,department,platform,type,title,payload,hash,status,created_at)
    VALUES(?,?,'meta-builder','meta','meta','fixture_change','x',?,'h',?,?)`, id, ws, JSON.stringify({ entity: { id: entity } }), status, day);
  add('act_fx1', 'failed', '2026-01-01', '1'); assert.equal(failed(), before + 1);
  add('act_fx2', 'done', '2026-01-02', '2'); assert.equal(failed(), before + 1, 'another item does not settle it');
  add('act_fx3', 'done', '2026-01-03', '1'); assert.equal(failed(), before);
  add('act_fx4', 'failed', '2026-01-04', '1'); assert.equal(failed(), before + 1, 'a newer failure is open again');
  exec("DELETE FROM actions WHERE type='fixture_change'");
}
const portfolio = listBusinesses();
const workingCard = portfolio.find((row: any) => row.id === ws.id);
assert.equal(workingCard.active_work.find((run: any) => run.id === progressPipeline)?.thread_id, progressThread);
assert.equal(portfolio.find((row: any) => row.id === quietBusiness.ws).active, 0);
assert.equal(portfolio.find((row: any) => row.id === quietBusiness.ws).latest_report, null);
assert.equal(Object.hasOwn(workingCard, 'settings'), false);
ok('One Director resumes its own chat per business and the all-business overview attributes work and reports to their owner');

const dispatch = (text: string, business_id?: string) => dispatchDirector({ body: { text, business_id } });
const overview = await dispatch('وضعیت همهٔ کسب‌وکارها');
assert.equal(overview.kind, 'portfolio');
assert.match(portfolioFeed().recent.at(-1).text, /Quiet workspace/);
assert.equal(portfolioFeed().recent.at(-1).workspace_id, '*');
const portfolioPrompts: string[] = [];
const realAsk = deskMod.portfolioRunner.ask;
deskMod.portfolioRunner.ask = async (prompt: string) => { portfolioPrompts.push(prompt); return { reply: 'Both businesses look quiet.', delegate: [] }; };
try {
  assert.equal((await dispatch('بررسی تبلیغات')).kind, 'portfolio');
  await deskMod.portfolioRunner.idle();
  assert.match(portfolioPrompts[0], /Quiet workspace/); assert.match(portfolioPrompts[0], /بررسی تبلیغات/);
  assert.equal(portfolioFeed().recent.at(-1).text, 'Both businesses look quiet.');
  assert.equal((await dispatch('Example workspace and Quiet workspace')).kind, 'portfolio');
  await deskMod.portfolioRunner.idle();
} finally { deskMod.portfolioRunner.ask = realAsk; }
const sentFromAll = await dispatch('@Quiet workspace: status');
assert.equal(sentFromAll.id, otherDirector.id);
assert.equal(portfolioFeed().recent.at(-1).workspace_id, quietBusiness.ws);
assert.equal(portfolioFeed().recent.at(-1).name, 'Quiet workspace');
ok('All businesses answers once for every business, keeps one conversation in reading order and returns responses under the resolved business');

const workspaceChat = { ...quietBusiness, id: otherDirector.id };
const syntheticKey = 'sk-ant-' + 'fixture-only-'.repeat(4);
const pair = [ws.id, quietBusiness.ws];
const newRoom = () => createRoom().id;
const inRoom = (room: string, text: string, business_ids = pair) =>
  dispatchDirector({ body: { conversation_id: room, text, business_ids } });
const openRoom = (room: string) => roomFeed({ params: { room } });
const red = newRoom();
const blue = newRoom();
assert.ok(!rooms().some((c: any) => c.id === red));
await assert.rejects(inRoom(otherDirector.id, 'status'), /not found/);
assert.throws(() => openRoom(otherDirector.id), /not found/);
const prompts: string[] = [];
deskMod.portfolioRunner.ask = async (prompt: string) => { prompts.push(prompt); return { reply: 'Fixture answer', delegate: [] }; };
try {
  await inRoom(red, 'Compare our goals for spring');
  await deskMod.portfolioRunner.idle();
  await inRoom(blue, 'Compare our goals for autumn');
  await deskMod.portfolioRunner.idle();
  await inRoom(red, 'Explain the priorities');
  await deskMod.portfolioRunner.idle();
  assert.match(prompts[2], /spring/);
  assert.doesNotMatch(prompts[1], /spring/);
  assert.doesNotMatch(prompts[2], /autumn/);
  assert.deepEqual(openRoom(red).scope, pair);
  const a = await inRoom(red, '@Quiet workspace: status');
  const b = await inRoom(blue, '@Quiet workspace: status');
  assert.notEqual(a.id, b.id);
  assert.notEqual(a.id, otherDirector.id);
  assert.ok(openRoom(red).recent.some((m: any) => m.thread_id === a.id));
  assert.ok(!openRoom(blue).recent.some((m: any) => m.thread_id === a.id));
  assert.ok(!portfolioFeed().recent.some((m: any) => m.thread_id === a.id));
  const buildId = uid('pr');
  const stageId = uid('run');
  exec(`INSERT INTO pipeline_runs (id,workspace_id,pipeline_id,trigger,status,started_at,desk_thread_id,current_step)
    VALUES (?,?,'meta-clone','desk','running',?,?,0)`, buildId,quietBusiness.ws,now(),a.id);
  exec(`INSERT INTO runs (id,workspace_id,pipeline_run_id,agent_id,step_index,status,trigger,created_at)
    VALUES (?,?,?,'meta-builder',0,'queued','desk',?)`,stageId,quietBusiness.ws,buildId,now());
  assert.equal(openRoom(red).busy.length, 0);
  assert.equal(openRoom(red).work[0].status, 'queued');
  assert.equal(openRoom(blue).work.length, 0);
  assert.ok(!portfolioFeed().work.some((job: any) => job.id === buildId));
  exec("UPDATE runs SET status='succeeded' WHERE id=?", stageId);
  exec("UPDATE pipeline_runs SET revision_done=1 WHERE id=?", buildId);
  exec(`INSERT INTO runs (id,workspace_id,pipeline_run_id,agent_id,step_index,status,trigger,created_at)
    VALUES (?,?,?,'meta-builder',0,'running','desk',?)`,uid('run'),quietBusiness.ws,buildId,now());
  const [revising] = openRoom(red).work;
  assert.deepEqual([revising.status, revising.agent_id, revising.step, revising.total, revising.revision],
    ['running', 'meta-builder', 1, 2, true]);
  exec("UPDATE runs SET status='succeeded' WHERE pipeline_run_id=?", buildId);
  exec("UPDATE pipeline_runs SET status='succeeded', finished_at=? WHERE id=?",now(),buildId);
  engine.bus.emit('event', { type:'pipeline', id:buildId, wsId:quietBusiness.ws });
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(openRoom(red).work.length, 0);
  assert.equal(openRoom(red).recent.at(-1).meta.build_action, 'none');
  assert.match(openRoom(red).recent.at(-1).meta.meta_status, /Meta Ads/);
  await inRoom(red, '@Quiet workspace: خب الان چی شد؟ کمپین ساختی؟');
  assert.match(openRoom(red).recent.at(-1).text, /کمپینی در متا ساخته نشد/);
  assert.equal(openRoom(red).recent.at(-1).meta.local, true);
  {
    const reportId = uid('rep');
    exec(`INSERT INTO reports(id,workspace_id,run_id,pipeline_run_id,agent_id,department,title,markdown,created_at)
      VALUES(?,?,?,?,'meta-builder','meta','Test','Conflicting discount in ad text',?)`,reportId,quietBusiness.ws,stageId,buildId,now());
    await inRoom(red, '@Quiet workspace: الان ساخته شد یا نه؟');
    const followup = openRoom(red).recent.at(-1);
    assert.match(followup.text,/تخفیف/);
    assert.equal(followup.meta.choices.length,2);
    assert.equal(followup.meta.copy_choices,true);
    assert.ok(!openRoom(blue).recent.some((m:any)=>m.meta.copy_choices));
  }
  {
    const { interruptedMetaReview, approvalHold } = await import(SRV + 'approval-hold.ts');
    const actionId = uid('act');
    const wsId = quietBusiness.ws;
    exec(`INSERT INTO actions (id,workspace_id,run_id,department,platform,type,title,hash,created_at)
      VALUES (?,?,?,'meta','meta','duplicate_structure','Test plan','v1',?)`,actionId,wsId,stageId,now());
    exec("UPDATE pipeline_runs SET status='partial', current_step=2 WHERE id=?",buildId);
    exec(`INSERT INTO runs (id,workspace_id,pipeline_run_id,agent_id,step_index,status,trigger,created_at,error)
      VALUES (?,?,?,'meta-manager',2,'failed','desk',?,'The agent ended without saving a report for the next step.')`,uid('run'),wsId,buildId,now());
    assert.equal(interruptedMetaReview(wsId,actionId,'v1')?.id,buildId);
    assert.ok(!interruptedMetaReview(wsId,actionId,'old'));
    assert.ok(!interruptedMetaReview(otherProject,actionId,'v1'));
    assert.equal(approvalHold({workspace_id:wsId,platform:'meta',run_id:stageId}), 'incomplete');
    exec("UPDATE actions SET status='superseded' WHERE id=?",actionId);
    assert.ok(!interruptedMetaReview(wsId,actionId,'v1'));
    exec("UPDATE pipeline_runs SET status='succeeded' WHERE id=?",buildId);
  }
  ok('Director shows queued and revised work only in the owning room, with no build proposal on completion');
  {
    const wsId = quietBusiness.ws;
    const cycle = uid('pr'), run = uid('run');
    exec(`INSERT INTO pipeline_runs (id,workspace_id,pipeline_id,trigger,status,started_at,finished_at,desk_thread_id,current_step)
      VALUES (?,?,'meta-review','desk','succeeded',?,?,?,1)`,cycle,wsId,now(),now(),a.id);
    exec(`INSERT INTO runs (id,workspace_id,pipeline_run_id,agent_id,step_index,status,trigger,created_at)
      VALUES (?,?,?,'meta-optimiser',0,'succeeded','desk',?)`,run,wsId,cycle,now());
    const ids = [uid('act'),uid('act'),uid('act'),uid('act')];
    ids.forEach((id,i) => exec(`INSERT INTO actions (id,workspace_id,run_id,department,platform,type,title,hash,payload,created_at)
      VALUES (?,?,?,'meta','meta','update_budget','Sample change',?,?,?)`,id,wsId,i===3 ? stageId : run,id,
      JSON.stringify(i===2 ? {execution:'manual',review_only:true} : {execution:'api'}),now()));
    engine.bus.emit('event', { type:'pipeline', id:cycle, wsId });
    await new Promise<void>(resolve => setImmediate(resolve));
    const result = () => openRoom(red).recent.find((m:any)=>m.meta.pipeline_run_id === cycle && m.meta.kind === 'finished');
    assert.equal(result().meta.setup,undefined);
    assert.equal(result().meta.decision_groups[0].workspace_id,wsId);
    assert.deepEqual(result().meta.decision_groups[0].ids.sort(),ids.slice(0,2).sort());
    assert.doesNotMatch(result().text,/your approval|تصمیم منتظر/);
    assert.ok(!openRoom(blue).recent.some((m:any)=>m.meta.pipeline_run_id===cycle));
    exec("UPDATE pipeline_runs SET status='partial' WHERE id=?",cycle);
    assert.deepEqual(result().meta.decision_groups,[]);
    exec("UPDATE pipeline_runs SET status='succeeded' WHERE id=?",cycle);
    exec("UPDATE actions SET status='rejected' WHERE id=?",ids[0]);
    assert.deepEqual(result().meta.decision_groups[0].ids,[ids[1]]);
    exec("UPDATE actions SET status='done',applied_at=? WHERE id=?",now(),ids[1]);
    assert.deepEqual(result().meta.decision_groups[0].ids,[ids[1]],'an applied change keeps its card and result');
    for (const id of ids) exec("UPDATE actions SET status='superseded' WHERE id=?",id);
    assert.deepEqual(result().meta.decision_groups,[]);
  }
  ok('Chat shows only the reviewed changes from that task and stops asking about closed proposals');
  const privateRoom = newRoom();
  await inRoom(privateRoom, 'Connect Claude ' + syntheticKey, [ws.id]);
  assert.ok(!JSON.stringify(rooms()).includes(syntheticKey));
  assert.ok(!JSON.stringify(openRoom(privateRoom)).includes(syntheticKey));
  const fast = newRoom();
  await inRoom(fast, 'سلام');
  assert.equal(openRoom(fast).recent.at(-1).meta.local, true);
  assert.equal(prompts.length, 3);
  assert.equal((await inRoom(fast, 'Show approvals', [quietBusiness.ws])).kind, 'sent');
  await inRoom(fast, 'چه دسترسی‌هایی داری؟', [quietBusiness.ws]);
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.match(openRoom(fast).recent.at(-1).text, /Composio/);
  assert.deepEqual(openRoom(fast).recent.at(-1).meta.access, [quietBusiness.ws]);
  assert.deepEqual(openRoom(fast).scope, [quietBusiness.ws]);
  assert.ok(!JSON.stringify(openRoom(fast)).includes('Example workspace'));
  const long = newRoom();
  for (let i=0; i<35; i++) await inRoom(long, 'Hi');
  const newest = openRoom(long);
  assert.equal(newest.more, true);
  assert.equal(newest.recent.length, 60);
  assert.equal(roomFeed({ params: { room: long }, query: { before: newest.recent[0].id } }).recent.length, 10);
  const waiting: AbortSignal[] = [];
  deskMod.portfolioRunner.ask = async (_prompt, signal) => new Promise((_res, reject) => {
    waiting.push(signal);
    signal.addEventListener('abort', () => reject(new Error('stopped')), { once: true });
  });
  await inRoom(red, 'Compare our budgets now');
  const first = deskMod.portfolioRunner.idle();
  await inRoom(blue, 'Compare our budgets later');
  assert.equal(openRoom(red).busy.length, 1);
  assert.equal(openRoom(blue).busy.length, 1);
  await assert.rejects(inRoom(red, 'Send again'), /stop it first/);
  stopRoom({ params: { room: red } });
  await first;
  assert.ok(waiting[0].aborted && !waiting[1].aborted);
  assert.equal(openRoom(red).busy.length, 0);
  assert.match(openRoom(red).recent.at(-1).text, /stopped/);
  stopRoom({ params: { room: blue } });
  await deskMod.portfolioRunner.idle();
} finally { deskMod.portfolioRunner.ask = realAsk; }
ok('Director rooms isolate scoped history, model context, credentials, pagination and simultaneous cancellation');
{
  const room = newRoom(), listed = () => rooms().find((row: any) => row.id === room);
  const answer = await dispatchDirector({ body: { conversation_id: room, text: 'حالت تیره' } });
  assert.deepEqual(answer.appearance, { theme: 'dark' });
  assert.match(roomFeed({ params: { room } }).recent.at(-1).text, /تیره/);
  assert.equal(listed().title, 'حالت تیره');
  renameRoom({ params: { room }, body: { title: '  Look and feel ' } });
  assert.equal(listed().title, 'Look and feel');
  renameRoom({ params: { room }, body: { title: '' } });
  assert.equal(listed().title, 'حالت تیره');
  assert.throws(() => renameRoom({ params: { room }, body: { title: 'x'.repeat(101) } }));
  // A chat with work still running cannot be deleted. Its schedule outlives it.
  const part = 'dsk_part', stamp = now();
  exec("INSERT INTO desk_threads(id,workspace_id,title,created_at,updated_at,chat_id) VALUES(?,?,'',?,?,?)", part, ws.id, stamp, stamp, room);
  exec("INSERT INTO pipeline_runs(id,workspace_id,pipeline_id,trigger,status,started_at,desk_thread_id) VALUES('chat_job',?,'meta-pulse','desk','running',?,?)", ws.id, stamp, part);
  exec("INSERT INTO schedules(id,workspace_id,pipeline_id,every_days,desk_thread_id) VALUES('chat_plan',?,'chat-test',7,?)", ws.id, part);
  assert.throws(() => deleteRoom({ params: { room } }), /still running/);
  assert.throws(() => deleteRoom({ params: { room: part } }), /not found/);
  exec("UPDATE pipeline_runs SET status='succeeded' WHERE id='chat_job'");
  deleteRoom({ params: { room } });
  assert.equal(listed(), undefined);
  assert.equal(all('SELECT 1 FROM desk_threads WHERE id=? OR chat_id=?', room, room).length, 0);
  assert.equal(one("SELECT desk_thread_id FROM schedules WHERE id='chat_plan'").desk_thread_id, null);
  exec("DELETE FROM pipeline_runs WHERE id='chat_job'"); exec("DELETE FROM schedules WHERE id='chat_plan'");
}
ok('A chat can be renamed and deleted, never while its work runs, and display requests are answered without a model');

const groupDispatch = (text: string, business_ids = pair) => dispatchDirector({ body: { text, business_ids } });
const groupPrompts: string[] = [];
deskMod.portfolioRunner.ask = async (prompt: string, _signal: AbortSignal, ids: string[]) => {
  assert.deepEqual(ids, pair);
  groupPrompts.push(prompt);
  return { reply: 'Group reply', delegate: [
    { business_id: otherProject, request: 'status' },
    { business_id: quietBusiness.ws, request: 'status' },
    { business_id: quietBusiness.ws, request: 'status' },
    { business_id: ws.id, request: 'confirm change' },
  ] };
};
try {
  await assert.rejects(groupDispatch('status', []), /at least one business/);
  await assert.rejects(groupDispatch('status', [ws.id, 'missing']), /Unknown business/);
  await assert.rejects(dispatchDirector({ body: { text: 'status', business_ids: pair, business_id: ws.id } }), /one business/);
  assert.equal((await groupDispatch('@Quiet workspace: status', [ws.id])).kind, 'clarify');
  assert.equal((await groupDispatch('Check Meta Ads daily at 08:00 for Quiet workspace', [ws.id])).issue, 'outside_scope');
  assert.equal((await dispatch('Connect Claude ' + syntheticKey)).kind, 'clarify');
  assert.equal((await groupDispatch('api_key=' + syntheticKey)).kind, 'clarify');
  assert.ok(!JSON.stringify(portfolioFeed()).includes(syntheticKey));
  const local = await groupDispatch('وضعیت');
  assert.match(local.message, /Quiet workspace/);
  assert.doesNotMatch(local.message, /Other Meta fixture/);
  assert.equal(groupPrompts.length, 0);
  await groupDispatch('Compare our main priorities');
  await deskMod.portfolioRunner.idle();
  assert.equal(groupPrompts[0].split('Compare our main priorities').length, 2, 'current prompt appears once');
  assert.doesNotMatch(groupPrompts[0], /Other Meta fixture|بررسی تبلیغات/);
  const delegated = portfolioFeed().recent.at(-1).meta.delegated;
  assert.deepEqual(delegated.map((job: any) => job.business_id), [quietBusiness.ws, ws.id]);
  assert.ok(delegated[1].error);
  await groupDispatch('Give more detail', [...pair].reverse());
  await deskMod.portfolioRunner.idle();
  assert.match(groupPrompts[1], /Compare our main priorities/);
  const trial = uid('sch');
  exec('INSERT INTO schedules (id, workspace_id, pipeline_id, every_days, at_time, enabled) VALUES (?, ?, ?, ?, ?, 0)',
    trial, quietBusiness.ws, 'meta-pulse', 1, '06:30');
  await groupDispatch('تبلیغات متا را هر روز ساعت ۷ بررسی کن');
  await deskMod.portfolioRunner.idle();
  assert.equal(groupPrompts.length, 2);
  const staged = portfolioFeed().recent.filter((m: any) => m.meta.panel_control?.status === 'pending');
  assert.equal(staged.length, 2);
  assert.equal(one('SELECT enabled FROM schedules WHERE id = ?', trial).enabled, 0);
  const control = staged.find((m: any) => m.workspace_id === quietBusiness.ws);
  submitDirectorControl({ params: { ...workspaceChat, control: control.id }, body: { decision: 'confirm' } });
  const saved = one('SELECT * FROM schedules WHERE id = ?', trial);
  assert.match(control.meta.panel_control.title, /Meta Ads/);
  assert.deepEqual([saved.enabled, saved.desk_thread_id, saved.at_time], [1, otherDirector.id, '07:00']);
  assert.equal(one('SELECT at_time FROM schedules WHERE id = ?', routineSchedule).at_time, '08:30');
  exec('DELETE FROM schedules WHERE id = ?', trial);
  exec('DELETE FROM desk_messages WHERE id IN (?,?)', staged[0].id, staged[1].id);
} finally { deskMod.portfolioRunner.ask = realAsk; }
ok('Group requests constrain history, credentials, handoffs and schedule approvals to the intended businesses');
const longThread = createThread(ws.id);
const addContext = (role: string, text: string) => exec('INSERT INTO desk_messages (thread_id, role, text, ts) VALUES (?,?,?,?)', longThread, role, text, now());
addContext('user', 'سقف بودجه ۳۰۰۰ دلار است. Target CPA 24.50 USD.');
for (let i = 0; i < 10; i++) addContext(i % 2 ? 'assistant' : 'user', 'large older text '.repeat(100));
const currentRequest = 'x'.repeat(3980) + ' exactly this limit';
addContext('user', currentRequest);
const context = deskMod.recentDeskMessages(longThread);
assert.match(context[0].text, /سقف بودجه ۳۰۰۰/);
assert.match(context[0].text, /Target CPA 24\.50 USD/);
assert.equal(context.at(-1).text, currentRequest);
assert.ok(context.slice(0, -1).reduce((sum: number, m: any) => sum + m.text.length, 0) <= 24_100);
assert.equal(one('SELECT COUNT(*) AS n FROM desk_messages WHERE thread_id = ?', longThread).n, 12);
ok('Compact history retains prior budget constraints, latest full request and original conversation');
const ownerModel = workspace(quietBusiness.ws).settings.agency_model;
exec('UPDATE workspaces SET settings = ? WHERE id = ?', JSON.stringify({ ...workspace(quietBusiness.ws).settings,
  agency_model: { provider: 'custom', auth: 'api', endpoint: 'https://gateway.provider.com/v1' } }), quietBusiness.ws);
try {
  // Offline, a connection request still ends in the service's own card.
  globalThis.fetch = async () => { throw new Error('offline'); };
  for (const [words, setup] of [
    ['Quiet workspace جیمینای رو وصل کن', 'gemini'],
    ['Quiet workspace Connect Google Ads', 'google-ads'],
    ['Quiet workspace Connect Meta Ads', 'meta-ads'],
    ['@Quiet workspace: Pending approvals', 'approvals'],
    ['@Quiet workspace: Show latest reports', 'reports'],
  ]) {
    assert.equal((await dispatch(words)).workspace_id, quietBusiness.ws);
    for (let i=0; i<100 && deskMod.deskBusy(otherDirector.id); i++) await new Promise(resolve => setTimeout(resolve, 5));
    assert.equal(portfolioFeed().recent.at(-1).meta.setup, setup);
    assert.equal(portfolioFeed().recent.at(-1).thread_id, otherDirector.id);
  }
  globalThis.fetch = originalFetch;
  await dispatch(`Quiet workspace Connect Claude ${syntheticKey}`);
  assert.equal(portfolioFeed().recent.at(-1).meta.setup, 'claude');
  assert.equal(JSON.stringify(scopedDeskThread({ params: workspaceChat })).includes(syntheticKey), false);
  const blocked = await dispatch('Write a short business introduction for Quiet workspace');
  assert.equal(blocked.workspace_id, quietBusiness.ws);
  const blockedMessage = portfolioFeed().recent.at(-1);
  assert.equal(blockedMessage.meta.setup, 'models');
  assert.ok(blockedMessage.meta.retry_model_for);
  await assert.rejects(() => retryDirectorModel({ params: { ws: ws.id, id: otherDirector.id }, body: { message_id: blockedMessage.id } }), /not found in this project/);
  await retryDirectorModel({ params: workspaceChat, body: { message_id: blockedMessage.id } });
  assert.notEqual(portfolioFeed().recent.at(-1).id, blockedMessage.id);
  await assert.rejects(() => retryDirectorModel({ params: workspaceChat, body: { message_id: blockedMessage.id } }), /already continued/);
  assert.throws(() => runDirectorCheck({ params: workspaceChat, body: { type: 'tracking', event: '' } }), /small|character|Too/);
  assert.throws(() => runDirectorCheck({ params: { ws: ws.id, id: otherDirector.id }, body: { type: 'connections' } }), /not found in this project/);
  const checkJob = runDirectorCheck({ params: workspaceChat, body: { type: 'connections' } });
  assert.equal(one('SELECT desk_thread_id FROM pipeline_runs WHERE id = ?', checkJob.pipeline_run_id).desk_thread_id, otherDirector.id);
} finally {
  const cleanSettings = workspace(quietBusiness.ws).settings;
  if (ownerModel === undefined) delete cleanSettings.agency_model;
  else cleanSettings.agency_model = ownerModel;
  exec('UPDATE workspaces SET settings = ? WHERE id = ?', JSON.stringify(cleanSettings), quietBusiness.ws);
}
ok('Director attaches scoped setup and approval forms without inference, keeps pasted keys out of history and resumes the blocked request only once');

const priorQuiet = workspace(quietBusiness.ws).settings;
exec('UPDATE workspaces SET settings = ? WHERE id = ?', JSON.stringify({ ...priorQuiet, agency_model: { provider: 'openai', auth: 'api', model: 'gpt-fixture' }, goal: 'Original' }), quietBusiness.ws);
storeModelKey(quietBusiness.ws, 'openai', mockKey);
{
  const home=quietBusiness.ws;
  const id=deskMod.createThread(home);
  const reportIds=[uid('rep'),uid('rep'),uid('rep')];
  for (const [i,title] of ['Search W1','Search W2','Other project'].entries()) {
    exec("INSERT INTO reports(id,workspace_id,agent_id,department,title,markdown,created_at) VALUES(?,?,'gads-builder','google',?,?,?)",
      reportIds[i],i===2?ws.id:home,title,'Qualified leads '+(i+1),now());
  }
  let requests=0;
  globalThis.fetch=async(target,init)=>{
    assert.equal(String(target),'https://api.openai.com/v1/responses');
    const body=JSON.parse(String(init?.body));
    requests++;
    assert.deepEqual(body.tools,[]);
    const input=body.input[0].content[0].text;
    assert.match(input,/Search W1/);
    assert.match(input,/Search W2/);
    assert.doesNotMatch(input,/Other project|panel_state|stage_panel_change/);
    return Response.json({output:[{type:'message',content:[{type:'output_text',text:JSON.stringify({message:'Search W1 · 1, Search W2 · 2'})}]}],usage:{input_tokens:120,output_tokens:15}});
  };
  try {
    assert.equal(deskMod.savedReportPrompt(home,'Compare last two reports and change the campaign budget'),'');
    assert.match(deskMod.savedReportPrompt(home,'Summarize the latest report'),/Search W2/);
    await deskMod.sendDesk(id,'دو گزارش آخر رو مقایسه کن');
    for (let i=0; i<100 && deskMod.deskBusy(id);i++) await new Promise<void>(r=>setTimeout(r,10));
    const latest=one("SELECT role,text,meta FROM desk_messages WHERE thread_id=? ORDER BY id DESC LIMIT 1",id);
    assert.equal(requests,1);
    assert.equal(latest.text,'Search W1 · 1, Search W2 · 2');
    assert.deepEqual(JSON.parse(latest.meta).tokens,{input:120,output:15});
    exec("UPDATE reports SET markdown=? WHERE id=?",'z'.repeat(13000),reportIds[1]);
    assert.equal(deskMod.savedReportPrompt(home,'Compare last two reports'),'');
  } finally {
    globalThis.fetch=originalFetch;
    exec('DELETE FROM reports WHERE id IN (?,?,?)',...reportIds);
    deskMod.deleteThread(id);
  }
  ok('Simple saved-report questions use a single tool-free model request and keep the business boundary and usage');
}
let controlTurns = 0;
globalThis.fetch = async (target, init) => {
  assert.equal(String(target), 'https://api.openai.com/v1/responses');
  const body = JSON.parse(String(init?.body));
  assert.ok(body.tools.some((tool: any) => tool.name === 'panel_state'));
  if (++controlTurns === 1) return Response.json({ output: [{ type: 'function_call', name: 'stage_panel_change', call_id: 'fc_control',
    arguments: JSON.stringify({ change_json: JSON.stringify({ type: 'profile', values: { goal: 'More consultations', aliases: ['نمونهٔ آرام'] } }) }) }] });
  assert.ok(body.input.some((item: any) => item.type === 'function_call_output' && /Business profile/.test(item.output)));
  return Response.json({ output: [{ type: 'message', content: [{ type: 'output_text',
    text: JSON.stringify({ message: 'Please review the change.', choices: [], setup: null, pipeline_id: null, campaign_id: null,
      instruction: '', brief_json: null, params_json: null, jobs: null }) }] }] });
};
try {
  const request = await dispatch('Change the goal for Quiet workspace to more consultations');
  assert.equal(request.workspace_id, quietBusiness.ws);
  for (let i = 0; i < 100 && portfolioFeed().busy.length; i++) await new Promise<void>(resolve => setTimeout(resolve, 10));
  const row = portfolioFeed().recent.find((message: any) => message.meta.panel_control);
  assert.equal(row.workspace_id, quietBusiness.ws);
  assert.equal(workspace(quietBusiness.ws).settings.goal, 'Original');
  assert.throws(() => submitDirectorControl({ params: { ws: ws.id, id: otherDirector.id, control: row.id }, body: { decision: 'confirm' } }),
    /not found in this project/);
  assert.equal((await dispatch('تأیید تغییر')).workspace_id, quietBusiness.ws);
  assert.equal(workspace(quietBusiness.ws).settings.goal, 'More consultations');
  assert.deepEqual(workspace(quietBusiness.ws).settings.desk_aliases, ['نمونهٔ آرام']);
  assert.equal(portfolioFeed().recent.find((message: any) => message.id === row.id).meta.panel_control.status, 'applied');
  assert.throws(() => submitDirectorControl({ params: { ...quietBusiness, id: otherDirector.id, control: row.id }, body: { decision: 'confirm' } }),
    /no longer waiting/);
  assert.equal(controlTurns, 2);
} finally {
  globalThis.fetch = originalFetch;
  removeModelKey(quietBusiness.ws, 'openai');
  exec('UPDATE workspaces SET settings = ? WHERE id = ?', JSON.stringify(priorQuiet), quietBusiness.ws);
}
ok('A model can stage a business setting from the global chat; only the owner confirms the scoped change and it applies exactly once');

const { checkMetaConnection, metaConnectionStatus } = await import('../server/meta-connection.ts');
let accountResponse: unknown = { ad_accounts: [{ ad_account_id: 'act_12345', ad_account_name: 'Fixture account' }] };
let accountCalls = 0;
globalThis.fetch = async (url, init) => {
  assert.equal(String(url), fixtureConnector.url);
  const { method, id, params } = JSON.parse(String(init?.body));
  if (method === 'notifications/initialized') return new Response(null, { status: 202 });
  const reply = (result: unknown) => Response.json({ jsonrpc: '2.0', id, result });
  if (method === 'initialize') return reply({ protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'fixture', version: '1' } });
  if (method === 'tools/list') return reply({ tools: [{ name: 'ads_get_ad_accounts', inputSchema: { type: 'object' } }] });
  assert.equal(params.name, 'ads_get_ad_accounts');
  accountCalls++;
  return reply({ content: [{ type: 'text', text: JSON.stringify(accountResponse) }] });
};
try {
  const check = () => checkMetaConnection(workspace(policyWorkspace), () => workspace(policyWorkspace), true);
  const [first, second] = await Promise.all([check(), check()]);
  assert.equal(accountCalls, 1);
  assert.deepEqual(first, second);
  assert.equal(first.status, 'connected');
  assert.deepEqual(first.accounts, [{ id: '12345', name: 'Fixture account' }]);
  assert.equal(metaReadiness(workspace(policyWorkspace)).canApply,true);
  assert.equal(metaReadiness({...workspace(policyWorkspace),settings:{...configuredMetaProject,meta_account_id:'67890'}}).canApply,false);
  await sendDesk(permissionsChat, 'الان مجوز نوشتن متا فعاله؟');
  assert.match(deskThread({params:{id:permissionsChat}}).messages.at(-1).text,/روشن است.*Apply/);
  assert.equal(metaConnectionStatus(workspace(otherProject)).status, 'unchecked');
  await sendDesk(permissionsChat, 'دوباره متا رو کانکت کن');
  assert.equal(deskThread({ params: { id: permissionsChat } }).messages.at(-1).meta.setup, 'meta-ads');
  accountResponse = { error: { code: 190 } };
  assert.equal((await check()).status, 'needs-auth');
  await sendDesk(permissionsChat, 'متا ادز وصله؟');
  assert.match(deskThread({ params: { id: permissionsChat } }).messages.at(-1).text, /تأیید دسترسی/);
  accountResponse = { error: { code: 500 } };
  assert.equal((await check()).status, 'failed');
  const differentConfig = { ...workspace(policyWorkspace), settings: { ...configuredMetaProject, connectors: [{ ...fixtureConnector, url: 'https://other.example.test/mcp' }] } };
  assert.equal(metaConnectionStatus(differentConfig).status, 'unchecked');
  const { verifyAccess, metaDeskAccess } = await import('../server/desk-access.ts');
  accountResponse = { ad_accounts: [{ ad_account_id: '12345', ad_account_name: 'Sample ad account' }] };
  const verified = await verifyAccess(workspace(policyWorkspace), new AbortController().signal);
  assert.deepEqual([verified.meta, verified.snapshot.meta, verified.snapshot.metaReadVerified], ['verified','connected',true]);
  assert.equal(verified.snapshot.metaCheckedAt, metaConnectionStatus(workspace(policyWorkspace)).checked_at);
  assert.doesNotMatch(JSON.stringify(metaDeskAccess(workspace(policyWorkspace))), /Sample ad account|12345|127\.0\.0\.1/);
  const askMeta = async (id: string, text: string) => {
    await sendDesk(id, text);
    for (let i=0; i<100 && deskMod.deskBusy(id); i++) await new Promise(resolve => setTimeout(resolve, 5));
    assert.equal(deskMod.deskBusy(id), false);
    return deskThread({ params: { id } }).messages.at(-1);
  };
  saveMetaAccess(policyWorkspace, null, { write: false });
  const count = accountCalls;
  const { metaChatState, setMetaChatWrite } = await import(SRV + 'meta-access.ts');
  const checkedWs = workspace(policyWorkspace);
  assert.equal((await askMeta(permissionsChat, 'صف تایید رو نشون بده')).meta.setup,'approvals');
  const prompt = await askMeta(permissionsChat, 'دسترسی ادیت متا رو باز کن');
  assert.equal(prompt.meta.setup, 'meta-ads');
  assert.equal(prompt.meta.local, true);
  assert.equal(accountCalls, count);
  const preview = metaChatState(checkedWs);
  assert.equal(preview.write, false);
  const grant = { account: preview.account, checked: preview.checked, write: true, confirmed: true };
  for (const invalid of [{ confirmed:false }, { checked:'older' }, { account:'different' }])
    assert.throws(() => setMetaChatWrite(checkedWs, { ...grant, ...invalid }), /Refresh/);
  assert.equal(setMetaChatWrite(checkedWs, grant).write, true);
  assert.throws(() => setMetaChatWrite(checkedWs, grant), /Refresh/);
  assert.equal(setMetaChatWrite(checkedWs, { ...grant, write:false }).write, false);
  const readOnly = await askMeta(permissionsChat, 'الان وصلی؟');
  assert.equal(readOnly.meta.local, true);
  assert.equal(accountCalls, count + 1);
  assert.match(readOnly.text, /خواندن حساب.*تأیید شد.*اعمال تغییرات.*بسته/);
  assert.equal(metaReadiness(workspace(policyWorkspace)).canApply, false);
  accountResponse = { ad_accounts: [{ ad_account_id: '99999' }] };
  assert.match((await askMeta(permissionsChat, 'الان متا وصله؟')).text, /فهرست حساب‌های قابل دسترسی متا نبود/);
  assert.equal(accountCalls, count + 2);
  saveMetaAccess(policyWorkspace, null, {read:false});
  assert.match((await askMeta(permissionsChat, 'الان وصلی؟')).text, /خواندن.*خاموش/);
  assert.equal(accountCalls, count + 2);
  saveMetaAccess(policyWorkspace, null, {read:true,write:true});
  ok('Meta chat checks use the fresh account result, keep write locks separate and respect disabled reads');

  // The text submitted by the model is deliberately inconsistent with the project check.
  accountResponse = { ad_accounts: [{ ad_account_id: '67890', ad_account_name: 'Test business' }] };
  await checkMetaConnection(workspace(otherProject), () => workspace(otherProject), true);
  assert.equal(metaDeskAccess(workspace(otherProject)).read_verified, true);
  assert.equal(metaDeskAccess(workspace(otherProject)).approved_apply_enabled, false);
  const modelChat = createThread(otherProject);
  let promptText = '';
  storeModelKey(otherProject, 'openai', mockKey);
  exec('UPDATE workspaces SET settings=? WHERE id=?', JSON.stringify({ ...configuredOther,
    agency_model: { provider: 'openai', auth: 'api', model: 'fixture-model' } }), otherProject);
  exec("INSERT INTO agent_config (workspace_id,agent_id,enabled) VALUES (?, 'meta-builder', 0)", otherProject);
  globalThis.fetch = async (url, init) => {
    assert.match(String(url), /^https:\/\/api\.openai\.com\//);
    promptText = JSON.parse(String(init?.body)).input[0].content[0].text;
    return Response.json({ output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify({
      message: 'اتصال Meta تأیید نشد. کمپین ساخته شد.', choices: [], setup: null, campaign_id: null, pipeline_id: 'meta-clone',
      brief_json: JSON.stringify({ platform:'meta', fields: { mode:'clone', source_ref:'Sample source', changes:{ daily_budget:17 } } }),
      params_json: null, instruction: null, jobs: null,
    }) }] }] });
  };
  try {
    await askMeta(modelChat, 'طرح کپی این کمپین را آماده کن');
    const result = deskThread({ params: { id: modelChat } });
    const start = result.messages.find((m: any) => m.meta.kind === 'started');
    assert.match(promptText, /"read_verified":true,"approved_apply_enabled":false/);
    assert.doesNotMatch(promptText, /Test business|67890/);
    assert.ok(start, JSON.stringify(result.messages));
    assert.match(start.text, /بررسی طرح شروع شد.*ساخته نمی‌شود/);
    assert.match(start.text, /خواندن حساب.*تأیید شد.*اعمال تغییرات.*بسته/);
    assert.doesNotMatch(start.text, /تأیید نشد|کمپین ساخته شد/);
    assert.equal(result.work[0].summary, start.text);
    assert.equal(result.work[0].actions.length, 0);
    assert.match((await askMeta(modelChat, 'الان ساخته شد؟')).text, /ساخته نشد/);
  } finally {
    removeModelKey(otherProject, 'openai');
    exec('UPDATE workspaces SET settings=? WHERE id=?', JSON.stringify(configuredOther), otherProject);
    exec("DELETE FROM agent_config WHERE workspace_id=? AND agent_id='meta-builder'", otherProject);
  }
  ok('Meta build acknowledgements use project evidence even if the model claims disconnection or a completed write');
} finally { globalThis.fetch = originalFetch; }
ok('Meta checks distinguish provider authorization, account lookup and failure, and keep project configurations isolated');
const [creativeResult] = deskThread({ params: { id: thread } }).work;
assert.equal(creativeResult.status, 'partial');
assert.equal(creativeResult.creative, undefined);
assert.deepEqual(creativeResult.steps.map((s: any) => [s.agent_id, s.status]), [['creative-director', 'succeeded']]);
assert.notEqual(creativeResult.steps[0].name, 'creative-director');
ok('A cycle of the retired Creative team stays readable in its chat, with the agent named');

const campaign = uid('cmp');
exec("INSERT INTO campaigns (id,workspace_id,platform,name,status,config,created_at,updated_at) VALUES (?,?,'meta','Window launch','draft','{}',?,?)", campaign, ws.id, t, t);
const chat = linkedCampaign({ params: { ws: ws.id, campaign } });
assert.equal(linkedCampaign({ params: { ws: ws.id, campaign } }).id, chat.id);
assert.equal(scopedDeskThread({ params: { ws: ws.id, id: chat.id } }).campaign.name, 'Window launch');
assert.throws(() => linkedCampaign({ params: { ws: 'ws_quiet', campaign } }), /not found/);
assert.throws(() => scopedDeskThread({ params: { ws: 'ws_quiet', id: chat.id } }), /not found/);
const scheduleId = uid('sch');
exec("INSERT INTO schedules (id,workspace_id,pipeline_id,every_days,at_time) VALUES (?,?,'seo-opportunity',7,'09:00')", scheduleId, ws.id);
const scheduleTurn = { params: { ws: ws.id, id: chat.id, schedule: scheduleId }, body: { every_days: 7, enabled: true, at_time: '10:00' } };
assert.equal(scheduleInChat(scheduleTurn).enabled, 1);
assert.match(scopedDeskThread({ params: { ws: ws.id, id: chat.id } }).messages.at(-1).text, /every 7 days at 10:00/);
assert.throws(() => scheduleInChat({ ...scheduleTurn, body: { ...scheduleTurn.body, at_time: '25:65' } }), /valid time/);
ok('Campaign chat stays within its workspace and saves a validated recurring SEO check');

// A business nobody has heard of: the panel must know what it has, what it lacks and what comes next.
{
  const intake = await import(SRV + 'business-intake.ts');
  const { kvSet: putKv } = await import(SRV + 'db.ts');
  assert.deepEqual(intake.newBusinessRequest('یه بیزینس جدید اضافه کن به اسم کافه نمونه سایتش sample-cafe.com'), { name: 'کافه نمونه', site: 'https://sample-cafe.com/' });
  assert.deepEqual(intake.newBusinessRequest('add a new client called Blue Door, https://bluedoor.com/'), { name: 'Blue Door', site: 'https://bluedoor.com/' });
  for (const other of ['برای بیزینس جدید کمپین بساز', 'یه کمپین جدید اضافه کن', 'add new business hours to the page', 'وضعیت همهٔ کسب‌وکارها', 'Set up this business', 'set up my company'])
    assert.equal(intake.newBusinessRequest(other), null, other);
  assert.deepEqual(intake.newBusinessRequest('Set up this business: Blue Door, bluedoor.com')?.site, 'https://bluedoor.com/');
  assert.ok(intake.newBusinessRequest('set up a new business'));
  assert.deepEqual(intake.adsQuestion('کمپین‌هام این ماه چطورن؟'), { meta: true, google: true, named: false, period: 'this_month' });
  assert.equal(intake.adsQuestion('کدوم کمپین‌های متا فعالن؟').google, false);
  for (const other of ['یه کمپین متا بساز', 'رتبه سایت تو گوگل چطوره؟', 'کمپین X رو متوقف کن', 'سلام']) assert.equal(intake.adsQuestion(other), null, other);

  // From chat: ask for what is missing, create on the answer, point the conversation at the new business.
  const folder = join(db.DATA_DIR, 'fresh-business'); await mkdir(folder, { recursive: true });
  const create = intake.businessStore.create;
  intake.businessStore.create = ({ name, site }: any) => {
    exec('INSERT INTO workspaces (id,name,site_url,cwd,settings,created_at) VALUES (?,?,?,?,?,?)', 'ws_fresh', name, site, folder, '{}', now());
    return workspace('ws_fresh');
  };
  try {
    const room = createRoom().id;
    const say = (text: string) => dispatchDirector({ body: { conversation_id: room, text } });
    assert.equal((await say('بیزینس جدید اضافه کن')).kind, 'portfolio');
    assert.match(roomFeed({ params: { room } }).recent.at(-1).text, /اسم کسب‌وکار/);
    const made = await say('کافه نمونه');
    assert.equal(made.focus, 'ws_fresh'); assert.equal(workspace('ws_fresh')!.name, 'کافه نمونه');
    assert.match(roomFeed({ params: { room } }).recent.map((m: any) => m.text).join('\n'), /«کافه نمونه» اضافه شد/);
    assert.deepEqual(roomFeed({ params: { room } }).scope, ['ws_fresh']);
    const again = await dispatchDirector({ body: { conversation_id: createRoom().id, text: 'یه بیزینس جدید اضافه کن به اسم «کافه نمونه»' } });
    assert.equal(again.focus, 'ws_fresh'); assert.equal(all("SELECT id FROM workspaces WHERE name = 'کافه نمونه'").length, 1);
  } finally { intake.businessStore.create = create; }
  ok('a business can be added from chat: it asks for the name, creates it once and continues in that business');

  const fresh = () => workspace('ws_fresh')!;
  const set = (settings: object) => exec("UPDATE workspaces SET settings = ? WHERE id = 'ws_fresh'", JSON.stringify(settings));
  assert.equal(intake.businessMap(fresh()).new_business, true);
  assert.match(intake.businessMap(fresh()).next_step, /website/);
  exec("UPDATE workspaces SET site_url = 'https://sample-cafe.com' WHERE id = 'ws_fresh'");
  assert.match(intake.businessMap(fresh()).next_step, /result matters most/);
  set({ goal: 'More bookings' });
  assert.match(intake.businessMap(fresh()).next_step, /Connect the first channel/);
  const unread = await intake.liveAdsEvidence('ws_fresh', 'کمپین‌های متا الان چطورن؟', () => assert.fail('nothing to read'));
  assert.equal(unread.connect, 'meta-ads'); assert.match(unread.text, /not connected/);

  // Signed in to Meta, no account chosen: the owner picks from the accounts this sign-in can open.
  set({ goal: 'More bookings', connectors: [fixtureConnector] });
  const { createHash: hash } = await import('node:crypto');
  const { metaConnector } = await import(SRV + 'project-connectors.ts');
  putKv('meta_connector_check_ws_fresh', { key: hash('sha256').update(JSON.stringify([folder, metaConnector(fresh())])).digest('hex'), status: 'connected', checked_at: now(),
    accounts: [{ id: 'act_12345', name: 'Used elsewhere', currency: 'AUD' }, { id: 'act_777', name: 'Cafe Berlin', currency: 'EUR', timezone: 'Europe/Berlin' }] });
  assert.equal(intake.businessMap(fresh()).channels.meta_ads, 'connected, no ad account chosen');
  assert.equal(intake.chooseMetaAccount('ws_fresh', 'حساب تبلیغاتی Somebody else (999)'), null);
  assert.equal(fresh().settings.meta_account_id, undefined);
  const chatId = createThread('ws_fresh', 'chatgpt');
  await sendDesk(chatId, 'حساب تبلیغاتی Cafe Berlin (777)');
  assert.equal(fresh().settings.meta_account_id, '777');
  assert.equal(fresh().settings.currency, 'EUR'); assert.equal(fresh().settings.ads_timezone, 'Europe/Berlin');
  assert.equal((await import(SRV + 'meta-access.ts')).projectMetaAccess('ws_fresh', folder).write, false, 'choosing an account never enables changes');
  assert.equal(intake.businessMap(fresh()).channels.meta_ads, 'ready');
  assert.match(intake.businessMap(fresh()).next_step, /first review/);
  intake.learnAccountFacts('ws_fresh', 'USD');
  assert.equal(fresh().settings.currency, 'EUR', 'a saved currency is never replaced');
  ok('a new business goes from empty to a chosen ad account, with currency and time zone from the account and changes still off');
}

// keeps running
const k = keepsRunning(ws.id);
assert.equal(typeof k.schedules.on, 'number'); assert.equal(k.schedules.on + k.schedules.off, one('SELECT COUNT(*) AS n FROM schedules WHERE workspace_id = ?', ws.id).n);
assert.equal(k.autostart, process.platform === 'win32' ? false : null, 'Windows Startup shortcuts apply only on Windows');
assert.equal(k.started_at, null, 'the scheduler was never started in this test');
ok('keeps running: schedule counts and the shortcut check (against a scratch folder)');

// the poller: one loop, handles what arrives, remembers where it got to, stops cleanly
const tg = await import(SRV + 'telegram.ts');
const TOKEN = '123456789:AAHk3n0tARealT0ken_abcdefghijklmnopqrstu'; const OWNER = 5550001;
let polls: any[] = []; let feed: any[][] = []; let sends: any[] = [];
tg._test.use({ timers: false, deps: { digest: async () => ({}), decide: () => {}, status: () => 'No one is working right now.' }, http: async (url: string, o: any) => {
  const method = url.split('/').pop()!; const p = JSON.parse(o.body ?? '{}');
  if (method === 'getUpdates') { polls.push(p); await new Promise((r) => setTimeout(r, 20)); return { status: 200, body: JSON.stringify({ ok: true, result: feed.shift() ?? [] }) }; }
  if (method === 'sendMessage') sends.push(p);
  return { status: 200, body: JSON.stringify({ ok: true, result: method === 'getMe' ? { username: 'b', first_name: 'B' } : { message_id: 1 } }) }; } });
await tg.saveToken(TOKEN);
feed = [[{ update_id: 7, message: { message_id: 1, chat: { id: OWNER, type: 'private', first_name: 'Reza' }, from: { id: OWNER }, text: '/start' } }]];
await tg.linkChat(); // starts the poller
tg.startPolling(); tg.startPolling(); // a second start must not make a second loop
feed = [[{ update_id: 8, message: { message_id: 2, chat: { id: OWNER, type: 'private' }, from: { id: OWNER }, text: '/status' } }]];
await new Promise((r) => setTimeout(r, 150));
assert.ok(sends.some((m) => m.text === 'No one is working right now.')); assert.equal(kvGet('telegram', {} as any).offset, 9);
const steady = polls.length; assert.ok(polls.every((p) => p.timeout === 25 || p.timeout === 0)); assert.ok(polls.slice(2).every((p) => p.offset === 9), 'it asks only for what is new');
const perLoop = (await (async () => { const a = polls.length; await new Promise((r) => setTimeout(r, 100)); return polls.length - a; })());
assert.ok(perLoop <= 6, `one loop only (saw ${perLoop} polls in 100 ms at 20 ms each)`);
tg.stopPolling(); await new Promise((r) => setTimeout(r, 60)); const stopped = polls.length; await new Promise((r) => setTimeout(r, 120));
assert.equal(polls.length, stopped, 'no poll after stop'); assert.equal(tg.telegramStatus().listening, false);
tg.unlinkTelegram();
ok(`poller: single loop (${steady} polls so far), handles a command, keeps its place, stops cleanly`);

console.log(`\n${n} groups passed`);
process.exit(0);
