// Opt-in live measurement. Run manually with a connected Codex model as argv[2].
// Use only fictional evidence, a temporary DB and a read-only project bridge.
import assert from 'node:assert/strict';
import {mkdtemp, mkdir, writeFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {tool} from '@anthropic-ai/claude-agent-sdk';
import {z} from 'zod';

const model=process.argv[2];
const inline=process.argv.includes('--inline-reports');
const reports=inline||process.argv.includes('--reports');
assert.ok(model,'Specify the connected model to benchmark');
const dir=await mkdtemp(join(tmpdir(),'agency-speed-'));
process.env.AGENCY_DATA_DIR=join(dir,'data');
process.env.AGENCY_SECRETS_DIR=join(dir,'secrets');
const {db,exec}=await import('../server/db.ts');
const {initialWorkContext,projectReadTools,runWithCodexTools}=await import('../server/codex-tools.ts');
const {codexStructured}=await import('../server/codex-desk.ts');
const schema=z.object({currency:z.string(),channel:z.string(),spend:z.number(),leads:z.number(),cost_per_lead:z.number(),above_target:z.boolean()});
const expected={currency:'AUD',channel:'Search',spend:420,leads:14,cost_per_lead:30,above_target:true};
try {
  await mkdir(join(dir,'knowledge'));
  await writeFile(join(dir,'CLAUDE.md'),'Currency: AUD. Use qualified leads only. Read knowledge/week1.md and knowledge/week2.md.');
  await writeFile(join(dir,'knowledge/week1.md'),'Search spend 180, 12 raw leads, 6 qualified. Social spend 75.');
  await writeFile(join(dir,'knowledge/week2.md'),'Search spend 240, 14 raw leads, 8 qualified. Social spend 180.');
  let reportTool;
  if(reports){
    const {agencyToolDefinitions}=await import('../server/tools.ts');
    exec('INSERT INTO workspaces(id,name,cwd,created_at) VALUES (?,?,?,?)','sample','Example',dir,new Date().toISOString());
    for(const [id,brief,body] of [
      ['week1','Search spend AUD 180. 12 raw leads.','6 qualified leads. Exclude Social spend 75.'],
      ['week2','Search spend AUD 240. 14 raw leads.','8 qualified leads. Exclude Social spend 180.'],
      ['rules','Use qualified leads only for Search.','Target cost per qualified lead is 28 AUD.'],
    ])exec(`INSERT INTO reports(id,workspace_id,agent_id,department,title,brief,summary,markdown,data,created_at)
      VALUES (?,'sample','gads-optimiser','google',?,?,?,?,?,?)`,id,id,brief,brief,body,JSON.stringify({brief}),new Date().toISOString());
    reportTool=agencyToolDefinitions({runId:'sample',wsId:'sample',agentId:'gads-builder',taskPipeline:'gads-review',mode:'work',state:{},emit:()=>{}}).find(t=>t.name==='read_report');
  }
  const context=tool('get_context','Get the assigned channel and its target.',{},async()=>({
    content:[{type:'text',text:JSON.stringify({channel:'Search',target_cpl:28})}],
  }));
  const question='Calculate combined spend, applicable leads and cost per lead over both weeks for the assigned channel. Check against the target. Use the project evidence only.\n';
  if(inline){
    const evidence=await reportTool.handler({id:'rules',additional_ids:['week1','week2']});
    assert.ok(!evidence.isError);
    const start=performance.now();
    const {value,usage}=await codexStructured(schema,question+evidence.content[0].text,AbortSignal.timeout(120000),{model,timeoutMs:120000});
    console.log(JSON.stringify({model,inline,ms:Math.round(performance.now()-start),input:usage?.input_tokens,output:usage?.output_tokens,correct:Object.keys(expected).filter(k=>value[k]===expected[k]).length}));
    assert.deepEqual(value,expected);
  }
  for(const prepared of (inline?[]:process.argv.includes('--reverse')?[true,false]:[false,true])) {
    const signal=AbortSignal.timeout(120000);
    const actions=[];
    const tools=reports ? [prepared ? reportTool : tool('read_report','Read one report in full.',{id:z.string()},async({id})=>{
      const row=db.prepare('SELECT id,agent_id,department,kind,title,brief,summary,markdown,score,data,created_at FROM reports WHERE id=? AND workspace_id=?').get(id,'sample');
      assert.ok(row);
      return {content:[{type:'text',text:JSON.stringify({...row,data:JSON.parse(row.data)})}]};
    })] : [context,...projectReadTools(dir).map(t=>!prepared&&t.name==='read_project_file'
      ? tool(t.name,'Read up to 48 KiB of a workspace text file. Start with CLAUDE.md and knowledge/.',{path:z.string()},t.handler)
      : t)];
    const start=performance.now();
    await runWithCodexTools({tools,signal,log:(kind,data)=>{if(kind==='tool')actions.push(data.name);}},async(url,bridge)=>{
      const evidence=reports?'Read reports rules, week1 and week2. Group independent reads in one turn.':prepared?await initialWorkContext(bridge,[],false):
        'Start by calling get_context. Read CLAUDE.md and the relevant knowledge files. Group independent reads in one turn.';
      const prompt=question+evidence;
      const {value,usage}=await codexStructured(schema,prompt,signal,{toolsUrl:url,model,timeoutMs:120000});
      assert.deepEqual(value,expected);
      console.log(JSON.stringify({model,prepared,ms:Math.round(performance.now()-start),
        input:usage?.input_tokens,output:usage?.output_tokens,actions,correct:Object.keys(value).length}));
    });
  }
} finally {
  db.close();
  await rm(dir,{recursive:true,force:true,maxRetries:3});
}
