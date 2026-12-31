import { randomBytes } from 'node:crypto';
import { lstat, mkdir, open, readdir, realpath, rename, unlink, writeFile } from 'node:fs/promises';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { tool } from '@anthropic-ai/claude-agent-sdk';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';

const text = (value: string): CallToolResult => ({ content: [{ type: 'text', text: value }] });
const failed = (value: string): CallToolResult => ({ ...text(value), isError: true });

// Keep project access scoped to the client's published knowledge and work products.
const visiblePath = /^(?:CLAUDE\.md|AGENTS\.md|(?:knowledge|outputs|research|assets)(?:[/\\]|$))/i;
const privatePart = /^(?:\.|secrets?$)|(?:token|credential|password|api[-_ ]?key|private[-_ ]?key|client[-_ ]?secret)|[<>:"|?*]|[. ]$/i;
const textFile = /\.(?:md|txt|csv|tsv|json|ya?ml|html)$/i;
const projectFolders = ['knowledge', 'outputs', 'research', 'assets'] as const;

// A business playbook (see business-skills.ts) and the Markdown references it points to are the only files under .claude that agents may read.
const businessSkillPath = /^\.claude[/\\]skills[/\\][a-z0-9][a-z0-9-]{1,62}[/\\](?:SKILL|references[/\\][a-z0-9][a-z0-9_-]{0,80})\.md$/;

async function projectPath(cwd: string, name: string) {
  const parts = name.split(/[/\\]/);
  const skill = businessSkillPath.test(name) && !privatePart.test(parts.at(-1)!);
  if (!skill && (!visiblePath.test(name) || parts.some(part => !part || privatePart.test(part) || part.includes(':')))) {
    throw new Error('Use a relative workspace path such as knowledge/business-profile.md.');
  }
  const root = await realpath(cwd);
  let path = root;
  for (const part of parts) {
    path = resolve(path, part);
    if ((await lstat(path)).isSymbolicLink()) throw new Error('Linked files and folders are outside the allowed workspace files.');
  }
  const actual = await realpath(path);
  const rel = relative(root, actual);
  if (isAbsolute(rel) || rel === '..' || rel.startsWith('..' + sep) || !(skill ? businessSkillPath.test(rel) : visiblePath.test(rel))) throw new Error('Path is out of scope.');
  return actual;
}

export async function readProjectText(cwd: string, path: string) {
  if (!textFile.test(path)) throw new Error('Choose a workspace text file.');
  const file = await open(await projectPath(cwd, path), 'r');
  try {
    const info = await file.stat();
    if (!info.isFile() || info.nlink !== 1) throw new Error('Choose a regular, unlinked file.');
    const buffer = Buffer.alloc(48 * 1024);
    const { bytesRead } = await file.read(buffer);
    return buffer.toString('utf8', 0, bytesRead);
  } finally { await file.close(); }
}

/** Use the same scoped catalogue for agent search and the optional mcpfs mount. */
export async function projectTextFiles(cwd: string, folders: readonly string[] = projectFolders) {
  const results: string[] = [];
  for (const name of ['CLAUDE.md', 'AGENTS.md']) {
    try { if ((await lstat(await projectPath(cwd, name))).isFile()) results.push(name); } catch { /* optional */ }
  }
  const queue = [...folders];
  for (let scanned = 0; queue.length && results.length < 200 && scanned < 80; scanned++) {
    const dir = queue.shift()!;
    try {
      const entries = await readdir(await projectPath(cwd, dir), { withFileTypes: true });
      for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name)).slice(0, 250)) {
        if (privatePart.test(entry.name)) continue;
        const path = `${dir}/${entry.name}`;
        if (entry.isDirectory() && queue.length < 80) queue.push(path);
        else if (entry.isFile() && textFile.test(entry.name)) results.push(path);
        if (results.length >= 200) break;
      }
    } catch { /* absent or out-of-scope folder */ }
  }
  return results;
}

/** The sections of a long Markdown file that mention any of these words, whole, with the headings of what was left out. */
export function sectionsAbout(content: string, about: string[]) {
  const words = about.map(w => w.trim().toLowerCase()).filter(w => w.length > 1);
  const parts = content.split(/\r?\n(?=#{1,3} )/);
  if (!words.length || content.length < 5000 || parts.length < 3) return content;
  const keep = parts.map((p, i) => !i || words.some(w => p.toLowerCase().includes(w)));
  if (keep.filter(Boolean).length < 2) return content;
  const left = parts.filter((_, i) => !keep[i]).map(p => p.split(/\r?\n/)[0].replace(/^#+ /, ''));
  return parts.filter((_, i) => keep[i]).join('\n') + (left.length ? `\n\n[Sections not shown because they mention none of the words: ${left.join('; ')}. Read the file without about for all of it.]` : '');
}

/** One reader per run. A file already given in full and unchanged since is not sent twice; a further request gets it, in case the earlier copy is no longer at hand. */
export function repeatReads() {
  const given = new Map<string, string>();
  return (path: string, content: string, about?: string[]) => {
    if (content.length < 600) return content;
    const key = path.replaceAll('\\', '/').replace(/^\.\//, '');
    if (given.get(key) === content) { given.delete(key); return `[Unchanged since you read ${key} in full earlier in this run. Use that copy.]`; }
    if (!about?.length) given.set(key, content);
    return content;
  };
}

export function projectReadTools(cwd: string) {
  const once = repeatReads();
  return [
    tool('list_project_files', 'List a workspace folder such as knowledge, assets, outputs or research.', { path: z.string() }, async ({ path }) => {
      const entries = await readdir(await projectPath(cwd, path), { withFileTypes: true });
      return text(entries.filter(e => (e.isDirectory() || e.isFile()) && !privatePart.test(e.name)).slice(0, 200)
        .map(e => e.name + (e.isDirectory() ? '/' : '')).join('\n'));
    }),
    tool('read_project_file', 'Read a workspace text file. For related files supply up to five additional_paths in the same call. Responses over 48 KiB identify files to read separately. With about, long files return only the sections that mention any of those words, plus the headings of the rest.', {
      path: z.string(), additional_paths: z.array(z.string()).max(5).optional(),
      about: z.array(z.string().max(60)).max(30).optional().describe('Words the decision depends on, such as warranty, price or a suburb.'),
    }, async ({ path, additional_paths, about }) => {
      const part = (content: string) => about?.length ? sectionsAbout(content, about) : content;
      if (!additional_paths?.length) { const file = await readProjectText(cwd, path), had = once(path, file, about); return text(had === file ? part(file) : had); }
      const names=[...new Set([path,...additional_paths])];
      const files=await Promise.all(names.map(async name=>{
        try { return {path:name,text:part(await readProjectText(cwd,name))}; } // repeats are left out below, once the size is known
        catch { return {path:name,unavailable:true}; }
      }));
      let remaining=48*1024;
      return text(JSON.stringify(files.map(file=>{
        if(file.text===undefined)return file;
        const bytes=Buffer.byteLength(file.text);
        if(bytes>=remaining)return {path:file.path,read_separately:true};
        remaining-=bytes;
        return {path:file.path,text:about?.length?file.text:once(file.path,file.text)};
      })));
    }),
    tool('search_project', 'Find this phrase in allowed project text files. Returns paths, line numbers and short matches.', {
      query: z.string().trim().min(2).max(150), include_outputs: z.boolean().optional(),
    }, async ({ query, include_outputs }) => {
      const pattern = query.toLowerCase();
      const matches: string[] = [];
      for (const path of await projectTextFiles(cwd, include_outputs ? ['knowledge', 'outputs', 'research'] : ['knowledge'])) {
        const content = await readProjectText(cwd, path).catch(() => '');
        for (const [index, line] of content.split(/\r?\n/).entries()) {
          const at = line.toLowerCase().indexOf(pattern);
          if (at >= 0) matches.push(`${path}:${index + 1} ${line.slice(Math.max(0, at - 60), at + 150).trim()}`);
          if (matches.length >= 16) return text(matches.join('\n'));
        }
      }
      return text(matches.join('\n') || 'No matches in the scanned project files.');
    }),
  ];
}

export function projectWriteTool(cwd: string) {
  return tool('write_project_file', 'Create or replace a text deliverable inside outputs/ or research/. Supply the complete file content.', {
    path: z.string().max(250), content: z.string().max(192_000),
  }, async ({ path, content }) => {
    try { await writeProjectText(cwd, path, content); } catch (error) { if ((error as any)?.refused) return failed((error as Error).message); throw error; }
    return text(`Saved ${path}`);
  });
}

/** Writes one whole text file inside outputs/ or research/. */
export async function writeProjectText(cwd: string, path: string, content: string) {
    const parts = path.split(/[/\\]/);
    if (!/^(outputs|research)$/i.test(parts[0]) || parts.length < 2 || parts.some(part => !part || privatePart.test(part))
      || !textFile.test(path)) throw Object.assign(new Error('Choose a text file inside outputs/ or research/.'), { refused: true });
    let parent = await realpath(cwd);
    for (let index = 0; index < parts.length - 1; index++) {
      try { await mkdir(resolve(parent, parts[index])); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
      parent = await projectPath(cwd, parts.slice(0, index + 1).join('/'));
    }
    const target = resolve(parent, parts.at(-1)!);
    const temporary = resolve(parent, '.agency-' + randomBytes(16).toString('hex'));
    try {
      await writeFile(temporary, content, { encoding: 'utf8', flag: 'wx' });
      await rename(temporary, target);
    } finally { await unlink(temporary).catch(() => {}); }
}

