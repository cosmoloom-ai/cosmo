import * as config from '../core/config'
import * as control from '../core/control'
import { replaceFile } from '../core/store'
import { call } from './app'
import { count, pad, type Context } from './context'
import { pathOf } from './paths'

// The settings files, the shortcuts and the control protocol.

export async function reload(c: Context): Promise<void> {
  const answer: { warnings: string[] } = await call(c, 'config.reload', {})
  c.answer(answer, () => {
    if (answer.warnings.length === 0) c.say('Reloaded.')
    for (const warning of answer.warnings) c.note(`warning: ${warning}`)
  })
}

export const showPath = (c: Context): void => c.say(config.AppConfig.dir())

export const defaults = (c: Context): void => c.printJson(config.AppConfig.toJson(config.AppConfig.default()))

export function check(c: Context): void {
  const warnings = config.checkFiles()
  if (c.json) return c.printJson({ warnings })
  if (warnings.length === 0) return c.say('No problems found.')
  for (const warning of warnings) c.say(`warning: ${warning}`)
  throw new Error(count(warnings.length, 'problem'))
}

export const showKeysPath = async (c: Context): Promise<void> => c.say((await import('../core/keybindings')).path())

export async function resetKeys(c: Context): Promise<void> {
  const backup = (await import('../core/keybindings')).resetAll()
  c.say(backup ? `Shortcuts reset; the old file is ${backup}` : 'No custom shortcuts.')
}

export function schema(c: Context, a: { output: string | null }): void {
  const text = c.json ? JSON.stringify(control.schemaJson(), null, 2) : control.allMethods().map(describe).join('')
  if (a.output === null) return c.text(text)
  try {
    replaceFile(pathOf(a.output), text)
  } catch (e) {
    throw new Error(`could not write ${a.output}`, { cause: e })
  }
}

const describe = (m: control.Method): string =>
  [
    `${pad(m.name, 20)} ${m.summary}\n`,
    ...m.params.map(([name, type, required, description]) => `    ${name}${required ? '' : '?'}: ${type}  ${description}\n`)
  ].join('')
