// Features 1-4, the parts with no network: tool limits, model plan, consultation limits, catch-up planning.
import assert from 'node:assert/strict';
import { deskDestination as deskTarget } from '../shared/desk-routing.ts';
const SRV = new URL('../server/', import.meta.url).href;
const { decide } = await import(SRV + 'policy.ts');
const { AGENTS, PIPELINES, RETIRED_AGENTS, agentById, pipelineById, taskAgent, methodOwner } = await import(SRV + 'registry.ts');
const cap = await import(SRV + 'capabilities.ts');
const { askColleague, newConsultState, CONSULT_MAX_PER_RUN } = await import(SRV + 'consult.ts');
const sd = await import(SRV + 'schedule-due.ts');
const { composioHelpRequest, credentialSetup, quickSetup } = await import(SRV + 'connection-setup.ts');
const { codexActivity } = await import(SRV + 'codex-desk.ts');
let n = 0; const ok = (name: string) => { n++; console.log('ok  ', name); };
const cwd = process.platform === 'win32' ? 'F:/Acme' : '/srv/Acme';

const businesses = [{ id: 'one', name: 'First Business' }, { id: 'two', name: 'فروشگاه دوم' }];
assert.deepEqual(deskTarget('@ first  business: status', 'two', businesses), { business: businesses[0], matches: [businesses[0]], text: 'status', issue: null });
assert.deepEqual(deskTarget('@فروشگاه دوم: وضعیت', 'one', businesses), { business: businesses[1], matches: [businesses[1]], text: 'وضعیت', issue: null });
assert.equal(deskTarget('@Missing: status', 'one', businesses).issue, 'unknown');
assert.equal(deskTarget('@First Business: status', 'one', [...businesses, { id: 'three', name: 'First Business' }]).issue, 'ambiguous');
assert.equal(deskTarget('contact hello@example.com', 'two', businesses).business?.id, 'two');
assert.equal(deskTarget('برای فروشگاه دوم وضعیت را بگو', '', businesses).business?.id, 'two');
assert.equal(deskTarget('Give me the status for First Business', '', businesses).business?.id, 'one');
assert.equal(deskTarget('Compare First Business and فروشگاه دوم', '', businesses).issue, 'ambiguous');
assert.equal(deskTarget('وضعیت کار را بگو', '', businesses).issue, 'missing');
const spokenBusinesses = [{ id: 'one', name: 'BQ' }, { id: 'two', name: '6fitto' }, { id: 'three', name: 'Kiteless Flooring and More', aliases: ['کی لس'] }];
assert.equal(deskTarget('سیکس فیت تو چطوره', '', spokenBusinesses).business?.id, 'two');
assert.equal(deskTarget('برای کی‌لس وضعیت را بگو', '', spokenBusinesses).business?.id, 'three');
assert.equal(deskTarget('برای کِی لس وضعیت را بگو', '', spokenBusinesses).business?.id, 'three');
ok('Director message targeting accepts exact English and Persian business names and rejects ambiguous or unknown destinations');

assert.deepEqual(codexActivity({ type: 'item.completed', item: { type: 'web_search', id: 'search-1', action: { query: 'lighting ads' } } }),
  { key: 'search:search-1:true', text: 'Web search completed', detail: 'lighting ads' });
assert.equal(codexActivity({ type: 'item.completed', item: { type: 'reasoning', text: 'internal or raw provider output' } }), null);
assert.deepEqual(codexActivity({ type: 'item.completed', item: { type: 'image_generation', id: 'image-1', saved_path: 'private' } }),
  { key: 'image:image-1:true', text: 'Image tool returned a result' });

// ───────── 1. tool limits
assert.equal(new Set(AGENTS.map(agent => agent.id)).size, AGENTS.length);
assert.equal(AGENTS.length,11);
assert.equal(PIPELINES.length,28);
assert.deepEqual([taskAgent('cmo','growth-plan').role,taskAgent('cmo','cmo-review').role,taskAgent('cmo','cmo-review').skills.includes('offer-design')],['specialist','cmo',false]);
for(const p of PIPELINES) {
  assert.ok(p.steps.length<=2);
  if(p.steps.length===2){
    assert.equal(agentById(p.steps[0]).role,'specialist');
    assert.equal(agentById(p.steps[1]).role,'manager');
    assert.equal(agentById(p.steps[1]).dept,p.dept);
  }
}
assert.ok(!taskAgent('meta-builder','meta-clone').tools.connectors.includes('treg'));
assert.ok(taskAgent('meta-builder','meta-build').tools.connectors.includes('treg'));
assert.deepEqual(taskAgent('meta-builder','meta-creative').tools.connectors,[]);
assert.ok(taskAgent('seo-onpage-auditor','seo-content').skills.includes('marketing-copy-and-review'));
assert.ok(!taskAgent('seo-onpage-auditor','seo-pulse').tools.write);
for (const gone of ['creative-director', 'creative-scout', 'creative-concept', 'creative-designer', 'creative-lead', 'creative-intake']) assert.equal(agentById(gone), undefined, gone);
assert.equal(AGENTS.some(agent => agent.dept === 'creative'), false);
assert.equal(RETIRED_AGENTS['creative-intake'].now, 'meta-builder');
assert.equal(RETIRED_AGENTS['creative-lead'].now, undefined);
assert.equal(pipelineById('creative-create'), undefined);
assert.ok(pipelineById('meta-creative').steps.includes('meta-builder'));
for(const id of ['meta','gads']){
  const builder=id+'-builder';
  assert.equal(agentById(id+'-copywriter'),undefined);
  assert.equal(RETIRED_AGENTS[id+'-copywriter'].now,builder);
  for(const skill of ['paid-campaign-planning','ad-asset-review','marketing-copy-and-review'])
    assert.ok(agentById(builder).skills.includes(skill));
  assert.ok(agentById(builder).production?.includes('headline'));
  assert.deepEqual(pipelineById(id+'-build').steps,[builder,id+'-manager']);
  assert.deepEqual(pipelineById(id+'-clone').steps,[builder,id+'-manager']);
}
assert.equal(agentById('seo-technical-auditor'),undefined);
assert.equal(RETIRED_AGENTS['seo-technical-auditor'].now,'seo-onpage-auditor');
assert.deepEqual(pipelineById('seo-audit').steps,['seo-onpage-auditor','seo-manager']);
for (const a of AGENTS) { assert.ok(a.tools && Array.isArray(a.tools.connectors), a.id); assert.ok(a.kind, a.id); }
assert.equal(new Set(PIPELINES.map(p=>p.id)).size,PIPELINES.length);
for(const p of PIPELINES) {
  assert.ok(p.steps.length && p.steps.every(id=>agentById(id) && id!=='executor'),p.id);
  if (/-(build|clone|review|add-ads)$/.test(p.id) && ['meta','google'].includes(p.dept))
    assert.equal(agentById(p.steps.at(-1)!)?.role,'manager');
}
for(const agent of AGENTS) {
  assert.ok(agent.skills.includes('delivery-quality') && agent.skills.length>=2,agent.id);
  assert.equal(new Set(agent.skills).size,agent.skills.length);
  if(agent.id!=='executor') assert.ok(PIPELINES.some(p=>p.steps.includes(agent.id)),agent.id);
}
const {campaignStartProblem}=await import(SRV+'fields.ts');
const checkBriefStart = (cfg:any) => campaignStartProblem({id:'meta-build',dept:'meta'},{platform:'meta',status:'draft'},
  {promoting:'Test',objective:'Leads',landing_url:'https://example.test',daily_budget:30,...cfg},40);
assert.equal(checkBriefStart({}),null);
for(const invalid of [{daily_budget:41},{daily_budget:0},{promoting:'   '},{landing_url:'missing'},{start_date:'2026-02-31'},{start_date:'2026-05-01',end_date:'2026-04-30'}])
  assert.ok(checkBriefStart(invalid));
ok('registered agents have unique IDs, tools and kind');
const methodsFor=(id:string)=>taskAgent(methodOwner(id),undefined,id+'/fixture');
const ctx = (id: string, mode: any = 'work', extra: any = {}) => ({ mode, cwd, connectors: ['keyword-data'], tools: methodsFor(id).tools, guardrails: {}, ...extra });
let d = decide('mcp__meta-ads__ads_get_ad_entities', {}, ctx('asset-producer'));
assert.equal(d.allow, false); assert.match(d.reason, /Meta Ads.*not part of this role/); assert.match(d.reason, /ask_colleague/);
ok('an asset reviewer calling meta-ads is refused, with the limit named and ask_colleague suggested');
d = decide('mcp__google-ads__search_search', {}, ctx('meta-optimiser'));
assert.equal(d.allow, false); assert.match(d.reason, /Google Ads.*not part of this role/); assert.match(d.reason, /ask_colleague/);
assert.equal(decide('mcp__meta-ads__ads_get_ad_entities', {}, ctx('meta-optimiser')).allow, true);
ok('a Meta analyst calling google-ads is refused; its own meta-ads read is allowed');
d = decide('Bash', { command: 'python count.py' }, ctx('meta-strategist'));
assert.equal(d.allow, false); assert.match(d.reason, /Running scripts is not part of this role/); assert.match(d.reason, /ask_colleague/);
assert.equal(decide('Bash', { command: 'python count.py' }, ctx('asset-producer')).allow, true);
ok('an agent without scripts calling Bash is refused; one with scripts is allowed');
assert.equal(decide('Write', { file_path: cwd + '/outputs/ads/x.md' }, ctx('meta-manager')).allow, false);
assert.equal(decide('Write', { file_path: cwd + '/outputs/ads/x.md' }, ctx('asset-producer')).allow, true);
assert.equal(decide('Write', { file_path: cwd + '/knowledge/x.md' }, ctx('asset-producer')).allow, false); // the old folder rule still applies
assert.equal(decide('WebFetch', { url: 'https://example.com' }, ctx('meta-builder')).allow, false);
assert.equal(decide('WebFetch', { url: 'https://example.com' }, ctx('seo-manager')).allow, true);
assert.equal(decide('Read', { file_path: cwd + '/knowledge/x.md' }, ctx('meta-builder')).allow, true);
assert.equal(decide('Read', { file_path: cwd + '/secrets/x.json' }, ctx('executor', 'execute')).allow, false);
{
  // A real folder with credentials in it: no tool, starting folder, pattern or link may reach them.
  const { mkdirSync, symlinkSync, writeFileSync } = await import('node:fs'); const { join } = await import('node:path');
  const { DATA_DIR, SECRETS_DIR } = await import('../server/db.ts');
  const client = join(DATA_DIR, 'client'), other = join(DATA_DIR, 'other-client'), scope = { ...ctx('asset-producer'), cwd: client };
  for (const dir of ['knowledge', 'secrets', 'outputs']) mkdirSync(join(client, dir), { recursive: true });
  mkdirSync(join(other, 'knowledge'), { recursive: true }); writeFileSync(join(client, 'secrets', 'token.json'), '{}'); writeFileSync(join(client, 'knowledge', 'offer.md'), 'offer');
  const may = (tool: string, input: any) => decide(tool, input, scope).allow;
  for (const [tool, input] of [['Read', { file_path: join(client, 'knowledge', 'offer.md') }], ['Read', { file_path: 'knowledge/offer.md' }], ['Glob', { pattern: 'knowledge/**/*.md' }], ['Glob', { pattern: '**/*.md', path: client }],
    ['Grep', { pattern: 'token', path: join(client, 'knowledge') }], ['Grep', { pattern: 'secrets/', path: 'knowledge' }], ['Read', { file_path: join(DATA_DIR, 'work', 'run_1', 'gsc.csv') }], ['Read', { file_path: '/home/me/.claude/projects/x/y/tool-results/long.txt' }],
    ['Write', { file_path: join(client, 'outputs', 'x.md') }], ['Write', { file_path: join(DATA_DIR, 'work', 'run_1', 'x.md') }]] as const) assert.equal(may(tool, input), true, tool + JSON.stringify(input));
  for (const [tool, input] of [['Grep', { pattern: '.', path: join(client, 'secrets') }], ['Grep', { pattern: '.', path: client }], ['Grep', { pattern: '.' }], ['Grep', { pattern: '.', path: DATA_DIR }], ['Grep', { pattern: '.', path: SECRETS_DIR }],
    ['Grep', { pattern: '.', path: join(client, 'knowledge'), glob: 'secrets/**' }], ['Glob', { pattern: 'secrets/*', path: client }], ['Glob', { pattern: '../other-client/**' }], ['Glob', { pattern: join(other, '**') }],
    ['Read', { file_path: join(other, 'knowledge', 'x.md') }], ['Read', { file_path: 'knowledge/../secrets/token.json' }], ['Read', { file_path: join(DATA_DIR, 'agency.db') }], ['Read', { file_path: join(client, '.env') }], ['Read', { file_path: '~/notes.md' }],
    ['Write', { file_path: join(DATA_DIR, 'agency.db') }], ['Write', { file_path: join(client, 'outputs', '..', 'secrets', 'x.json') }]] as const) assert.equal(may(tool, input), false, tool + JSON.stringify(input));
  symlinkSync(join(client, 'secrets'), join(client, 'knowledge', 'linked'), 'junction'); symlinkSync(other, join(client, 'outputs', 'linked'), 'junction');
  assert.equal(may('Read', { file_path: 'knowledge/linked/token.json' }), false); assert.equal(may('Grep', { pattern: '.', path: 'knowledge/linked' }), false); assert.equal(may('Write', { file_path: join(client, 'outputs', 'linked', 'x.md') }), false);
  assert.equal(decide('Bash', { command: 'cd secrets && cat *' }, scope).allow, false);
}
assert.equal(decide('mcp__agency__propose_action', {}, ctx('asset-producer')).allow, true);
assert.equal(decide('mcp__keyword-data__search_terms', {}, ctx('asset-producer')).allow, false); // an added connector, not in a writer's list
assert.equal(decide('mcp__keyword-data__search_terms', {}, ctx('seo-gsc-analyst')).allow, true);
assert.equal(decide('mcp__keyword-data__create_list', {}, ctx('seo-gsc-analyst')).allow, false); // still read-only
assert.equal(decide('mcp__chrome-devtools__navigate_page', {}, ctx('seo-onpage-auditor')).allow, true);
assert.equal(decide('mcp__chrome-devtools__click', {}, ctx('seo-onpage-auditor')).allow, false);
assert.equal(decide('mcp__chrome-devtools__navigate_page', {}, ctx('meta-manager')).allow, false);
assert.equal(decide('mcp__rem__reverse_engineer_marketing', {}, ctx('meta-manager')).allow, false);
ok('files, web, browser, added connectors: inside the list allowed, outside refused, old rules intact');
// the limit never opens a write: a role with meta-ads in its list is still read-only in work mode
assert.equal(decide('mcp__meta-ads__ads_update_campaign', {}, ctx('meta-optimiser')).allow, false);
assert.equal(decide('mcp__meta-ads__ads_create_campaign', { status: 'ACTIVE' }, ctx('meta-builder')).allow, false);
ok('work mode stays read-only on Meta Ads whatever the list says');

const composio = ctx('ops-integrations', 'work', { connectors: ['composio'] });
assert.equal(decide('mcp__composio__METAADS_GET_INSIGHTS', {}, composio).allow, true);
assert.equal(decide('mcp__composio__GOOGLEADS_SEARCH_GAQL', { query: 'SELECT customer.id FROM customer' }, composio).allow, true);
assert.equal(decide('mcp__composio__GOOGLEADS_SEARCH_GAQL', { query: 'UPDATE campaign' }, composio).allow, false);
assert.equal(decide('mcp__composio__GOOGLEADS_SEARCH_GAQL', { query: 'SELECT customer.id FROM customer' }, ctx('meta-builder', 'work', { connectors: ['composio'] })).allow, false);
assert.equal(decide('mcp__google-ads__mutate_campaign', {}, ctx('gads-builder')).allow, false);
assert.equal(decide('mcp__composio__COMPOSIO_MULTI_EXECUTE_TOOL', {}, composio).allow, false);
assert.equal(decide('mcp__composio__METAADS_UPDATE_CAMPAIGN', {}, composio).allow, false);
assert.equal(decide('mcp__composio__METAADS_GET_INSIGHTS', {}, ctx('seo-article-writer', 'work', { connectors: ['composio'] })).allow, false);
ok('Composio tools are limited to the workspace’s approved read operations and eligible roles');

const trackingPage = 'https://example.com/quote';
const tracking = ctx('ops-integrations', 'work', { trackingPage });
assert.equal(decide('mcp__chrome-devtools__new_page', { url: trackingPage }, tracking).allow, true);
assert.equal(decide('mcp__chrome-devtools__new_page', { url: 'https://other.example/quote' }, tracking).allow, false);
assert.equal(decide('mcp__chrome-devtools__evaluate_script', {}, tracking).allow, false);
assert.equal(decide('mcp__chrome-devtools__select_page', {}, tracking).allow, false);
ok('browser event review is scoped to opening its workspace page and reading requests');
assert.equal(quickSetup('می‌خواهم GA4 را وصل کنم')?.target, 'ga4');
assert.equal(quickSetup('Connect Search Console')?.target, 'gsc');
// Questions about results go to the Director, not to the connection card.
for (const text of ['کدوم کلمه‌ها توی گوگل ادز پول سوزوندن؟ چه کار کنیم', 'چرا هزینه لید گوگل ادز بالا رفته؟', 'why did Google Ads conversions drop?',
  'چرا کمپین‌های فعال گوگل ادز لید نمیارن؟', 'Which Google Ads landing page link is broken and how do we fix it?', 'تبلیغ گوگل ادز به صفحه فرود وصل بشه بهتره یا فرم؟']) {
  assert.equal(composioHelpRequest(text), null, text); assert.equal(quickSetup(text), null, text);
}
for (const text of ['گوگل ادز وصله؟', 'چرا گوگل ادز وصل نمیشه؟', 'how do I connect Google Ads?']) assert.equal(composioHelpRequest(text)?.toolkit, 'googleads', text);
for (const text of ['این بیزینس رو راه‌اندازی کن', 'Set up this business', 'set up our company']) assert.equal(quickSetup(text)?.target, 'directory', text);
assert.notEqual(quickSetup('برای این بیزینس یه کمپین راه‌اندازی کن')?.target, 'directory');
for (const text of ['Latest reports', 'آخرین گزارش‌ها']) assert.equal(quickSetup(text)?.target, 'reports', text);
assert.equal(quickSetup('کمپوزیو رو وصل کن')?.target, 'composio');
assert.equal(quickSetup('گوگل درایو رو وصل کن')?.toolkit, 'googledrive');
assert.equal(quickSetup('Connect Google Sheets')?.toolkit, 'googlesheets');
assert.equal(quickSetup('گوگل ادز و سرچ کنسول و گوگل درایو رو وصل کن')?.target, 'composio');
assert.equal(quickSetup('Connect Google Ads and Meta Ads')?.target, 'directory');
assert.equal(quickSetup('برای کسب و کار جیمینای را وصل کن')?.target, 'gemini');
assert.equal(quickSetup('Connect OpenRouter')?.target, 'openrouter');
assert.equal(quickSetup('Set up a Custom API')?.target, 'custom');
assert.equal(quickSetup('Pending approvals')?.target, 'approvals');
assert.equal(quickSetup('Show latest reports')?.target, 'reports');
assert.equal(quickSetup('آزمایش همهٔ اتصال‌ها')?.target, 'check');
assert.equal(credentialSetup('sk-ant-' + 'fixture'.repeat(6)), 'claude');
assert.equal(credentialSetup('Connect a Custom API with api_key = ' + 'fixture'.repeat(6)), 'custom');
assert.equal(credentialSetup('Where do I enter an API key?'), null);
assert.equal(quickSetup('Review recent Meta Ads spend'), null);
assert.equal(quickSetup('Set up a Meta Ads campaign'), null);
ok('clear connection requests open a local setup control immediately in English and Persian');

// the executor in execute mode: identical decisions with and without a tools list (i.e. exactly as before)
const exA = { mode: 'execute', cwd, action: { platform: 'meta', type: 'create_campaign_structure' }, guardrails: { max_daily_budget: 100 }, connectors: ['keyword-data'] };
const exB = { ...exA, tools: agentById('executor').tools };
const exNone = { ...exA, tools: { connectors: [] } }; // even an empty list changes nothing in execute mode
const cases: [string, any][] = [
  ['mcp__meta-ads__ads_create_campaign', { name: 'x' }], ['mcp__meta-ads__ads_create_campaign', { status: 'ACTIVE' }], ['mcp__meta-ads__ads_update_ad_set', { daily_budget: 20000 }],
  ['mcp__meta-ads__ads_update_ad_set', { daily_budget: 5000 }], ['mcp__meta-ads__ads_delete_ad', {}], ['mcp__meta-ads__ads_activate_ad', {}], ['mcp__meta-ads__ads_get_ad_entities', {}],
  ['mcp__google-ads__search_search', {}], ['mcp__chrome-devtools__click', {}], ['mcp__chrome-devtools__take_snapshot', {}], ['mcp__rem__x', {}], ['mcp__keyword-data__get_x', {}], ['mcp__keyword-data__create_x', {}],
  ['mcp__make__scenario_run', {}], ['Bash', { command: 'ls' }], ['Bash', { command: 'curl -X POST https://x' }], ['Write', { file_path: cwd + '/outputs/x.md' }], ['Write', { file_path: cwd + '/x.md' }],
  ['Read', { file_path: 'a.md' }], ['Read', { file_path: 'secrets/google.json' }], ['WebFetch', {}], ['WebSearch', {}], ['Skill', {}], ['BashOutput', {}], ['AskUserQuestion', {}], ['Nope', {}]];
for (const [tool, input] of cases) {
  const a = decide(tool, input, exA), b = decide(tool, input, exB), c = decide(tool, input, exNone);
  assert.deepEqual(b, a, tool); assert.deepEqual(c, a, tool);
}
assert.deepEqual(decide('mcp__meta-ads__ads_create_campaign', { name: 'x' }, exB), { allow: true, updatedInput: { name: 'x', status: 'PAUSED' } });
assert.equal(decide('mcp__meta-ads__ads_delete_ad', {}, exB).allow, false);
ok(`executor in execute mode: ${cases.length} decisions identical with and without a tools list`);
// the Desk and the planner pass no list: unchanged
for (const [tool, input] of cases) assert.deepEqual(decide(tool, input, { mode: 'work', cwd, connectors: ['keyword-data'] }), decide(tool, input, { mode: 'work', cwd, connectors: ['keyword-data'], tools: null }), tool);
assert.equal(decide('Bash', { command: 'ls' }, { mode: 'work', cwd }).allow, true);
ok('no tools list (Desk, planner): unchanged');
// consult mode: never files or scripts, even for a role that has them
assert.equal(decide('Bash', { command: 'ls' }, ctx('asset-producer', 'consult')).allow, false);
assert.equal(decide('Write', { file_path: cwd + '/outputs/x.md' }, ctx('asset-producer', 'consult')).allow, false);
assert.equal(decide('mcp__meta-ads__ads_update_campaign', {}, ctx('meta-optimiser', 'consult')).allow, false);
ok('consult mode: no files, no scripts, no writes');

assert.deepEqual(cap.builtinTools(agentById('meta-manager').tools), ['Read', 'Glob', 'Grep', 'Bash', 'WebFetch', 'WebSearch', 'ToolSearch']);
assert.deepEqual(cap.builtinTools(methodsFor('asset-producer').tools), ['Read', 'Glob', 'Grep', 'Write', 'Edit', 'Bash', 'ToolSearch']);
const hidden = cap.hiddenServers(methodsFor('asset-producer').tools, ['plugin:make-skills:make', 'markitdown', 'meta-ads', 'chrome-devtools', 'google-ads', 'claude.ai Claude Docs', 'keyword-data'], ['keyword-data']);
assert.deepEqual(hidden.sort(), ['mcp__chrome-devtools', 'mcp__claude_ai_Claude_Docs', 'mcp__google-ads', 'mcp__meta-ads', 'mcp__plugin_make-skills_make'].sort());
assert.deepEqual(cap.hiddenServers(methodsFor('meta-optimiser').tools, ['meta-ads', 'google-ads', 'chrome-devtools'], []).sort(), ['mcp__chrome-devtools', 'mcp__google-ads']);
ok('built-in tool lists and hidden servers');
console.log('     e.g.', cap.describeTools(methodsFor('seo-content-strategist').tools));
console.log('     e.g.', cap.describeTools(methodsFor('asset-producer').tools));
console.log('     e.g.', cap.describeTools(agentById('ops-integrations').tools));

// ───────── 2. model plan
const m = (id: string, plan: any, agentModel?: any, wsModel?: any) => cap.modelFor(agentById(id), plan, agentModel, wsModel);
// "Best everywhere" must equal the old line: cfg.model || default_model || (light ? 'sonnet' : account default)
for (const a of AGENTS) for (const am of [null, 'opus']) for (const wm of [null, 'claude-x']) {
  const old = am || wm || (['ops-integrations', 'asset-producer'].includes(a.id) ? 'sonnet' : null);
  assert.equal(cap.modelFor(a, undefined, am, wm).model, old, `${a.id} ${am} ${wm}`); assert.equal(cap.modelFor(a, 'best', am, wm).model, old);
}
ok('Best everywhere (and no plan set) preserves the behaviour before plans');
const strongBalanced = ['report-analyst','reporter','cmo', 'meta-manager', 'gads-manager', 'seo-manager', 'meta-optimiser', 'gads-optimiser', 'meta-strategist', 'gads-keyword-strategist', 'seo-content-strategist', 'seo-gsc-analyst', 'seo-offpage-auditor'];
for (const a of AGENTS) assert.equal(m(a.id, 'balanced').model, strongBalanced.includes(a.id) ? null : 'sonnet', a.id);
ok('Balanced: managers, CMO, leads, strategists, analysts strongest; the rest sonnet');
const strongSaver = ['cmo', 'meta-manager', 'gads-manager', 'seo-manager'];
for (const a of AGENTS) assert.equal(m(a.id, 'saver').model, strongSaver.includes(a.id) ? null : ['ops-integrations', 'asset-producer'].includes(a.id) ? 'haiku' : 'sonnet', a.id);
ok('Saver: managers and CMO strongest; light roles haiku; the rest sonnet');
assert.deepEqual(m('ops-integrations', 'saver', 'opus'), { model: 'opus', tier: 'custom', source: 'agent' });
assert.equal(m('meta-manager', 'saver', null, 'claude-x').model, 'claude-x'); assert.equal(m('meta-builder', 'saver', null, 'claude-x').model, 'sonnet');
assert.equal(m('meta-manager', 'balanced', null, 'claude-x').model, 'claude-x'); assert.equal(m('ops-integrations', 'balanced', null, 'claude-x').model, 'sonnet');
ok('a model set on the agent always wins; a workspace default replaces "strongest" only');
console.log('     e.g.', cap.modelLine(m('cmo', 'best'), 'best')); console.log('     e.g.', cap.modelLine(m('seo-onpage-auditor', 'balanced'), 'balanced'));

// ───────── 3. consultation limits (stubbed runner)
let calls: any[] = [];
const run = async (o: any) => { calls.push(o); await new Promise((r) => setTimeout(r, 5)); return { runId: `run_${calls.length}`, ok: true, answer: `answer ${calls.length} from ${o.agentId}` }; };
const base = () => ({ state: newConsultState(), mode: 'work', askerId: 'meta-builder', agents: AGENTS, run });
let b: any = base();
let r = await askColleague({ ...b, agentId: 'seo-onpage-auditor', question: 'Which hooks are proven for hybrid flooring?', why: 'To choose the angles.' });
assert.equal(r.answer, 'answer 1 from seo-onpage-auditor'); assert.equal(r.left, 1); assert.equal(r.reused, false);
r = await askColleague({ ...b, agentId: 'seo-onpage-auditor', question: '  which hooks are PROVEN for hybrid   flooring? ', why: 'again' });
assert.equal(r.reused, true); assert.equal(r.answer, 'answer 1 from seo-onpage-auditor'); assert.equal(calls.length, 1); assert.equal(r.left, 1);
ok('the same question to the same colleague is answered from the first answer and not counted');
r = await askColleague({ ...b, agentId: 'gads-manager', question: 'Which hooks are proven for hybrid flooring?', why: 'x is needed' });
assert.equal(calls.length, 2); assert.equal(r.left, 0);
await assert.rejects(() => askColleague({ ...b, agentId: 'gads-builder', question: 'What did the last review conclude?', why: 'needed for the plan' }), /may ask 2 questions/);
assert.equal(calls.length, 2); assert.equal(CONSULT_MAX_PER_RUN, 2);
r = await askColleague({ ...b, agentId: 'seo-onpage-auditor', question: 'Which hooks are proven for hybrid flooring?', why: 'still free' }); assert.equal(r.reused, true);
ok('2 questions per run; the third is refused; a repeat is still answered');
b = base(); calls = [];
await assert.rejects(() => askColleague({ ...b, agentId: 'meta-builder', question: 'What do I think about this plan?', why: 'curious about it' }), /cannot ask yourself/);
await assert.rejects(() => askColleague({ ...b, agentId: 'executor', question: 'Can you apply this change for me?', why: 'to be quicker' }), /does not answer questions/);
await assert.rejects(() => askColleague({ ...b, agentId: 'ops-integrations', question: 'Is the Meta connection working now?', why: 'to be sure' }), /does not answer questions/);
await assert.rejects(() => askColleague({ ...b, agentId: 'nobody', question: 'Is the Meta connection working now?', why: 'to be sure' }), /not on the team/);
await assert.rejects(() => askColleague({ ...b, mode: 'consult', agentId: 'seo-onpage-auditor', question: 'Is the Meta connection working now?', why: 'to be sure' }), /cannot ask anyone else/);
await assert.rejects(() => askColleague({ ...b, mode: 'execute', agentId: 'seo-onpage-auditor', question: 'Is the Meta connection working now?', why: 'to be sure' }), /only available while doing a job/);
await assert.rejects(() => askColleague({ ...b, isOff: (id: string) => id === 'seo-onpage-auditor', agentId: 'seo-onpage-auditor', question: 'Is the Meta connection working now?', why: 'to be sure' }), /switched off/);
assert.equal(calls.length, 0); assert.equal(b.state.started, 0);
ok('cannot ask itself, the executor, an operator, a stranger, from a consultation, from execute mode, or a switched-off colleague; none is counted');
// two questions sent in the same turn run one after the other, never together
b = base(); calls = []; let open = 0, maxOpen = 0;
b.run = async (o: any) => { open++; maxOpen = Math.max(maxOpen, open); await new Promise((r) => setTimeout(r, 20)); open--; return { runId: 'r', ok: true, answer: o.agentId }; };
const both = await Promise.all([askColleague({ ...b, agentId: 'seo-onpage-auditor', question: 'First question about hooks?', why: 'needed now' }), askColleague({ ...b, agentId: 'seo-manager', question: 'Second question about pages?', why: 'needed now' }),
  askColleague({ ...b, agentId: 'seo-onpage-auditor', question: 'first question about hooks?', why: 'duplicate in the same turn' })]);
assert.equal(maxOpen, 1); assert.deepEqual(both.map((x: any) => x.answer), ['seo-onpage-auditor', 'seo-manager', 'seo-onpage-auditor']); assert.equal(both[2].reused, true);
ok('questions from one run are answered one at a time; a duplicate in the same turn reuses the answer in flight');
b = base(); b.run = async () => { throw new Error('boom'); };
r = await askColleague({ ...b, agentId: 'seo-onpage-auditor', question: 'Will this fail as expected?', why: 'testing a failure' });
assert.equal(r.ok, false); assert.match(r.answer, /could not answer: boom.*Do not guess/); assert.equal(r.left, 1);
ok('a failed consultation returns a plain message and still counts');

// ───────── 4. catch-up planning with fixed clocks (local time)
const at = (y: number, mo: number, dd: number, h = 0, mi = 0) => new Date(y, mo - 1, dd, h, mi, 0, 0);
const iso = (x: Date) => x.toISOString();
assert.equal(sd.nextRun(1, '06:30', null, at(2026, 11, 17, 5, 0).getTime()), iso(at(2026, 11, 17, 6, 30)));
assert.equal(sd.nextRun(1, '06:30', null, at(2026, 11, 17, 9, 0).getTime()), iso(at(2026, 11, 18, 6, 30)));
assert.equal(sd.nextRun(3, '06:30', iso(at(2026, 11, 17, 9, 0)), at(2026, 11, 17, 9, 0).getTime()), iso(at(2026, 11, 20, 6, 30)));
assert.equal(sd.nextRun(1, '06:30', iso(at(2026, 11, 10, 6, 30)), at(2026, 11, 17, 9, 0).getTime()), iso(at(2026, 11, 18, 6, 30)));
// 17 November 2026 is a Tuesday. A Monday job waits for Monday, repeats on Monday, and returns to it after a late Tuesday run.
assert.equal(sd.nextRun(7, '09:00', null, at(2026, 11, 17, 9, 0).getTime(), 1), iso(at(2026, 11, 23, 9, 0)));
assert.equal(sd.nextRun(7, '09:00', iso(at(2026, 11, 23, 9, 0)), at(2026, 11, 23, 9, 1).getTime(), 1), iso(at(2026, 11, 30, 9, 0)));
assert.equal(sd.nextRun(7, '09:00', iso(at(2026, 11, 24, 11, 0)), at(2026, 11, 24, 11, 0).getTime(), 1), iso(at(2026, 11, 30, 9, 0)));
assert.equal(sd.nextRun(14, '09:00', iso(at(2026, 11, 23, 9, 0)), at(2026, 11, 23, 9, 1).getTime(), 1), iso(at(2026, 12, 7, 9, 0)));
ok('nextRun with a fixed clock');
const row = (id: string, o: any = {}) => ({ id, enabled: 1, every_days: 1, at_time: '06:30', next_run_at: iso(at(2026, 11, 17, 6, 30)), last_ran_at: iso(at(2026, 11, 16, 6, 30)), busy: false, ...o });
const fresh = () => ({ started: 0, lastAt: null as number | null });
const plan = (nowD: Date, rows: any[], st = fresh()) => sd.planTick(nowD.getTime(), rows, st).map((p: any) => `${p.id}:${p.do}`);
assert.deepEqual(plan(at(2026, 11, 17, 6, 29), [row('a')]), []);
assert.deepEqual(plan(at(2026, 11, 17, 6, 30), [row('a')]), ['a:run']);
assert.deepEqual(plan(at(2026, 11, 17, 6, 34), [row('a')]), ['a:run']);
assert.deepEqual(plan(at(2026, 11, 17, 9, 0), [row('a')]), ['a:catch-up']);
ok('on time = run; time passed while off = catch-up; not yet due = nothing');
assert.deepEqual(plan(at(2026, 11, 17, 9, 0), [row('a', { enabled: 0 })]), []);
assert.deepEqual(plan(at(2026, 11, 17, 9, 0), [row('a', { next_run_at: null })]), []);
ok('a switched-off schedule is never started');
assert.deepEqual(plan(at(2026, 11, 17, 9, 0), [row('a', { busy: true })]), ['a:replan']);
assert.deepEqual(plan(at(2026, 11, 17, 6, 30), [row('a', { busy: true })]), ['a:replan']);
ok('a cycle that is already running is not started');
assert.deepEqual(plan(at(2026, 11, 17, 9, 0), [row('a', { last_ran_at: iso(at(2026, 11, 17, 1, 0)) })]), ['a:replan']); // ran 8 hours ago (by hand)
assert.deepEqual(plan(at(2026, 11, 17, 9, 0), [row('a', { last_ran_at: iso(at(2026, 11, 16, 9, 10)) })]), ['a:catch-up']); // caught up yesterday 09:10, computer on at 09:00 today
assert.deepEqual(plan(at(2026, 11, 17, 9, 0), [row('a', { every_days: 3, last_ran_at: iso(at(2026, 11, 15, 9, 0)) })]), ['a:replan']); // 3-day cycle ran 2 days ago
assert.deepEqual(plan(at(2026, 11, 17, 9, 0), [row('a', { every_days: 3, last_ran_at: iso(at(2026, 11, 14, 9, 10)) })]), ['a:catch-up']);
assert.deepEqual(plan(at(2026, 11, 17, 9, 0), [row('a', { last_ran_at: null })]), ['a:catch-up']);
ok('a cycle that ran within its interval is not caught up');
const five = ['a', 'b', 'c', 'd', 'e'].map((id, i) => row(id, { next_run_at: iso(at(2026, 11, 17, 6, 30 + i)) }));
let st = fresh();
assert.deepEqual(plan(at(2026, 11, 17, 9, 0), five, st), ['a:catch-up', 'b:hold', 'c:hold', 'd:hold', 'e:hold']);
st = { started: 1, lastAt: at(2026, 11, 17, 9, 0).getTime() }; // what the scheduler records after starting "a"
const rest = five.slice(1);
assert.deepEqual(plan(at(2026, 11, 17, 9, 5), rest, st), ['b:hold', 'c:hold', 'd:hold', 'e:hold']);
assert.deepEqual(plan(at(2026, 11, 17, 9, 10), rest, st), ['b:catch-up', 'c:replan', 'd:replan', 'e:replan']);
st = { started: 2, lastAt: at(2026, 11, 17, 9, 10).getTime() };
assert.deepEqual(plan(at(2026, 11, 17, 9, 30), [row('z')], st), ['z:replan']);
assert.deepEqual(plan(at(2026, 11, 18, 6, 30), [row('z', { next_run_at: iso(at(2026, 11, 18, 6, 30)) })], st), ['z:run']); // normal runs are never limited
ok('at most 2 catch-ups per start-up, 10 minutes apart; the rest go to their normal time; on-time runs unaffected');

// ───────── 5. watching a video: address types, ffmpeg's text, the frame schedule, captions
const vid = await import(SRV + 'video.ts');
const kind = (u: string) => vid.classifyUrl(u).kind;
assert.equal(kind('https://video.fsyd1-1.fna.fbcdn.net/v/t42.1790-2/123_n.mp4?_nc_cat=1&oh=abc'), 'direct');
assert.equal(kind('https://www.w3schools.com/html/mov_bbb.mp4'), 'direct');
assert.equal(kind('https://cdn.example.com/a/b/clip.WEBM'), 'direct');
assert.equal(kind('https://www.youtube.com/watch?v=abc'), 'page'); assert.equal(vid.classifyUrl('https://youtu.be/abc').platform, 'YouTube');
assert.equal(vid.classifyUrl('https://www.tiktok.com/@x/video/1').platform, 'TikTok');
assert.equal(vid.classifyUrl('https://www.instagram.com/reel/abc/').platform, 'Instagram');
assert.equal(vid.classifyUrl('https://fb.watch/abc/').platform, 'Facebook');
assert.equal(vid.classifyUrl('https://www.facebook.com/ads/library/?id=1').platform, 'Facebook');
assert.equal(kind('F:\\Acme\\assets\\clip.mp4'), 'local'); assert.equal(kind('F:/Acme/clip.mov'), 'local');
assert.equal(kind('https://example.com/watch'), 'unknown');
for (const bad of ['', 'ftp://x.com/a.mp4', 'not a url', 'http://localhost:3000/a.mp4', 'http://127.0.0.1/a.mp4', 'http://192.168.1.4/a.mp4', 'file:///C:/a.mp4']) assert.equal(kind(bad), 'invalid', bad);
for (const inside of ['127.0.0.1', '10.0.0.2', '192.168.1.4', '169.254.169.254', '172.16.0.1', '100.64.0.8', '::1']) assert.equal(vid.fetchableAddress(inside), false, inside);
for (const outside of ['8.8.8.8', '198.18.0.7']) assert.equal(vid.fetchableAddress(outside), true, outside);
ok('video addresses: fbcdn and .mp4 are files, social sites are pages, drive paths are local, private hosts refused');

const probe = `Input #0, mov,mp4,m4a,3gp,3g2,mj2, from 'source.mp4':
  Duration: 00:01:15.43, start: 0.000000, bitrate: 1200 kb/s
    Stream #0:0(und): Video: h264 (High) (avc1 / 0x31637661), yuv420p(tv, bt709), 720x1280 [SAR 1:1 DAR 9:16], 1000 kb/s, 30 fps, 30 tbr (default)
    Stream #0:1(und): Audio: aac (LC) (mp4a / 0x6134706D), 44100 Hz, stereo, fltp, 128 kb/s (default)
At least one output file must be specified`;
assert.deepEqual(vid.parseProbe(probe), { duration_s: 75.43, width: 720, height: 1280, has_video: true, has_audio: true });
const silent = 'Duration: N/A, bitrate: N/A\n    Stream #0:0: Video: vp9, yuv420p(tv), 1920x1080, SAR 1:1 DAR 16:9, 25 fps\n';
assert.deepEqual(vid.parseProbe(silent), { duration_s: null, width: 1920, height: 1080, has_video: true, has_audio: false });
assert.deepEqual(vid.parseProbe('Duration: 00:00:12.00,\n Stream #0:0: Video: h264, yuv420p, 1920x1080, 30 fps\n    rotate          : 90\n'), { duration_s: 12, width: 1080, height: 1920, has_video: true, has_audio: false });
assert.equal(vid.parseProbe('Invalid data found when processing input').has_video, false);
ok('ffmpeg -i text: duration, size (rotation swapped), audio stream, unknown length');

assert.deepEqual(vid.frameTimes(10.03), [0, 1, 2, 3, 6, 9]);
assert.deepEqual(vid.frameTimes(15), [0, 1, 2, 3, 6, 9, 12, 14.7]); // a frame near the end, where the call to action is
assert.deepEqual(vid.frameTimes(2), [0, 1]);
assert.deepEqual(vid.frameTimes(0.5), [0]);
const long = vid.frameTimes(120);
assert.equal(long.length, 16); assert.deepEqual(long.slice(0, 4), [0, 1, 2, 3]); assert.equal(long.at(-1), 119.7);
assert.ok(long.every((t: number, i: number) => i === 0 || t > long[i - 1]));
assert.equal(vid.frameTimes(null).length, 16); // unknown length: up to 60 seconds
assert.deepEqual(vid.frameTimes(10, 5), [0, 5, 9.7]);
const spread = vid.frameTimes(60, 1, 5); // spread evenly when the rhythm asks for too many
assert.equal(spread.length, 5); assert.equal(spread[0], 0); assert.equal(spread.at(-1), 59.7);
assert.equal(vid.frameTimes(30, null, 3).length, 3);
assert.equal(vid.fmtT(75.4), '1:15.4'); assert.equal(vid.fmtT(3), '0:03'); assert.equal(vid.fmtT(0), '0:00');
ok('frame schedule: 0-1-2 for the hook, then every 3 s, a frame near the end, at most 16, spread evenly when too many');

const vtt = `WEBVTT
Kind: captions
Language: en

00:00:00.000 --> 00:00:02.500 align:start position:0%
Floors<00:00:00.500><c> from</c><00:00:01.000><c> sixty-five</c>

00:00:02.500 --> 00:00:02.510
Floors from sixty-five

00:00:02.510 --> 00:00:05.000
Floors from sixty-five
a metre &amp; installed
`;
assert.equal(vid.vttToText(vtt), '[0:00] Floors from sixty-five\n[0:02] a metre & installed');
ok('captions: tags stripped, rolling repeats removed, each line with its start time');

assert.equal(cap.mayWatchVideo('seo-onpage-auditor'), true); assert.equal(cap.mayWatchVideo('creative-concept'), false);
assert.equal(cap.mayWatchVideo('meta-builder'), true); assert.equal(cap.mayWatchVideo('seo-onpage-auditor', 'test'), false);
assert.equal(cap.mayWatchVideo('asset-producer'), false); assert.equal(cap.mayWatchVideo('seo-editor'), false);
for (const id of cap.VIDEO_ROLES) assert.ok(agentById(id), id);
assert.equal(vid.videoFile('62aff6b32a848375', '../../agency.db'), null); assert.equal(vid.videoFile('../x', 'a.jpg'), null); assert.equal(vid.videoFile('62aff6b32a848375', 'source.mp4'), null);
ok('watch_video goes only to the researchers; the image route stays inside data/work/video');

{
  const { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os'); const { join } = await import('node:path');
  const bs = await import(SRV + 'business-skills.ts');
  const { readProjectText } = await import(SRV + 'project-files.ts');
  const dir = mkdtempSync(join(tmpdir(), 'agency-skills-'));
  try {
    assert.deepEqual(bs.businessSkills(dir), []); assert.equal(bs.businessSkillsBlock(dir), '');
    const put = (name: string, text: string) => { mkdirSync(join(dir, '.claude', 'skills', name), { recursive: true }); writeFileSync(join(dir, '.claude', 'skills', name, 'SKILL.md'), text); };
    put('acme-copy', bs.skillFile('acme-copy', 'How Acme writes ads: voice, offers and claims to avoid.', '# Acme copy\n- Never promise same-day fitting.'));
    put('chrome-devtools', bs.skillFile('chrome-devtools', 'Browser debugging tools for developers only.', 'x'));
    put('broken', 'no front matter');
    const found = bs.businessSkills(dir);
    assert.deepEqual(found.map((s: any) => s.name), ['acme-copy']);
    assert.equal(found[0].path, '.claude/skills/acme-copy/SKILL.md');
    assert.match(bs.businessSkillsBlock(dir), /acme-copy: How Acme writes ads/);
    assert.match(await readProjectText(dir, '.claude/skills/acme-copy/SKILL.md'), /same-day fitting/);
    mkdirSync(join(dir, '.claude', 'skills', 'acme-copy', 'references'));
    for (const n of ['offers.md', 'api-key.md', 'run.txt']) writeFileSync(join(dir, '.claude', 'skills', 'acme-copy', 'references', n), 'Offer rules');
    assert.equal(await readProjectText(dir, '.claude/skills/acme-copy/references/offers.md'), 'Offer rules');
    for (const n of ['references/api-key.md', 'references/run.txt', 'references/../../../settings.json', 'notes.md']) await assert.rejects(readProjectText(dir, '.claude/skills/acme-copy/' + n));
    await assert.rejects(readProjectText(dir, '.claude/settings.json'), /relative workspace path/);
    await assert.rejects(readProjectText(dir, '.claude/skills/../settings.json'), /relative workspace path|out of scope/);
    assert.equal(bs.businessSkillDraft.name('Acme Weekly Report!'), 'acme-weekly-report');
    assert.throws(() => bs.businessSkillDraft.name('chrome-devtools'), /skill name/);
    bs.writeBusinessSkill(dir, 'acme-weekly', bs.skillFile('acme-weekly', 'Weekly report steps for Acme.', 'Steps'));
    assert.match(readFileSync(join(dir, '.claude', 'skills', 'acme-weekly', 'SKILL.md'), 'utf8'), /^---\nname: acme-weekly\n/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
  ok('business skills: listed from the project folder by description only, developer tooling left out, readable through the scoped file tool and nothing else under .claude');
}

{
  const { mkdtempSync, rmSync, readFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const ms = await import(SRV + 'meta-signin.ts');
  const dir = mkdtempSync(join(tmpdir(), 'aos-meta-'));
  try {
    const { mkdirSync, writeFileSync } = await import('node:fs');
    const { createHash } = await import('node:crypto');
    const project = { id: 'ws_fixture', name: 'Fixture', cwd: join(dir, 'a') };
    const other = { id: 'ws_other', name: 'Other', cwd: join(dir, 'b') };
    mkdirSync(project.cwd); mkdirSync(other.cwd);
    assert.equal(ms.metaBridge(project), null);
    assert.throws(() => ms.addMetaConnector(project, []), /no-client/, 'Meta refuses new registrations, so none means no connector');
    // An earlier registration of the project's own, from an older mcp-remote, is reused with its version, host and port.
    const hash = createHash('md5').update(ms.META_MCP_URL).digest('hex');
    const own = join(project.cwd, 'secrets', 'mcp-auth', 'mcp-remote-0.1.36');
    mkdirSync(own, { recursive: true });
    writeFileSync(join(own, `${hash}_client_info.json`), JSON.stringify({ client_id: 'fixture-client', client_name: 'Fixture client', redirect_uris: ['http://127.0.0.1:3118/oauth/callback'] }));
    writeFileSync(join(own, `${hash}_tokens.json`), JSON.stringify({ access_token: 'fixture-token', token_type: 'bearer', expires_in: 5_000_000 }));
    assert.equal(ms.addMetaConnector(project, []), true);
    assert.equal(ms.addMetaConnector(project, []), false, 'an existing connector is kept');
    const args = JSON.parse(readFileSync(join(project.cwd, '.mcp.json'), 'utf8')).mcpServers['meta-ads'].args.join(' ');
    assert.match(args, /mcp-remote@0\.1\.37 mcp-remote https:\/\/mcp\.facebook\.com\/ads 3118 --host 127\.0\.0\.1 /, 'mcp-remote 0.1.37 reads the 0.1.36 folder');
    const bridge = ms.metaBridge(project);
    assert.equal(bridge.port, 3118);
    assert.equal(bridge.configDir, own);
    assert.equal(ms.metaSignedIn(project), true, 'the earlier unexpired sign-in counts');
    // A project that never signed in shares the other project's registration, but not its sign-in.
    const third = { id: 'ws_third', name: 'Third', cwd: join(dir, 'c') };
    mkdirSync(third.cwd);
    assert.equal(ms.addMetaConnector(third, [project]), true);
    assert.equal(ms.metaBridge(third).port, 3118);
    assert.ok(readFileSync(join(third.cwd, 'secrets', 'mcp-auth', 'mcp-remote-0.1.36', `${hash}_client_info.json`), 'utf8').includes('fixture-client'));
    assert.equal(ms.metaSignedIn(third), false);
    void other;
    assert.equal(ms.signInReturn('http://localhost:3119/oauth/callback?code=abc&state=s1').searchParams.get('code'), 'abc');
    assert.equal(ms.signInReturn('ببین http://127.0.0.1:3119/oauth/callback?error=access_denied').searchParams.get('error'), 'access_denied');
    assert.equal(ms.signInReturn('https://example.com/oauth/callback?code=abc'), null);
    assert.equal(ms.signInReturn('http://localhost:3119/oauth/callback'), null);
    assert.equal(ms.hasPendingMetaSignIn('ws_fixture'), false);
  } finally { rmSync(dir, { recursive: true, force: true }); }
  ok('Meta sign-in: a connector is added from the project\'s own earlier registration or a shared one, never a new registration, and only a local callback with a code or error is accepted');
}

console.log(`\n${n} groups passed`);

{
  const { signInRequest, googleReturn } = await import('../server/chat-signin.ts');
  const meta = { meta: true, google: null };
  for (const text of ['لینک ورود متا بده', 'یه لینک oath بده برای متا', 'به متا وصل نیستم', 'send me the Meta sign-in link', 'لینک متا رو بفرست'])
    assert.deepEqual(signInRequest(text), meta, text);
  assert.deepEqual(signInRequest('لینک ورود گوگل ادز رو بده'), { meta: false, google: 'googleads' });
  assert.deepEqual(signInRequest('سرچ کنسول وصل نیست'), { meta: false, google: 'google_search_console' });
  assert.deepEqual(signInRequest('به متا و گوگل وصل نیستم'), { meta: true, google: 'any' });
  assert.deepEqual(signInRequest('لینک ورود بده', 'google'), { meta: false, google: 'any' });
  assert.deepEqual(signInRequest('لینک بده', 'meta'), meta);
  // Edits to ads and pages, files and other Google products are work, not sign-ins.
  for (const text of ['لینک صفحهٔ فرود آگهی متا را عوض کن', 'لینک کمپین متا رو بده', 'لینک گوگل مپ رو بفرست', 'لینک شیت گوگل رو بفرست', 'ورودی سایت از متا چقدره؟', 'کمپین متا بساز', 'لینک بده'])
    assert.equal(signInRequest(text), null, text);
  const back = 'http://127.0.0.1:4317/api/oauth/composio/callback';
  assert.equal(googleReturn(`${back}?code=a&state=s`)!.searchParams.get('state'), 's');
  assert.equal(googleReturn(back), null);
  assert.equal(googleReturn('http://localhost:3119/oauth/callback?code=a&state=s'), null);
  ok('Chat tells a request to connect Meta or Google from edits that mention a link');
}

{
  // Every text the interface marks for translation has a Persian version, with the same values in it. The same goes for team and workflow names.
  const { readFileSync, readdirSync } = await import('node:fs');
  const { AGENTS, DEPARTMENTS, PIPELINES, PIPELINE_NAMES_FA } = await import('../server/registry.ts');
  const fa = JSON.parse(readFileSync(new URL('../web/src/fa.json', import.meta.url), 'utf8')) as Record<string, string>;
  const slots = (s: string) => [...new Set(s.match(/\{\d+\}/g) ?? [])].sort().join();
  for (const [en, text] of Object.entries(fa)) assert.ok(slots(en).startsWith(slots(text)) || slots(en) === slots(text), `Persian text uses other values: ${en}`);
  const web = new URL('../web/src/', import.meta.url), missing: string[] = [];
  const files = [...readdirSync(web), ...readdirSync(new URL('pages/', web)).map(f => 'pages/' + f)].filter(f => f.endsWith('.tsx'));
  for (const file of files) for (const m of readFileSync(new URL(file, web), 'utf8').matchAll(/\btx\(('(?:[^'\\]|\\.)*')\)/g)) {
    const key = (Function(`return ${m[1]}`)() as string).replace(/\s+/g, ' ').trim();
    if (!(key in fa)) missing.push(`${file}: ${key}`);
  }
  for (const x of [...DEPARTMENTS, ...AGENTS, ...PIPELINES] as any[]) for (const text of [x.name, x.title, x.blurb, x.description, x.deliverable])
    if (text && !(text in fa) && !['Meta Ads', 'Google Ads'].includes(text)) missing.push(text);
  for (const p of PIPELINES) assert.ok(PIPELINE_NAMES_FA[p.id], `No Persian name for ${p.id}`);
  assert.deepEqual(missing, []);
  ok('Interface texts, agents, teams and workflows have a Persian version');
}

{
  // Any provider's models: the name, the size in billions or the price says which jobs they suit.
  const { modelTier, costTier, modelVersion, defaultRanking, rankKey } = await import('../server/model-ranking.ts');
  const sizes: Record<string, string[]> = {
    deep: ['claude-opus-5-5', 'claude-fable-5-2', 'opus', 'gpt-6.3-astra', 'gemini-3.1-pro-preview', 'x-ai/grok-4', 'deepseek/deepseek-r1', 'deepseek-reasoner', 'qwen/qwen3-max', 'mistral-large-2512', 'moonshotai/kimi-k2-thinking', 'meta-llama/llama-3.1-405b-instruct'],
    standard: ['claude-sonnet-5-6', 'sonnet', 'gpt-6.2-sol', 'gemini-3.8-flash', 'deepseek/deepseek-v3.2', 'moonshotai/kimi-k2', 'z-ai/glm-5', 'qwen/qwen3-235b-a22b', 'llama-3.3-70b-versatile', 'mistral-medium-3', 'openai/gpt-oss-120b', 'minimax/minimax-m2'],
    fast: ['claude-haiku-5-5', 'haiku', 'gpt-6-luna', 'gemini-3.5-flash-lite', 'x-ai/grok-4-fast', 'z-ai/glm-4.5-air', 'mistral-small-3', 'llama-3.1-8b-instant', 'openai/gpt-oss-20b', 'google/gemma-3-27b-it', 'ministral-8b'],
  };
  for (const [tier, ids] of Object.entries(sizes)) for (const id of ids) assert.equal(modelTier(id), tier, id);
  assert.equal(modelTier('vendor/something-new'), undefined);
  assert.deepEqual([1e-6, 24e-6, 40e-6, undefined, 0].map(costTier), ['fast', 'standard', 'deep', undefined, undefined]);
  assert.deepEqual(['claude-opus-5-5', 'gpt-6.3-astra', 'gpt-5-2025-08-07', 'claude-opus-4-20250514', 'llama-3.3-70b-instruct', 'grok-4'].map(modelVersion), [5.5, 6.3, 5, 4, 3.3, 4]);
  const row = (provider: string, model: string, billing: 'subscription' | 'api' = 'api', cost?: number, own = false) =>
    ({ key: rankKey(provider, model, billing), provider, model, label: model, tier: modelTier(model) ?? 'standard' as const, billing, images: true, own, cost });
  const first = (rows: ReturnType<typeof row>[], want: 'deep' | 'standard' | 'fast') => defaultRanking(rows, want).map(m => m.model);
  // One key for many makers: a current, proven model first, never the last name in the alphabet, a free trial copy or an old release.
  const gateway = [row('openrouter', 'z-ai/glm-5-pro', 'api', 1e-6), row('openrouter', 'qwen/qwen3-max', 'api', 9e-6), row('openrouter', 'anthropic/claude-3-opus', 'api', 120e-6), row('openrouter', 'anthropic/claude-opus-5.5', 'api', 40e-6), row('openrouter', 'anthropic/claude-opus-4.5', 'api', 40e-6),
    row('openrouter', 'mistralai/mistral-7b-instruct', 'api', 1e-7), row('openrouter', 'anthropic/claude-sonnet-5.6', 'api', 24e-6), row('openrouter', 'google/gemini-3.8-flash', 'api', 4e-6), row('openrouter', 'google/gemini-2.5-flash', 'api', 3e-6), row('openrouter', 'deepseek/deepseek-v3.2:free', 'api', 0), row('openrouter', 'deepseek/deepseek-v3.2', 'api', 1e-6)];
  assert.equal(first(gateway, 'deep')[0], 'anthropic/claude-opus-5.5');
  assert.equal(first(gateway, 'standard')[0], 'google/gemini-3.8-flash');
  assert.equal(first(gateway, 'fast')[0], 'mistralai/mistral-7b-instruct');
  // Both accounts signed in: Claude reviews, ChatGPT produces and answers.
  const both = [row('claude', 'opus', 'subscription'), row('claude', 'sonnet', 'subscription'), row('claude', 'haiku', 'subscription'), row('chatgpt', 'gpt-6.3-astra', 'subscription'), row('chatgpt', 'gpt-6.2-sol', 'subscription'), row('chatgpt', 'gpt-6-luna', 'subscription')];
  assert.deepEqual((['deep', 'standard', 'fast'] as const).map(want => first(both, want)[0]), ['opus', 'gpt-6.2-sol', 'gpt-6-luna']);
  // The order is the same whichever way the list arrives.
  for (const want of ['deep', 'standard', 'fast'] as const) assert.deepEqual(first([...gateway, ...both].reverse(), want), first([...gateway, ...both], want));
  const { claudeModelRows, claudeCode, localCallback, finishClaudeLogin, claudeLoginReason, LOGIN_WAIT_MS } = await import('../server/account.ts');
  const { finishCodexLogin } = await import('../server/codex-desk.ts');
  assert.ok(LOGIN_WAIT_MS >= 10 * 60_000);
  const back = 'http://localhost:59999/callback?code=abc&state=xyz', code = 'demoCode-demoCode_1#demoState-demoState_1';
  assert.ok(localCallback(' ' + back + ' ', '/callback'));
  for (const bad of ['', 'abc', 'https://localhost:59999/callback?code=a&state=b', 'http://evil.test:59999/callback?code=a&state=b', 'http://localhost:59999/api?code=a&state=b', 'http://localhost:59999/callback?code=a', 'http://u:p@localhost:59999/callback?code=a&state=b', 'http://localhost/callback?code=a&state=b']) assert.equal(localCallback(bad, '/callback'), null, bad);
  assert.equal(claudeCode(' demoCode-demoCode_1#demo\nState-demoState_1 '), code, 'a code copied over two lines still works');
  for (const bad of ['', 'demoCode-demoCode_1', 'demoCode-demoCode_1#', code + ' ; rm', back]) assert.equal(claudeCode(bad), null, bad);
  const sent: string[] = [], typed: string[] = [], never = (async () => { throw Error('ECONNREFUSED'); }) as typeof fetch;
  const wait = (ok: boolean) => ({ done: Promise.resolve(ok), type: (c: string) => { typed.push(c); } });
  const reply = (location?: string) => (async (u: any) => { sent.push(String(u)); return new Response(null, { status: 302, headers: location ? { location } : {} }); }) as typeof fetch;
  assert.deepEqual(await finishClaudeLogin(code, wait(true), never), { connected: true });
  await finishClaudeLogin(back, wait(true), reply('https://platform.claude.com/oauth/code/success'));
  assert.deepEqual([typed, sent], [[code], ['http://127.0.0.1:59999/callback?code=abc&state=xyz']], 'an outside success page is never fetched');
  assert.match(claudeLoginReason("Couldn't log in: Request failed with status code 403"), /refused the connection.*403/);
  assert.match(claudeLoginReason("Couldn't log in: That code wasn't accepted. It may be incomplete"), /did not accept/);
  assert.match(claudeLoginReason('connect ECONNREFUSED 127.0.0.1:1'), /could not reach/);
  assert.match(claudeLoginReason('', true), /expired/);
  assert.doesNotMatch(claudeLoginReason('visit: https://claude.ai/oauth/authorize?secret'), /https|secret/);
  await assert.rejects(finishClaudeLogin(code, { ...wait(false), problem: 'real reason' }, never), /real reason/);
  await assert.rejects(finishClaudeLogin(code, undefined, never), /expired/);
  await assert.rejects(finishClaudeLogin(back, wait(true), never), /expired/);
  await assert.rejects(finishClaudeLogin('hello', wait(true), never), /whole code/);
  sent.length = 0;
  await finishCodexLogin('http://localhost:1455/auth/callback?code=a&state=b', true, reply('http://localhost:1455/success?id=1'));
  assert.deepEqual(sent, ['http://127.0.0.1:1455/auth/callback?code=a&state=b', 'http://127.0.0.1:1455/success?id=1']);
  await assert.rejects(finishCodexLogin(back, true, never), /ChatGPT/);
  assert.deepEqual(claudeModelRows([{ value: 'default', resolvedModel: 'claude-opus-5-5', displayName: 'Default (recommended)' }, { value: 'opus[1m]', resolvedModel: 'claude-opus-5-5[1m]', displayName: 'Opus (1M context)' },
    { value: 'sonnet', resolvedModel: 'claude-sonnet-5-6', displayName: 'Sonnet' }]), [{ value: 'sonnet', model: 'claude-sonnet-5-6', label: 'Claude Sonnet 5.6' }, { value: 'claude-opus-5-5', model: 'claude-opus-5-5', label: 'Claude Opus 5.5' }]);
  ok('models of every provider are sized and ranked: current proven ones first, each connected account used for what it does best');
}
