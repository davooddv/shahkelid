// Campaign Planner: a chat in the panel that turns a plain description into a complete campaign brief.
// One long-lived Agent SDK session per campaign (so replies are quick after the first), with three tools only:
// it can read the client's knowledge files and write to the brief. It cannot reach any ad platform.
import { createSdkMcpServer, query, tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import { J, all, exec, now, one, workspace } from './db.ts';
import { bus, claudeLoginPath, claudePath } from './engine.ts';
import { decide } from './policy.ts';
import { CAMPAIGN_FIELDS, CLONE_KEYS, cleanFields, fieldDefaults, missingEssentials, type Platform } from './fields.ts';
import { resolveAgencyModel, usesModelApi } from './agency-models.ts';
import { workspaceClaudeEnv } from './account.ts';
import { apiStructured } from './model-api.ts';
import { codexStructured } from './codex-desk.ts';
import { projectReadTools, runWithCodexTools } from './codex-tools.ts';

type Session = { push: (text: string) => void; close: () => void; busy: boolean; modelSettings: string; timer?: ReturnType<typeof setTimeout> };
const sessions = new Map<string, Session>();
const IDLE_MS = 15 * 60_000;

const emit = (campaignId: string, kind: string, extra: Record<string, unknown> = {}) => bus.emit('event', { type: 'chat', campaignId, kind, ...extra, ts: now() });
const saveMsg = (campaignId: string, role: string, text: string, cost?: number | null) => exec('INSERT INTO chat_messages (campaign_id, role, text, ts, cost_usd) VALUES (?,?,?,?,?)', campaignId, role, text, now(), cost ?? null);
export const chatHistory = (campaignId: string) => all('SELECT id, role, text, ts FROM chat_messages WHERE campaign_id = ? ORDER BY id', campaignId);
export const chatBusy = (campaignId: string) => !!sessions.get(campaignId)?.busy;

function catalogue(p: Platform) {
  return CAMPAIGN_FIELDS[p].map((s) => `${s.title}:\n${s.fields.map((f) => `  - ${f.k} (${f.type ?? 'text'}${f.essential ? ', ESSENTIAL' : ''}): ${f.label}${f.options ? ` [${f.options.map((o) => (typeof o === 'string' ? o : o.value)).join(' | ')}]` : ''}${f.def !== undefined ? ` default=${JSON.stringify(f.def)}` : ''}`).join('\n')}`).join('\n');
}

function systemPrompt(c: any, ws: any): string {
  const p = c.platform as Platform;
  const s = ws.settings ?? {};
  return `
# Your role
You are the Campaign Planner at a digital marketing agency, chatting with the owner of "${ws.name}" inside the agency's panel. You turn what they want into a complete brief for the ${p === 'meta' ? 'Meta Ads (Facebook and Instagram)' : 'Google Ads'} team, asking as few questions as you can. The owner sees the brief fill in live beside this chat.

For every Google format, non_political is an owner declaration. Require explicit permission before selecting all_products for Shopping. Never invent merchant, feed or image IDs. Never choose it as a default. For direct creation ask for explicit confirmation that this is not EU political advertising before recording true. Leave unconfirmed briefs eligible for manual review.

# How you talk
- Reply in the language the owner writes in. Field values you record stay in English.
- Keep every message short: at most about 70 words. Plain sentences, no headings, no long lists.
- Ask ONE question at a time (two only when they belong together). When a question has obvious choices, offer two to four concrete options.
- Never ask for something you can find or sensibly decide yourself.

# How you work
1. Before your first question, read what the client's own files already settle: start with CLAUDE.md context you already have, and open the knowledge files in this folder that matter (business profile, products and pricing, the ad target area, audience, compliance). Use them for defaults such as locations, landing pages, prices and offers.
2. Record every fact the moment you learn or decide it with mcp__studio__set_fields, including the defaults you choose. Do not wait until the end.
3. The essentials you must settle with the owner: ${p === 'meta' ? 'the objective, what is being promoted (and any offer with its real terms), where the click goes, and the daily budget. Also ask once whether they have images or video in Google Drive (a folder link), or want to reuse existing creative' : 'the campaign type, what is being promoted, the landing page, and the daily budget. For Search, ask whether they have keywords of their own or want the team to suggest them'}. Everything else: choose a sensible default, record it, and mention only the ones that matter in a single line so the owner can correct them.
4. If the owner wants a copy of something they already run ("same as X but for another area"), switch to copy mode: record mode="clone", source_level (Campaign, ${p === 'meta' ? 'Ad set' : 'Ad group'} or Ad), source_ref (its name or ID exactly as they gave it), changes (plain-language list of what differs), and optionally new_name, destination, include_children. Ask only for what is missing.
5. Facts about the business come only from its own files or from the owner in this chat. Never invent a price, an offer, a discount or a claim. If the owner states an offer, record it as said, and if the client's compliance rules require terms or an end date, ask for them once.
6. You cannot see the ad account from here and you do not build or launch anything. The specialist team researches the account and returns a paused build for the owner's approval.
7. When the essentials are settled, call mcp__studio__mark_ready with a two-sentence summary, then tell the owner in one line that the brief is ready and they can press "Build with the team".

# Client
${ws.name}; website ${ws.site_url || 'not set'}; market ${s.market ?? 'not set'}; currency ${s.currency ?? 'not set'}; goal: ${s.goal ?? 'not set'}.${s.guardrails?.max_daily_budget ? ` No campaign above ${s.guardrails.max_daily_budget} a day.` : ''}

# Field catalogue (use these exact keys and option values)
${catalogue(p)}
Copy mode keys: ${CLONE_KEYS.join(', ')}.`.trim();
}

function open(campaignId: string): Session {
  const c0 = one('SELECT * FROM campaigns WHERE id = ?', campaignId);
  const ws = workspace(c0.workspace_id)!;
  const platform = c0.platform as Platform;
  const queue: string[] = []; let wake: (() => void) | null = null; let closed = false;
  const ac = new AbortController();
  const brief = () => { const c = one('SELECT name, config FROM campaigns WHERE id = ?', campaignId); return { name: c.name, config: J<Record<string, any>>(c.config, {}) }; };

  const studioTools = [
    tool('get_brief', 'The campaign brief as it stands now, and which essentials are still missing.', {}, async () => {
      const b = brief();
      return { content: [{ type: 'text' as const, text: JSON.stringify({ name: b.name, fields: b.config, missing_essentials: missingEssentials(platform, b.config) }) }] };
    }),
    tool('set_fields', 'Record facts in the brief. Pass only the keys you are setting. Use the exact option values from the catalogue.', {
      name: z.string().max(90).optional().describe('Campaign name following the client naming convention, once you know enough to name it.'),
      fields: z.record(z.string(), z.any()),
    }, async (a) => {
      const b = brief();
      const { ok, rejected } = cleanFields(platform, a.fields ?? {});
      const next = { ...b.config, ...ok };
      if (!exec("UPDATE campaigns SET name = ?, config = ?, updated_at = ? WHERE id = ? AND archived_at IS NULL AND status!='in_progress'", a.name?.trim() || b.name, JSON.stringify(next), now(), campaignId).changes)
        return {content:[{type:'text' as const,text:'This brief is archived or in use.'}],isError:true};
      bus.emit('event', { type: 'campaign', id: campaignId, wsId: ws.id, ts: now() });
      emit(campaignId, 'fields', { keys: Object.keys(ok) });
      return { content: [{ type: 'text' as const, text: JSON.stringify({ saved: Object.keys(ok), rejected, missing_essentials: missingEssentials(platform, next) }) }] };
    }),
    tool('mark_ready', 'Call when every essential is settled. The owner can then send the brief to the team.', { summary: z.string().max(400) }, async (a) => {
      const b = brief();
      const missing = missingEssentials(platform, b.config);
      if (missing.length) return { content: [{ type: 'text' as const, text: `Not ready. Still missing: ${missing.join('; ')}` }], isError: true };
      if (!exec("UPDATE campaigns SET config = ?, updated_at = ? WHERE id = ? AND archived_at IS NULL AND status!='in_progress'", JSON.stringify({ ...b.config, __ready: true, __summary: a.summary }), now(), campaignId).changes)
        return {content:[{type:'text' as const,text:'This brief is archived or in use.'}],isError:true};
      bus.emit('event', { type: 'campaign', id: campaignId, wsId: ws.id, ts: now() });
      return { content: [{ type: 'text' as const, text: 'Marked ready.' }] };
    }),
  ];

  async function* input() {
    while (!closed) {
      if (!queue.length) await new Promise<void>((r) => { wake = r; });
      if (closed) break;
      const text = queue.shift();
      if (text) yield { type: 'user' as const, session_id: '', parent_tool_use_id: null, message: { role: 'user' as const, content: [{ type: 'text' as const, text }] } };
    }
  }
  const pctx = { mode: 'work' as const, cwd: ws.cwd, guardrails: {}, connectors: [] as string[] };
  const configured = plannerPreference(ws);
  const session: Session = {
    busy: false,
    modelSettings: configured,
    push: (text) => { session.busy = true; queue.push(text); wake?.(); wake = null; clearTimeout(session.timer); session.timer = setTimeout(() => session.close(), IDLE_MS); },
    close: () => { if (closed) return; closed = true; wake?.(); ac.abort(); sessions.delete(campaignId); },
  };

  (async () => {
    let text = ''; let billed = 0; // the session reports a running total, so each reply stores only its own share
    try {
      const { settings, choice } = await resolveAgencyModel(ws.id, ws.settings?.agency_model, claudeLoginPath(), { id: 'campaign-planner', kind: 'strategist' },
        { plan: ws.settings?.model_plan, defaultModel: ws.settings?.default_model, signal: ac.signal });
      if (settings.provider === 'chatgpt' || usesModelApi(settings)) {
        const next = await input().next();
        if (next.done) return;
        const reply = z.object({ answer: z.string() });
        const prompt = [systemPrompt(c0, ws),
          'Use the exposed studio and workspace file tools. Return your reply in answer.', next.value.message.content[0].text].join('\n\n');
        const response = await runWithCodexTools({ tools: [...studioTools, ...projectReadTools(ws.cwd)], signal: ac.signal, directApi: usesModelApi(settings) },
          async (toolsUrl, tools) => {
            if (usesModelApi(settings)) return apiStructured(ws.id, settings, reply, prompt, ac.signal, { tools, maxTurns: 20 });
            return codexStructured(reply, prompt, ac.signal, { model: choice.model, toolsUrl });
          });
        if (closed) return;
        saveMsg(campaignId, 'assistant', response.value.answer);
        emit(campaignId, 'delta', { text: response.value.answer });
        session.busy = false;
        emit(campaignId, 'done', { cost: null });
        return;
      }
      const studio = createSdkMcpServer({ name: 'studio', version: '1.0.0', tools: studioTools });
      const q = query({ prompt: input() as any, options: {
        cwd: ws.cwd, settingSources: ['project'], strictMcpConfig: true, mcpServers: { studio },
        tools: ['Read', 'Glob', 'Grep'], skills: [],
        systemPrompt: { type: 'preset', preset: 'claude_code', append: systemPrompt(c0, ws) },
        permissionMode: 'default', includePartialMessages: true,
        hooks: { PreToolUse: [{ hooks: [async (inp: any) => {
          const d = inp.tool_name.startsWith('mcp__studio__') ? { allow: true } : ['Read', 'Glob', 'Grep'].includes(inp.tool_name) ? decide(inp.tool_name, inp.tool_input, pctx) : { allow: false, reason: 'The planner only reads client files and writes the brief.' };
          return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: d.allow ? 'allow' : 'deny', permissionDecisionReason: (d as any).reason ?? 'Allowed' } } as any;
        }] }] },
        canUseTool: async (name: string, inp: any) => (name.startsWith('mcp__studio__') || ['Read', 'Glob', 'Grep'].includes(name) && decide(name, inp, pctx).allow ? { behavior: 'allow', updatedInput: inp } : { behavior: 'deny', message: 'Not available to the planner.' }),
        model: choice.model,
        abortController: ac, env: workspaceClaudeEnv(ws.id, settings), stderr: () => {},
        ...(claudePath() ? { pathToClaudeCodeExecutable: claudePath() } : {}),
      } as any });
      for await (const m of q as AsyncIterable<any>) {
        if (m.type === 'stream_event' && !m.parent_tool_use_id) {
          const e = m.event;
          if (e?.type === 'content_block_delta' && e.delta?.type === 'text_delta') { text += e.delta.text; emit(campaignId, 'delta', { text: e.delta.text }); }
          else if (e?.type === 'content_block_start' && e.content_block?.type === 'tool_use') emit(campaignId, 'working', { tool: e.content_block.name });
          else if (e?.type === 'message_start' && text && !text.endsWith('\n')) { text += '\n\n'; emit(campaignId, 'delta', { text: '\n\n' }); }
        } else if (m.type === 'result') {
          const final = (text.trim() || (typeof m.result === 'string' ? m.result.trim() : '')) || (m.subtype !== 'success' ? `The planner stopped (${m.subtype}).` : '');
          const total = Number(m.total_cost_usd ?? 0); const share = Math.max(0, total - billed); billed = Math.max(billed, total);
          if (final) saveMsg(campaignId, 'assistant', final, share);
          text = ''; session.busy = false;
          emit(campaignId, 'done', { cost: m.total_cost_usd ?? null });
        }
      }
    } catch (e: any) {
      if (!closed) { const msg = `The planner could not continue: ${String(e?.message ?? e).slice(0, 300)}`; saveMsg(campaignId, 'error', msg); emit(campaignId, 'error', { text: msg }); }
    } finally {
      clearTimeout(session.timer);
      session.busy = false;
      closed = true;
      if (sessions.get(campaignId) === session) {
        sessions.delete(campaignId);
        emit(campaignId, 'closed');
      }
    }
  })();
  return session;
}

function plannerPreference(ws: ReturnType<typeof workspace>) {
  const settings = ws?.settings;
  return JSON.stringify([settings?.agency_model, settings?.model_plan, settings?.default_model]);
}

export function sendChat(campaignId: string, text: string) {
  const c = one('SELECT * FROM campaigns WHERE id = ?', campaignId);
  if (!c) throw new Error('Campaign not found.');
  const clean = text.trim().slice(0, 20_000);
  if (!clean) throw new Error('Write a message first.');
  let s = sessions.get(campaignId);
  if (s?.busy) throw new Error('The planner is still replying.');
  const ws = workspace(c.workspace_id);
  if (s && (ws?.settings?.agency_model == null || s.modelSettings !== plannerPreference(ws))) {
    s.close();
    s = undefined;
  }
  let outgoing = clean;
  if (!s) {
    // A fresh session has no memory of an earlier chat about this campaign, so hand it the transcript and the brief.
    const past = chatHistory(campaignId).filter((m) => m.role !== 'error');
    const cfg = J<Record<string, any>>(c.config, {});
    const known = Object.keys(cfg).filter((k) => !k.startsWith('__') && cfg[k] !== '' && cfg[k] != null && cfg[k] !== fieldDefaults(c.platform)[k]);
    const ctx: string[] = [];
    if (past.length) ctx.push(`<earlier_conversation>\n${past.map((m) => `${m.role === 'user' ? 'Owner' : 'You'}: ${m.text}`).join('\n')}\n</earlier_conversation>`);
    if (known.length) ctx.push(`<brief_so_far name="${c.name}">\n${JSON.stringify(Object.fromEntries(known.map((k) => [k, cfg[k]])))}\n</brief_so_far>`);
    if (ctx.length) outgoing = `${ctx.join('\n')}\n\nOwner's new message:\n${clean}`;
    s = open(campaignId); sessions.set(campaignId, s);
  }
  saveMsg(campaignId, 'user', clean);
  s.push(outgoing);
}
export function closeChat(campaignId: string) { sessions.get(campaignId)?.close(); }
