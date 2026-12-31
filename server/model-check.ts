import { randomBytes } from 'node:crypto';
import { createSdkMcpServer, query, tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import { usesModelApi, type ResolvedSettings } from './agency-models.ts';
import { workspaceClaudeEnv } from './account.ts';
import { codexStructured } from './codex-desk.ts';
import { runWithCodexTools } from './codex-tools.ts';
import { apiStructured } from './model-api.ts';
import { DATA_DIR } from './db.ts';

const resultSchema = z.object({ reference: z.string(), cost_per_lead: z.number() });
const prompt = 'Call read_sample once with period "week". Return its exact reference and spend divided by leads as cost_per_lead. JSON only.';

// No workspace data, project files, real campaigns or connector tools are
// supplied. A fresh reference proves the model used the returned evidence.
export async function checkModel(wsId:string, settings:ResolvedSettings, model:string, executable?:string, signal?:AbortSignal) {
  const start = performance.now();
  const ac = new AbortController();
  const stop = () => ac.abort();
  signal?.throwIfAborted();
  signal?.addEventListener('abort',stop,{once:true});
  const timer = setTimeout(stop,90_000);
  const reference = randomBytes(6).toString('hex');
  let calls = 0;
  const sample = tool('read_sample','Read fictional weekly figures.',{period:z.literal('week')},async()=>{
    calls++;
    return {content:[{type:'text',text:JSON.stringify({reference,spend:90,leads:3})}]};
  });
  async function run() {
    if (usesModelApi(settings) || settings.provider==='chatgpt') {
      return runWithCodexTools({tools:[sample],directApi:usesModelApi(settings),signal:ac.signal}, async (toolsUrl,tools) =>
        usesModelApi(settings)
          ? apiStructured(wsId,settings,resultSchema,prompt,ac.signal,{tools,maxTurns:2})
          : codexStructured(resultSchema,prompt,ac.signal,{model,toolsUrl,effort:'low'}));
    }
    const session = query({prompt, options:{
      cwd:DATA_DIR, settingSources:[], skills:[], tools:[], strictMcpConfig:true,
      mcpServers:{agency:createSdkMcpServer({name:'agency',tools:[sample]})},
      allowedTools:['mcp__agency__read_sample'], model, abortController:ac, maxTurns:4,
      env:workspaceClaudeEnv(wsId,settings), ...(executable?{pathToClaudeCodeExecutable:executable}:{}),
      systemPrompt:'Run the fictional model check only.',outputFormat:{type:'json_schema',schema:z.toJSONSchema(resultSchema)},
    }});
    for await(const item of session) if(item.type==='result' && item.subtype==='success' && !item.is_error)
      return {value:resultSchema.parse(item.structured_output),usage:item.usage};
    throw Error('No result');
  }
  try {
    const {value,usage} = await run();
    ac.signal.throwIfAborted();
    if(calls!==1 || value.reference!==reference || value.cost_per_lead!==30) throw Error('Incorrect result');
    const u = usage as {input_tokens?:number;output_tokens?:number;cache_read_input_tokens?:number;cache_creation_input_tokens?:number}|undefined;
    const input = (u?.input_tokens ?? 0)+(u?.cache_read_input_tokens ?? 0)+(u?.cache_creation_input_tokens ?? 0);
    return {model, ms:Math.round(performance.now()-start), input:input || null, output:u?.output_tokens || null};
  } catch {
    // Do not forward provider payloads, local paths or CLI diagnostics to the UI.
    throw Error(ac.signal.aborted ? 'Model check stopped or timed out.' : !calls ?
      'No verified tool call. Check model access and function calling.' :
      'Tool called, but the structured result, calculation or call count did not match.');
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort',stop);
  }
}
