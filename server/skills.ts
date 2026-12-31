import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const SKILLS_DIR = fileURLToPath(new URL('../skills/', import.meta.url));

export function skillIds() {
  return readdirSync(SKILLS_DIR, { withFileTypes: true }).filter(entry => entry.isDirectory() && /^[a-z][a-z0-9-]*$/.test(entry.name)).map(entry => entry.name).sort();
}

export function skillSource(id: string) {
  if (!/^[a-z][a-z0-9-]*$/.test(id)) throw new Error(`Invalid agency skill ID: ${id}`);
  return readFileSync(join(SKILLS_DIR, id, 'SKILL.md'), 'utf8');
}

/** Load only the shared skills assigned by the agency's role registry. */
export function skillInstructions(ids: readonly string[]): string {
  return ids.map((id) => {
    const source = skillSource(id);
    const frontmatter = source.match(/^---\r?\nname: ([a-z0-9-]+)\r?\ndescription: .+\r?\n---\r?\n/);
    const body = frontmatter && source.slice(frontmatter[0].length).trim();
    if (frontmatter?.[1] !== id || !body) throw new Error(`Invalid agency skill file: ${id}`);
    return body;
  }).join('\n\n');
}
