// Asking a colleague in the middle of a job: the limits, kept apart from the engine so they can be tested with a stubbed runner.
// The runner (engine.ts, runConsult) is the only part that starts a session.
import type { AgentDef } from './registry.ts';

export const CONSULT_MAX_PER_RUN = 2;
export const CONSULT_MAX_TURNS = 12;
export const CONSULT_TIMEOUT_MIN = 4;
export const CONSULT_WORDS = 200;

export type ConsultAnswer = { runId: string; ok: boolean; answer: string; error?: string | null };
export type ConsultRunner = (o: { agentId: string; question: string; why: string }) => Promise<ConsultAnswer>;
/** Kept on the asking run (RunCtx.state.consult) for as long as that run lives. */
export type ConsultState = { started: number; answers: Map<string, Promise<ConsultAnswer>>; chain: Promise<unknown> };
export const newConsultState = (): ConsultState => ({ started: 0, answers: new Map(), chain: Promise.resolve() });

const norm = (s: string) => s.toLowerCase().replace(/\s+/g, ' ').trim();
/** Agents another agent may ask: everyone except itself, the operator that applies changes and the other operators. */
export const askable = (agents: AgentDef[], askerId: string) => agents.filter((a) => a.id !== askerId && a.role !== 'operator');

export type AskResult = { answer: string; from: string; reused: boolean; ok: boolean; run_id: string | null; left: number };
/**
 * One question. Throws (the tool then returns the message as an error) when the question may not be asked.
 * - 2 questions per asking run, counted when a consultation starts, whether or not it succeeds.
 * - The same question to the same colleague is answered from the first answer and is not counted again.
 * - Questions from one run are answered one after another, so a run never has more than one consultation open.
 */
export async function askColleague(o: {
  state: ConsultState; mode: string; askerId: string; agents: AgentDef[]; isOff?: (agentId: string) => boolean; run: ConsultRunner;
  agentId: string; question: string; why: string;
}): Promise<AskResult> {
  if (o.mode !== 'work') throw new Error(o.mode === 'consult' ? 'A consultation cannot ask anyone else. Answer from what you know and can read, and say "I don\'t know" where you do not.' : 'ask_colleague is only available while doing a job, not while applying an approved action.');
  const question = o.question.replace(/\s+/g, ' ').trim(); const why = o.why.replace(/\s+/g, ' ').trim();
  if (question.length < 12) throw new Error('Write the question as one full sentence, specific enough to answer without a follow-up.');
  const key = o.agentId.trim();
  const target = o.agents.find((a) => a.id === key) ?? o.agents.find((a) => a.name.toLowerCase() === key.toLowerCase());
  const options = askable(o.agents, o.askerId).map((a) => `${a.id} (${a.name})`).join(', ');
  if (!target) throw new Error(`"${o.agentId}" is not on the team. You can ask: ${options}.`);
  if (target.id === o.askerId) throw new Error('You cannot ask yourself. Decide with what you have, or ask the colleague whose work the fact belongs to.');
  if (target.role === 'operator') throw new Error(`The ${target.name} does not answer questions. You can ask: ${options}.`);
  if (o.isOff?.(target.id)) throw new Error(`The ${target.name} is switched off for this client, so it cannot be asked. Say in your report what you could not confirm.`);

  const id = `${target.id}|${norm(question)}`;
  const earlier = o.state.answers.get(id);
  if (earlier) { const a = await earlier; return { answer: a.answer, from: target.name, reused: true, ok: a.ok, run_id: a.runId, left: CONSULT_MAX_PER_RUN - o.state.started }; }
  if (o.state.started >= CONSULT_MAX_PER_RUN) throw new Error(`Not asked. A run may ask ${CONSULT_MAX_PER_RUN} questions and both are used. Work with what you have and state in your report what you could not confirm.`);
  o.state.started++;
  const answer = o.state.chain.then(() => o.run({ agentId: target.id, question, why }))
    .catch((e): ConsultAnswer => ({ runId: '', ok: false, answer: '', error: String(e?.message ?? e) }));
  o.state.answers.set(id, answer); o.state.chain = answer;
  const a = await answer;
  return { answer: a.ok ? a.answer : `The ${target.name} could not answer${a.error ? `: ${a.error}` : '.'} Do not guess in its place: say in your report what you could not confirm.`,
    from: target.name, reused: false, ok: a.ok, run_id: a.runId || null, left: CONSULT_MAX_PER_RUN - o.state.started };
}
