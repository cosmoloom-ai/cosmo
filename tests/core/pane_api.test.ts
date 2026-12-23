import { describe, expect, it } from 'vitest'
import { MethodError } from '../../src/core/control_messages'
import * as api from '../../src/core/pane_api'
import { parseKey } from '../../src/core/pane_api/keys'
import { cleanText } from '../../src/core/pane_api/notes'
import { Pane } from '../../src/core/panes'
import { Vt } from '../../src/core/vt'

function code(fn: () => unknown): string {
  try {
    fn()
  } catch (e) {
    return e instanceof MethodError ? e.code : String(e)
  }
  return 'ok'
}

describe('names', () => {
  it('handles read back', () => {
    const cases = [
      ['ws1', { kind: 'workspace', workspace: 1, n: null }, api.Handle.workspace(1)],
      ['ws2.tab3', { kind: 'tab', workspace: 2, n: 3 }, api.Handle.tab(2, 3)],
      ['ws1.term12', { kind: 'term', workspace: 1, n: 12 }, api.Handle.terminal(1, 12)],
      ['ws4.agent1', { kind: 'agent', workspace: 4, n: 1 }, api.Handle.agent(4, 1)]
    ] as const
    for (const [text, handle, written] of cases) {
      expect(api.Handle.parse(text)).toEqual(handle)
      expect(written).toBe(text)
    }
    for (const odd of ['w1', 'ws', 'ws1.pane2', 'ws1.term', 'term-abc', '/home/me/repo', 'wsx.tab1']) expect(api.Handle.parse(odd), odd).toBeNull()
  })

  it('agent names and statuses', () => {
    for (const name of ['reviewer', 'a1_b-c', 'a'.repeat(32)]) expect(api.validAgentName(name), name).toBe(true)
    for (const odd of ['Reviewer', '1a', '', 'a b', 'é', 'a'.repeat(33), 'a\n']) expect(api.validAgentName(odd), odd).toBe(false)
    expect(api.untilStates(null)).toEqual(['idle', 'done', 'blocked'])
    expect(api.untilStates('working')).toEqual(['working'])
    expect(code(() => api.untilStates(['busy']))).toBe('invalid_params')
    expect(code(() => api.untilStates(5))).toBe('invalid_params')
    expect(api.rollup(['idle', 'working', 'done'])).toBe('done')
    expect(api.rollup(['idle', 'blocked', 'working'])).toBe('blocked')
    expect(api.rollup([])).toBe('unknown')
    expect(api.status('waiting', false)).toBe('blocked')
    expect(api.status('idle', true)).toBe('done')
    expect(api.status('stopped', true)).toBe('done')
    expect(api.status('idle', false)).toBe('idle')
    expect(api.status('waiting_on_agent', true)).toBe('working')
    expect(api.status('queued', false)).toBe('unknown')
  })

  it('subscriptions', () => {
    const check = (subscriptions?: unknown): string => code(() => api.checkSubscriptions({ subscriptions }))
    expect(check([{ event: 'terminal.opened' }, { event: 'agent.status', status: 'idle' }])).toBe('ok')
    for (const odd of [undefined, [], [null], [{ event: 'pane.created' }], [{ event: 'agent.status', status: 'busy' }]]) expect(check(odd)).toBe('invalid_params')
  })
})

describe('keys', () => {
  it('have names', () => {
    const cases: [name: string, key: string, text: string | null, mods: string][] = [
      ['Enter', 'enter', null, ''],
      ['RETURN', 'enter', null, ''],
      ['esc', 'escape', null, ''],
      ['C-c', 'c', null, 'ctrl'],
      ['control+j', 'j', null, 'ctrl'],
      ['shift+tab', 'tab', null, 'shift'],
      ['A', 'a', 'A', 'shift'],
      ['minus', '-', '-', ''],
      ['space', 'space', ' ', ''],
      ['+', '+', '+', ''],
      ['ctrl++', '+', null, 'ctrl'],
      ['alt+x', 'x', null, 'alt'],
      ['F12', 'f12', null, ''],
      ['PageUp', 'pageup', null, ''],
      ['del', 'delete', null, ''],
      ['ctrl+home', 'home', null, 'ctrl'],
      ['ğ', 'ğ', 'ğ', '']
    ]
    for (const [name, key, text, mods] of cases) {
      const press = { key, text, shift: mods === 'shift', ctrl: mods === 'ctrl', alt: mods === 'alt' }
      expect(parseKey(name), name).toEqual(press)
    }
    for (const odd of ['f25', 'f0', 'prefix+x', 'hyper+a', '', 'pagedownx', 'ctrl+']) expect(parseKey(odd), odd).toBeNull()
    expect(code(() => api.parseKeys(['enter', 'nope']))).toBe('invalid_key')
    expect(code(() => api.parseKeys([]))).toBe('invalid_params')
    expect(api.keysParam('enter')).toEqual(['enter'])
    expect(api.keysParam(['a', 1, 'b'])).toEqual(['a', 'b'])
    expect(api.keysParam(undefined)).toEqual([])
  })

  it('are encoded in the terminal modes', () => {
    const vt = new Vt(80, 24)
    const bytes = (key: string): string => Buffer.from(api.encodeKeys(vt, api.parseKeys([key]))).toString()
    const cases = { enter: '\r', esc: '\x1b', 'C-c': '\x03', up: '\x1b[A', 'shift+tab': '\x1b[Z', A: 'A', pageup: '\x1b[5~' }
    for (const [key, expected] of Object.entries(cases)) expect(bytes(key), key).toBe(expected)
    vt.write(Buffer.from('\x1b[?1h'))
    expect(bytes('up'), 'application cursor mode').toBe('\x1bOA')
  })
})

describe('reads and waits', () => {
  it('match a line', () => {
    expect(api.Matcher.fromParams({ regex: 'passed|failed' }).find('building\r\n3 passed\r\n')).toBe('3 passed')
    expect(api.Matcher.fromParams({ regex: 'ready$' }).find('all ready\r\n')).toBe('all ready')
    expect(api.Matcher.fromParams({ text: 'ready' }).find('not yet\nall ready now')).toBe('all ready now')
    expect(api.Matcher.fromParams({ text: 'ready' }).find('no')).toBeNull()
    for (const odd of [{ regex: '(' }, {}, { text: 'a', regex: 'b' }]) expect(code(() => api.Matcher.fromParams(odd))).toBe('invalid_params')
    expect(api.lastLines('a\nb\nc', 2)).toEqual({ text: 'b\nc', truncated: true })
    expect(api.lastLines('a\nb\nc', 0)).toEqual({ text: '', truncated: true })
    expect(api.lastLines('a', 5)).toEqual({ text: 'a', truncated: false })
    expect(api.ReadSource.parse('recent_unwrapped')).toBe('recent-unwrapped')
    expect(api.ReadSource.parse(null)).toBe('recent')
    expect(code(() => api.ReadSource.parse('all'))).toBe('invalid_params')
  })

  it('cover screen, history and wraps', () => {
    const vt = new Vt(20, 5)
    const write = (s: string): void => void vt.write(Buffer.from(s))
    for (let i = 0; i < 12; i++) write(`line ${i}\r\n`)
    write('0123456789abcdefghijKLMNO')
    const visible = api.read(vt, 'visible', null, false).text
    expect(visible).toContain('line 11')
    expect(visible).not.toContain('line 2\n')
    const recent = api.read(vt, 'recent', 4, false)
    expect(recent.text.split('\n')).toHaveLength(4)
    expect(recent.truncated).toBe(true)
    expect(recent.text).toMatch(/KLMNO$/)
    expect(api.read(vt, 'recent-unwrapped', 2, false).text).toContain('0123456789abcdefghijKLMNO')
    expect(api.read(vt, 'recent', null, false).text).toContain('line 0')
    write('\r\n\x1b[31mred\x1b[0m')
    expect(api.read(vt, 'recent', 1, true).text).toContain('\x1b[')
    expect(api.read(vt, 'visible', 1, false).text).toBe('red')
  })
})

describe('notes', () => {
  it('are display only, with an end and numbers', () => {
    const now = 1_000_000
    const n = new api.Notes()
    expect(n.isEmpty()).toBe(true)
    expect(n.asJson()).toBeNull()
    expect(n.nextExpiry()).toBeNull()
    expect(n.annotate({ source: 'user:x', title: ' Refactor\tauth ', tokens: { model: 'opus', n: '1' }, status_text: { working: 'busy' } }, true, now)).toBe(true)
    expect(n.asJson()).toEqual({ title: 'Refactor auth', status_text: { working: 'busy' }, tokens: { model: 'opus', n: '1' } })
    n.annotate({ source: 'user:x', tokens: { n: null }, title: 'other' }, false, now)
    expect(n.asJson(), 'without the right to labels only tokens change').toMatchObject({ title: 'Refactor auth', tokens: { model: 'opus' } })
    expect(n.annotate({ source: 'user:x', title: 'Refactor auth', tokens: { model: 'opus' } }, true, now), 'the same again').toBe(false)
    expect(n.annotate({ source: 'user:x', clear: ['title'] }, true, now)).toBe(true)
    expect(n.asJson()).not.toHaveProperty('title')
    expect(n.annotate({ source: 's', seq: 5, tokens: { a: '1' } }, true, now)).toBe(true)
    expect(n.annotate({ source: 's', seq: 5, tokens: { a: '2' } }, true, now), 'an old number').toBe(false)
    n.annotate({ source: 's', seq: 6, tokens: { t: 'x' }, ttl_ms: 10 }, true, now)
    expect(n.nextExpiry()).toBe(now + 10)
    expect(n.expire(now + 20)).toBe(true)
    expect(n.expire(now + 30)).toBe(false)
    expect(n.asJson()?.tokens).toEqual({ model: 'opus', a: '1' })
  })

  it('of a wrong request are not kept, not even in part', () => {
    const n = new api.Notes()
    const many = (count: number, at = 0): object => Object.fromEntries(Array.from({ length: count }, (_, i) => [`t${at + i}`, 'x']))
    n.annotate({ source: 's', tokens: many(16) }, true)
    n.annotate({ source: 's', tokens: many(16, 16) }, true)
    const before = n.asJson()
    const wrong = [
      { source: 'bad source' },
      { source: 's', ttl_ms: 0 },
      { source: 's', status_text: { busy: 'x' } },
      { source: 's', tokens: { 'bad name': 'x' } },
      { source: 's', tokens: many(17) },
      { source: 's', seq: 9, title: 'x', tokens: { one_more: 'x' } }
    ]
    for (const odd of wrong) expect(code(() => n.annotate(odd, true)), JSON.stringify(odd).slice(0, 60)).toBe('invalid_params')
    expect(n.asJson()).toEqual(before)
    expect(n.annotate({ source: 's', seq: 9, tokens: { t0: null, one_more: 'x' } }, true), 'one goes, one comes').toBe(true)
  })

  it('have clean, short text', () => {
    expect([...cleanText(`a\u0007b ${'x'.repeat(100)}`)]).toHaveLength(80)
    expect([...cleanText('😀'.repeat(100))]).toHaveLength(80)
  })
})

describe('layouts', () => {
  it('export, plan and geometry agree', () => {
    const p = Pane.terminal('a')
    Pane.split(p, 'a', 'row', 'b')
    Pane.split(p, 'b', 'row', 'c')
    Pane.split(p, 'c', 'column', 'd')
    const tree = api.exportTree(p, (id) => ({ handle: id }))
    expect(tree).toMatchObject({ split: 'row', parts: [{ weight: 0.5, terminal: { handle: 'a' } }, { weight: 0.25 }, { split: 'column' }] })
    const plan = api.Plan.parse(tree)
    expect(api.Plan.terminals(plan)).toHaveLength(4)
    const unit = { x: 0, y: 0, w: 1, h: 1 }
    expect(Pane.rects(api.Plan.build(plan, ['a', 'b', 'c', 'd']), unit)).toEqual(Pane.rects(p, unit))
    const { terminals, dividers } = api.geometry(p, 121, 41, (id) => `ws1.${id}`)
    expect(terminals[0]).toEqual({ terminal: 'ws1.a', cells: { x: 0, y: 0, width: 61, height: 41 } })
    expect(terminals[1]!.cells.x, 'neighbours touch').toBe(61)
    expect(dividers).toEqual([
      { split: [], index: 0, axis: 'row', ratio: 0.667 },
      { split: [], index: 1, axis: 'row', ratio: 0.5 },
      { split: [2], index: 0, axis: 'column', ratio: 0.5 }
    ])
  })

  it('plans say what they start and are checked', () => {
    const planned = api.Plan.parse({ split: 'column', parts: [{ terminal: { name: 'editor', command: ['vim'] } }, { weight: 2, terminal: {} }] })
    expect(api.Plan.terminals(planned)).toEqual([
      { name: 'editor', cwd: null, command: ['vim'] },
      { name: null, cwd: null, command: null }
    ])
    const wrong = [
      { split: 'row', parts: [{ terminal: {} }] },
      { split: 'row', parts: [{ terminal: {} }, { weight: -1, terminal: {} }] },
      { terminal: { command: 'vim' } },
      { terminal: { command: [1] } },
      { box: true },
      null
    ]
    for (const odd of wrong) expect(code(() => api.Plan.parse(odd)), JSON.stringify(odd)).toBe('invalid_params')
    expect(code(() => api.dir('north'))).toBe('invalid_params')
    expect(api.dir('left')).toBe('left')
    expect(api.splitAxis('down')).toBe('column')
    expect(code(() => api.splitAxis('left'))).toBe('invalid_params')
  })

  it('commands reach the shell word by word', () => {
    expect(api.commandLine(['sh', '-c', 'just test', ''], 'linux')).toBe("sh -c 'just test' ''")
    expect(api.commandLine(['echo', "it's", '$(id)', 'a;b', '~/x', 'a\\b'], 'darwin')).toBe("echo 'it'\\''s' '$(id)' 'a;b' '~/x' 'a\\b'")
    expect(api.commandLine(['C:\\x\\y.exe', 'a b', '"q"'], 'win32')).toBe('C:\\x\\y.exe "a b" "\\"q\\""')
  })
})
