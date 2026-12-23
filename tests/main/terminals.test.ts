import { bin, folder, root as sandbox, write } from '../core/util/sandbox'
import fs from 'node:fs'
import path from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { Pane, sessionPane } from '../../src/core/panes'
import { MachineStore, standIn } from '../../src/core/remote'
import { Workspace } from '../../src/core/workspace'
import { processAlive } from '../../src/core/util/process_alive'
import type { ViewMessage } from '../../src/core/term'
import { PrefsFile } from '../../src/main/prefs_file'
import { Sessions } from '../../src/main/sessions'
import { Settings } from '../../src/main/settings'
import { Terminals } from '../../src/main/terminals'
import { FLOATING, type TerminalInfo } from '../../src/shared/terminals'

const electron = vi.hoisted(() => ({ copied: [] as string[] }))
vi.mock('electron', () => ({ clipboard: { writeText: (text: string) => void electron.copied.push(text) }, nativeTheme: { on: () => {}, shouldUseDarkColors: true } }))

const wait = <T,>(check: () => T): Promise<T> => vi.waitFor(check, { timeout: 15_000, interval: 20 })

/** Real terminals; the shell is a plain `sh`, never the user's own with their settings. */
describe.skipIf(process.platform === 'win32')('the terminals of open workspaces', () => {
  let terminals: Terminals
  let [root, other] = ['', '']
  let ws: Workspace
  const info = (id: string, at = root): TerminalInfo => terminals.list(at).terminals.find((one) => one.id === id)!
  const screen = (id: string, at = root): string => terminals.session({ root: at, id })?.lines().join('\n') ?? ''
  const type = (id: string, line: string): void => void terminals.of(root).runLine(id, line)
  const shown = (id: string, words: string): Promise<void> => wait(() => expect(screen(id)).toContain(words))

  beforeAll(() => {
    vi.stubEnv('SHELL', '/bin/sh')
    vi.stubEnv('PS1', '$ ')
  })
  afterAll(() => vi.unstubAllEnvs())
  beforeEach(async () => {
    electron.copied.length = 0
    ;[root, other] = [folder('shop'), folder('docs')]
    const settings = new Settings()
    terminals = new Terminals(settings, new PrefsFile(path.join(sandbox, 'terminals-prefs.json')), new Sessions(settings))
    ws = Workspace.open(root)
    root = ws.root
    await terminals.open(ws)
  })
  afterEach(async () => {
    for (const at of [root, other, FLOATING]) await terminals.close(at, 'stop')
    ws.events.removeAllListeners()
  })

  it('say what their programs tell: title, progress, a bell where nobody looks, a notification, text for the clipboard', async () => {
    const [one, two] = [terminals.create(root, {}), terminals.create(root, {})]
    const asked: string[] = []
    terminals.on('notification', ({ id, title, body }) => asked.push(`${id === two ? 'two' : 'one'} ${title} ${body}`))
    terminals.look(root, one)
    const all = String.raw`printf '\033]0;Tests\007\033]9;4;1;40\007\a\033]777;notify;Built;in 3 s\007\033]52;c;aGVsbG8=\007'; echo said-$((1+1))`
    type(one, all)
    type(two, all)
    await shown(one, 'said-2')
    await shown(two, 'said-2')
    await wait(() => expect(info(two)).toMatchObject({ title: 'Tests', bell: true, progress: { percent: 40 } }))
    expect(info(one)).toMatchObject({ title: 'Tests', bell: false })
    expect(asked).toEqual(['two Built in 3 s'])
    expect(electron.copied).toEqual(['hello', 'hello'])
    // Seen is seen, but not while the user is in another app.
    terminals.setFocused(false)
    terminals.look(root, two)
    expect(info(two).bell).toBe(true)
    terminals.setFocused(true)
    expect(info(two).bell).toBe(false)
  })

  it('come back with their shells after closing, and end when nobody wants them back', async () => {
    const one = terminals.create(root, {})
    const two = terminals.create(root, { beside: { beside: one, axis: 'column', before: false } })
    await shown(one, '$')
    await shown(two, '$')
    type(two, 'WORD=here; echo pid=$$.')
    const pid = await wait(() => Number(/pid=(\d+)\./.exec(screen(two))![1]))
    const undo = terminals.setAside(root, [one, two])!
    expect(terminals.list(root)).toMatchObject({ tabs: [], terminals: [] })
    expect(terminals.bringBack(undo)).toBe(true)
    expect(terminals.list(root).tabs.map(Pane.terminals)).toEqual([[one, two]])
    type(two, 'echo still $WORD')
    await shown(two, 'still here')
    // Its title and bell are heard again.
    type(two, String.raw`printf '\033]0;Again\007'`)
    await wait(() => expect(info(two).title).toBe('Again'))

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const last = terminals.setAside(root, [two])!
    vi.advanceTimersByTime(12_500)
    vi.useRealTimers()
    expect(terminals.bringBack(last)).toBe(false)
    await wait(() => expect(processAlive(pid)).toBe(false))
  })

  it('show one terminal at several places, and the next shell when it is replaced', async () => {
    const id = terminals.create(root, {})
    const seen: ViewMessage[][] = [[], []]
    const views = seen.map((list) => {
      const view = terminals.follow({ root, id }, (message) => {
        list.push(message)
        if ('seq' in message) queueMicrotask(() => view.ack(message.seq))
      })
      return view
    })
    type(id, 'echo both-$((2+3))')
    const text = (list: ViewMessage[]): string => list.map((message) => ('data' in message ? Buffer.from(message.data).toString() : '')).join('')
    for (const list of seen) await wait(() => expect(text(list)).toContain('both-5'))
    views[0]!.stop()
    const had = seen[0]!.length
    type(id, 'echo one-$((3+3))')
    await wait(() => expect(text(seen[1]!)).toContain('one-6'))
    expect(seen[0]).toHaveLength(had)
    views[1]!.stop()
  })

  it('go to another workspace with what runs in them', async () => {
    const next = Workspace.open(other)
    other = next.root
    await terminals.open(next)
    const id = terminals.create(root, {})
    await shown(id, '$')
    type(id, 'WORD=moved')
    expect(terminals.moveToWorkspace({ root, id }, other)).toBe(true)
    expect(terminals.list(root).terminals).toEqual([])
    terminals.of(other).runLine(id, 'echo $WORD-$((4+4))')
    await wait(() => expect(screen(id, other)).toContain('moved-8'))
    next.events.removeAllListeners()
  })

  it('start where they should, are there again after a restart, and forget sessions that are gone', async () => {
    write(path.join(root, 'deep/er/file'))
    const one = terminals.create(root, { folder: path.join(root, 'deep') })
    await shown(one, '$')
    // As shells tell it that are set up for it.
    type(one, String.raw`cd er; printf '\033]7;file://%s\007' "$PWD"`)
    // Beside another: where that one is now.
    await wait(() => expect(terminals.folder({ root, id: one })).toBe(path.join(root, 'deep/er')))
    const beside = terminals.create(root, { beside: { beside: one, axis: 'row', before: true } })
    expect(terminals.of(root).get(beside)!.entry.cwd).toBe(path.join(root, 'deep/er'))
    terminals.of(root).close(beside)
    terminals.of(root).rename(one, 'Server')
    terminals.of(root).showSession('gone', null)
    expect(terminals.list(root).tabs).toHaveLength(2)
    await terminals.close(root, 'stop')
    await terminals.open(ws)
    const list = terminals.list(root)
    expect(list.tabs.map(Pane.terminals)).toEqual([[one]])
    expect(list.tabs.flatMap(Pane.terminals)).not.toContain(sessionPane('gone'))
    expect(list.terminals).toMatchObject([{ name: 'Server' }])
    await wait(() => expect(info(one).status).toBe('waiting'))
    // Its shell starts when it is first shown.
    const view = terminals.follow({ root, id: one }, () => {})
    await wait(() => expect(info(one).status).toBe('running'))
    view.stop()
  })

  it('are shells of the machine for a workspace that is on one, whatever shell was asked for', async () => {
    // Stands in for `ssh`: says what it was asked for and stays.
    vi.stubEnv('PATH', `${bin}${path.delimiter}${process.env.PATH}`)
    fs.writeFileSync(path.join(bin, 'ssh'), '#!/bin/sh\necho "on the machine: $*"\nexec cat\n', { mode: 0o755 })
    const box = MachineStore.user().addSsh('ada@box.test', null, [])
    const remote = Workspace.open(standIn(box, '/srv/app'))
    await terminals.open(remote)
    for (const shell of [null, 'cmd'] as const) {
      const id = terminals.create(remote.root, { shell })
      await wait(() => expect(screen(id, remote.root).replaceAll('\n', '')).toMatch(/on the machine: .*ada@box\.test.*\/srv\/app/))
    }
    await terminals.close(remote.root, 'stop')
    remote.events.removeAllListeners()
  })

  it('float in no workspace, at home', async () => {
    const id = terminals.create(FLOATING, {})
    await wait(() => expect(info(id, FLOATING)).toMatchObject({ status: 'running', folder: '~', place: null }))
    expect(terminals.list(root).terminals).toEqual([])
  })
})
