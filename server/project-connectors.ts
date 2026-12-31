import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

export function projectConnectors(cwd: string) {
  const read = (file: string) => {
    try { return JSON.parse(readFileSync(file, 'utf8')) ?? {}; } catch { return {}; }
  };
  const normalize = (value: string) => process.platform === 'win32' ? resolve(value).toLowerCase() : resolve(value);
  const user = read(join(homedir(), '.claude.json'));
  const project = Object.entries(user.projects ?? {}).find(([path]) => normalize(path) === normalize(cwd))?.[1] as { mcpServers?: Record<string, any> } | undefined;
  return { ...user.mcpServers, ...read(join(cwd, '.mcp.json')).mcpServers, ...project?.mcpServers };
}

export function availableProjectConnectors(cwd: string, probe: { name: string; status: string }[]) {
  const ready = new Set(probe.filter(c => c.status === 'connected').map(c => c.name));
  return Object.fromEntries(Object.entries(projectConnectors(cwd)).filter(([name]) => ready.has(name)));
}

export function metaConnector(ws: { cwd: string; settings?: Record<string, any> }) {
  const override = ws.settings?.connectors?.find((c: any) => c?.name === 'meta-ads');
  const connector = override ?? projectConnectors(ws.cwd)['meta-ads'];
  return connector && connector.enabled !== false && (connector.command || connector.url) ? connector : null;
}
