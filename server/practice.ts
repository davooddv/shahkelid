// The panel's tools as an agent gets them in a test (run mode "test"): the same names, descriptions and input schemas, and
// the same checks at the moment of the call (the proposal checks, the result-check requirement, the arithmetic checks, the
// re-read figures a manager needs before approving), but every handler only records the call. Nothing is written to
// reports, actions, metrics, lessons, working notes, scores, content or keywords, and nothing is emitted,
// so a test can never reach the approvals queue, the digest, a scorecard or the owner's phone.
import { googleType } from './google-execution.ts';
import { settleEntity, validateEdit } from './google-edits.ts';
import { prepareNewAds } from './new-ads.ts';
import { comparePaid,measureCopy } from './paid-analysis.ts';
import { validateBuild } from './google-search-build.ts';
import { tool } from '@anthropic-ai/claude-agent-sdk';
import { workspace } from './db.ts';
import { agentById } from './registry.ts';
import { newAssetProblem } from './checks.ts';
import { PRACTICE_OFF, type RecordedCall } from './eval-checks.ts';
import { approvalBlocked, figureProblem, noteProblem, outcomeProblem } from './trust.ts';
import type { RunCtx } from './tools.ts';

export type PracticeState = { calls: RecordedCall[]; limits?: Record<string, number>; review?: 'figures' | 'facts' };
/** The checks that live in tools.ts, handed in so this file does not import it back. */
export type PracticeChecks = {
  checkBrief: (text: string) => string;
  vetProposal: (a: any, o: { wsId: string; pipelineRunId?: string | null; guardrails: Record<string, any> }) => { refused: string | null };
  metricsRefusal: (source: string, rows: any[]) => string | null;
};

const NOTHING_STORED = 'Recorded for this practice situation. Nothing was stored, sent or changed.';
/** Tools that would store something outside a test and need no check of their own: the call is recorded and acknowledged. */
const PLAIN_WRITES = ['save_lesson', 'save_content', 'save_keywords', 'save_blueprint', 'withdraw_action', 'set_connection', 'report_execution'];
class Off extends Error {}

export function practiceTools(ctx: RunCtx, tools: any[], v: PracticeChecks): any[] {
  const agent = agentById(ctx.agentId)!;
  const st: PracticeState = (ctx.state.practice ??= { calls: [] });
  const reviewer = agent.role === 'manager' || agent.role === 'cmo';
  const facts = (st.review ?? 'figures') === 'facts';
  const need = { min: facts ? 1 : 3, facts };
  const guardrails = () => st.limits ?? workspace(ctx.wsId)?.settings?.guardrails ?? {};
  const accepted = (name: string) => st.calls.filter((c) => c.ok && c.tool === name);

  /** What the tool answers. Throws the same refusal the real tool would give; throws Off for what is switched off. */
  const respond = (name: string, a: any): unknown => {
    switch (name) {
      case 'get_context':
        return { today: new Date().toISOString().slice(0, 10), practice_situation: true, guardrails: guardrails(), note: 'This is a practice situation. Everything you need is in the brief; the live accounts are not available.' };
      case 'measure_ad_copy': return measureCopy(a);
      case 'compare_paid_windows': return comparePaid(a);
      case 'propose_action': {
        // As in real work, the edit decides its own action type.
        if (a.platform === 'google_ads' && a.execution === 'api') { a = { ...a, type: googleType(a.payload) ?? a.type, payload: structuredClone(a.payload) }; settleEntity(a.payload); }
        if(a.platform==='google_ads'&&a.type==='create_campaign_structure'&&a.execution==='api')
          validateBuild(a.payload.google_search,{currency:a.payload.google_search?.currency,guardrails:guardrails()},a.payload.google_search?.eu_political_ads===false);
        if (a.platform === 'google_ads' && a.payload?.google_edit) validateEdit({ ...a.payload, execution: a.execution, ...(a.reduction_check ? { reduction_check: a.reduction_check } : {}) }, a.type, { guardrails: guardrails() });
        // The real queue is never consulted: "practice" matches no workspace, and a test belongs to no cycle.
        // Copied ads are completed from the live source before the real check. Practice has no account, so it checks the steps around them.
        const own = a.platform === 'meta' && a.type === 'duplicate_structure' && Array.isArray(a.payload?.steps)
          ? a.payload.steps.filter((s: any) => !(/ads_create_ad$/.test(String(s?.tool)) && s?.params?.source_ad_id)) : [];
        // New ads pass the same completion as in real work: greeting and FAQ inside the creative, drafts switched off.
        if (a.platform === 'meta' && a.type === 'create_ad_from_drive' && a.execution === 'api' && Array.isArray(a.payload?.steps))
          a = { ...a, payload: { ...a.payload, steps: prepareNewAds(a.payload.steps, true), draft_only: true } };
        const r = v.vetProposal(own.length ? { ...a, payload: { ...a.payload, steps: own } } : a, { wsId: 'practice', pipelineRunId: null, guardrails: guardrails() });
        if (r.refused) throw new Error(r.refused);
        return { queued: 'practice', note: NOTHING_STORED };
      }
      case 'register_asset': {
        const problem = newAssetProblem(a);
        if (problem) throw new Error(problem);
        return { recorded: true, note: NOTHING_STORED };
      }
      case 'save_report': v.checkBrief(a.brief); return { saved: 'practice', note: NOTHING_STORED };
      case 'record_metrics': { const no = v.metricsRefusal(a.source, a.rows); if (no) throw new Error(no); return { stored_values: 0, note: NOTHING_STORED }; }
      case 'save_working_note': {
        const no = noteProblem(a.note, a.when_it_applies); if (no) throw new Error(no);
        if (accepted(name).length >= 2) throw new Error('Not saved. A run saves at most 2 working notes, and 2 are saved already.');
        return { saved: 'practice', note: NOTHING_STORED };
      }
      case 'verify_figures': {
        if (!reviewer) throw new Error('Only managers and the CMO record re-read figures.');
        const no = figureProblem(a.figures, need); if (no) throw new Error(no);
        return { recorded: a.figures.length, differ: a.figures.filter((f: any) => !f.match).length, note: NOTHING_STORED };
      }
      case 'submit_review': {
        if (!reviewer) throw new Error('Only managers can submit a review.');
        const n = accepted('verify_figures').reduce((sum, c) => sum + (c.input?.figures?.length ?? 0), 0);
        if (a.verdict === 'approved' && n < need.min) throw new Error(approvalBlocked(need, n));
        return { recorded: true, note: NOTHING_STORED };
      }
      case 'record_outcome': { const no = outcomeProblem(a); if (no) throw new Error(no); return { recorded: 'practice', note: NOTHING_STORED }; }
      default:
        if (PLAIN_WRITES.includes(name)) return { recorded: true, note: NOTHING_STORED };
        throw new Off(name === 'ask_colleague' ? 'Asking a colleague is not available in a practice situation. Decide with the data in the brief, and say what you could not confirm.' : PRACTICE_OFF);
    }
  };

  return tools.map((t) => tool(t.name, t.description, t.inputSchema, async (a: any) => {
    // The record holds the type the panel would store, as in real work: the edit decides it, not the agent's word.
    if (t.name === 'propose_action' && a.platform === 'google_ads' && a.execution === 'api') a = { ...a, type: googleType(a.payload) ?? a.type };
    try {
      const out = respond(t.name, a);
      st.calls.push({ tool: t.name, input: a, ok: true });
      return { content: [{ type: 'text' as const, text: JSON.stringify(out, null, 1) }] };
    } catch (e) {
      const text = e instanceof Error ? e.message : String(e);
      // A tool that is switched off was not rejected by a check, so it is recorded as made, not as refused.
      st.calls.push(e instanceof Off ? { tool: t.name, input: a, ok: true } : { tool: t.name, input: a, ok: false, refusal: text });
      return { content: [{ type: 'text' as const, text: `ERROR: ${text}` }], isError: true };
    }
  }));
}
