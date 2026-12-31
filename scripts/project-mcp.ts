import { resolve } from 'node:path';
import { stat } from 'node:fs/promises';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListResourcesRequestSchema, ListToolsRequestSchema, ReadResourceRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { projectReadTools, projectTextFiles, readProjectText } from '../server/project-files.ts';
import { skillIds, skillSource } from '../server/skills.ts';

if (process.argv.length !== 3 || !(await stat(resolve(process.argv[2]))).isDirectory()) throw new Error('Pass one Shahkelid project folder.');
const cwd = resolve(process.argv[2]);
const server = new Server({ name: 'Shahkelid project', version: '1.0.0' }, { capabilities: { resources: {}, tools: {} } });
const tools = projectReadTools(cwd).map(def => ({ def, schema: z.object(def.inputSchema as z.ZodRawShape) }));
const resources = new Map((await projectTextFiles(cwd)).map(path => {
  const uri = `agency://project/${path.split('/').map(encodeURIComponent).join('/')}`;
  return [uri, { name: path, read: () => readProjectText(cwd, path) }] as const;
}));
for (const id of skillIds()) resources.set(`skill://${id}/SKILL.md`, { name: `${id}/SKILL.md`, read: async () => skillSource(id) });

server.setRequestHandler(ListResourcesRequestSchema, () => ({ resources: Array.from(resources, ([uri, entry]) => ({ uri, name: entry.name, mimeType: 'text/plain' })) }));
server.setRequestHandler(ReadResourceRequestSchema, async ({ params }) => {
  const entry = resources.get(params.uri);
  if (!entry) throw new Error('Resource unavailable in this project.');
  return { contents: [{ uri: params.uri, mimeType: 'text/plain', text: await entry.read() }] };
});
server.setRequestHandler(ListToolsRequestSchema, () => ({ tools: tools.map(({ def, schema }) => ({ name: def.name, description: def.description, inputSchema: z.toJSONSchema(schema) as any })) }));
server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
  const tool = tools.find(({ def }) => def.name === params.name);
  if (!tool) throw new Error('Tool unavailable in this project.');
  return await tool.def.handler(tool.schema.parse(params.arguments ?? {}), undefined);
});
await server.connect(new StdioServerTransport());
