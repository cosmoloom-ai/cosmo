import { bin, folder, program } from '../util/sandbox'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { type Asked, type Found, Helper, scrolledTo } from '../../../src/core/computer/helper'
import { parseKey } from '../../../src/core/computer/keys'
import { linuxDesktop, linuxNode, linuxPress, linuxType } from '../../../src/core/computer/linux'
import { accessPage, macDesktop, macNode, macPress, macType, pictureSize } from '../../../src/core/computer/mac'
import { MethodError } from '../../../src/core/control_messages'
import { resourceText } from '../../../src/core/resources_dir'

// The desktops of macOS and Linux. No window of whoever runs the tests is read: the helpers are stand-ins, or have a made-up desktop.

const found = (role: string, name = '', more: Partial<Found> = {}): Found => ({
  depth: 0, children: 0, role, subrole: '', name, value: '', disabled: false, can: [], expanded: null, rect: [0, 0, 10, 10], ...more
})

/** Notes what it is asked, and answers from a list. */
class Fake implements Asked {
  asked: unknown[][] = []
  constructor(private readonly answers: Record<string, unknown> = {}) {}
  async ask<T>(method: string, ...args: unknown[]): Promise<T> {
    this.asked.push([method, ...args])
    const answer = this.answers[method]
    if (answer instanceof Error) throw answer
    return (answer ?? null) as T
  }
  stop(): void {}
  /** Without the reads that tell the elements. */
  get did(): unknown[][] {
    return this.asked.filter(([method]) => method !== 'read')
  }
}

describe('a helper', () => {
  const speaker = (script: string): Helper => new Helper(program('helper', `require('readline').createInterface({ input: process.stdin }).on('line', (line) => { const q = JSON.parse(line); ${script} })`), () => [])
  const say = (fields: string): string => `console.log(JSON.stringify({ id: q.id, ${fields} }))`

  it('answers each question, stays for the next, and says what went wrong', async () => {
    const helper = speaker(`if (q.method === 'fail') ${say("error: 'no such thing'")}; else ${say('result: [process.pid, ...q.args]')}`)
    const [first, second] = await Promise.all([helper.ask<number[]>('a', 1, 'ığ'), helper.ask<number[]>('b')])
    expect([first!.slice(1), second!.length, first![0] === second![0]]).toEqual([[1, 'ığ'], 1, true])
    await expect(helper.ask('fail')).rejects.toMatchObject({ code: 'accessibility_error', message: 'no such thing' })
    // Stopped in the middle, it starts again for the next.
    const [open] = [helper.ask('c')]
    helper.stop()
    await expect(open).rejects.toBeInstanceOf(MethodError)
    expect((await helper.ask<number[]>('d'))[0]).not.toBe(first![0])
    helper.stop()
  })

  it('that ends says why', async () => {
    await expect(speaker("console.error('it is broken'); process.exit(3)").ask('a')).rejects.toThrow('it is broken')
    await expect(new Helper(path.join(bin, 'nowhere'), () => []).ask('a')).rejects.toThrow('ENOENT')
  })
})

it('a bar goes page by page, to its ends', () => {
  const bar = { value: 0.5, min: 0, max: 1, page: 0.2 }
  expect([scrolledTo(bar, 1, 2), scrolledTo(bar, -1, 9), scrolledTo({ ...bar, value: 1 }, 1, 1)]).toEqual([0.9, 0, null])
})

describe('macOS', () => {
  it('has the same words for its elements as the others', () => {
    expect(macNode(found('AXButton', 'Save', { can: ['AXPress', 'AXShowMenu'] }))).toMatchObject({ role: 'button', actions: ['Invoke'], takes: [] })
    expect(macNode(found('AXCheckBox', 'Wrap', { value: '1', can: ['AXPress'] }))).toMatchObject({ role: 'check box', value: 'on', actions: ['Toggle'] })
    expect(macNode(found('AXRadioButton', 'Tab', { subrole: 'AXTabButton', can: ['AXPress'] }))).toMatchObject({ role: 'tab item', actions: ['Invoke'] })
    expect(macNode(found('AXTextArea', '', { value: 'Dear', can: ['set AXValue', 'AXScrollToVisible'] }))).toMatchObject({ role: 'edit', takes: ['text'], actions: ['ScrollToVisible'] })
    expect(macNode(found('AXSlider', 'Size', { can: ['set AXValue'] })).takes).toEqual(['number'])
    expect(macNode(found('AXRow', '', { can: ['set AXSelected', 'set AXDisclosing'], expanded: false })).actions).toEqual(['Select', 'Expand', 'Collapse'])
    expect(macNode(found('AXScrollArea', '', { can: ['scroll'] }))).toMatchObject({ role: 'pane', takes: ['scroll'] })
    expect([macNode(found('AXBusyIndicator')).role, macNode(found('')).role]).toEqual(['busy indicator', 'unknown'])
  })

  it('does each thing in its own way', async () => {
    const elements = [found('AXWindow'), found('AXRow', 'src', { can: ['set AXSelected', 'set AXDisclosing'], expanded: true }), found('AXTextField', 'Name'), found('AXGroup', '', { can: ['set AXExpanded'], expanded: false }), found('AXButton', 'More', { can: ['AXPress'], expanded: false })]
    const helper = new Fake({ read: elements, bar: { value: 0, min: 0, max: 1, page: 0.25 } })
    const mac = macDesktop(helper)
    await mac.read(7, 100)
    expect([await mac.act(1, 'select'), await mac.act(1, 'open'), await mac.act(3, 'expand'), await mac.act(4, 'collapse'), await mac.act(4, 'expand'), await mac.act(2, 'write', 'Ada'), await mac.act(2, 'append', '!'), await mac.act(2, 'number', '5'), await mac.act(0, 'default')]).toEqual([true, true, true, true, true, true, true, true, false])
    await mac.scroll(0, 0, 1, 2)
    await mac.scroll(0, 0, -1, 2)
    expect(helper.did).toEqual([
      ['set', 1, 'AXSelected', true], ['set', 1, 'AXDisclosing', false], ['set', 3, 'AXExpanded', true], ['perform', 4, 'AXPress'], ['set', 2, 'AXValue', 'Ada'], ['append', 2, '!'], ['setNumber', 2, 5],
      ['bar', 0, false], ['scrollTo', 0, false, 0.5], ['bar', 0, false]
    ])
  })

  it('presses keys by their place, characters by the keyboard of the user, and types the rest as text', () => {
    expect(macPress(parseKey('CmdOrCtrl+Shift+S', 'macos'))).toEqual({ character: 's', flags: 0x120000 })
    expect([macPress(parseKey('F5', 'macos')), macPress(parseKey('Ctrl+Left', 'macos'))]).toEqual([{ code: 96, flags: 0 }, { code: 123, flags: 0x40000 }])
    expect(() => macPress(parseKey('Hyperspace', 'macos'))).toThrow('unknown key')
    expect(macType(`${'a'.repeat(19)}😀b\nc`)).toEqual([{ text: 'a'.repeat(19), flags: 0 }, { text: '😀b', flags: 0 }, { code: 36, flags: 0 }, { text: 'c', flags: 0 }])
  })

  it('says what the user has to allow', async () => {
    await expect(macDesktop(new Fake({ windows: new MethodError('accessibility_error', 'not allowed') })).windows()).rejects.toMatchObject({ code: 'permission_denied', message: expect.stringMatching(/Accessibility|System & App Protection Override/) })
    expect([accessPage('27.2.0'), accessPage('27.3.0'), accessPage('28.0.0')]).toEqual(['accessibility', 'override', 'override'])
    expect(await macDesktop(new Fake({ permissions: { accessibility: false, input: false, screen: true } })).permissions()).toMatchObject({ accessibility: 'missing', screenRecording: 'granted', missing: ['accessibility'] })
    expect(await macDesktop(new Fake({ permissions: { accessibility: true, input: true, screen: true } })).permissions()).toEqual({ accessibility: 'granted', screenRecording: 'granted', missing: [] })
    // Only some apps: it takes no keys, which nobody would hear of otherwise.
    const some = macDesktop(new Fake({ permissions: { accessibility: true, input: false, screen: true }, keys: new MethodError('accessibility_error', 'no input') }))
    expect(await some.permissions()).toMatchObject({ missing: ['input'], message: expect.stringContaining('only the apps the user chose') })
    await expect(some.type('a')).rejects.toMatchObject({ code: 'permission_denied', message: expect.stringContaining('takes no keys') })
  })

  it('reads the size of a picture from its beginning', async () => {
    const file = path.join(bin, 'one.png')
    fs.writeFileSync(file, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAMAAAACCAIAAAASFvFNAAAAEElEQVR4nGP4z8AARAwQCgAf7gP9i18U1AAAAABJRU5ErkJggg==', 'base64'))
    expect(await pictureSize(file)).toEqual([3, 2])
  })

  /** Only what it may do: that needs no permission, and touches no window. */
  it.runIf(process.platform === 'darwin')('its script starts, answers, and ends with its input', () => {
    const { stdout, status } = spawnSync('/usr/bin/osascript', ['-l', 'JavaScript', '-e', resourceText('computer/mac.js')], { input: '{"id":1,"method":"permissions","args":[]}\n{"id":2,"method":"perform","args":[]}\n', encoding: 'utf8', timeout: 20_000 })
    const [first, second] = stdout.trim().split('\n').map((line) => JSON.parse(line))
    expect([first, status]).toEqual([{ id: 1, result: { accessibility: expect.any(Boolean), input: expect.any(Boolean), screen: expect.any(Boolean) } }, 0])
    expect(second.error).toBeTruthy()
  })
})

describe('Linux', () => {
  it('has the same words for its elements as the others', () => {
    expect(linuxNode(found('push button', 'Save', { can: ['click'] }))).toMatchObject({ role: 'button', actions: ['Invoke', 'ScrollToVisible'] })
    expect(linuxNode(found('check box', 'Wrap', { can: ['click'] })).actions).toEqual(['Toggle', 'ScrollToVisible'])
    expect(linuxNode(found('entry', '', { can: ['set text', 'activate'] }))).toMatchObject({ role: 'edit', takes: ['text'] })
    expect(linuxNode(found('table row', '', { can: ['expand or contract', 'select in list'], expanded: false })).actions).toEqual(['Select', 'Expand', 'Collapse', 'ScrollToVisible'])
  })

  it('presses keys by X’s numbers', () => {
    expect([linuxPress(parseKey('CmdOrCtrl+S', 'linux')), linuxPress(parseKey('F1', 'linux')), linuxPress(parseKey('ğ', 'linux'))]).toEqual([{ held: [37], symbol: 0x73 }, { held: [], symbol: 0xffbe }, { held: [], symbol: 0x100011f }])
    expect(linuxType('a b\tc')).toEqual([{ text: 'a b', held: [] }, { symbol: 0xff09, held: [] }, { text: 'c', held: [] }])
  })

  it('says what is not installed', async () => {
    const without = linuxDesktop(new Fake({ windows: new MethodError('accessibility_error', "ModuleNotFoundError: No module named 'gi'"), permissions: new Error('spawn python3 ENOENT') }))
    await expect(without.windows()).rejects.toMatchObject({ code: 'permission_denied', message: expect.stringContaining('python3-gi') })
    expect(await without.permissions()).toMatchObject({ missing: ['accessibility'], message: expect.stringContaining('python3-gi') })
    expect(await linuxDesktop(new Fake({ permissions: { input: false } })).permissions()).toMatchObject({ accessibility: 'granted', missing: ['input', 'screenRecording'] })
  })

  /** The real script, which is for Linux, with a made-up desktop behind it. */
  describe.runIf(process.platform !== 'win32' && spawnSync('python3', ['--version']).status === 0)('its script', () => {
    const { DISPLAY, WAYLAND_DISPLAY, XDG_SESSION_TYPE } = process.env
    const helpers: Helper[] = []
    const start = (session: string, wayland = ''): ReturnType<typeof linuxDesktop> & Record<'did' | 'endless', () => Promise<unknown>> => {
      Object.assign(process.env, { DISPLAY: ':0', WAYLAND_DISPLAY: wayland, XDG_SESSION_TYPE: session })
      const source = fs.readFileSync(path.join(import.meta.dirname, 'fake_gi.py'), 'utf8') + resourceText('computer/linux.py').replace('METHODS = {', 'METHODS = {"did": lambda: did, "endless": lambda: setattr(Value, "get_maximum_value", lambda _: float("inf")),')
      const helper = new Helper('python3', () => ['-I', '-c', source])
      helpers.push(helper)
      return Object.assign(linuxDesktop(helper), { did: () => helper.ask('did'), endless: () => helper.ask('endless') })
    }
    afterEach(() => {
      helpers.splice(0).forEach((helper) => helper.stop())
      for (const [name, value] of Object.entries({ DISPLAY, WAYLAND_DISPLAY, XDG_SESSION_TYPE })) if (value === undefined) delete process.env[name]
      else process.env[name] = value
    })

    it('reads the windows and acts in them', async () => {
      const linux = start('x11')
      const [front, away] = await linux.windows()
      expect(front).toMatchObject({ title: 'Letter', path: 'editor', pid: 70, left: 10, top: 20, right: 610, bottom: 420, minimized: false })
      expect(away).toMatchObject({ title: 'Away', minimized: true })
      expect(await linux.foreground()).toBe(front!.id)
      const nodes = await linux.read(front!.id, 100)
      expect(nodes.map(({ depth, role, name, value }) => [depth, role, name, value])).toEqual([
        [0, 'window', 'Letter', ''], [1, 'pane', '', ''], [2, 'edit', 'Body', 'Dear é'], [2, 'scroll bar', '', '0.0'], [1, 'button', 'Save', ''], [1, 'check box', 'Wrap', 'off'], [1, 'button', 'Bold', 'on'], [1, 'list', 'Files', ''], [2, 'list item', 'a.txt', '']
      ])
      expect(nodes[1]).toMatchObject({ children: 2, takes: ['scroll'] })
      for (const [at, what, text] of [[2, 'append', ' ığ'], [4, 'invoke'], [5, 'toggle'], [8, 'select'], [2, 'show']] as const) expect(await linux.act(at, what, text)).toBe(true)
      await linux.scroll(1, 0, 1, 2)
      const after = await linux.read(front!.id, 100)
      expect([after[2]!.value, after[3]!.value]).toEqual(['Dear é ığ', '400'])
      await linux.raise(front!.id)
      expect([await linux.press(parseKey('Ctrl+S', 'linux')), await linux.type('hğ'), await linux.click(front!.id, 50, 60), await linux.click(front!.id, 5, 5)]).toEqual([true, true, 'ok', 'elsewhere'])
      expect(await linux.did()).toEqual([
        // Browsers tell what is in them only with this on.
        ['switch', true], ['click', 'Save'], ['click', 'Wrap'], ['select', 'a.txt'], ['show', 'Body'], ['front', 8, '_NET_ACTIVE_WINDOW'], ['key', 'press', 37], ['key', 'symbol', 0x73], ['key', 'release', 37], ['key', 'text', 'h'], ['key', 'text', 'ğ'], ['mouse', 50, 60, 'b1c']
      ])
      await expect(linux.read(1, 10)).rejects.toThrow('the window is gone')
    })

    it('scrolls also what has no end', async () => {
      const linux = start('x11')
      await linux.endless()
      const [front] = await linux.windows()
      await linux.read(front!.id, 100)
      await linux.scroll(1, 0, 1, 2)
      expect((await linux.read(front!.id, 100))[3]!.value).toBe('400')
    })

    it('leaves no key pressed: not when it goes wrong, and not when it is stopped', async () => {
      const file = path.join(folder('keys'), 'keys.txt')
      vi.stubEnv('FAKE_KEYS', file)
      const linux = start('x11')
      const keys = (): string[] => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n') : [])
      await expect(linux.press(parseKey('Ctrl+Q', 'linux'))).rejects.toThrow('no such key')
      expect(keys()).toEqual(['press 37', `symbol ${0x71}`, 'release 37'])
      const hanging = linux.press(parseKey('Ctrl+W', 'linux'))
      await expect.poll(keys).toHaveLength(5)
      linux.stop()
      await expect(hanging).rejects.toThrow('it was stopped')
      await expect.poll(keys).toEqual(['press 37', `symbol ${0x71}`, 'release 37', 'press 37', `symbol ${0x77}`, 'release 37'])
      vi.unstubAllEnvs()
    })

    it.each([['wayland', ''], ['', 'wayland-0']])('on Wayland reads and acts, and says that it can press no keys (session %o, display %o)', async (session, display) => {
      const linux = start(session, display)
      const [front] = await linux.windows()
      expect(await linux.read(front!.id, 2)).toHaveLength(2)
      await expect(linux.type('x')).rejects.toThrow('Wayland lets no program press keys')
      expect((await linux.permissions()).missing).toEqual(['input', 'screenRecording'])
    })
  })
})

describe('a helper', () => {
  it('that answers what is no JSON has failed, and the next question starts another', async () => {
    const script = "require('readline').createInterface({ input: process.stdin }).on('line', (line) => { const { id, method } = JSON.parse(line); console.log(method === 'odd' ? '{\"id\":1,\"result\":Infinity}' : JSON.stringify({ id, result: process.pid })) })"
    const helper = new Helper(process.execPath, () => ['-e', script])
    const first = await helper.ask<number>('pid')
    await expect(helper.ask('odd')).rejects.toThrow('cannot be read')
    expect(await helper.ask<number>('pid')).not.toBe(first)
    helper.stop()
  })
})
