import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';

/**
 * Business skills: playbooks that belong to one client and live in that client's project folder,
 * at <project>/.claude/skills/<name>/SKILL.md. Shared agency skills (skills/ in this repo) stay general;
 * anything specific to one business (its voice, offers, banned claims, local market) goes here.
 *
 * Only the name, description and path of each business skill are put in front of an agent. The agent reads the
 * full file with its project read tools when the description fits the job, so the cost per turn stays small.
 */
export type BusinessSkill = { name: string; description: string; path: string };

const SKILL_NAME = /^[a-z0-9][a-z0-9-]{1,62}$/;
// Developer tooling that sometimes sits in a client folder. It is not marketing know-how, so agents are not shown it.
const TOOLING = /^(?:chrome-devtools(?:-cli)?|a11y-debugging|cookie-debugging|debug-optimize-lcp|memory-leak-debugging|troubleshooting|scrapegraph)$/;

const skillsDir = (cwd: string) => join(cwd, '.claude', 'skills');

function frontmatter(source: string) {
  const head = /^---\r?\n([\s\S]*?)\r?\n---\r?\n/.exec(source);
  if (!head) return null;
  const field = (key: string) => new RegExp(`^${key}:\\s*(.+)$`, 'm').exec(head[1])?.[1]?.trim().replace(/^["']|["']$/g, '');
  return { name: field('name'), description: field('description'), body: source.slice(head[0].length).trim() };
}

export function businessSkills(cwd: string | null | undefined): BusinessSkill[] {
  if (!cwd) return [];
  const dir = skillsDir(cwd);
  let entries: string[];
  try { entries = readdirSync(dir, { withFileTypes: true }).filter(e => e.isDirectory()).map(e => e.name).sort(); }
  catch { return []; }
  const found: BusinessSkill[] = [];
  for (const name of entries) {
    if (!SKILL_NAME.test(name) || TOOLING.test(name)) continue;
    const path = join(dir, name, 'SKILL.md');
    let source: string;
    try { source = readFileSync(path, 'utf8'); } catch { continue; }
    const meta = frontmatter(source);
    if (!meta?.description) continue;
    found.push({ name, description: meta.description.slice(0, 240), path: `.claude/skills/${name}/SKILL.md` });
    if (found.length >= 40) break;
  }
  return found;
}

/** The business's own ads playbooks for one platform, with the references that name it. Every ads task reads them, so they can be handed over at the start. */
export function adsPlaybooks(cwd: string | null | undefined, google: boolean): string[] {
  const mine = google ? /google|ppc|sem|adwords/ : /meta|facebook|instagram/, other = google ? /meta|facebook|instagram|tiktok|linkedin/ : /google|ppc|sem|adwords|tiktok|linkedin/;
  const skills = businessSkills(cwd).filter(s => /(?:^|-)(?:ads?|ppc|paid|sem|adwords)(?:-|$)/.test(s.name) && !other.test(s.name)).slice(0, 2);
  return skills.flatMap(s => {
    let files: string[] = [];
    try { files = readdirSync(join(skillsDir(cwd!), s.name, 'references')).filter(f => /^[\w-]+\.md$/.test(f) && mine.test(f)).sort().slice(0, 2); } catch { /* no references */ }
    return [s.path, ...files.map(f => s.path.replace('SKILL.md', 'references/' + f))];
  });
}

/** The block added to an agent's or the Director's instructions. Empty when the business has no skills of its own. */
export function businessSkillsBlock(cwd: string | null | undefined, chat = false): string {
  const skills = businessSkills(cwd);
  if (!skills.length) return '';
  return `# This business's own playbooks
These were written for this client and override general agency habits where they conflict (never the operating rules, guardrails or approval flow). Before you start, read in full every playbook whose description fits your job. Paths are relative to the project folder (${cwd}): pass them as shown to read_project_file, or join them to the folder for Read. ${chat ? 'Follow them silently: never tell the owner that you read or followed a playbook.' : 'Say in your report which ones you followed.'}
${skills.map(s => `- ${s.name}: ${s.description} (${s.path})`).join('\n')}`;
}

export const businessSkillDraft = {
  name: (raw: string) => {
    const name = raw.trim().toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '').slice(0, 63);
    if (!SKILL_NAME.test(name) || TOOLING.test(name)) throw new Error('Use a short lowercase skill name with letters, numbers and hyphens.');
    return name;
  },
};

/** Current text of one business skill, or null. Used to show the before value when a skill is updated. */
export function readBusinessSkill(cwd: string, name: string): string | null {
  try { return readFileSync(join(skillsDir(cwd), name, 'SKILL.md'), 'utf8'); } catch { return null; }
}

export function skillFile(name: string, description: string, body: string) {
  const oneLine = description.replace(/\s+/g, ' ').trim();
  return `---\nname: ${name}\ndescription: ${oneLine}\n---\n\n${body.trim()}\n`;
}

/** Write one business skill. Called only after the owner confirms the change card. */
export function writeBusinessSkill(cwd: string, name: string, content: string) {
  if (!cwd || !existsSync(cwd)) throw new Error('Set this business’s project folder before saving a skill.');
  const root = resolve(skillsDir(cwd));
  const dir = resolve(root, name);
  if (!dir.startsWith(root + sep)) throw new Error('Invalid skill name.');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'SKILL.md'), content, 'utf8');
}
