import { MethodError } from '../control_messages'
import { MODULES, PowerShell, PowerShellError, quote } from '../powershell'
import { resourceText } from '../resources_dir'
import type { Desktop, Window } from './desktop'
import type { RawNode } from './tree'
import { press, type Stroke, typeText } from './windows_keys'

/** Windows, through UI Automation: a PowerShell that stays, with a small C# class in it. */

const LIMIT_MS = 30_000
const ASSEMBLIES = 'UIAutomationClient,UIAutomationTypes,WindowsBase,System.Drawing,Accessibility'

const shell = new PowerShell(() => `${MODULES}; Add-Type -ReferencedAssemblies ${ASSEMBLIES} -TypeDefinition ${quote(resourceText('computer/windows.cs'))}`)

async function call(method: string, ...args: (string | number)[]): Promise<string> {
  const list = args.map((arg) => (typeof arg === 'number' ? String(arg) : quote(arg))).join(', ')
  try {
    return await shell.run(`[CosmoDesktop]::${method}(${list})`, LIMIT_MS)
  } catch (e) {
    const { kind, message } = e as PowerShellError
    // PowerShell wraps what a method throws: `Exception calling "Read" with "2" argument(s): "…"`.
    throw new MethodError(kind === 'timed_out' ? 'timeout' : 'accessibility_error', /: "([^]*)"$/.exec(message)?.[1] ?? message)
  }
}

const send = async (strokes: readonly Stroke[]): Promise<boolean> => (await call('Keys', strokes.map((s) => `${s.key},${s.scan},${s.flags}`).join(';'))) === 'True'

export const windowsDesktop: Desktop = {
  system: 'windows',
  permissions: async () => ({ accessibility: 'granted', screenRecording: 'not_required', missing: [] }),
  windows: async () => rows(await call('Windows')).map(parseWindow),
  read: async (window, max) => rows(await call('Read', window, max)).map(parseNode),
  act: async (at, what, text = '') => (await call('Act', at, what, text)) === 'True',
  scroll: async (at, across, down, pages) => void (await call('Scroll', at, across, down, pages)),
  foreground: async () => Number(await call('Foreground')),
  raise: async (window) => void (await call('Raise', window)),
  press: (key) => send(press(key)),
  type: (text) => send(typeText(text)),
  click: async (window, x, y) => (await call('Click', window, x, y)) as 'ok' | 'blocked' | 'elsewhere',
  async capture({ id }, file) {
    const [width, height] = (await call('Capture', id, file)).split('\t').map(Number)
    return [width!, height!]
  },
  stop: () => shell.stop()
}

const ESCAPES: Record<string, string> = { t: '\t', r: '\r', n: '\n', '\\': '\\' }

/** Lines of fields with tabs between them, as `Row` in windows.cs writes them. */
export const rows = (text: string): string[][] =>
  text.split('\n').filter(Boolean).map((line) => line.split('\t').map((field) => field.replace(/\\(.)/g, (_, c: string) => ESCAPES[c] ?? c)))

function parseWindow(f: string[]): Window {
  const [id, pid, left, top, right, bottom, minimized] = f.map(Number) as [number, number, number, number, number, number, number]
  return { id, pid, left, top, right, bottom, minimized: minimized === 1, title: f[7] ?? '', path: f[8] ?? '' }
}

const ACTIONS: Record<string, string[]> = { i: ['Invoke'], t: ['Toggle'], s: ['Select'], e: ['Expand', 'Collapse'], v: ['ScrollToVisible'] }
const TAKES: Record<string, RawNode['takes'][number]> = { w: 'text', n: 'number', c: 'scroll' }

export function parseNode(f: string[]): RawNode {
  const [depth, children, kind, own, disabled, abilities, left, top, right, bottom, name, value] = f
  const letters = [...(abilities ?? '')]
  return {
    depth: Number(depth),
    children: Number(children),
    role: own || roleOf(kind ?? ''),
    name: name ?? '',
    value: value ?? '',
    disabled: disabled === '1',
    actions: letters.flatMap((letter) => ACTIONS[letter] ?? []),
    takes: letters.flatMap((letter) => TAKES[letter] ?? []),
    rect: [Number(left), Number(top), Number(right), Number(bottom)]
  }
}

/** The name of a control type in English, whatever the user's language: `CheckBox` is a check box. */
const roleOf = (kind: string): string => kind.replace(/(?<=[a-z])(?=[A-Z])/g, ' ').toLowerCase() || 'unknown'
