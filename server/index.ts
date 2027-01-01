// Shahkelid — local server: API, live event stream, scheduler, and the built panel UI.
import {metaHistory,syncMetaHistory,scheduledMetaHistory} from './meta-history.ts';
import {logChange,story,snapshot,observe} from './audit-journal.ts';
import {decisions,importCampaignRows} from './campaign-results.ts';
import {channelReport,latestAudit,daysFor} from './live-ads.ts';
import express from 'express';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, realpathSync, statSync } from 'node:fs';
import { join, resolve, isAbsolute, relative, sep } from 'node:path';
import { DATA_DIR, desktopProjects, J, ROOT, all, db, exec, kvGet, kvSet, now, one, uid, workspace } from './db.ts';
import { AGENTS, DEPARTMENTS, PIPELINES, RETIRED_AGENTS, agentById, pipelineById } from './registry.ts';
import { bus, cancelRun, claudeLoginPath, claudePath, createRun, engineState, probeEngine, recoverOnBoot, runPrompt, startPipeline } from './engine.ts';
import { claudeAccount, clearPanelToken, disconnectClaude, setPanelToken, startClaudeLogin, finishClaudeLogin, claudeLoginProblem, claudeSigningIn } from './account.ts';
import { refreshSearchConsole, startScheduler, updateSchedule } from './scheduler.ts';
import { authUrl, disconnectGemini, disconnectGoogle, finishAuth, finishGeminiAuth, geminiAuthStatus, geminiAuthUrl, googleReadStatus, googleStatus, gscData, gscSites, oauthClient, setGeminiClient, setOauthClient } from './google.ts';
import { budgetGuard } from './policy.ts';
import { agentMetaAccess, metaAccountId, metaApplyLocks, metaChatState, setMetaChatWrite, metaReadiness, projectMetaAccess, saveMetaAccess, setEditAccess, withMetaAccess } from './meta-access.ts';
import { applyEdits, editableFields, editedFields, proposalChecks } from './checks.ts';
import { figureChecks, latestOutcomes, mountTrust, outcomeOut, scorecards } from './trust.ts';
import { editorFile, validateBuild } from './google-search-build.ts';
import { checkGoogle, executeGoogle, googleAccess, googlePlan, setGoogleEdits } from './google-execution.ts';
import { hashPayload } from './tools.ts';
import { CAMPAIGN_FIELDS, missingEssentials } from './fields.ts';
import { chatBusy, chatHistory, closeChat, sendChat } from './chat.ts';
import { mountHq } from './hq.ts';
import { changeLesson, listLessons } from './tools-extra.ts';
import { listRules, platformHealth, removeRule, saveRule, sweepPlatform } from './platform-memory.ts';
import { businessStore, chooseGoogleAccount } from './business-intake.ts';
import { askQuestions, deskCost30d, deskHasActiveReplies, googleCallback, googleSignedIn, mountDesk, profileSaved, recoverDeskUpdates } from './desk.ts';
import { mountAutomations } from './automations.ts';
import { profileView, saveProfile } from './onboarding.ts';
import { nextStep } from './next-step.ts';
import { startCustomJobs } from './custom-jobs.ts';
import { paidBoard, syncPaid, duePaidReads, setPaidWatch } from './paid.ts';
import { reportPaidWatch } from './desk.ts';
import { campaignFlow, mountProjects } from './projects.ts';
import { MODEL_PLANS, describeTools, planOf } from './capabilities.ts';
import { planCosts } from './costs.ts';
import { decideAction } from './decisions.ts';
import { planOnly, approvalHold, requireCompletedReview, interruptedMetaReview, type ApprovalHold } from './approval-hold.ts';
import { mountUptime } from './uptime.ts';
import { mountTelegram, startTelegram, telegramEvent } from './telegram.ts';
import { digestFor } from './hq.ts';
import { mountEvals } from './evals.ts';
import { mountVideo } from './video.ts';
import { beginComposioLink, composioEndpoint, composioSetupStatus, isComposioToolkit, listComposioTools, refreshComposioAccounts, refreshSignedIn, removeComposio, saveComposio, shareComposio } from './connection-setup.ts';
import { beginConnectAuthorization, finishConnectAuthorization } from './composio-connect.ts';
import { beginCodexLogin, finishCodexLogin, codexStatus, disconnectCodex } from './codex-desk.ts';
import { ownerModelRanking, rankedCatalogue, rankingKey, restingConnections, roleTier } from './agency-models.ts';
import { RANK_TIERS, ownerRanking, ranking } from './model-ranking.ts';
import { workConnection, agencyModelSettings, agentModelOverride, agentProviders, claudeModels, codexModels, modelId, modelProvider, modelSettings, refreshModelConnections, resolveAgencyModel, routerModelId, supportedApiModels, usesModelApi } from './agency-models.ts';
import { apiProviders, credentialStatus, modelKey, removeModelKey, storeModelKey, type ApiProvider } from './model-credentials.ts';
import { clearApiModels, listApiModels, verifyModelKey } from './model-api.ts';
import { checkModel } from './model-check.ts';
import { connectCustomApi, customConnectionStatus, customModelId, forgetCustomCatalogue } from './custom-model-api.ts';
import {recheckMeta} from './meta-brief.ts';
import { metaBudgetProblem, metaExecutionSteps } from './meta-execution.ts';
import { checkMetaConnection } from './meta-connection.ts';
import { hostedPanel, panelAccess } from './panel-access.ts';
import { interactiveBrowser } from './google-browser.ts';
import { browserExecutable } from './local-browser.ts';

import { crmAction, crmStatus } from './crm.ts';
import { agentJournal, reportingData, reportProfile, saveCohorts } from './reporting.ts';
import { dueReportRefresh, forgetCollected, refreshReport, refreshStatus } from './report-refresh.ts';
import { inventory, requireProject } from './storage.ts';

const PROJECTS_DIR = resolve(process.env.AGENCY_PROJECTS_DIR || join(DATA_DIR, 'projects'));
const PORT = Number(process.env.PORT || 4317);
const HOST = '127.0.0.1';
const panel = panelAccess(PORT);
const app = express();
app.disable('x-powered-by');
app.use(panel.middleware);
app.use(express.json({ limit: '4mb' }));

const h = (fn: (req: any, res: any) => any) => async (req: any, res: any) => {
  try { const out = await fn(req, res); if (out !== undefined && !res.headersSent) res.json(out); }
  catch (e: any) { if (!res.headersSent) res.status(e.status ?? 400).json({ error: e.message ?? String(e) }); }
};
const err = (status: number, message: string) => Object.assign(new Error(message), { status });
const wsOr404 = (id: string) => { const w = workspace(id); if (!w) throw err(404, 'Workspace not found.'); return w; };
const validateAgencyModel = (input: unknown) => {
  if (input === null) return null;
  const parsed = agencyModelSettings.safeParse(input);
  if (!parsed.success) throw err(400, 'Choose a valid provider, sign-in method and model ID. Gemini OAuth also needs a Google Cloud project ID.');
  return parsed.data;
};

// ───────────────────────── seed
function seed() {
  if (!one('SELECT id FROM workspaces LIMIT 1')) {
    const starter = join(PROJECTS_DIR, 'ws_main');
    mkdirSync(starter, { recursive: true, mode: 0o700 });
    if (hostedPanel()) requireProject(PROJECTS_DIR,starter);
    exec('INSERT INTO workspaces (id, name, site_url, cwd, settings, created_at) VALUES (?,?,?,?,?,?)', 'ws_main',
      'My workspace', '', starter, JSON.stringify({ guardrails: { max_budget_change_pct: 20 } }), now());
    saveMetaAccess('ws_main',null,{write:false});
  }
  for (const w of all('SELECT id FROM workspaces')) {
    for (const p of PIPELINES.filter((x) => x.defaultEveryDays)) {
      if (!one('SELECT id FROM schedules WHERE workspace_id = ? AND pipeline_id = ?', w.id, p.id))
        exec('INSERT INTO schedules (id, workspace_id, pipeline_id, every_days, at_time, enabled) VALUES (?,?,?,?,?,0)', uid('sch'), w.id, p.id, p.defaultEveryDays, p.dept === 'exec' ? '08:00' : '06:30');
    }
  }
}

// ───────────────────────── bootstrap & settings
const ADS_TEXT = ['ads_reviewer','ads_conversion_event', 'ads_lead_quality', 'ads_timezone', 'ads_attribution', 'ads_spend_plan', 'ads_recent_changes'];
const ADS_NUMBERS: Record<string, { label: string; min: number; max: number; whole?: boolean }> = {
  google_ads_lag_days:{label:'Google delay',min:0,max:90,whole:true},meta_lag_days:{label:'Meta delay',min:0,max:90,whole:true},
  alert_spend_pct: { label: 'The spend alert', min: 1, max: 500 }, alert_cost_pct: { label: 'The cost alert', min: 1, max: 1000 },
  alert_min_results: { label: 'Results needed before judging', min: 0, max: 10000, whole: true }, alert_ignore_days: { label: 'Recent days left out', min: 0, max: 30, whole: true },
};
app.get('/api/bootstrap', h(() => ({
  workspaces: all('SELECT * FROM workspaces ORDER BY created_at').map((w) => ({ ...w, settings: J(w.settings, {}) })),
  departments: DEPARTMENTS, agents: AGENTS, retired_agents: RETIRED_AGENTS, pipelines: PIPELINES, engine: engineState(), campaign_fields: CAMPAIGN_FIELDS,
})));
app.get('/api/settings', h(() => engineState().settings));
app.put('/api/settings', h((req) => {
  const cur = kvGet<Record<string, any>>('app_settings', {});
  const b = req.body ?? {};
  const next = { ...cur,
    ...(b.max_concurrent != null ? { max_concurrent: Math.min(4, Math.max(1, Number(b.max_concurrent) || 1)) } : {}),
    ...(b.max_run_usd != null ? { max_run_usd: Math.max(0, Number(b.max_run_usd) || 0) } : {}),
    ...(b.run_timeout_min != null ? { run_timeout_min: Math.min(180, Math.max(5, Number(b.run_timeout_min) || 45)) } : {}),
    ...(b.proxy != null ? { proxy: String(b.proxy).trim() } : {}) };
  kvSet('app_settings', next);
  return engineState().settings;
}));

function projectFolder(raw: unknown, currentId?: string, atBoot = false) {
  if (typeof raw !== 'string' || !raw.trim()) throw err(400, 'Enter a project folder.');
  if (hostedPanel() && !isAbsolute(raw.trim())) throw err(400,'Enter an absolute server folder.');
  const folder = resolve(raw.trim());
  // Only restore the exact locally confirmed path for this ID. New projects and
  // path edits through the API always have to stay in PROJECTS_DIR.
  if (hostedPanel() && !(atBoot && currentId && desktopProjects.get(currentId) === folder))
    requireProject(PROJECTS_DIR,folder);
  const key = (path: string) => {
    let physical = path;
    try { physical = realpathSync(path); } catch { /* a previously linked folder may be offline */ }
    return process.platform === 'win32' ? physical.toLowerCase() : physical;
  };
  if (!statSync(folder, { throwIfNoEntry: false })?.isDirectory()) throw err(400, `Folder not found: ${folder}`);
  const canonical = key(folder);
  const inside = (a: string,b: string) => {
    const rel = relative(a,b);
    return !isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep);
  };
  if (all('SELECT id, cwd FROM workspaces').some(w => w.id !== currentId &&
    (inside(key(w.cwd),canonical) || inside(canonical,key(w.cwd))))) {
    throw err(409, 'This folder already belongs to another workspace. Select that workspace or choose a separate folder.');
  }
  return folder;
}

function addBusiness({ name, site_url, cwd, settings }: any, into?: { id: string; settings: string }) {
  if (typeof name !== 'string' || !name.trim() || name.trim().length > 120) throw err(400, 'Enter a business name of up to 120 characters.');
  if (site_url != null && typeof site_url !== 'string') throw err(400, 'Enter a website address.');
  let site = '';
  if (site_url?.trim()) {
    const raw = site_url.trim();
    const url = URL.parse(raw.includes('://') ? raw : `https://${raw}`);
    if (!url || !['https:', 'http:'].includes(url.protocol) || url.username || url.password) throw err(400, 'Enter a website address such as https://example.com.');
    site = url.href;
  }
  const id = uid('ws');
  const config = { guardrails: { max_budget_change_pct: 20 }, ...(settings ?? {}) };
  if (config.report_profile !== undefined) config.report_profile=reportProfile.parse(config.report_profile);
  if (config.goal !== undefined) config.goal = String(config.goal).trim().slice(0, 400);
  if (config.agency_model !== undefined) config.agency_model = validateAgencyModel(config.agency_model);
  delete config.creative_model;
  if (into) {
    exec('UPDATE workspaces SET name = ?, site_url = ?, settings = ? WHERE id = ?', name.trim(), site, JSON.stringify({ ...config, ...J<any>(into.settings, {}), ...(settings ?? {}) }), into.id);
    bus.emit('event', { type: 'workspace', wsId: into.id, ts: now() });
    return workspace(into.id)!;
  }
  const managed = cwd == null || (typeof cwd === 'string' && !cwd.trim());
  const folder = managed ? resolve(PROJECTS_DIR, id) : projectFolder(cwd);
  if (managed) {
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    projectFolder(folder);
  }
  exec('INSERT INTO workspaces (id, name, site_url, cwd, settings, created_at) VALUES (?,?,?,?,?,?)', id, name.trim(), site, folder, JSON.stringify(config), now());
  saveMetaAccess(id,null,{write:false});
  seed();
  bus.emit('event', { type: 'workspace', wsId: id, ts: now() });
  return workspace(id)!;
}
// The page that adds a business may take over the empty placeholder of a fresh install.
app.post('/api/workspaces', h((req) => {
  const { replace_empty, ...body } = req.body ?? {};
  const empty = replace_empty && !body.cwd ? emptyPlaceholder() : null;
  return empty ? addBusiness(body, empty) : addBusiness(body);
}));
app.get('/api/ws/:ws/profile', h(req => profileView(wsOr404(req.params.ws))));
app.put('/api/ws/:ws/profile', h(async req => {
  const w = wsOr404(req.params.ws), { thread_id, lang, ...values } = req.body ?? {};
  let saved: ReturnType<typeof saveProfile>;
  try { saved = saveProfile(w.id, values); }
  catch (e: any) { throw err(400, e.issues?.[0]?.message ?? e.message); }
  bus.emit('event', { type: 'workspace', wsId: w.id, ts: now() });
  if (typeof thread_id === 'string') await profileSaved(w.id, thread_id, saved, lang === 'fa');
  return saved;
}));
app.post('/api/ws/:ws/questions', h(req => ({ thread_id: askQuestions(wsOr404(req.params.ws).id, req.body?.lang === 'fa') })));
app.get('/api/ws/:ws/next-step', h(req => ({ step: nextStep(wsOr404(req.params.ws).id, req.query.lang === 'fa') })));
/** A fresh install starts with one empty placeholder. The first business takes its place. */
function emptyPlaceholder(): { id: string; settings: string } | null {
  const only = all('SELECT * FROM workspaces');
  const used = only.length !== 1 || only[0].name !== 'My workspace' || only[0].site_url || one('SELECT 1 FROM reports LIMIT 1') || Object.keys(J<any>(only[0].settings, {})).some(k => !['guardrails', 'agency_model', 'model_plan', 'connectors'].includes(k));
  return used ? null : only[0];
}
businessStore.create = ({ name, site }) => addBusiness({ name, site_url: site }, emptyPlaceholder() ?? undefined);
app.put('/api/workspaces/:id', h((req) => {
  const w = wsOr404(req.params.id); const b = req.body ?? {};
  const folder = b.cwd && b.cwd !== w.cwd ? projectFolder(b.cwd, w.id) : w.cwd;
  const settings = { ...w.settings, ...(b.settings ?? {}), guardrails: { ...(w.settings.guardrails ?? {}), ...(b.settings?.guardrails ?? {}) } };
  const inc = b.settings ?? {};
  for (const key of ['max_budget_change_pct', 'max_daily_budget']) {
    const limit = inc.guardrails?.[key];
    if (limit != null && (!Number.isFinite(limit) || limit <= 0))
      throw err(400, 'Enter a positive budget limit or leave it empty.');
  }
  if (inc.target_postcodes !== undefined && (typeof inc.target_postcodes!=='string'||inc.target_postcodes.length>5000||inc.target_postcodes.split(/[,،\n]+/).some((c:string)=>c.trim()&&!/^[a-z0-9 -]{2,10}$/i.test(c.trim())))) throw err(400,'Use postal codes separated by commas.');
  if (inc.report_profile !== undefined) settings.report_profile=reportProfile.parse(inc.report_profile);
  if (inc.meta_account_id !== undefined) {
    const raw = String(inc.meta_account_id ?? '').trim();
    const account = metaAccountId(raw);
    if (raw && !account) throw err(400, 'Enter the numeric Meta ad account ID, with or without act_.');
    if (account) settings.meta_account_id = account;
    else delete settings.meta_account_id;
  }
  if (inc.agency_model !== undefined) {
    const model = validateAgencyModel(inc.agency_model);
    if (model?.provider === 'custom') {
      const connection = customConnectionStatus(w.id);
      if (connection?.baseUrl !== model.endpoint) throw err(409, 'Connect and select the current Custom API endpoint.');
      if (connection.model && model.model && connection.model !== model.model) throw err(400, 'Use the model verified for this Custom API endpoint.');
    }
    if (model?.provider === 'auto' && model.custom_endpoint && customConnectionStatus(w.id)?.baseUrl !== model.custom_endpoint)
      throw err(409, 'Choose the saved Custom API endpoint before adding it to automatic routing.');
    settings.agency_model = model;
  }
  if (inc.ga4_property !== undefined) {
    const property = String(inc.ga4_property ?? '').trim().replace(/^properties\//, '');
    if (property && !/^\d{1,24}$/.test(property)) throw err(400, 'Enter the numeric GA4 Property ID, for example 123456789.');
    settings.ga4_property = property;
  }
  // This week's focus: short, and dated whenever its text changes so the team can tell when it has gone stale.
  if (inc.focus !== undefined) {
    const focus = String(inc.focus ?? '').replace(/\s+/g, ' ').trim().slice(0, 400);
    if (focus !== (w.settings.focus ?? '')) settings.focus_set_at = focus ? now() : null;
    settings.focus = focus;
  }
  if (inc.model_plan !== undefined) {
    if (!MODEL_PLANS.some((x) => x.id === inc.model_plan)) throw err(400, 'Choose one of the three model plans.');
    settings.model_plan = inc.model_plan;
  }
  // The ads brief and alert rules: all optional; an empty field means "not set" and is stored as absent, never as a default.
  if(inc.ads_reviewer&&!['chatgpt','claude'].includes(inc.ads_reviewer))throw err(400,'Choose an available review account.');
  for (const k of ADS_TEXT) if (inc[k] !== undefined) { const v = String(inc[k] ?? '').trim().slice(0, 1200); if (v) settings[k] = v; else delete settings[k]; }
  for (const [k, rule] of Object.entries(ADS_NUMBERS)) if (inc[k] !== undefined) {
    if (inc[k] === null || String(inc[k]).trim() === '') { delete settings[k]; continue; }
    const n = Number(inc[k]);
    if (!Number.isFinite(n) || n < rule.min || n > rule.max || (rule.whole && !Number.isInteger(n))) throw err(400, `${rule.label} must be ${rule.whole ? 'a whole number' : 'a number'} from ${rule.min} to ${rule.max}, or left empty.`);
    settings[k] = n;
  }
  const selections = { gsc_site: 'search_console', ga4_property: 'ga4', google_ads_customer_id: 'google_ads', drive_folder: 'google_drive', meta_account_id: 'meta_ads' };
  db.exec('BEGIN');
  try {
    exec('UPDATE workspaces SET name = ?, site_url = ?, cwd = ?, settings = ? WHERE id = ?', b.name ?? w.name, b.site_url ?? w.site_url, folder, JSON.stringify(settings), w.id);
    if (w.cwd !== folder || JSON.stringify(settings.connectors) !== JSON.stringify(w.settings.connectors))
      exec('DELETE FROM paid_watches WHERE workspace_id=?',w.id);
    for (const [field, key] of Object.entries(selections)) {
      if ((settings[field] ?? '') === (w.settings[field] ?? '')) continue;
      exec('DELETE FROM connections WHERE workspace_id = ? AND key = ?', w.id, key);
      // Choosing the first account keeps the owner's edit switch. Moving to another account turns it off.
      if(field==='google_ads_customer_id') setGoogleEdits({...w,settings},!w.settings[field]&&googleAccess(w).on);
      if(field==='meta_account_id'&&w.settings.meta_account_id) saveMetaAccess(w.id,null,{write:false});
      if (field === 'meta_account_id' || field === 'google_ads_customer_id')
        exec('DELETE FROM paid_watches WHERE workspace_id=? AND platform=?', w.id, field === 'meta_account_id' ? 'meta' : 'google_ads');
      if (field !== 'ga4_property' && field !== 'drive_folder' && field !== 'gsc_site' && w.settings[field]) forgetCollected(w.id, field === 'meta_account_id' ? 'meta' : 'google_ads');
      if (field === 'gsc_site') {
        exec('DELETE FROM gsc_rows WHERE workspace_id = ?', w.id);
        exec("DELETE FROM metric_daily WHERE workspace_id = ? AND source = 'gsc'", w.id);
        kvSet(`gsc_sync_${w.id}`, '');
        kvSet(`gsc_failed_${w.id}`, '');
      }
    }
    db.exec('COMMIT');
  } catch (error) { db.exec('ROLLBACK'); throw error; }
  bus.emit('event', { type: 'workspace', wsId: w.id, ts: now() });
  bus.emit('event', { type: 'connection', wsId: w.id, ts: now() });
  return workspace(w.id);
}));

// ───────────────────────── metrics & overview
function metrics(wsId: string) {
  const out: Record<string, any[]> = { gsc: [], meta: [], google_ads: [] };
  const rows = all("SELECT source, date, key, value FROM metric_daily WHERE workspace_id = ? AND date >= date('now', '-200 day') ORDER BY date", wsId);
  const idx: Record<string, Record<string, any>> = {};
  for (const r of rows) { const k = `${r.source}|${r.date}`; (idx[k] ??= { date: r.date, __s: r.source })[r.key] = r.value; }
  for (const v of Object.values(idx)) { const { __s, ...rest } = v; out[__s]?.push(rest); }
  return out;
}
app.get('/api/ws/:ws/metrics', h((req) => metrics(wsOr404(req.params.ws).id)));
app.get('/api/ws/:ws/overview', h((req) => {
  const w = wsOr404(req.params.ws);
  const latest = (agent: string) => one('SELECT id, title, summary, score, data, created_at FROM reports WHERE workspace_id = ? AND agent_id = ? ORDER BY created_at DESC LIMIT 1', w.id, agent);
  return {
    metrics: metrics(w.id),
    pending_actions: one("SELECT COUNT(*) AS n FROM actions WHERE workspace_id = ? AND status = 'proposed'", w.id).n,
    approved_actions: one("SELECT COUNT(*) AS n FROM actions WHERE workspace_id = ? AND status = 'approved'", w.id).n,
    actions_by_dept: all("SELECT department, COUNT(*) AS n FROM actions WHERE workspace_id = ? AND status = 'proposed' GROUP BY department", w.id),
    top_actions: all("SELECT id, department, platform, title, risk, expected_impact, created_at FROM actions WHERE workspace_id = ? AND status = 'proposed' ORDER BY created_at DESC LIMIT 6", w.id),
    recent_runs: all('SELECT id, agent_id, status, trigger, created_at, started_at, finished_at, cost_usd, summary, error, pipeline_run_id FROM runs WHERE workspace_id = ? ORDER BY created_at DESC LIMIT 12', w.id),
    reviews: Object.fromEntries(DEPARTMENTS.map((d) => [d.id, (() => { const r = latest(d.manager); return r ? { ...r, data: J(r.data, {}) } : null; })()])),
    next_schedules: all('SELECT * FROM schedules WHERE workspace_id = ? AND enabled = 1 AND next_run_at IS NOT NULL ORDER BY next_run_at LIMIT 5', w.id),
    spend_30d: (() => { const r = one("SELECT COALESCE(SUM(cost_usd), 0) AS usd, COUNT(*) AS runs FROM runs WHERE workspace_id = ? AND created_at >= datetime('now', '-30 day')", w.id);
      const chat = one("SELECT COALESCE(SUM(m.cost_usd), 0) AS usd FROM chat_messages m JOIN campaigns c ON c.id = m.campaign_id WHERE c.workspace_id = ? AND m.ts >= datetime('now', '-30 day')", w.id);
      const desk = deskCost30d(w.id);
      return { usd: r.usd + chat.usd + desk, runs: r.runs, chat_usd: chat.usd + desk }; })(),
    content_counts: all('SELECT status, COUNT(*) AS n FROM content WHERE workspace_id = ? AND kind = ? GROUP BY status', w.id, 'article'),
  };
}));

// ───────────────────────── team, schedules
app.get('/api/ws/:ws/team', h(async (req) => {
  const w = wsOr404(req.params.ws);
  const cfg = Object.fromEntries(all('SELECT * FROM agent_config WHERE workspace_id = ?', w.id).map((c) => [c.agent_id, c]));
  const stats = Object.fromEntries(all("SELECT agent_id, COUNT(*) AS runs, SUM(status = 'succeeded') AS ok, AVG(cost_usd) AS avg_cost, MAX(created_at) AS last_at FROM runs WHERE workspace_id = ? AND trigger != 'test' GROUP BY agent_id", w.id).map((s) => [s.agent_id, s]));
  const last = Object.fromEntries(all('SELECT r.agent_id, r.id, r.status, r.summary, r.created_at, r.model FROM runs r JOIN (SELECT agent_id, MAX(created_at) AS m FROM runs WHERE workspace_id = ? AND trigger != ? GROUP BY agent_id) x ON x.agent_id = r.agent_id AND x.m = r.created_at WHERE r.workspace_id = ?', w.id, 'test', w.id).map((r) => [r.agent_id, r]));
  const probe = kvGet<any>(`probe_${w.id}`, null);
  const cards = Object.fromEntries(scorecards(w.id).map((c) => [c.id, c])); // the agent drawer reads its scorecard from here
  const hasExtra = !!composioEndpoint(w.id) || ((w.settings.connectors ?? []) as any[]).some((c) => c?.name && c.enabled !== false);
  const projectRead = projectMetaAccess(w.id, w.cwd).read;
  const agents = await Promise.all(AGENTS.map(async a => {
    const metaAccess = agentMetaAccess(w.id, a.id, a.tools);
    const tools = withMetaAccess(a.tools, metaAccess.read && projectRead);
    const connection=workConnection(w.settings,a.id);
    const configured = modelSettings(connection);
    const route = await resolveAgencyModel(w.id, connection, claudeLoginPath(), a, { catalogue: true,
      legacy: cfg[a.id]?.model, plan: w.settings.model_plan, defaultModel: w.settings.default_model })
      .catch(error => ({ choice: { provider: modelProvider(configured), model: null, reason: (error as Error).message }, models: [], override: agentModelOverride(w.id, a.id, configured) }));
    const { choice, models, override } = route;
    const labels = { claude: 'Claude', chatgpt: 'ChatGPT', openai: 'OpenAI API', gemini: 'Gemini', openrouter: 'OpenRouter', custom: 'Custom API' };
    return { id: a.id, meta_access: metaAccess, can_use: a.id==='report-analyst'?'Read scoped advertising data, save audits and request authorized reviews':a.id==='reporter'?'Refresh and read this business’s report figures, then save the briefing':a.id === 'executor' ? 'Apply a single approved ad change and verify it' : describeTools(choice.provider === 'claude' ? tools : { ...tools, scripts: false }, hasExtra),
      runs_on: choice.model ? `${choice.model} · ${labels[choice.provider]}` : 'Model connection required',
      model: { ...choice, label: labels[choice.provider], override: override ?? (choice.provider === 'claude' ? cfg[a.id]?.model ?? '' : ''), models },
      scorecard: cards[a.id] ?? null, config: cfg[a.id] ?? { enabled: 1, model: null, effort: null, extra_instructions: null }, stats: stats[a.id] ?? null, last_run: last[a.id] ?? null, skills: a.skills.map(skill => ({ skill, installed: true })) };
  }));
  return { meta_read: projectRead, model_plan: planOf(w.settings.model_plan ?? 'balanced'), agents, models: probe?.models ?? [] };
}));
function metaAccessPatch(input: any) {
  const { read, write } = input ?? {};
  if ((read !== undefined && typeof read !== 'boolean') || (write !== undefined && typeof write !== 'boolean') || (read === undefined && write === undefined))
    throw err(400, 'Choose whether Meta reading or writing is enabled.');
  return { read, write };
}
app.put('/api/ws/:ws/agents/:agent/meta-access', h(req => {
  const w = wsOr404(req.params.ws);
  const agent = agentById(req.params.agent); if (!agent) throw err(404, 'Unknown agent.');
  saveMetaAccess(w.id, agent.id, metaAccessPatch(req.body));
  bus.emit('event', { type: 'meta_access', wsId: w.id, ts: now() });
  return agentMetaAccess(w.id, agent.id, agent.tools);
}));
// The model plan card: the three plans, the one in use, and what cycles measurably cost over the last 30 days. No projection.
app.get('/api/ws/:ws/model-plan', h((req) => { const w = wsOr404(req.params.ws); return { plan: planOf(w.settings.model_plan ?? 'balanced'), plans: MODEL_PLANS, default_model: w.settings.default_model ?? null, costs: planCosts(w.id) }; }));
// The model ranking: what automatic routing tries first for each kind of job, over every connected account and API key.
app.get('/api/ws/:ws/model-ranking', h(async req => {
  const w = wsOr404(req.params.ws);
  const owner = ownerModelRanking(w.id);
  const config = w.settings.agency_model?.provider === 'auto' ? w.settings.agency_model : undefined;
  const catalogue = await rankedCatalogue(w.id, claudeLoginPath(), req.query.refresh === '1', config);
  const automatic = w.settings.agency_model == null || w.settings.agency_model?.provider === 'auto';
  return { automatic, resting: restingConnections(w.id), plan: planOf(w.settings.model_plan ?? 'balanced'), tiers: RANK_TIERS.map(t => ({ ...t, custom: !!owner[t.id]?.length,
    agents: AGENTS.filter(a => roleTier(a, false, undefined, w.settings.model_plan) === t.id).map(a => a.name),
    models: ranking(catalogue, t.id, owner).map(({ key, provider, model, label, tier, billing, own, cost }) => ({ key, provider, model, label, tier, billing, own: !!own, cost: cost ?? null })) })) };
}));
app.put('/api/ws/:ws/model-ranking/:tier', h(req => {
  const w = wsOr404(req.params.ws);
  const tier = RANK_TIERS.find(t => t.id === req.params.tier)?.id; if (!tier) throw err(404, 'Unknown kind of job.');
  const keys = ownerRanking.shape[tier].unwrap().safeParse(req.body?.keys);
  if (!keys.success) throw err(400, 'Send the models in the order you want.');
  const next = { ...ownerModelRanking(w.id) };
  if (keys.data?.length) next[tier] = keys.data; else delete next[tier];
  kvSet(rankingKey(w.id), next);
  bus.emit('event', { type: 'agent_model', wsId: w.id, ts: now() });
  return { ok: true };
}));
app.put('/api/ws/:ws/agents/:agent/model', h(async req => {
  const w = wsOr404(req.params.ws);
  const a = agentById(req.params.agent); if (!a) throw err(404, 'Unknown agent.');
  const provider = agentProviders.safeParse(req.body?.provider);
  const model = (provider.data === 'custom' ? customModelId : provider.data === 'openrouter' ? routerModelId : modelId).nullable().safeParse(req.body?.model);
  if (!provider.success || !model.success) throw err(400, 'Choose a valid model or Automatic.');
  if (model.data && provider.data === 'chatgpt' && !(await codexModels()).some(m => !m.hidden && m.model === model.data))
    throw err(400, 'Choose a model available to this ChatGPT account.');
  const main = modelSettings(workConnection(w.settings,a.id));
  const vertex = provider.data === 'gemini' && main.provider === 'gemini' && main.auth === 'oauth';
  if (model.data && provider.data !== 'chatgpt' && !vertex && !(provider.data === 'claude' && claudeModels.some(m => m.value === model.data)) &&
    !(await listApiModels(w.id, provider.data)).some(m => m.model === model.data)) throw err(400, 'Choose a model available to this API key.');
  if (model.data) exec('INSERT INTO agent_models (workspace_id, agent_id, provider, model) VALUES (?, ?, ?, ?) ON CONFLICT DO UPDATE SET model = excluded.model', w.id, a.id, provider.data, model.data);
  else exec('DELETE FROM agent_models WHERE workspace_id = ? AND agent_id = ? AND provider = ?', w.id, a.id, provider.data);
  if (provider.data === 'claude') exec('UPDATE agent_config SET model = NULL WHERE workspace_id = ? AND agent_id = ?', w.id, a.id);
  bus.emit('event', { type: 'agent_model', wsId: w.id, ts: now() });
  return { ok: true };
}));
app.put('/api/ws/:ws/agents/:agent', h((req) => {
  const w = wsOr404(req.params.ws); const a = agentById(req.params.agent); if (!a) throw err(404, 'Unknown agent.');
  const b = req.body ?? {};
  exec('INSERT INTO agent_config (workspace_id, agent_id, enabled, model, effort, extra_instructions) VALUES (?,?,?,?,?,?) ON CONFLICT DO UPDATE SET enabled = excluded.enabled, model = excluded.model, effort = excluded.effort, extra_instructions = excluded.extra_instructions',
    w.id, a.id, b.enabled === false || b.enabled === 0 ? 0 : 1, b.model || null, b.effort || null, b.extra_instructions || null);
  if (a.id === 'executor') bus.emit('event', { type: 'meta_access', wsId: w.id, ts: now() });
  return { ok: true };
}));
app.get('/api/ws/:ws/schedules', h((req) => all('SELECT * FROM schedules WHERE workspace_id = ?', wsOr404(req.params.ws).id)));
app.put('/api/schedules/:id', h((req) => {
  const s = one('SELECT * FROM schedules WHERE id = ?', req.params.id); if (!s) throw err(404, 'Schedule not found.');
  const b = req.body ?? {};
  return updateSchedule(s, { every_days: Number(b.every_days ?? s.every_days), at_time: b.at_time ?? s.at_time, enabled: Boolean(b.enabled ?? s.enabled), ...(b.weekday !== undefined ? { weekday: b.weekday } : {}) });
}));

// ───────────────────────── runs
app.post('/api/ws/:ws/pipelines/:pid/run', h((req) => {
  const w = wsOr404(req.params.ws); const p = pipelineById(req.params.pid); if (!p) throw err(404, 'Unknown cycle.');
  if (p.needs === 'campaign' && !req.body?.params?.campaign_id) throw err(400, 'Choose a campaign first.');
  const id = startPipeline({ wsId: w.id, pipelineId: p.id, trigger: 'manual', params: req.body?.params ?? {}, instruction: req.body?.instruction });
  if (p.id === 'connections-check') void refreshMetaConnection(w).catch(() => {});
  return { id };
}));
app.post('/api/ws/:ws/agents/:agent/run', h((req) => {
  const w = wsOr404(req.params.ws); const a = agentById(req.params.agent); if (!a || a.id === 'executor') throw err(404, 'Unknown agent.');
  return { id: createRun({ wsId: w.id, agentId: a.id, trigger: 'manual', brief: { task: `Run your standard cycle for this workspace. ${a.mission}`, params: req.body?.params ?? {}, instruction: req.body?.instruction } }) };
}));
app.get('/api/ws/:ws/runs', h((req) => {
  const w = wsOr404(req.params.ws); const limit = Math.min(200, Number(req.query.limit) || 60);
  const dept = req.query.dept as string | undefined;
  // Past runs of roles that were merged away stay in their department's history.
  const ids = dept ? [...AGENTS.filter((a) => a.dept === dept).map((a) => a.id), ...Object.keys(RETIRED_AGENTS).filter((id) => RETIRED_AGENTS[id].dept === dept)] : null;
  return all(`SELECT id, agent_id, pipeline_run_id, step_index, trigger, mode, status, created_at, started_at, finished_at, cost_usd, turns, input_tokens, output_tokens, model, summary, error, action_id, parent_run_id FROM runs WHERE workspace_id = ? ${ids ? `AND agent_id IN (${ids.map(() => '?').join(',')})` : ''} ORDER BY created_at DESC LIMIT ?`, w.id, ...(ids ?? []), limit);
}));
app.get('/api/ws/:ws/pipeline-runs', h((req) => {
  const w = wsOr404(req.params.ws);
  const prs = all('SELECT * FROM pipeline_runs WHERE workspace_id = ? ORDER BY started_at DESC LIMIT ?', w.id, Math.min(100, Number(req.query.limit) || 30));
  const runs = prs.length ? all(`SELECT id, agent_id, pipeline_run_id, step_index, status, cost_usd, started_at, finished_at, model, error FROM runs WHERE pipeline_run_id IN (${prs.map(() => '?').join(',')}) ORDER BY created_at`, ...prs.map((p) => p.id)) : [];
  // Consultations (ask_colleague) are not steps of a cycle, but their usage belongs to the cycle of the run that asked.
  const asked = runs.length ? all(`SELECT parent_run_id, COALESCE(SUM(cost_usd), 0) AS usd FROM runs WHERE parent_run_id IN (${runs.map(() => '?').join(',')}) GROUP BY parent_run_id`, ...runs.map((r) => r.id)) : [];
  const extra = (prId: string) => asked.filter((x) => runs.some((r) => r.id === x.parent_run_id && r.pipeline_run_id === prId)).reduce((sum, x) => sum + x.usd, 0);
  return prs.map((p) => ({ ...p, params: J(p.params, {}), runs: runs.filter((r) => r.pipeline_run_id === p.id), consult_usd: extra(p.id) }));
}));
app.get('/api/runs/:id', h((req) => {
  const r = one('SELECT * FROM runs WHERE id = ?', req.params.id); if (!r) throw err(404, 'Run not found.');
  const asker = r.parent_run_id ? one('SELECT id, agent_id FROM runs WHERE id = ?', r.parent_run_id) : null;
  return { ...r, brief: J(r.brief, {}), knew: J(r.knew, null), asked_by: asker ? { run_id: asker.id, agent_id: asker.agent_id } : null, events: all('SELECT id, ts, kind, data FROM run_events WHERE run_id = ? ORDER BY id', r.id).map((e) => ({ ...e, data: J(e.data, {}) })),
    report: one('SELECT id, title FROM reports WHERE run_id = ? ORDER BY created_at DESC LIMIT 1', r.id) ?? null };
}));
app.get('/api/runs/:id/prompt', h((req) => { const p = runPrompt(req.params.id); if (!p) throw err(404, 'Run not found.'); return p; }));
app.post('/api/runs/:id/cancel', h((req) => ({ cancelled: cancelRun(req.params.id) })));

// ───────────────────────── reports
app.get('/api/ws/:ws/performance', h(req=>reportingData(wsOr404(req.params.ws).id)));
// Reads run in the background: the page shows each source's progress and updates itself when figures arrive.
app.post('/api/ws/:ws/performance/refresh', h(req=>{
  const {id}=wsOr404(req.params.ws);
  void refreshReport(id,{changed:()=>reportChanged(id)}).catch(()=>reportChanged(id));
  return refreshStatus(id);
}));
app.get('/api/ws/:ws/agents/:agent/journal', h(req=>agentJournal(wsOr404(req.params.ws).id,req.params.agent)));
app.post('/api/ws/:ws/performance/cohorts', h(req=>{
  const w=wsOr404(req.params.ws);
  const result=saveCohorts(w.id,w.settings.currency,req.body);
  bus.emit('event',{type:'metrics',wsId:w.id,ts:now()});
  return result;
}));
app.get('/api/ws/:ws/reports', h((req) => {
  const w = wsOr404(req.params.ws); const { dept, agent, kind } = req.query as Record<string, string>;
  return all(`SELECT id, run_id, agent_id, department, kind, title, summary, score, data, created_at FROM reports WHERE workspace_id = ? ${dept ? 'AND department = ?' : ''} ${agent ? 'AND agent_id = ?' : ''} ${kind ? 'AND kind = ?' : ''} ORDER BY created_at DESC LIMIT ?`,
    ...[w.id, dept, agent, kind].filter(Boolean), Math.min(200, Number(req.query.limit) || 60)).map((r) => ({ ...r, data: J(r.data, {}) }));
}));
app.get('/api/reports/:id', h(async(req) => {
  const r=one('SELECT * FROM reports WHERE id = ?',req.params.id);
  if(!r)throw err(404,'Report not found.');
  const visual=r.agent_id==='report-analyst'?await story(wsOr404(r.workspace_id),r.id):null;
  return {...r,data:J(r.data,{}),checks:figureChecks(r),visual};
}));
app.post('/api/ws/:ws/audits/:id/change',h(req=>{
  const w=wsOr404(req.params.ws);
  try{logChange(w,req.params.id,req.body);}
  catch{throw err(400,'Use a recent complete baseline, a measured KPI and a new confirmed change.');}
  bus.emit('event',{type:'report',wsId:w.id,ts:now()});
  return {saved:true};
}));

// ───────────────────────── approvals
// The payload as first proposed stays in the database; the panel needs only which fields the owner edited, what the change is meant to do and how it turned out.
const actionOut = (a: any, outcomes: Record<string, any> = latestOutcomes(a.workspace_id), holds?: Map<string, ApprovalHold>) => ({ ...a,
  plan_only: planOnly(a),
  exec_started_at: a.status === 'executing' && a.exec_run_id ? one('SELECT started_at FROM runs WHERE id = ?', a.exec_run_id)?.started_at ?? null : null,
  retry_review: a.status === 'proposed' && a.platform === 'meta' && !!interruptedMetaReview(a.workspace_id, a.id, a.hash),
  approval_hold: ['proposed','approved'].includes(a.status) ? approvalHold(a, holds) : null, payload: J(a.payload, {}), result: J(a.result, null), original_payload: undefined,
  expectation: J(a.expectation, null), edited_fields: J<any[]>(a.edited_fields, []).map((f) => ({ label: f.label, kind: f.kind, was: f.was })), ...outcomeOut(a, outcomes[a.id]),
  can_edit: a.status === 'proposed' ? editableFields(J(a.payload, {}), a.platform).length : 0 });
app.get('/api/ws/:ws/actions', h((req) => {
  const w = wsOr404(req.params.ws); const { status, dept, ids } = req.query as Record<string, string>;
  const requested = ids === undefined ? null : J<unknown>(ids, null);
  if (ids !== undefined && (!Array.isArray(requested) || !requested.every(id => typeof id === 'string')))
    throw err(400, 'Expected a list of decision IDs.');
  // "rejected" also lists actions an agent withdrew and replaced during a manager's revision round.
  const statusSql = status === 'rejected' ? "AND status IN ('rejected', 'superseded')"
    // A chat asks for its own cards by ID. One that was applied stays there with its result.
    : status === 'attention' ? requested ? "AND (status IN ('proposed', 'approved', 'executing', 'failed') OR status = 'done' AND applied_at IS NOT NULL)"
      : "AND status IN ('proposed', 'approved', 'executing', 'failed')" : status ? 'AND status = ?' : '';
  const outcomes = latestOutcomes(w.id);
  const holds = new Map<string, ApprovalHold>();
  return { locks: metaApplyLocks(w), items: all(`SELECT * FROM actions WHERE workspace_id = ? ${statusSql} ${dept ? 'AND department = ?' : ''}
    ${requested ? 'AND id IN (SELECT value FROM json_each(?))' : ''} ORDER BY created_at DESC LIMIT 300`,
    ...[w.id, ['rejected', 'attention'].includes(status) ? undefined : status, dept, ids].filter(Boolean)).map((a) => actionOut(a, outcomes, holds)) };
}));
app.get('/api/ws/:ws/actions/:id', h((req) => {
  const w = wsOr404(req.params.ws);
  const action = one('SELECT * FROM actions WHERE id = ? AND workspace_id = ?', req.params.id, w.id);
  if (!action) throw err(404, 'Decision not found in this project.');
  return { action: actionOut(action, latestOutcomes(w.id)), locks: metaApplyLocks(w) };
}));
app.post('/api/ws/:ws/actions/:id/retry-review', h(req => {
  const wsId = wsOr404(req.params.ws).id;
  if (typeof req.body?.hash !== 'string') throw err(400, 'Missing proposal version.');
  db.exec('BEGIN IMMEDIATE');
  try {
    const r = interruptedMetaReview(wsId, req.params.id, req.body.hash);
    if (!r) throw err(409, 'Review unavailable. Refresh this proposal.');
    const brief = J<Record<string, any>>(r.brief, {});
    brief.task = (brief.task ?? '') + '\nResume the missing final review of this cycle only. Inspect the existing proposal with list_cycle_actions and read the builder report. Check current constraints, distinguish manual review from live execution. Verify figures, save_report with your review and then submit_review. Do not execute anything.';
    exec("UPDATE pipeline_runs SET status='running', finished_at=NULL, note=NULL WHERE id=?", r.id);
    const run = createRun({ wsId, agentId: 'meta-manager', pipelineRunId: r.id, stepIndex: r.step_index, trigger: 'manual', brief });
    db.exec('COMMIT');
    return { run };
  } catch (e) { db.exec('ROLLBACK'); throw e; }
}));
app.post('/api/actions/:id/decide', h((req) => {
  const a = decideAction(req.params.id, { decision: req.body?.decision, note: req.body?.note, learn: req.body?.learn, via: 'panel', hash: req.body?.hash });
  bus.emit('event', { type: 'action', id: a.id, wsId: a.workspace_id, ts: now() });
  return actionOut(a);
}));
// Edit before approving. Only wording, budget amounts and dates can change; what the action applies to cannot. Saving runs the
// proposal checks again on the edited payload and stores its new hash, so the operator applies the edited version. It never approves.
app.get('/api/actions/:id/fields', h((req) => {
  const a = one('SELECT * FROM actions WHERE id = ?', req.params.id); if (!a) throw err(404, 'Action not found.');
  const payload = J<Record<string, any>>(a.payload, {}); const e = payload.entity ?? {};
  const was = Object.fromEntries(J<any[]>(a.edited_fields, []).map((f) => [f.path, f.was]));
  return { hash: a.hash, editable: a.status === 'proposed', fields: editableFields(payload, a.platform).map((f) => ({ ...f, was: was[f.path] ?? null })),
    fixed: [['Kind of change', String(a.type).replace(/_/g, ' ')], ['Applies to', [e.level, e.name].filter(Boolean).join(': ')], ['Applied by', payload.execution === 'api' ? 'The operator, once you approve' : 'A person, then marked done']]
      .filter(([, value]) => value).map(([label, value]) => ({ label, value })) };
}));
app.post('/api/actions/:id/edit', h((req) => {
  const a = one('SELECT * FROM actions WHERE id = ?', req.params.id); if (!a) throw err(404, 'Action not found.');
  if (a.status !== 'proposed') throw err(409, 'Only a change that is still waiting for your decision can be edited.');
  if (req.body?.hash !== a.hash) throw err(409, 'The proposal was edited elsewhere. Reopen it before making changes.');
  const edits = Array.isArray(req.body?.edits) ? req.body.edits : [];
  if (!edits.length) throw err(400, 'Nothing was changed.');
  const current = J<Record<string, any>>(a.payload, {});
  if (hashPayload(current) !== a.hash) throw err(409, 'This action no longer matches what was proposed. Reject it and ask for a fresh proposal.');
  let next: Record<string, any>;
  try { next = applyEdits(current, a.platform, edits); } catch (e: any) { throw err(400, e.message); }
  const w = wsOr404(a.workspace_id);
  const refused = proposalChecks({ wsId: a.workspace_id, platform: a.platform, type: a.type, title: a.title, payload: next, reduction_check: next.reduction_check,
    pipelineRunId: a.run_id ? one('SELECT pipeline_run_id FROM runs WHERE id = ?', a.run_id)?.pipeline_run_id : null, guardrails: w.settings.guardrails ?? {} }, 'edit');
  if (refused) throw err(409, `Not saved. ${refused}`);
  if(a.platform==='meta'&&next.execution==='api')recheckMeta(w.id,next,w.settings.guardrails?.max_daily_budget);
  if (a.platform === 'google_ads' && next.execution === 'api') googlePlan(w, a.type, next);
  // The first version is kept once, and the edited fields are always measured against it, so editing a field back takes it off the list.
  const original = J<Record<string, any> | null>(a.original_payload, null) ?? current;
  const edited = editedFields(original, next, a.platform);
  const saved = exec("UPDATE actions SET payload = ?, hash = ?, original_payload = ?, edited_fields = ?, edited_at = ? WHERE id = ? AND status = 'proposed' AND hash = ?",
    JSON.stringify(next), hashPayload(next), edited.length ? JSON.stringify(original) : null, edited.length ? JSON.stringify(edited) : null, edited.length ? now() : null, a.id, a.hash);
  if (!saved.changes) throw err(409, 'This action was decided or withdrawn while you were editing it.');
  bus.emit('event', { type: 'action', id: a.id, wsId: a.workspace_id, ts: now() });
  return actionOut(one('SELECT * FROM actions WHERE id = ?', a.id));
}));
// Google validates the exact change without applying it. No approval is needed because nothing is written.
app.get('/api/actions/:id/editor-file', h((req, res) => {
  const a = one('SELECT * FROM actions WHERE id = ?', req.params.id), build = J<any>(a?.payload, {}).google_search;
  if (!build) throw err(404, 'This proposal has no Google Ads Editor file.');
  res.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="google-ads-editor.csv"' }).send(editorFile(validateBuild(build, wsOr404(a.workspace_id).settings, false)));
}));
app.post('/api/actions/:id/check-google', h(async (req) => {
  const a = one('SELECT * FROM actions WHERE id = ?', req.params.id); if (!a) throw err(404, 'Action not found.');
  const payload = J<Record<string, any>>(a.payload, {});
  if (a.platform !== 'google_ads' || payload.execution !== 'api' || !['proposed', 'approved'].includes(a.status)) throw err(409, 'Only an open Google Ads change can be tested.');
  if (req.body?.hash !== a.hash || hashPayload(payload) !== a.hash) throw err(409, 'The proposal changed. Reload it before testing.');
  return checkGoogle(a, payload);
}));
app.post('/api/actions/:id/execute', h(async (req) => {
  const a = one('SELECT * FROM actions WHERE id = ?', req.params.id); if (!a) throw err(404, 'Action not found.');
  const prior = req.body?.resume_unsubmitted;
  const retry = a.status==='failed' && a.platform==='meta' && a.decided_at && !a.applied_at &&
    typeof prior==='string' && prior===a.exec_run_id && req.body.hash===a.hash &&
    J<any>(a.payload,{}).draft_only===true && !!J<any>(a.payload,{}).draft_zip_fix &&
    J<any>(a.result,{}).summary?.startsWith('No write sent to Meta. ') &&
    one("SELECT id FROM runs WHERE id=? AND action_id=? AND workspace_id=? AND mode='execute' AND status='failed' AND error LIKE 'No write sent to Meta. %'",prior,a.id,a.workspace_id);
  if (a.status !== 'approved' && !retry) throw err(409, 'Approve the action before executing it.');
  requireCompletedReview(a);
  const payload = J<Record<string, any>>(a.payload, {});
  if (hashPayload(payload) !== a.hash) throw err(409, 'The action changed after it was proposed. Reject it and ask for a fresh proposal.');
  if (payload.execution !== 'api' || !['meta', 'google_ads'].includes(a.platform)) throw err(409, 'This is a manual action. Apply it yourself, then mark it done.');
  const w = wsOr404(a.workspace_id);
  const over = budgetGuard({ platform: a.platform, type: a.type, payload }, w.settings.guardrails ?? {});
  if (over) throw err(409, `Not applied. ${over}`);
  if (a.platform === 'google_ads') return executeGoogle(a,payload,run=>{
    // The run carries its own ID and status, so the header counts it as work in progress.
    bus.emit('event',{type:'run',...run,wsId:w.id,ts:now()});
    for(const type of ['action','report']) bus.emit('event',{type,id:a.id,wsId:w.id,ts:now()});
  });
  const access = metaReadiness(w);
  if (access.reason) throw err(423, access.reason);
  recheckMeta(w.id,payload,w.settings.guardrails?.max_daily_budget);
  const problem = metaBudgetProblem(payload, w.settings.currency, access.currency);
  if (problem) throw err(409, problem);
  const operator = agentById('executor')!;
  const { settings: model } = await resolveAgencyModel(w.id, w.settings.agency_model, claudeLoginPath(), operator, {
    legacy: one('SELECT model FROM agent_config WHERE workspace_id = ? AND agent_id = ?', w.id, operator.id)?.model,
    plan: w.settings.model_plan, defaultModel: w.settings.default_model, workload: 'deep',
  }).catch(error => { throw err(409, (error as Error).message); });
  // All providers use the exact-step bridge. No unrestricted legacy execution path.
  const metaBridge = true;
  if (metaBridge && (!access.accountId || !metaExecutionSteps(payload, access.accountId, a.type).length))
    throw err(409, 'This approval needs exact connector steps for the selected Meta account. Ask the team to prepare a fresh proposal.');
  const currentAccess = metaReadiness(wsOr404(w.id));
  if (currentAccess.reason) throw err(423, currentAccess.reason);
  if (currentAccess.accountId !== access.accountId) throw err(409, 'The selected Meta account changed. Ask the team to prepare a fresh proposal.');
  db.exec('BEGIN IMMEDIATE');
  try {
    const claimed = retry
      ? exec("UPDATE actions SET status='executing',result=NULL WHERE id=? AND status='failed' AND exec_run_id=? AND hash=? AND payload=? AND result=?",a.id,prior,a.hash,a.payload,a.result)
      : exec("UPDATE actions SET status = 'executing' WHERE id = ? AND status = 'approved' AND hash = ? AND payload = ?", a.id, a.hash, a.payload);
    if (!claimed.changes) throw err(409, 'This decision changed while checking the operator connection.');
    const runId = createRun({ wsId: a.workspace_id, agentId: 'executor', trigger: 'approval', mode: 'execute', actionId: a.id, brief: { model_connection: model, meta_bridge: metaBridge } });
    exec('UPDATE actions SET exec_run_id = ? WHERE id = ?', runId, a.id);
    db.exec('COMMIT');
    return { run_id: runId };
  } catch (e) { db.exec('ROLLBACK'); throw e; }
}));
app.post('/api/actions/:id/done', h((req) => {
  const a = one('SELECT * FROM actions WHERE id = ?', req.params.id); if (!a) throw err(404, 'Action not found.');
  if (!['approved', 'failed'].includes(a.status)) throw err(409, 'Only approved actions can be marked done.');
  if (planOnly(a)) throw err(409, 'Only the plan was approved. There is no execution to record.');
  requireCompletedReview(a);
  exec("UPDATE actions SET status = 'done', result = ?, applied_at = ? WHERE id = ?", JSON.stringify({ success: true, summary: req.body?.note || 'Applied manually by the owner.', manual: true }), now(), a.id);
  bus.emit('event', { type: 'action', id: a.id, wsId: a.workspace_id, ts: now() });
  return { ok: true };
}));

// ───────────────────────── lessons (what the team has learned; the owner accepts, rewords or deletes them)
const lessonOut = (l: any) => ({ id: l.id, department: l.department, text: l.text, status: l.status, at: l.at, source: l.by === 'the owner' ? 'You' : l.by, from_owner: l.by === 'the owner' });
const lessonChange = (req: any, change: { accept?: boolean; text?: string; remove?: boolean }) => {
  const w = wsOr404(req.params.ws);
  if (!changeLesson(w.id, req.params.id, change)) throw err(404, 'Lesson not found.');
  bus.emit('event', { type: 'lesson', wsId: w.id, ts: now() });
  return { ok: true };
};
app.get('/api/ws/:ws/lessons', h((req) => listLessons(wsOr404(req.params.ws).id).map(lessonOut)));
app.post('/api/ws/:ws/lessons/:id/accept', h((req) => lessonChange(req, { accept: true })));
app.put('/api/ws/:ws/lessons/:id', h((req) => {
  const text = String(req.body?.text ?? '').trim();
  if (text.length < 10) throw err(400, 'Write the lesson as one full sentence.');
  return lessonChange(req, { text });
}));
app.delete('/api/ws/:ws/lessons/:id', h((req) => lessonChange(req, { remove: true })));

// ───────────────────────── content, campaigns, keywords, assets
app.get('/api/ws/:ws/content', h((req) => all('SELECT id, kind, title, slug, target_keyword, status, score, parent_id, meta, created_at, updated_at FROM content WHERE workspace_id = ? ORDER BY updated_at DESC LIMIT 200', wsOr404(req.params.ws).id).map((c) => ({ ...c, meta: J(c.meta, {}) }))));
app.get('/api/content/:id', h((req) => { const c = one('SELECT * FROM content WHERE id = ?', req.params.id); if (!c) throw err(404, 'Not found.'); return { ...c, meta: J(c.meta, {}) }; }));
app.put('/api/content/:id', h((req) => {
  const c = one('SELECT * FROM content WHERE id = ?', req.params.id); if (!c) throw err(404, 'Not found.');
  const b = req.body ?? {};
  exec('UPDATE content SET status = ?, title = ?, markdown = ?, updated_at = ? WHERE id = ?', b.status ?? c.status, b.title ?? c.title, b.markdown ?? c.markdown, now(), c.id);
  return { ok: true };
}));

function paidTarget(req: any) {
  const platform: 'meta' | 'google_ads' = req.params.platform;
  if (!['meta','google_ads'].includes(platform)) throw err(400, 'Unknown advertising platform.');
  return { w: wsOr404(req.params.ws), platform };
}
const reportChanged = (wsId: string) => bus.emit('event', { type: 'metrics', wsId, ts: now() });
const changedPaid = (wsId: string) => bus.emit('event', { type:'paid', wsId, ts:now() });
app.get('/api/ws/:ws/storage', h(req => {
  const { files, ...summary } = inventory(db,DATA_DIR,wsOr404(req.params.ws));
  return { ...summary, assets:files.length, hosted:hostedPanel() };
}));
app.get('/api/ws/:ws/performance/audit',h(req=>({latest:latestAudit(wsOr404(req.params.ws).id)})));
app.get('/api/ws/:ws/paid/meta/history',h(req=>{
  const w=wsOr404(req.params.ws);
  return {history:metaHistory(w)??null};
}));
app.post('/api/ws/:ws/paid/meta/history/sync',h(req=>{
  const w=wsOr404(req.params.ws);
  void syncMetaHistory(w,5*60000).catch(()=>{});
  return {history:metaHistory(w)??null};
}));
app.post('/api/ws/:ws/paid/:platform/report',h(async req=>{
  const {w,platform}=paidTarget(req);
  const {days,mode}=req.body??{};
  if(![1,7,30,90].includes(days)||!['auto','saved','refresh'].includes(mode))throw err(400,'Invalid reporting options.');
  const data=await channelReport(w,platform,daysFor(days),mode);
  if(days===7&&!data.cached&&!data.error&&data.read)observe(w,snapshot(w,platform,days,data.account,data.read));
  if(platform==='meta'&&mode!=='saved'&&!data.error&&data.read)void syncMetaHistory(w,mode==='refresh'?5*60000:undefined).catch(()=>{});
  return {...data,decisions:data.read&&!data.error?decisions(w,platform,data.read,days):undefined};
}));
app.post('/api/ws/:ws/paid/:platform/results',h(async req=>{
  const {w,platform}=paidTarget(req);
  const {days,at,csv,save}=req.body??{};
  if(![7,30,90].includes(days)||typeof save!=='boolean')throw err(400,'Invalid import.');
  const {read}=await channelReport(w,platform,days,'saved');
  if(!read||at!==read.at)throw err(409,'Report changed. Refresh and preview again.');
  return importCampaignRows(w,platform,read,days,csv,save);
}));
app.get('/api/ws/:ws/paid/:platform', h(req => {
  const { w, platform } = paidTarget(req);
  return paidBoard(w,platform);
}));
app.post('/api/ws/:ws/paid/:platform/sync', h(async req => {
  const { w, platform } = paidTarget(req);
  await syncPaid(w,platform);
  changedPaid(w.id);
  return { ok:true };
}));
app.put('/api/ws/:ws/paid/:platform/watch', h(req => {
  const { w, platform } = paidTarget(req);
  if (typeof req.body?.enabled !== 'boolean') throw err(400,'Choose on or off.');
  setPaidWatch(w, platform, req.body.enabled);
  changedPaid(w.id);
  return { ok:true };
}));
app.put('/api/ws/:ws/campaigns/:id/archive', h(req => {
  const w = wsOr404(req.params.ws);
  const campaign = one('SELECT * FROM campaigns WHERE id=? AND workspace_id=?',req.params.id,w.id);
  if (!campaign || typeof req.body?.archived !== 'boolean') throw err(400,'Select a brief in this business.');
  const flow = campaignFlow(campaign.id);
  if (req.body.archived && (campaign.status === 'in_progress' || flow.build === 'running' ||
      ['proposed','approved','executing'].includes(flow.action?.status)))
    throw err(409,'Resolve the open work or decision before archiving.');
  exec('UPDATE campaigns SET archived_at=? WHERE id=? AND workspace_id=?',req.body.archived ? now() : null,campaign.id,w.id);
  bus.emit('event',{ type:'campaign', wsId:w.id, id:campaign.id, ts:now() });
  return {ok:true};
}));

const campOut = (c: any) => { const config = J<Record<string, any>>(c.config, {}); return { ...c, config, missing: missingEssentials(c.platform, config), flow: campaignFlow(c.id) }; };
app.get('/api/ws/:ws/campaigns', h((req) => all(`SELECT * FROM campaigns WHERE workspace_id = ? ${req.query.platform ? 'AND platform = ?' : ''} ORDER BY updated_at DESC`, ...[wsOr404(req.params.ws).id, req.query.platform].filter(Boolean)).map(campOut)));
app.post('/api/ws/:ws/campaigns', h((req) => {
  const w = wsOr404(req.params.ws); const b = req.body ?? {};
  if (!['meta', 'google_ads'].includes(b.platform)) throw err(400, 'Platform must be meta or google_ads.');
  const id = uid('cmp'); const t = now();
  exec('INSERT INTO campaigns (id, workspace_id, platform, name, status, config, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?)', id, w.id, b.platform, b.name || 'Untitled campaign', 'draft', JSON.stringify(b.config ?? {}), t, t);
  return campOut(one('SELECT * FROM campaigns WHERE id = ?', id));
}));
app.put('/api/campaigns/:id', h((req) => {
  const c = one('SELECT * FROM campaigns WHERE id = ?', req.params.id); if (!c) throw err(404, 'Campaign not found.');
  if (c.archived_at) throw err(409,'Restore the brief before editing.');
  if (c.status === 'in_progress') throw err(409,'The team is working from this brief. Wait until it finishes.');
  const b = req.body ?? {};
  exec('UPDATE campaigns SET name = ?, config = ?, updated_at = ? WHERE id = ?', b.name ?? c.name, JSON.stringify(b.config ?? J(c.config, {})), now(), c.id);
  return campOut(one('SELECT * FROM campaigns WHERE id = ?', c.id));
}));
app.delete('/api/campaigns/:id', h((req) => {
  if (!one('SELECT id FROM campaigns WHERE id=? AND archived_at IS NOT NULL',req.params.id))
    throw err(409, 'Archive the brief before deleting.');
  closeChat(req.params.id); exec('DELETE FROM campaigns WHERE id = ?', req.params.id); exec('DELETE FROM keywords WHERE campaign_id = ?', req.params.id); exec('DELETE FROM chat_messages WHERE campaign_id = ?', req.params.id); return { ok: true }; }));
app.get('/api/campaigns/:id', h((req) => { const c = one('SELECT * FROM campaigns WHERE id = ?', req.params.id); if (!c) throw err(404, 'Campaign not found.'); return campOut(c); }));
app.get('/api/campaigns/:id/chat', h((req) => ({ messages: chatHistory(req.params.id), busy: chatBusy(req.params.id) })));
app.post('/api/campaigns/:id/chat', h((req) => { sendChat(req.params.id, String(req.body?.text ?? '')); return { ok: true }; }));

app.get('/api/ws/:ws/keywords', h((req) => all(`SELECT * FROM keywords WHERE workspace_id = ? ${req.query.campaign_id ? 'AND campaign_id = ?' : ''} ORDER BY negative, ad_group, keyword`, ...[wsOr404(req.params.ws).id, req.query.campaign_id].filter(Boolean))));
app.post('/api/ws/:ws/keywords', h((req) => {
  const w = wsOr404(req.params.ws); const b = req.body ?? {};
  const list = String(b.text ?? '').split(/\r?\n/).map((s) => s.trim()).filter(Boolean).slice(0, 500);
  if (b.campaign_id != null && !one("SELECT 1 FROM campaigns WHERE id=? AND workspace_id=? AND platform='google_ads' AND archived_at IS NULL", b.campaign_id,w.id))
    throw err(400,'Choose an available Google Ads brief for this business.');
  for (const raw of list) {
    // Accept Google's own notation: [exact], "phrase", plain = the default chosen in the form.
    const m = raw.match(/^\[(.+)\]$/) ? ['exact', raw.slice(1, -1)] : raw.match(/^"(.+)"$/) ? ['phrase', raw.slice(1, -1)] : [b.match_type ?? 'phrase', raw];
    exec('INSERT INTO keywords (id, workspace_id, campaign_id, source, keyword, match_type, negative, status, created_at) VALUES (?,?,?,?,?,?,?,?,?)', uid('kw'), w.id, b.campaign_id ?? null, 'user', m[1], m[0], b.negative ? 1 : 0, 'accepted', now());
  }
  return { added: list.length };
}));
app.put('/api/keywords/:id', h((req) => { const b = req.body ?? {}; exec('UPDATE keywords SET status = COALESCE(?, status), match_type = COALESCE(?, match_type) WHERE id = ?', b.status ?? null, b.match_type ?? null, req.params.id); return { ok: true }; }));
app.delete('/api/keywords/:id', h((req) => { exec('DELETE FROM keywords WHERE id = ?', req.params.id); return { ok: true }; }));
app.get('/api/ws/:ws/assets', h((req) => all(`SELECT * FROM assets WHERE workspace_id = ? ${req.query.platform ? 'AND platform = ?' : ''} ORDER BY created_at DESC LIMIT 300`, ...[wsOr404(req.params.ws).id, req.query.platform].filter(Boolean)).map((a) => ({ ...a, placements: J(a.placements, []) }))));

// ───────────────────────── connections
async function refreshMetaConnection(w: ReturnType<typeof wsOr404>) {
  const result = await checkMetaConnection(w, () => wsOr404(w.id), projectMetaAccess(w.id, w.cwd).read);
  bus.emit('event', { type: 'connection', wsId: w.id, ts: now() });
  const meta = metaReadiness(wsOr404(w.id));
  return { ...result, account_selected: !!meta.accountId, account_visible: meta.accountVerified };
}

app.get('/api/ws/:ws/connections', h((req) => {
  const w = wsOr404(req.params.ws);
  const meta = metaReadiness(w);
  const composio = composioSetupStatus(w.id);
  const healthCheck = one("SELECT status, finished_at FROM pipeline_runs WHERE workspace_id = ? AND pipeline_id = 'connections-check' ORDER BY rowid DESC LIMIT 1", w.id);
  let browser = false;
  try { browser = !!browserExecutable(); } catch { /* the connection page explains how to set it up */ }
  return { google: googleStatus(w.id), items: all('SELECT * FROM connections WHERE workspace_id = ?', w.id).map((c) => ({ ...c, detail: J(c.detail, {}) })),
    probe: kvGet<any>(`probe_${w.id}`, null), locks: metaApplyLocks(w), meta_access: projectMetaAccess(w.id, w.cwd), connectors: w.settings.connectors ?? [], composio: { ...composio, configured: composio.oauthConnected || !!composioEndpoint(w.id), check: kvGet(`composio_check_${w.id}`, null) }, redirect_uri: `${panel.origin}/api/oauth/google/callback`,
    meta_connection: { ...meta.connection, read_enabled: meta.readEnabled, account_selected: !!meta.accountId,
      account_visible: meta.accountVerified },
    browser: { installed: browser, interactive: browser && interactiveBrowser() }, health_check: healthCheck ?? null,
    gsc_last_sync: kvGet<string>(`gsc_sync_${w.id}`, ''), gsc_failed_at: kvGet<string>(`gsc_failed_${w.id}`, '') };
}));

app.get('/api/ws/:ws/connections/model', h(async (req) => {
  const w = wsOr404(req.params.ws);
  return resolveAgencyModel(w.id, w.settings.agency_model, claudeLoginPath(), { id: 'desk', kind: 'operator' },
    { plan: w.settings.model_plan, defaultModel: w.settings.default_model })
    .then(({ scope, choice }) => ({ state: 'available', scope, provider: choice.provider, model: choice.model }), error => {
      const reason = (error as Error).message;
      return { state: /^(?:Agency models: )(?:Connect|Sign in)/i.test(reason) ? 'missing' : 'unknown', reason };
    });
}));
app.post('/api/ws/:ws/connections/meta-check', h(req => refreshMetaConnection(wsOr404(req.params.ws))));
app.get('/api/ws/:ws/desk/meta-access', h(req => metaChatState(wsOr404(req.params.ws))));
app.put('/api/ws/:ws/desk/meta-access', h(req => {
  const w = wsOr404(req.params.ws);
  const state = setMetaChatWrite(w, req.body);
  bus.emit('event', { type:'meta_access', wsId:w.id, ts:now() });
  return state;
}));
app.get('/api/ws/:ws/edit-access',h(req=>metaApplyLocks(wsOr404(req.params.ws))));
// One switch for both ad platforms. The Google Ads and Meta Ads pages name their own platform.
app.put('/api/ws/:ws/edit-access',h(req=>{
  const w=wsOr404(req.params.ws), {write,platform}=req.body??{};
  if(typeof write!=='boolean') throw err(400,'Choose on or off.');
  if(platform!==undefined&&platform!=='meta'&&platform!=='google_ads') throw err(400,'Choose Meta Ads or Google Ads.');
  const access=setEditAccess(w,write,platform);
  bus.emit('event',{type:'meta_access',wsId:w.id,ts:now()});
  return access;
}));
app.put('/api/ws/:ws/connections/meta-access', h(req => {
  const w = wsOr404(req.params.ws);
  const patch = metaAccessPatch(req.body);
  if (patch.write && projectMetaAccess(w.id, w.cwd).legacy.broad)
    throw err(423, 'A broad or conditional Meta rule in the project still blocks approved writes.');
  saveMetaAccess(w.id, null, patch);
  if (patch.read === false) {
    setPaidWatch(w,'meta',false);
    changedPaid(w.id);
  }
  bus.emit('event', { type: 'meta_access', wsId: w.id, ts: now() });
  return projectMetaAccess(w.id, w.cwd);
}));
app.post('/api/ws/:ws/connections/probe', h((req) => probeEngine(wsOr404(req.params.ws).id)));
function clearComposioProbe(id: string) {
  kvSet(`composio_check_${id}`, null);
  const probe = kvGet<any>(`probe_${id}`, null);
  if (probe?.connectors) kvSet(`probe_${id}`, { ...probe, connectors: probe.connectors.filter((c: any) => c.name !== 'composio') });
}
function reportComposioChange(id: string) {
  clearComposioProbe(id);
  exec("DELETE FROM connections WHERE workspace_id = ? AND key IN ('search_console','ga4','google_drive','google_ads')", id);
  bus.emit('event', { type: 'connection', wsId: id, ts: now() });
}
app.get('/api/ws/:ws/connections/crm', h(req=>crmStatus(wsOr404(req.params.ws).id)));
app.post('/api/ws/:ws/connections/crm', h(async req=>{
  const id=wsOr404(req.params.ws).id;
  const response=await crmAction(id,req.body);
  if (['bind','unlink'].includes(req.body.action)) bus.emit('event',{type:'connection',wsId:id,ts:now()});
  return response;
}));
const composioRedirectUri = `${panel.origin}/api/oauth/composio/callback`;
googleCallback.uri = composioRedirectUri;
app.get('/api/ws/:ws/connections/composio/authorize', h(async (req, res) => {
  const { id } = wsOr404(req.params.ws);
  res.set({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' });
  try { res.redirect(await beginConnectAuthorization(id, composioRedirectUri)); }
  catch { res.status(502).type('html').send('<!doctype html><meta charset="utf-8"><title>Composio</title><p>پنل نتوانست لینک ورود Composio را بسازد. به چت برگرد و دوباره امتحان کن.</p><a href="/#/desk/composio">Shahkelid</a>'); }
}));
app.get('/api/oauth/composio/callback', h(async (req, res) => {
  res.set({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' });
  try {
    const id = await finishConnectAuthorization(String(req.query.state ?? ''), req.query.error ? '' : String(req.query.code ?? ''), id => !!workspace(id));
    const { checked, changed } = await refreshSignedIn(id);
    changed.forEach(reportComposioChange);
    googleSignedIn(id);
    const message = checked ? 'ورود به Composio انجام شد. به چت پنل برگرد.' : 'ورود تأیید شد. به چت برگرد و وضعیت حساب‌ها را دوباره بررسی کن.';
    res.type('html').send(`<!doctype html><meta charset="utf-8"><title>Composio</title><p dir="rtl">${message}</p><a href="/#/desk/composio">Shahkelid</a>`);
  } catch {
    res.status(400).type('html').send('<!doctype html><meta charset="utf-8"><title>Composio</title><p dir="rtl">ورود کامل نشد. از پنل یک لینک تازه باز کن.</p><a href="/#/desk/composio">Shahkelid</a>');
  }
}));
app.post('/api/ws/:ws/connections/composio/link', h(async (req, res) => {
  const { id } = wsOr404(req.params.ws);
  if (!isComposioToolkit(req.body?.toolkit)) throw err(400, 'Choose a supported Google service.');
  res.set('Cache-Control', 'no-store');
  const { changed, ...link } = await beginComposioLink(id, req.body.toolkit);
  if (changed) reportComposioChange(id);
  return link;
}));
app.post('/api/ws/:ws/connections/composio/share', h(async (req) => {
  const { id } = wsOr404(req.params.ws);
  const status = await shareComposio(id, String(req.body?.from ?? '')).catch(e => { throw err(409, (e as Error).message); });
  reportComposioChange(id);
  return status;
}));
app.get('/api/platform/rules', h(() => ({ rules: listRules(), health: platformHealth() })));
app.post('/api/platform/rules', h((req) => { try { return saveRule({ rule: String(req.body?.rule ?? ''), area: req.body?.area }); } catch (e) { throw err(400, (e as Error).message); } }));
app.delete('/api/platform/rules/:id', h((req) => ({ ok: removeRule(req.params.id) })));
app.post('/api/ws/:ws/connections/composio/ads-account', h(async (req) => {
  const { id } = wsOr404(req.params.ws);
  if (!await chooseGoogleAccount(id, String(req.body?.id ?? ''))) throw err(409, 'That Google Ads account is not available for this business.');
  await refreshComposioAccounts(id).catch(() => false);
  bus.emit('event', { type: 'workspace', wsId: id, ts: now() });
  reportComposioChange(id);
  return composioSetupStatus(id);
}));
app.post('/api/ws/:ws/connections/composio/accounts', h(async (req) => {
  const { id } = wsOr404(req.params.ws);
  if (await refreshComposioAccounts(id)) reportComposioChange(id);
  return composioSetupStatus(id);
}));
app.put('/api/ws/:ws/connections/composio', h((req) => {
  const w = wsOr404(req.params.ws);
  saveComposio(w.id, String(req.body?.url ?? '').trim().slice(0, 4000), String(req.body?.header ?? '').trim().slice(0, 80), String(req.body?.value ?? '').trim().slice(0, 4000));
  reportComposioChange(w.id);
  return { configured: true };
}));
app.delete('/api/ws/:ws/connections/composio', h((req) => {
  const w = wsOr404(req.params.ws);
  removeComposio(w.id);
  reportComposioChange(w.id);
  return { configured: false };
}));
app.post('/api/ws/:ws/connections/composio/check', h(async (req) => {
  const w = wsOr404(req.params.ws);
  const endpoint = JSON.stringify(composioEndpoint(w.id));
  const tools = await listComposioTools(w.id);
  if (JSON.stringify(composioEndpoint(w.id)) !== endpoint) throw err(409, 'The Composio session changed. Check it again.');
  const check = { checked_at: now(), google_ads: tools.includes('GOOGLEADS_SEARCH_GAQL'),
    gsc: tools.includes('GOOGLE_SEARCH_CONSOLE_SEARCH_ANALYTICS_QUERY') && tools.includes('GOOGLE_SEARCH_CONSOLE_LIST_SITES'),
    drive: tools.includes('GOOGLEDRIVE_GET_FILE_METADATA') && tools.includes('GOOGLEDRIVE_FIND_FILE') && tools.includes('GOOGLEDRIVE_DOWNLOAD_FILE'),
    sheets: tools.includes('GOOGLESHEETS_GET_SPREADSHEET_INFO'),
    ga4: tools.includes('GOOGLE_ANALYTICS_RUN_REPORT') };
  kvSet(`composio_check_${w.id}`, check);
  bus.emit('event', { type: 'connection', wsId: w.id, ts: now() });
  return check;
}));

function apiProvider(raw: string): ApiProvider {
  const provider = apiProviders.find(value => value === raw);
  if (!provider) throw err(404, 'Unknown model provider.');
  return provider;
}
app.get('/api/ws/:ws/model-connections', h(req => {
  const { id } = wsOr404(req.params.ws);
  return { api: Object.fromEntries(apiProviders.map(provider => [provider, credentialStatus(id, provider)])), google: geminiAuthStatus(id),
    custom: customConnectionStatus(id) };
}));
app.get('/api/ws/:ws/model-connections/:provider/models', h(async req => {
  const { id } = wsOr404(req.params.ws);
  const provider = apiProvider(req.params.provider);
  return supportedApiModels(provider, await listApiModels(id, provider));
}));
const previewRoles = [
    { id: 'desk', name: 'Agency Director · quick request', kind: 'operator', workload: 'fast' },
    { id: 'desk', name: 'Agency Director · complex analysis', kind: 'operator', workload: 'deep' },
    { ...agentById('meta-builder')!, name: 'Daily ads monitoring', workload: 'fast', preview: 'meta-pulse' },
    { ...agentById('seo-onpage-auditor')!, name: 'Research and strategy', kind:'strategist' },
    { ...agentById('meta-builder')!, name: 'Copywriting and production' },
    { ...agentById('ops-integrations')!, name: 'Browser and tracking review', workload: 'standard', browser: true },
  ] as const;
type PreviewRole = typeof previewRoles[number];
const previewId = (role:PreviewRole) => 'preview' in role ? role.preview : role.id === 'desk' && 'workload' in role ? `desk-${role.workload}` : role.id;
function previewRoute(w:ReturnType<typeof wsOr404>, role:PreviewRole, signal?:AbortSignal) {
  const legacy = one('SELECT model FROM agent_config WHERE workspace_id = ? AND agent_id = ?', w.id, role.id)?.model;
  return resolveAgencyModel(w.id, w.settings.agency_model, claudeLoginPath(), role, {
    legacy, plan:w.settings.model_plan, defaultModel:w.settings.default_model, signal,
    workload:'workload' in role ? role.workload : undefined, browser:'browser' in role ? role.browser : undefined,
  });
}
app.get('/api/ws/:ws/model-routing', h(async req => {
  const w = wsOr404(req.params.ws);
  return Promise.all(previewRoles.map(async role => {
    const info = {id:previewId(role),name:role.name};
    try { return {...info,...(await previewRoute(w,role)).choice}; }
    catch (error) { return {...info,reason:(error as Error).message}; }
  }));
}));
const checkingModels = new Set<string>();
app.post('/api/ws/:ws/model-routing/check',h(async (req,res)=>{
  const w=wsOr404(req.params.ws);
  const role=previewRoles.find(r=>previewId(r)===req.body?.role);
  if(!role) throw err(400,'Unknown model route.');
  if(checkingModels.has(w.id)) throw err(409,'A model check is already running for this business.');
  checkingModels.add(w.id);
  const ac=new AbortController();
  res.once('close',()=>ac.abort());
  try {
    const {settings,choice}=await previewRoute(w,role,ac.signal);
    if(!choice.model || choice.model!==req.body.model || choice.provider!==req.body.provider)
      throw err(409,'Model selection changed. Refresh the model list and try again.');
    return await checkModel(w.id,settings,choice.model,claudePath(),ac.signal);
  } finally { checkingModels.delete(w.id); }
}));
app.put('/api/ws/:ws/model-connections/:provider', h(async req => {
  const { id } = wsOr404(req.params.ws);
  const provider = apiProvider(req.params.provider);
  if (provider === 'custom') {
    const result = await connectCustomApi(id, req.body, undefined, () => wsOr404(id));
    bus.emit('event', { type: 'connection', wsId: id, ts: now() });
    return result;
  }
  const key = String(req.body?.key ?? '').trim();
  const previous = modelKey(id, provider);
  await verifyModelKey(provider, key);
  wsOr404(id);
  if (modelKey(id, provider) !== previous) throw err(409, 'The API connection changed. Try again.');
  storeModelKey(id, provider, key);
  clearApiModels(id, provider);
  bus.emit('event', { type: 'connection', wsId: id, ts: now() });
  return credentialStatus(id, provider);
}));
app.delete('/api/ws/:ws/model-connections/:provider', h(req => {
  const { id } = wsOr404(req.params.ws);
  const provider = apiProvider(req.params.provider);
  removeModelKey(id, provider);
  clearApiModels(id, provider);
  if (provider === 'custom') forgetCustomCatalogue(id);
  bus.emit('event', { type: 'connection', wsId: id, ts: now() });
  return credentialStatus(id, provider);
}));
const geminiRedirect = `${panel.loopback}/api/oauth/gemini/callback`;
app.put('/api/ws/:ws/gemini/client', h(req => {
  const { id } = wsOr404(req.params.ws);
  setGeminiClient(id, req.body);
  refreshModelConnections();
  bus.emit('event', { type: 'connection', wsId: id, ts: now() });
  return geminiAuthStatus(id);
}));
app.post('/api/ws/:ws/gemini/check', h(async req => {
  const { id } = wsOr404(req.params.ws);
  const parsed = agencyModelSettings.safeParse(req.body);
  if (!parsed.success || parsed.data.provider !== 'gemini' || parsed.data.auth !== 'oauth' || !parsed.data.project)
    throw err(400, 'Enter a valid Google Cloud project ID and optional Vertex AI model ID.');
  await resolveAgencyModel(id, parsed.data, claudeLoginPath(), { id: 'desk', kind: 'operator' }, { workload: 'standard' });
  return { ok: true };
}));
app.get('/api/ws/:ws/gemini/authorize', h((req, res) => {
  res.redirect(geminiAuthUrl(wsOr404(req.params.ws).id, geminiRedirect));
}));
app.post('/api/ws/:ws/gemini/disconnect', h(req => {
  const { id } = wsOr404(req.params.ws);
  disconnectGemini(id);
  refreshModelConnections();
  bus.emit('event', { type: 'connection', wsId: id, ts: now() });
  return { connected: false };
}));
app.get('/api/oauth/gemini/callback', h(async (req, res) => {
  res.set({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' });
  let message = 'Google Cloud sign-in was cancelled. Start again from Connections.';
  if (!req.query.error) {
    try {
      const wsId = await finishGeminiAuth(String(req.query.state ?? ''), String(req.query.code ?? ''));
      refreshModelConnections();
      bus.emit('event', { type: 'connection', wsId, ts: now() });
      message = 'Google Cloud sign-in completed for Gemini.';
    } catch { message = 'Google Cloud sign-in failed. Check your Desktop OAuth client and try again.'; }
  }
  res.type('html').send(`<!doctype html><meta charset="utf-8"><title>Gemini sign-in</title><p>${message}</p><a href="/#/connections/models">Back to Agency models</a>`);
}));
app.get('/api/chatgpt/status', h(() => codexStatus()));
app.get('/api/chatgpt/models', h(async (req) => (await codexModels(req.query.refresh === '1')).map(({ model, displayName, description, isDefault, inputModalities }) => ({ model, displayName, description, isDefault, inputModalities }))));
const modelLoginFinished = () => { refreshModelConnections(); bus.emit('event', { type: 'model_login', ts: now() }); };
function checkModelAccountChange() {
  const { running, queued } = engineState();
  if (running.length || queued.length || deskHasActiveReplies() || all('SELECT id FROM campaigns').some(c => chatBusy(c.id)))
    throw err(409, 'Wait for the current jobs and chat replies to finish before changing the account.');
}
app.post('/api/chatgpt/login', h(() => beginCodexLogin(modelLoginFinished)));
app.post('/api/chatgpt/login/callback', h(async (req) => { try { return await finishCodexLogin(req.body?.value); } catch (e) { throw err(400, (e as Error).message); } }));
app.post('/api/chatgpt/logout', h(async () => { checkModelAccountChange(); const status = await disconnectCodex(); modelLoginFinished(); return status; }));
// The Claude account the engine runs on (one per computer, shared by every project in the panel).
app.get('/api/claude/account', h(() => claudeAccount(claudePath())));
app.get('/api/claude/oauth-status', h(async () => { const signing_in = claudeSigningIn(); return { ...await claudeAccount(claudeLoginPath(), true), signing_in, problem: claudeLoginProblem() }; }));
app.post('/api/claude/login/callback', h(async (req) => { try { return await finishClaudeLogin(req.body?.value); } catch (e) { throw err(400, (e as Error).message); } }));
app.post('/api/claude/login', h((req) => {
  return startClaudeLogin(claudeLoginPath(), req.body?.email, modelLoginFinished);
}));
app.post('/api/claude/logout', h(async () => { checkModelAccountChange(); const status = await disconnectClaude(claudeLoginPath()); modelLoginFinished(); return status; }));
app.put('/api/claude/token', h((req) => { setPanelToken(String(req.body?.token ?? '')); return claudeAccount(claudePath()); }));
app.delete('/api/claude/token', h(() => { clearPanelToken(); return claudeAccount(claudePath()); }));
app.post('/api/google/client', h((req) => {
  const { client_id, client_secret } = req.body ?? {};
  if (!/\.apps\.googleusercontent\.com$/.test(String(client_id ?? '').trim()) || !client_secret) throw err(400, 'Enter a valid Google OAuth client ID and secret.');
  setOauthClient(client_id, client_secret); return { ok: true };
}));
app.get('/api/ws/:ws/google/connect', h((req) => ({ url: authUrl(wsOr404(req.params.ws).id, `${panel.origin}/api/oauth/google/callback`) })));
app.get('/api/ws/:ws/google/authorize', h((req, res) => {
  res.redirect(authUrl(wsOr404(req.params.ws).id, `${panel.origin}/api/oauth/google/callback`));
}));
function reportGoogleChange(id: string) {
  exec("DELETE FROM connections WHERE workspace_id = ? AND key IN ('search_console','ga4','google_drive')", id);
  bus.emit('event', { type: 'connection', wsId: id, ts: now() });
}
app.post('/api/ws/:ws/google/disconnect', h((req) => {
  const { id } = wsOr404(req.params.ws);
  disconnectGoogle(id);
  reportGoogleChange(id);
  return { ok: true };
}));
app.get('/api/oauth/google/callback', async (req, res) => {
  const page = (title: string, body: string) => {
    const message = body.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
    return res.send(`<!doctype html><meta charset="utf-8"><title>${title}</title><body style="font:16px system-ui;max-width:520px;margin:15vh auto;padding:0 24px;color:#0b0b0b"><h2>${title}</h2><p>${message}</p><p><a href="/#/connections">Back to the panel</a></p>`);
  };
  if (req.query.error) return page('Google connection cancelled', String(req.query.error));
  try {
    const wsId = await finishAuth(String(req.query.state ?? ''), String(req.query.code ?? ''));
    reportGoogleChange(wsId);
    page('Google connected', 'Search Console and Drive access are now available to this workspace. You can close this tab.');
  } catch (e: any) { page('Google connection failed', e.message); }
});
app.get('/api/ws/:ws/gsc/sites', h((req) => gscSites(wsOr404(req.params.ws).id)));
app.post('/api/ws/:ws/gsc/sync', h(req => refreshSearchConsole(wsOr404(req.params.ws).id)));
app.get('/api/ws/:ws/gsc', h(req => {
  const w = wsOr404(req.params.ws);
  return { ...gscData(w.id), site: w.settings.gsc_site ?? null, google: googleReadStatus(w.id),
    last_sync: kvGet<string>(`gsc_sync_${w.id}`, ''), failed_at: kvGet<string>(`gsc_failed_${w.id}`, '') };
}));
app.get('/api/google/client', h((req) => { const c = oauthClient(String(req.query.ws ?? '')); return { configured: !!c, source: c?.source ?? null }; }));

mountHq(app, h, wsOr404);
mountTrust(app, h, err, wsOr404);
mountDesk(app, h, err, wsOr404);
mountProjects(app, h, err);
mountUptime(app, h, err, wsOr404);
mountAutomations(app, h, err, wsOr404);
mountTelegram(app, h);
mountEvals(app, h, err, wsOr404);
mountVideo(app, h, err, wsOr404);

// ───────────────────────── the owner's phone (Telegram): what it may ask the server for
/** Who is working and what is waiting, in plain lines, for the /status command. Names and counts only. */
function phoneStatus(): string {
  const st = engineState();
  const working = st.running.length ? all(`SELECT r.agent_id, w.name FROM runs r JOIN workspaces w ON w.id = r.workspace_id WHERE r.id IN (${st.running.map(() => '?').join(',')})`, ...st.running) : [];
  const waiting = all("SELECT w.name, SUM(a.status = 'proposed') AS decide, SUM(a.status = 'approved') AS apply FROM actions a JOIN workspaces w ON w.id = a.workspace_id WHERE a.status IN ('proposed', 'approved') GROUP BY w.id ORDER BY w.created_at");
  return [working.length ? `Working now: ${working.map((r) => `${agentById(r.agent_id)?.name ?? 'an agent'} (${r.name})`).join(', ')}.` : 'No one is working right now.',
    ...(st.queued.length ? [`${st.queued.length} more ${st.queued.length === 1 ? 'job is' : 'jobs are'} waiting to start.`] : []),
    ...(waiting.length ? waiting.map((x) => `${x.name}: ${x.decide} to decide, ${x.apply} approved and waiting to be applied.`) : ['Nothing is waiting for you.'])].join('\n');
}

// ───────────────────────── live stream
app.get('/api/stream', (req, res) => {
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store, no-transform', Connection: 'keep-alive' });
  res.write('retry: 3000\n\n');
  const send = (e: unknown) => res.write(`data: ${JSON.stringify(e)}\n\n`);
  const ping = setInterval(() => res.write(': ping\n\n'), 25_000);
  bus.on('event', send);
  req.on('close', () => { clearInterval(ping); bus.off('event', send); });
});

// ───────────────────────── static UI
const dist = join(ROOT, 'dist');
if (existsSync(dist)) {
  app.use(express.static(dist));
  app.get(/^(?!\/api\/).*/, (_req, res) => res.sendFile(join(dist, 'index.html')));
}

if (hostedPanel()) {
  mkdirSync(PROJECTS_DIR, {recursive:true, mode:0o700});
  for (const w of all('SELECT id, cwd FROM workspaces')) projectFolder(w.cwd,w.id,true);
}
seed();
recoverOnBoot();
recoverDeskUpdates();
startScheduler();
startCustomJobs();
// Every business is looked at, so a problem found in one is noticed in the others before the owner meets it.
setTimeout(() => void sweepPlatform().catch(() => {}), 120_000).unref();
setInterval(() => void sweepPlatform().catch(() => {}), 6 * 3600_000).unref();
setTimeout(scheduledMetaHistory,30000).unref();
setInterval(scheduledMetaHistory,60*60000).unref();
const refreshReports = () => dueReportRefresh(reportChanged).catch(() => console.error('Could not refresh the daily report figures.'));
setTimeout(refreshReports, 20_000).unref();
setInterval(refreshReports, 15 * 60_000).unref();
const checkWatches = () => duePaidReads((id, platform, failed) => {
  reportPaidWatch(id, platform, failed); changedPaid(id);
}).catch(() => console.error('Could not complete the scheduled advertising check.'));
setInterval(checkWatches, 60_000).unref();
setTimeout(checkWatches, 5000).unref();
bus.on('event', (e) => { try { telegramEvent(e); } catch (x) { console.error('[telegram]', (x as Error).message); } });
startTelegram({
  digest: (wsId) => digestFor(wsOr404(wsId)), status: phoneStatus,
  decide: (id, decision, note) => { const a = decideAction(id, { decision, note, via: 'phone' }); bus.emit('event', { type: 'action', id: a.id, wsId: a.workspace_id, ts: now() }); },
});
// start.cmd asks for the browser to open once the panel can answer, not before.
const openPanel = () => {
  if (process.env.AGENCY_OPEN_BROWSER === '1' && process.platform === 'win32')
    spawn('cmd', ['/c', 'start', '', panel.origin], { windowsHide: true, stdio: 'ignore' }).on('error', () => console.log(`Open ${panel.origin} in your browser.`));
};
const listener = app.listen(PORT, HOST, (error?: Error) => {
  if ((error as NodeJS.ErrnoException)?.code === 'EADDRINUSE' && process.env.AGENCY_OPEN_BROWSER === '1') {
    console.log(`Shahkelid is already running at ${panel.origin}. Opening it.`);
    openPanel();
    setTimeout(() => process.exit(0), 1000);
    return;
  }
  if (error) {
    console.error(`Could not start Shahkelid: ${error.message}`);
    process.exit(1);
  }
  console.log(`Shahkelid running at ${panel.origin}`);
  openPanel();
});
if (process.platform !== 'win32') {
  process.once('SIGTERM', () => {
    listener.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 8_000).unref();
  });
}


