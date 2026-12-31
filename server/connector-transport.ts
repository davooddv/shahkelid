import { SSEClientTransport } from '@modelcontextprotocol/sdk/client/sse.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

export type Connector = { type?: string; command?: string; args?: string[]; env?: Record<string, string>; url?: string; headers?: Record<string, string> };

export function connectorTransport(config: Connector, cwd: string) {
  if (config.command) return new StdioClientTransport({ command: config.command, args: config.args, env: config.env, cwd, stderr: 'ignore' });
  const requestInit = { headers: config.headers };
  const url = new URL(config.url!);
  if (config.type === 'sse') return new SSEClientTransport(url, { requestInit, fetch: (url, init) => fetch(url, { ...init, headers: { ...config.headers, ...Object.fromEntries(new Headers(init?.headers)) } }) });
  return new StreamableHTTPClientTransport(url, { requestInit });
}
