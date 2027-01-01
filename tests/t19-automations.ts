// Automations, the starting questions and the recommended next step. Temporary data only; no model is called.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const { all, exec, now, one, workspace } = await import('../server/db.ts');
const { automations } = await import('../server/automations.ts');
const jobs = await import('../server/custom-jobs.ts');
const { automationRequest, timedDeskRequest } = await import('../server/desk.ts');
const { needsQuestions, profileBlock, profileView, questionsRequest, saveProfile } = await import('../server/onboarding.ts');
const { asksBack, asksForAdvice, chosenWork, nextStep, nextSteps, offerNext, workChoice } = await import('../server/next-step.ts');
const { quickSetup } = await import('../server/connection-setup.ts');
const { mayUseWeb, asksForWeb } = await import('../server/web-research.ts');
const { preparePanelChange } = await import('../server/panel-operations.ts');

const add = (id: string, settings: object = {}, site = '') => { const cwd = mkdtempSync(join(tmpdir(), 'aos-biz-')); exec('INSERT INTO workspaces (id,name,site_url,cwd,settings,created_at) VALUES (?,?,?,?,?,?)', id, 'Sample ' + id, site, cwd, JSON.stringify(settings), now()); return cwd; };

// ── the owner's own automations
add('ws_auto', { goal: 'More leads', market: 'Lisbon' });
assert.deepEqual(automationRequest('Every Monday at 9 write three Instagram post ideas')?.every_days, 7);
assert.equal(automationRequest('هر دوشنبه ساعت ۹ سه ایده پست اینستاگرام بنویس')?.at_time, '09:00');
assert.equal(automationRequest('How is every campaign doing?'), null);
assert.ok(timedDeskRequest('Check Meta Ads every day at 09:00'), 'a ready-made check stays a schedule');
assert.throws(() => jobs.saveJob('ws_auto', { title: 'x', instruction: '' } as any));
const job = jobs.saveJob('ws_auto', { title: 'Post ideas', instruction: 'Write three post ideas for next week.', every_days: 7, weekday: 1, at_time: '09:00' } as any);
assert.ok(jobs.job(job.id));
const listed = automations().items.find(i => i.id === job.id)!;
assert.equal(listed.kind, 'custom'); assert.equal(listed.enabled, true); assert.ok(Date.parse(listed.next_run_at!) > Date.now());
assert.equal(new Date(listed.next_run_at!).getDay(), 1); assert.equal(new Date(listed.next_run_at!).getHours(), 9);

let started = 0;
jobs.jobRunner.busy = () => false;
jobs.jobRunner.start = (j: any) => { started++; const thread = jobs.jobThread(j.id);
  exec('INSERT OR IGNORE INTO desk_threads (id,workspace_id,title,created_at,updated_at) VALUES (?,?,?,?,?)', thread, j.workspace_id, j.title, now(), now());
  return Number(exec("INSERT INTO desk_messages (thread_id,role,text,ts,meta) VALUES (?,'user',?,?,'{\"automation\":{}}')", thread, j.instruction, now()).lastInsertRowid); };
jobs.startJob(job.id, 'manual');
assert.equal(started, 1);
assert.equal(automations().items.find(i => i.id === job.id)!.running, true);
assert.throws(() => jobs.startJob(job.id, 'manual'), /already running/);
exec("INSERT INTO desk_messages (thread_id,role,text,ts) VALUES (?,'assistant','Three ideas are ready.',?)", jobs.jobThread(job.id), now());
jobs.settleJob(jobs.jobThread(job.id));
const after = automations().items.find(i => i.id === job.id)!;
assert.equal(after.running, false); assert.equal(after.recent[0].status, 'succeeded'); assert.match(after.recent[0].summary!, /Three ideas/);
assert.equal(after.recent[0].thread_id, jobs.jobThread(job.id));

// Staged from chat: nothing is saved before the owner confirms.
const count = () => jobs.jobsOf('ws_auto').length, before = count();
const change = preparePanelChange('ws_auto', { type: 'automation', values: { title: 'Rival watch', instruction: 'Look up what competitors published this week.', every_days: 1, at_time: '08:00' } } as any);
assert.equal(count(), before); assert.ok(change.fields.some((f: any) => f.field === 'instruction'));
assert.throws(() => jobs.deleteJob('ws_other', job.id), /not found/);
jobs.deleteJob('ws_auto', job.id); assert.ok(!jobs.job(job.id));

// ── starting questions
assert.equal(needsQuestions(workspace('ws_auto')!), false, 'a business with a goal and an area is not asked again');
const cwd = add('ws_new');
assert.equal(needsQuestions(workspace('ws_new')!), true);
assert.equal(nextStep('ws_new', false)?.key, 'questions');
assert.ok(questionsRequest(nextStep('ws_new', true)!.choice) && questionsRequest(nextStep('ws_new', false)!.choice));
assert.equal(questionsRequest('I have questions about my campaign budget'), false);
assert.throws(() => saveProfile('ws_new', { monthly_budget: -5 }));
assert.throws(() => saveProfile('ws_new', { currency: 'EURO' }));
assert.throws(() => saveProfile('ws_new', { site_url: 'http://localhost/admin' }), /website address/);
assert.throws(() => saveProfile('ws_new', { role: 'admin' }));
const saved = saveProfile('ws_new', { offer: 'Garden design', goal: 'More bookings and calls', area: 'Porto', monthly_budget: 900, currency: 'eur', target_cost: 25, avoid: 'No price promises', channels: ['meta_ads'], site_url: 'example.com' });
assert.equal(saved.problem, null);
const w = workspace('ws_new')!;
assert.equal(w.settings.goal, 'More bookings and calls'); assert.equal(w.settings.market, 'Porto'); assert.equal(w.settings.currency, 'EUR'); assert.equal(w.settings.target_cpl, 25);
assert.match(w.settings.ads_spend_plan, /900 EUR/); assert.equal(w.site_url, 'https://example.com/');
assert.equal(needsQuestions(w), false); assert.match(profileBlock(w), /Garden design/); assert.match(profileBlock(w), /No price promises/);
for (const f of ['knowledge', 'outputs', 'research', 'assets', 'CLAUDE.md', 'knowledge/business-brief.md']) assert.ok(existsSync(join(cwd, f)), f);
assert.match(readFileSync(join(cwd, 'knowledge/business-brief.md'), 'utf8'), /Garden design/);
// A missing field is left as it was, and the files follow a change.
saveProfile('ws_new', { offer: 'Garden design and care', monthly_budget: 1200 });
assert.equal(profileView(workspace('ws_new')!).values.avoid, 'No price promises'); assert.match(workspace('ws_new')!.settings.ads_spend_plan, /1200 EUR/);
assert.match(readFileSync(join(cwd, 'knowledge/business-brief.md'), 'utf8'), /design and care/);
// The owner's own spend plan is not replaced.
exec('UPDATE workspaces SET settings = ? WHERE id = ?', JSON.stringify({ ...workspace('ws_new')!.settings, ads_spend_plan: 'Double in spring' }), 'ws_new');
saveProfile('ws_new', { monthly_budget: 700 }); assert.equal(workspace('ws_new')!.settings.ads_spend_plan, 'Double in spring');

// A folder the client filled keeps every file it had.
const theirs = add('ws_own');
writeFileSync(join(theirs, 'CLAUDE.md'), 'Our rules'); mkdirSync(join(theirs, 'knowledge')); writeFileSync(join(theirs, 'knowledge', 'business-brief.md'), 'Our brief');
assert.deepEqual(saveProfile('ws_own', { offer: 'Boats', goal: 'Sales', area: 'Faro' }).written, ['knowledge/shahkelid-brief.md']);
assert.equal(readFileSync(join(theirs, 'CLAUDE.md'), 'utf8'), 'Our rules'); assert.equal(readFileSync(join(theirs, 'knowledge', 'business-brief.md'), 'utf8'), 'Our brief');
assert.equal(existsSync(join(theirs, 'outputs')), false);
// A link in the folder is never followed, and the answers are still saved.
const linked = add('ws_link'), outside = mkdtempSync(join(tmpdir(), 'aos-out-'));
symlinkSync(outside, join(linked, 'knowledge'), 'junction');
const refused = saveProfile('ws_link', { offer: 'Bikes', goal: 'Sales', area: 'Braga' });
assert.match(refused.problem!, /link/); assert.equal(workspace('ws_link')!.settings.profile.offer, 'Bikes'); assert.equal(existsSync(join(outside, 'business-brief.md')), false);

// ── the next step
assert.equal(nextStep('ws_new', false)?.key, 'connect');
assert.equal(quickSetup(nextStep('ws_new', false)!.choice)?.target, 'meta-ads'); assert.equal(quickSetup(nextStep('ws_new', true)!.choice)?.target, 'meta-ads');
saveProfile('ws_own', { channels: ['none'] });
assert.equal(nextStep('ws_own', false)?.key, 'growth-plan', 'a plan comes first when nothing runs yet');
for (const p of ['gads-review', 'meta-review', 'growth-plan', 'seo-opportunity', 'performance-audit']) for (const fa of [true, false]) assert.equal(chosenWork(workChoice(p, fa))?.pipeline, p);
assert.equal(chosenWork('Write a growth plan for this business and skip the channels'), null, 'only the exact button starts work without a model');
exec("INSERT INTO desk_threads (id,workspace_id,title,created_at,updated_at) VALUES ('th_next','ws_own','',?,?)", now(), now());
const offer = offerNext('ws_own', 'th_next', false).choices!;
assert.equal(offer.length, 1);
exec("INSERT INTO desk_messages (thread_id,role,text,ts,meta) VALUES ('th_next','assistant','Done.',?,?)", now(), JSON.stringify({ choices: offer }));
assert.equal(offerNext('ws_own', 'th_next', false).choices, undefined, 'the same step is not repeated');
assert.ok(offerNext('ws_own', 'th_next', false, 'business-report').choices?.length, 'finished work always closes with a next step');
assert.notEqual(nextSteps('ws_own', false).find(s => s.pipeline !== 'growth-plan')?.key, 'growth-plan');
assert.ok(asksBack('کدام حساب؟') && asksBack('Which account?') && !asksBack('Done. The report is ready.'));

for (const q of ['قدم بعدی چیه؟','قدم بعدی برای این کسب و کار چیه؟ خودت بگو چیکار کنیم','از کجا شروع کنم؟','What should we do next?','What do you recommend?']) assert.ok(asksForAdvice(q), q);
for (const q of ['کمپین جدید بساز','این کار رو شروع کن','Start the full Google Ads review']) assert.ok(!asksForAdvice(q), q);

// ── the open web
assert.equal(mayUseWeb('How does broad match work with smart bidding?'), true);
assert.equal(mayUseWeb('Explain broad match without searching the web'), false); assert.equal(asksForWeb('این مورد را سرچ نکن'), false);
assert.equal(mayUseWeb('دربارهٔ رقبا بگو ولی سرچ نکن'), false);
assert.ok(all('SELECT id FROM workspaces').length >= 4 && one('SELECT 1'));
process.exit(0);
