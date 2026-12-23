import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { capabilities, execute, sessionAllowed, setSessionAllowed } from '../../../src/core/computer'
import { appMatches, appName, windowsOf } from '../../../src/core/computer/apps'
import { Control } from '../../../src/core/computer/control'
import type { Act, Desktop, Permissions, Window } from '../../../src/core/computer/desktop'
import { checkKey, type KeySpec, parseKey } from '../../../src/core/computer/keys'
import { readParams } from '../../../src/core/computer/params'
import { buildTree, diffLines, hidesChildren, isFolded, queryLines, type RawNode, renderLine, subtree, treeText } from '../../../src/core/computer/tree'
import { parseNode, rows } from '../../../src/core/computer/windows'
import { keyCode, press, typeText } from '../../../src/core/computer/windows_keys'

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cosmo-computer-'))
vi.stubEnv('COSMO_CONFIG_DIR', root)
// The windows of whoever runs the tests are none of its business.
vi.stubEnv('COSMO_TEST', '1')
afterAll(() => {
  vi.unstubAllEnvs()
  fs.rmSync(root, { recursive: true, force: true })
})

const node = (depth: number, role: string, name = '', more: Partial<RawNode> = {}): RawNode => ({
  depth, role, name, children: 0, value: '', disabled: false, actions: [], takes: [], rect: [10, 20, 30, 40], ...more
})

/** Counts the children, as Windows tells them. */
const walk = (nodes: RawNode[]): RawNode[] =>
  nodes.map((n, i) => {
    const after = nodes.slice(i + 1)
    const end = after.findIndex((m) => m.depth <= n.depth)
    return { ...n, children: after.slice(0, end < 0 ? undefined : end).filter((m) => m.depth === n.depth + 1).length }
  })

describe('keys', () => {
  it('have the names agents use', () => {
    expect(parseKey('CmdOrCtrl+Shift+A', 'windows')).toEqual({ modifiers: ['ctrl', 'shift'], key: 'a' })
    expect([parseKey('Enter', 'windows').key, parseKey('Esc', 'windows').key, parseKey('ArrowUp', 'windows').key]).toEqual(['return', 'escape', 'up'])
    for (const odd of ['Hyper+X', 'Ctrl+', '', 'constructor+A']) expect(() => parseKey(odd, 'windows'), odd).toThrow()
    expect([keyCode('return'), keyCode('f4'), keyCode('a'), keyCode('7')]).toEqual([0x0d, 0x73, 0x41, 0x37])
    for (const odd of ['f30', 'f0', 'ü', 'toString']) expect(() => keyCode(odd), odd).toThrow(/unknown key/)
  })

  it('that end the user’s work are refused', () => {
    for (const combo of ['Alt+F4', 'Win+L', 'Shift+Ctrl+Esc']) {
      expect(() => checkKey(combo, false, 'windows'), combo).toThrow(expect.objectContaining({ code: 'system_shortcut_blocked' }))
      expect(checkKey(combo, true, 'windows')).toBeTruthy()
    }
    // Only exactly those.
    expect([checkKey('Ctrl+Alt+F4', false, 'windows').key, checkKey('Ctrl+S', false, 'windows').key]).toEqual(['f4', 's'])
    // Each system has its own; the main modifier is Command on a Mac.
    for (const [combo, system] of [['CmdOrCtrl+Q', 'macos'], ['Cmd+Option+Esc', 'macos'], ['Ctrl+Q', 'linux'], ['Super+L', 'linux']] as const) expect(() => checkKey(combo, false, system), combo).toThrow(/pass --allow-system-shortcut/)
    expect([checkKey('Ctrl+Q', false, 'macos').modifiers, checkKey('CmdOrCtrl+S', false, 'macos').modifiers]).toEqual([['ctrl'], ['meta']])
  })

  it('go down in order and up again', () => {
    expect(press(parseKey('Ctrl+Shift+Left', 'windows')).map((s) => [s.key, s.flags])).toEqual([[0x11, 0], [0x10, 0], [0x25, 1], [0x25, 3], [0x10, 2], [0x11, 2]])
    expect(typeText('é\r\n').map((s) => [s.key, s.scan, s.flags])).toEqual([[0, 0xe9, 4], [0, 0xe9, 6], [0x0d, 0, 0], [0x0d, 0, 2]])
  })
})

describe('the tree', () => {
  it('has lines that read well', () => {
    const line = (index: number, role: string, name: string, more: Partial<RawNode> = {}): string => renderLine({ ...node(0, role, name, more), index })
    expect(line(3, 'button', 'Save\n now', { actions: ['Invoke', 'Toggle'] })).toBe('3 button Save now, Secondary Actions: Toggle')
    expect(line(4, 'edit', 'Name', { value: 'Ada', disabled: true })).toBe('4 edit (disabled) Name Ada')
    expect(line(5, 'combo box', 'Size', { value: 'Large' })).toBe('5 combo box Size, Value: Large')
    expect([isFolded(node(0, 'pane', '', { actions: ['Invoke'] }), 1), isFolded(node(0, 'pane'), 2)]).toEqual([true, false])
    expect([hidesChildren(node(0, 'Button', 'OK')), hidesChildren(node(0, 'list', 'Files'))]).toEqual([true, false])
    expect(treeText('notepad', 7, 'a\nb', 2, ['0 window'])).toBe('App=notepad (pid 7)\nWindow: "a b", App: notepad.\nShowing element 2 and its descendants.\n\n0 window')
  })

  it('leaves out what says nothing', () => {
    const raw = walk([node(0, 'window', 'W'), node(1, 'pane'), node(2, 'button', 'Save'), node(3, 'text', 'Save'), node(1, 'group'), node(2, 'edit', 'A'), node(2, 'edit', 'B')])
    const tree = buildTree(raw, 100)
    expect(tree.lines).toEqual(['0 window W', '\t1 button Save', '\t2 group', '\t\t3 edit A', '\t\t4 edit B'])
    expect(tree.elements.map((e) => e.raw)).toEqual([0, 2, 4, 5, 6])
    expect(subtree(tree, 2)).toEqual(['\t2 group', '\t\t3 edit A', '\t\t4 edit B'])
  })

  it('says what it does not show', () => {
    const raw = walk([node(0, 'window', 'W'), node(1, 'edit', 'A'), node(1, 'edit', 'B'), node(1, 'edit', 'C')])
    expect(buildTree(raw, 2)).toMatchObject({ lines: ['0 window W', '\t1 edit A', '\t... 2 more not shown (snapshot limit)'], truncated: true, depth_reached: false })
    // The walk itself ended early.
    expect(buildTree(raw.slice(0, 3), 100).lines.at(-1)).toBe('\t... 1 more not shown (snapshot limit)')
    const deep = walk(Array.from({ length: 80 }, (_, i) => node(i, 'list', `L${i}`)))
    expect(buildTree(deep, 1000)).toMatchObject({ truncated: true, depth_reached: true })
  })

  it('shows what changed and what was searched', () => {
    expect(diffLines(['0 window W', '\t1 button A', '\t2 edit E x'], ['0 window W', '\t2 edit E xy', '\t3 button B'])).toEqual(['~ 2 edit E xy', '+ 3 button B', '- 1 button A'])
    const lines = ['0 window W', '\t1 group G', '\t\t2 button Save', '\t3 button Open']
    expect(queryLines(lines, 'save')).toEqual(lines.slice(0, 3))
    expect(queryLines(lines, 'open')).toEqual([lines[0], lines[3]])
  })

  it('comes from Windows as rows', () => {
    const [row] = rows('2\t1\tCheckBox\t\t1\tiew\t1\t2\t3\t4\ta\\tb\\\\n\tx\n')
    expect(parseNode(row!)).toEqual(
      node(2, 'check box', 'a\tb\\n', { children: 1, value: 'x', disabled: true, actions: ['Invoke', 'Expand', 'Collapse'], takes: ['text'], rect: [1, 2, 3, 4] })
    )
  })
})

const window = (id: number, pid: number, title: string, program: string): Window => ({
  id, pid, title, path: `C:\\Apps\\${program}.exe`, left: 0, top: 0, right: 800, bottom: 600, minimized: false
})

describe('apps', () => {
  it('have several names', () => {
    const notepad = String.raw`C:\Windows\notepad.exe`
    expect(appName(notepad)).toBe('notepad')
    for (const name of ['Notepad', 'notepad.EXE', notepad.toUpperCase(), 'pid:1']) expect(appMatches(name, 1, notepad), name).toBe(true)
    for (const name of ['pid:4', 'note', '', 'pid:']) expect(appMatches(name, 42, notepad), name).toBe(false)
    // A program Windows does not tell the path of.
    expect(appMatches('', 1, '')).toBe(false)
  })

  it('are not guessed', () => {
    const all = [window(1, 1, 'One', 'word'), window(2, 2, 'Two', 'word'), window(3, 3, 'Sums', 'frame')]
    expect(() => windowsOf('word', all)).toThrow(expect.objectContaining({ code: 'ambiguous_app' }))
    expect(windowsOf('pid:2', all)).toEqual([all[1]])
    expect(windowsOf('sums', all)).toEqual([all[2]])
    expect(() => windowsOf('excel', all)).toThrow(expect.objectContaining({ code: 'app_not_found' }))
  })
})

/** A desktop with one app: a form. */
class Fake implements Desktop {
  system = 'windows' as const
  permissions = async (): Promise<Permissions> => ({ accessibility: 'granted', screenRecording: 'not_required', missing: [] })
  open = [window(7, 70, 'Form', 'form'), window(8, 80, 'Other', 'other')]
  nodes = [
    node(0, 'window', 'Form'),
    node(1, 'list', 'Rows', { takes: ['scroll'] }),
    node(2, 'edit', 'Name', { value: 'Ada', takes: ['text'], actions: ['ScrollToVisible'] }),
    node(2, 'check box', 'Agree', { actions: ['Toggle'] }),
    node(1, 'slider', 'Size', { takes: ['number'] }),
    node(1, 'custom', 'Canvas', { rect: [100, 100, 200, 300] })
  ]
  front = 8
  did: unknown[] = []
  onRead = (): void => {}
  windows = async (): Promise<Window[]> => this.open
  async read(): Promise<RawNode[]> {
    this.onRead()
    return walk(this.nodes)
  }
  async act(at: number, what: Act, text?: string): Promise<boolean> {
    this.did.push(text === undefined ? [this.nodes[at]!.name, what] : [this.nodes[at]!.name, what, text])
    if (what === 'write') this.nodes[at] = { ...this.nodes[at]!, value: text! }
    return what !== 'default'
  }
  scroll = async (at: number, ...way: number[]): Promise<void> => void this.did.push([this.nodes[at]!.name, ...way])
  foreground = async (): Promise<number> => this.front
  raise = async (id: number): Promise<void> => void (this.front = id)
  press = async ({ modifiers, key }: KeySpec): Promise<boolean> => this.did.push(['press', ...modifiers, key]) > 0
  type = async (text: string): Promise<boolean> => this.did.push(['type', text]) > 0
  click = async (_: number, x: number, y: number): Promise<'ok' | 'elsewhere'> => {
    this.did.push(['click', x, y])
    return x < 800 ? 'ok' : 'elsewhere'
  }
  async capture(_: Window, file: string): Promise<[number, number]> {
    fs.writeFileSync(file, 'picture')
    return [1600, 1200]
  }
  stop = (): void => {}
}

describe('commands', () => {
  let desktop: Fake
  let control: Control
  beforeEach(() => {
    desktop = new Fake()
    control = new Control(desktop)
  })
  const run = (command: string, params: object = {}): Promise<any> => control.run(command, readParams({ app: 'form', ...params }))
  const refused = async (code: string, command: string, params: object = {}): Promise<void> => {
    await expect(run(command, params), `${command} ${JSON.stringify(params)}`).rejects.toMatchObject({ code })
  }

  it('show the window', async () => {
    const { snapshot, screenshot, screenshotStatus } = await run('get-app-state')
    expect(snapshot.treeText.split('\n').slice(3)).toEqual([
      '0 window Form', '\t1 list Rows', '\t\t2 edit Name Ada', '\t\t3 check box Agree, Secondary Actions: Toggle', '\t4 slider Size', '\t5 custom Canvas'
    ])
    expect(snapshot).toMatchObject({ id: 'form:70:7', elementCount: 6, window: { width: 800, title: 'Form' } })
    expect([fs.existsSync(screenshot.path), screenshot.scale, screenshotStatus]).toEqual([true, 2, { state: 'captured' }])
    const part = await run('get-app-state', { element_index: 1, max_elements: 2, no_screenshot: true })
    expect(part.snapshot.treeText.split('\n').slice(4)).toEqual(['\t1 list Rows', '\t\t2 edit Name Ada', '... 1 more not shown (--max-elements)'])
    expect(part.screenshot).toBeNull()
    await refused('element_not_found', 'get-app-state', { element_index: 99 })
    expect((await run('list-apps')).apps.map((a: { name: string }) => a.name)).toEqual(['form', 'other'])
    await refused('window_not_found', 'get-app-state', { window_id: 8 })
  })

  it('act on what the agent saw, and tell what changed', async () => {
    await refused('no_snapshot', 'click', { element_index: 3 })
    await run('get-app-state', { no_screenshot: true })
    const answer = await run('set-value', { element_index: 2, value: 'Grace' })
    expect(answer).toMatchObject({ action: { ok: true, delivery: 'background' }, snapshot: { treeDiff: true } })
    expect(answer.snapshot.treeText.split('\n').slice(3)).toEqual(['~ 2 edit Name Grace'])
    await run('click', { element_index: 3 })
    await run('scroll', { element_index: 2, direction: 'up', pages: 99 })
    await run('perform-secondary-action', { element_index: 2, action: 'scrollToVisible' })
    await run('set-value', { element_index: 4, value: '1e1' })
    expect(desktop.did).toEqual([['Name', 'write', 'Grace'], ['Agree', 'toggle'], ['Rows', 0, -1, 20], ['Name', 'show'], ['Size', 'number', '10']])
    await refused('action_unsupported', 'type-text', { element_index: 3, text: 'x' })
    await refused('action_unsupported', 'perform-secondary-action', { element_index: 3, action: 'expand' })
    await refused('action_unsupported', 'scroll', { element_index: 4 })
    await refused('invalid_argument', 'set-value', { element_index: 4, value: 'big' })
    await refused('invalid_argument', 'scroll', { element_index: 2, direction: 'constructor' })
  })

  it('never act on something else', async () => {
    await run('get-app-state', { no_screenshot: true })
    desktop.nodes.splice(1, 0, node(1, 'button', 'Delete all', { actions: ['Invoke'] }))
    await refused('stale_element', 'click', { element_index: 1 })
    await refused('element_not_found', 'click', { element_index: 9 })
    // Another program got the window's number.
    desktop.open[0]!.pid = 71
    await refused('no_snapshot', 'click', { element_index: 1 })
    expect(desktop.did).toEqual([])
  })

  it('of two agents do not mix', async () => {
    await run('get-app-state', { no_screenshot: true })
    const order: string[] = []
    desktop.onRead = () => void order.push('read')
    const { act } = desktop
    desktop.act = async (...args) => {
      order.push('act')
      return act.apply(desktop, args)
    }
    await Promise.all([run('click', { element_index: 3 }), run('click', { element_index: 3 })])
    expect(order).toEqual(['read', 'act', 'read', 'read', 'act', 'read'])
  })

  it('leave the user’s pointer, keys and front window alone', async () => {
    await run('get-app-state', { no_screenshot: true })
    await refused('window_not_foreground', 'click', { element_index: 5 })
    await refused('window_not_foreground', 'click', { x: 5, y: 5 })
    await refused('window_not_foreground', 'type-text', { text: 'hi' })
    await refused('window_not_foreground', 'press-key', { key: 'Return' })
    await refused('system_shortcut_blocked', 'hotkey', { key: 'Alt+F4', restore_window: true })
    expect([desktop.did, desktop.front]).toEqual([[['Canvas', 'default']], 8])

    // In front it stands somewhere else.
    desktop.raise = async (id) => {
      desktop.front = id
      desktop.nodes[5]!.rect = [300, 300, 400, 500]
    }
    expect((await run('click', { element_index: 5, restore_window: true })).action.delivery).toBe('foreground')
    expect(desktop.did.at(-1)).toEqual(['click', 350, 400])
    await run('type-text', { text: 'hi' })
    expect(desktop.did.at(-1)).toEqual(['type', 'hi'])
    await run('hotkey', { key: 'Ctrl+S' })
    expect(desktop.did.at(-1)).toEqual(['press', 'ctrl', 's'])
    await refused('invalid_argument', 'click', { x: 900, y: 5 })
    desktop.nodes[5]!.rect = [0, 0, 0, 0]
    await refused('action_unsupported', 'click', { element_index: 5 })
  })

  it('that close the window succeeded', async () => {
    await run('get-app-state', { no_screenshot: true })
    desktop.act = async () => {
      desktop.open.shift()
      return true
    }
    expect(await run('click', { element_index: 3 })).toEqual({ action: { ok: true, delivery: 'background' }, snapshot: null })
  })

  it('wait for what is to come', async () => {
    let reads = 0
    desktop.onRead = () => {
      if (++reads === 2) desktop.nodes.push(node(1, 'text', 'All done'))
    }
    expect(await run('wait', { text: 'ALL done', timeout: 5_000 })).toEqual({ matched: 'text', lines: ['0 window Form', '\t6 text All done'] })
    desktop.nodes[3]!.disabled = true
    await refused('wait_timeout', 'wait', { enabled: 'agree', timeout: 0 })
    desktop.nodes[3]!.disabled = false
    expect(await run('wait', { enabled: 'agree', timeout: 0 })).toMatchObject({ matched: 'enabled' })
    expect(await run('wait', { app: null, window_title: 'oth', timeout: 0 })).toMatchObject({ matched: 'window', windows: [{ id: 8 }] })
    await refused('wait_timeout', 'wait', { app: 'excel', text: 'x', timeout: 0 })
    await refused('invalid_argument', 'wait')
  })

  it('keep the last pictures only', async () => {
    const shots = path.join(root, 'computer', 'shots')
    fs.rmSync(shots, { recursive: true, force: true })
    fs.mkdirSync(shots, { recursive: true })
    for (let i = 0; i < 30; i++) fs.writeFileSync(path.join(shots, `${i % 3}-${1000 + i}.png`), '')
    await run('get-app-state')
    const left = fs.readdirSync(shots)
    expect([left.length, left.some((name) => name.endsWith('-1010.png')), left.some((name) => name.endsWith('-1011.png'))]).toEqual([20, false, true])
  })
})

it('a session may only when the user said so', () => {
  expect([sessionAllowed('run-1'), sessionAllowed('')]).toEqual([false, false])
  setSessionAllowed('run-1', true)
  setSessionAllowed('run-1', true)
  expect([sessionAllowed('run-1'), sessionAllowed('run-2')]).toEqual([true, false])
  expect(JSON.parse(fs.readFileSync(path.join(root, 'computer-use.json'), 'utf8'))).toEqual({ sessions: ['run-1'] })
  setSessionAllowed('run-1', false)
  expect(sessionAllowed('run-1')).toBe(false)
})

it('odd calls are told what is wrong', async () => {
  await expect(execute('nope', {})).rejects.toMatchObject({ code: 'unknown_command' })
  await expect(execute('click', { x: 'left' })).rejects.toMatchObject({ code: 'invalid_argument' })
  expect(capabilities()).toMatchObject({ supported: false, provider: 'none' })
})

it('a computer without a way says so', async () => {
  await expect(execute('list-apps', {})).rejects.toMatchObject({ code: 'unsupported_platform' })
  expect(await execute('permissions', {})).toMatchObject({ missing: ['platform'] })
  vi.stubEnv('COSMO_TEST_DESKTOP', 'darwin')
  expect(capabilities()).toMatchObject({ platform: 'macos', provider: 'ax', supported: true })
  vi.stubEnv('COSMO_TEST_DESKTOP', undefined)
})

/** Against Windows itself, only reading: the C# compiles and answers. */
it.runIf(process.platform === 'win32')('Windows answers', async () => {
  vi.stubEnv('COSMO_TEST_DESKTOP', 'win32')
  expect(await execute('list-apps', {})).toHaveProperty('apps')
}, 60_000)
