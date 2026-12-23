import fs from 'node:fs/promises'
import path from 'node:path'
import { slug } from './model'
import { current } from './plugin_catalog'
import { apply, plan, type Report } from './skill_places'
import { files, type SkillFile, writeFiles } from './skills/files'
import { readDirSkills, rewritten, Skill, validName } from './skills/skill'
import { hasManagedBlock, replaceFile, type Store, upsertManagedBlock } from './store'
import { decodeUtf8, readIfThere } from './store/files'
import { mapLimit } from './util/async'

export { files, type SkillFile, writeFiles } from './skills/files'
export { readDirSkills, Skill, type SkillSource, validName } from './skills/skill'

/**
 * Skills: playbooks agents open when their description matches the job. Cosmo's own come with its plugins (`plugin_catalog`) and are
 * written to `.cosmo/skills/` when a workspace opens; the workspace's own live there too, and plugins bring theirs. `sync` exports the
 * active ones to every agent.
 */

/** Every skill of Cosmo's own plugins. */
export const builtIn = (): Skill[] => current().skills

export const isBuiltIn = (name: string): boolean => builtIn().some((skill) => skill.name === name)

/** The text of a reference file several of Cosmo's skills share. */
export const reference = (name: string): string | null => current().references.get(name) ?? null

/** The skills the user wrote in this workspace (Cosmo's copies there are not). */
export const workspace = (store: Store): Skill[] => readDirSkills(store.skillsDir(), { kind: 'workspace' }).filter((skill) => !isBuiltIn(skill.name))

/** Save a skill of the workspace, new or edited; returns the name it got. What else its `SKILL.md` says stays. */
export function saveWorkspaceSkill(store: Store, name: string, description: string, body: string): string {
  const safe = slug(name).slice(0, 64).replace(/[-._]+$/, '')
  if (!validName(safe)) throw new Error(`\`${safe}\` can't name a skill: use lowercase letters, digits, \`.\`, \`_\` and \`-\``)
  if (isBuiltIn(safe)) throw new Error(`\`${safe}\` is one of Cosmo's own skills; choose another name`)
  const known = workspace(store).find((skill) => skill.name === safe)
  const skill: Skill = { name: safe, description, short: '', body, source: { kind: 'workspace' }, references: [], dir: null }
  const file = path.join(known?.dir ?? path.join(store.skillsDir(), safe), 'SKILL.md')
  const before = readIfThere(file)
  if (before && !known) throw new Error(`${path.dirname(file)} holds another skill; choose another name`)
  const text = before && decodeUtf8(before)
  if (before && text === null) throw new Error(`${file} is not UTF-8 text`)
  replaceFile(file, text === null ? Skill.toMarkdown(skill) : rewritten(text, skill))
  return safe
}

/** Delete a skill of the workspace: the folder it was read from, never a path made from the name. */
export async function deleteWorkspaceSkill(store: Store, name: string): Promise<void> {
  const dir = workspace(store).find((skill) => skill.name === name)?.dir
  if (!dir) throw new Error(`no workspace skill named \`${name}\``)
  await fs.rm(dir, { recursive: true })
}

/** Git leaves the folder out: these come with Cosmo, and are no work of the user or an agent. */
const NOT_IN_GIT: SkillFile = { path: '.gitignore', data: Buffer.from('*\n'), executable: false }

/** Put Cosmo's own among `active` into `.cosmo/skills/`, so every agent finds them without a sync; returns how many. */
export async function installBuiltIns(store: Store, active: readonly Skill[]): Promise<number> {
  const own = active.filter((skill) => skill.source.kind === 'built_in')
  await mapLimit(own, 4, async (skill) => writeFiles(path.join(store.skillsDir(), skill.name), [...(await files(skill)), NOT_IN_GIT]))
  return own.length
}

/**
 * Export skills, memory and manifest to every coding agent: the project's files (`writeProjectFiles`), and the skill folders agents read
 * (`skill_places`), where only Cosmo's own, unchanged copies are replaced or removed.
 */
export async function sync(store: Store, root: string, skills: readonly Skill[]): Promise<Report> {
  await writeProjectFiles(store, root, skills)
  return apply(await plan('project', root, skills, 'install'), new Set())
}

/**
 * Cosmo's copies of its own skills and the part of `CLAUDE.md`, `AGENTS.md` and `GEMINI.md` that points agents at memory, manifest and
 * skills. Workspace and plugin skills are not written: they already are the user's (or the plugin's) own files. `present`: only the
 * files that have that part already, for a change of what is on in a project nobody asked to sync.
 */
export async function writeProjectFiles(store: Store, root: string, skills: readonly Skill[], which: 'all' | 'present' = 'all'): Promise<void> {
  await installBuiltIns(store, skills)
  // Those whose plugin was switched off leave Cosmo's folder.
  const off = builtIn().filter((own) => !skills.some((skill) => skill.name === own.name))
  await mapLimit(off, 4, (skill) => fs.rm(path.join(store.skillsDir(), skill.name), { recursive: true, force: true }))
  const block = instructions(root, skills)
  for (const file of ['CLAUDE.md', 'AGENTS.md', 'GEMINI.md'].map((name) => path.join(root, name))) if (which === 'all' || hasManagedBlock(file)) upsertManagedBlock(file, block)
}

const instructions = (root: string, skills: readonly Skill[]): string => `## Cosmo

This workspace is orchestrated by Cosmo.

- Shared memory: read \`.cosmo/memory/\` before you start; record what you learn there.
- Manifest: when \`.cosmo/manifest.md\` exists, follow the rules for the part of the code you change.
- Intent: \`.cosmo/intent.md\`; requirements: \`.cosmo/requirements.json\`; tasks: \`.cosmo/tasks.json\`.
- Talk to the user or other agents with the \`cosmo\` command (see ${skills.some(({ name }) => name === 'cosmo-protocol') ? 'the \`cosmo-protocol\` skill' : '\`cosmo help\`'}).
- Write tests only for critical parts: business rules, data integrity, security and money paths, public APIs, complex algorithms, and one regression test per fixed bug.
${skills.length === 0 ? '' : `
### Skills

${listing(skills, (skill) => sharedPath(skill, root))}\`cosmo skills get <name>\` prints the copy that matches this Cosmo version.
`}`

/**
 * The skills for an agent, one short line each: it goes along with every task, and the agent opens the file of one that fits. The
 * folder is said once.
 */
export function listing(skills: readonly Skill[], fileOf: (skill: Skill) => string): string {
  const folderOf = (skill: Skill): string | null => {
    const file = fileOf(skill)
    const end = `/${skill.name}/SKILL.md`
    return file.replaceAll('\\', '/').endsWith(end) ? file.slice(0, -end.length) : null
  }
  const common = skills.map(folderOf).find((folder) => folder !== null)
  const line = (skill: Skill): string => `- ${skill.name}: ${skill.short}${common && folderOf(skill) === common ? '' : ` (\`${fileOf(skill)}\`)`}\n`
  return `When one of these fits your job, read it first and follow it${common ? `: \`${common}/<name>/SKILL.md\`` : ''}.\n\n${skills.map(line).join('')}\n`
}

/** These files are shared with the repository: a skill from outside it is named by the copy in the project's shared folder. */
function sharedPath(skill: Skill, root: string): string {
  const hint = Skill.pathHint(skill, root)
  return path.isAbsolute(hint) ? `.agents/skills/${skill.name}/SKILL.md` : hint
}
