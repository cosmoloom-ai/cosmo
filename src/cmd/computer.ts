import { worktreeOf } from '../core/worktree_meta'
import { call } from './app'
import { Usage } from './command'
import type { Context, Words } from './context'

/** The flags as the app's parameters: what was given, `--window-id` as `window_id`. */
function given(flags: object): Record<string, unknown> {
  const set = Object.entries(flags).filter(([, value]) => value !== null && value !== false)
  return Object.fromEntries(set.map(([name, value]) => [name.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`), value]))
}

interface Observation {
  snapshot?: { treeText?: string }
  screenshot?: { path?: string }
  action?: { delivery?: string }
}

export interface Computer extends Words {
  tail: string[]
  timeout: number | null
  textStdin: boolean
  valueStdin: boolean
}

/** One computer use command; the app runs it when the user allowed it for this session. */
export async function computer(c: Context, command: string, { words: _, tail: __, textStdin, valueStdin, ...flags }: Computer): Promise<void> {
  if (textStdin && valueStdin) throw new Usage('stdin can be read once')
  const params = given(flags)
  // Secrets come on standard input, not on the command line.
  if (textStdin || valueStdin) params[textStdin ? 'text' : 'value'] = (await c.io.stdin()).replace(/[\r\n]+$/, '')
  const wait = Math.min(flags.timeout ?? 10_000, 120_000)
  const answer: Observation = await call(c, `computer.${command}`, { ...params, session: c.run ?? '' }, wait + 30_000)
  const { snapshot, screenshot, action } = answer
  const tree = snapshot?.treeText
  if (c.json || tree === undefined) return c.printJson(answer)
  c.say(tree)
  if (screenshot?.path) c.say(`\nScreenshot: ${screenshot.path}`)
  if (action?.delivery) c.say(`\n(delivery: ${action.delivery})`)
}

interface Emulator extends Words {
  device: string | null
  duration?: number | null
}

/** Asks for one emulator command. Attachments belong to the caller's worktree. */
async function emulator(c: Context, command: string, { device, duration }: Omit<Emulator, 'words'>, params = {}): Promise<any> {
  const worktree = (await worktreeOf(process.cwd())) ?? process.cwd()
  return call(c, `emulator.${command}`, { ...given({ device, duration: duration ?? null }), ...params, worktree }, 60_000)
}

/** A command whose words are the parameters called `names`; the last one takes all that is left. */
export async function act(c: Context, command: string, a: Emulator, names: string[] = [], read: (word: string) => unknown = String): Promise<void> {
  const last = names.length - 1
  const params = names.map((name, i) => [name, read(i < last ? a.words[i]! : a.words.slice(last).join(' '))])
  c.printJson(await emulator(c, command, a, Object.fromEntries(params)))
}

/** A touch: positions from 0 to 1 across and down the screen. */
export const touch = (c: Context, command: string, a: Emulator, names: string[]): Promise<void> => act(c, command, a, names, position)

function position(word: string): number {
  const number = Number(word)
  if (!word.trim() || !Number.isFinite(number)) throw new Usage(`\`${word}\` is not a number`)
  return number
}

interface Devices {
  devices: { id: string; name: string; platform: string; state: string; attached: boolean }[]
  adb: string | null
  /** Android's virtual devices, running or not. */
  virtual?: string[]
}

export async function devices(c: Context, a: Emulator): Promise<void> {
  const answer: Devices = await emulator(c, 'list', a)
  c.answer(answer, () => {
    if (answer.devices.length === 0) c.say(`No devices. adb: ${answer.adb ?? 'not found'}`)
    for (const d of answer.devices) c.say(`${d.attached ? '* ' : '  '}${d.id}  ${d.name}  ${d.platform}  ${d.state}`)
    if (answer.virtual?.length) c.say(`Virtual devices (cosmo emulator start <name>): ${answer.virtual.join(', ')}`)
  })
}

export async function screenshot(c: Context, a: Emulator): Promise<void> {
  const picture: { path: string } = await emulator(c, 'screenshot', a)
  c.answer(picture, () => c.say(picture.path))
}
