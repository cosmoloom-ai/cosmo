import fs from 'node:fs'
import path from 'node:path'
import { parse } from 'smol-toml'
import { setString } from '../toml_edit'
import type { Outcome, TrustEnv } from '../trust'
import { isObject, locate, readText, swapIn } from './agent_file'

/** Codex's config: in `$CODEX_HOME`, else `~/.codex`. */
export const codexConfigFile = (env: TrustEnv): string => path.join(env.get('CODEX_HOME') ?? path.join(env.home(), '.codex'), 'config.toml')

/** As Codex compares projects: Windows paths in any case and with either separator. */
const projectForm = (project: string): string => (/^.:|\\/.test(project) ? project.replaceAll('\\', '/').toLowerCase() : project)

/** The config with `[projects."<project>"] trust_level = "trusted"`, or as it was when it says so already. */
export function trustedToml(text: string, project: string): string {
  const { projects } = parse(text)
  const known = isObject(projects) ? Object.keys(projects).find((key) => projectForm(key) === projectForm(project)) : undefined
  return setString(text, ['projects', known ?? project, 'trust_level'], 'trusted')
}

/** Edits the config in place; a new one is made only where Codex has its folder. */
export function grantCodex(project: string, env: TrustEnv): Outcome {
  const file = codexConfigFile(env)
  const located = locate(file)
  if (located.kind === 'broken') return 'unreadable'
  if (located.kind === 'absent' && !fs.existsSync(path.dirname(file))) return 'missing_config'
  const target = located.kind === 'at' ? located.value : file
  // Codex and hook installs write it too: start over on what they left.
  for (let tries = 0; tries < 3; tries++) {
    const present = readText(target)
    const next = trustedToml(present?.text ?? '', project)
    if (next === present?.text) return 'unchanged'
    if (present ? swapIn(target, Buffer.from(next), present.raw, 0o600) : createOnly(target, next)) return 'granted'
  }
  return 'locked'
}

/** False when the file is there by now. */
function createOnly(file: string, text: string): boolean {
  try {
    fs.writeFileSync(file, text, { flag: 'wx', mode: 0o600 })
    return true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') return false
    throw error
  }
}
