import { folder, program, root } from './util/sandbox'
import fs from 'node:fs'
import path from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { Shells } from '../../src/core/shells'
import { Store } from '../../src/core/store'
import * as term from '../../src/core/term'
import { processAlive } from '../../src/core/util/process_alive'
import { coreProgram } from './util/core_program'

/** Real terminals; the shell is a plain `sh`, never the user's own with their settings. */
describe.skipIf(process.platform === 'win32')('terminals with real shells', () => {
  let work: string
  let shells: Shells
  beforeAll(() => {
    vi.stubEnv('SHELL', '/bin/sh')
    vi.stubEnv('PS1', '$ ')
  })
  beforeEach(() => {
    work = folder('work')
    shells = Shells.restore(new Store(work))
  })
  afterEach(() => shells.shutdown())
  afterAll(() => vi.unstubAllEnvs())

  const wait = (check: () => void): Promise<void> => vi.waitFor(check, { timeout: 15_000, interval: 20 })
  const screen = (id: string): string => shells.get(id)?.session?.lines().join('\n') ?? ''

  /** Runs `line`, which writes process ids to `$OUT`, and gives them. */
  async function pids(id: string, line: string): Promise<number[]> {
    const file = path.join(work, 'pids')
    shells.runLine(id, `${line} > '${file}.new'; mv '${file}.new' '${file}'`)
    await wait(() => expect(fs.existsSync(file)).toBe(true))
    return fs.readFileSync(file, 'utf8').trim().split(' ').map(Number)
  }

  it('take what was typed before they ran, know their workspace, and close when they exit', async () => {
    const id = shells.open(work)
    shells.input(id, 'echo one-$((40+2))\r')
    shells.runLine(id, 'echo $COSMO_PANE_ID in $COSMO_WORKSPACE')
    await wait(() => expect(screen(id).replaceAll('\n', '')).toContain(`${id} in ${work}`))
    expect(screen(id)).toContain('one-42')
    shells.runLine(id, 'exit')
    await wait(() => expect(shells.list()).toEqual([]))
  })

  it('end with all they started when they are closed', async () => {
    const id = shells.open(work)
    const started = await pids(id, 'sleep 60 & echo $$ $!')
    expect(started.map(processAlive)).toEqual([true, true])
    shells.close(id)
    await wait(() => expect(started.map(processAlive)).toEqual([false, false]))
  })

  it('have ended when closing the workspace is done', async () => {
    const started = await pids(shells.open(work), 'sleep 60 & echo $$ $!')
    await shells.shutdown()
    expect(started.map(processAlive)).toEqual([false, false])
  })

  it('show an agent the user started by hand, with its state', async () => {
    const agent = program('claude', `process.stdout.write('ready'); process.stdin.on('data', (d) => String(d).includes('quit') && process.exit())`)
    const id = shells.open(work)
    shells.runLine(id, `'${agent}'`)
    await wait(() => expect(shells.agents.get(id)).toMatchObject({ label: 'claude', kind: 'claude_code', state: 'idle' }))
    shells.input(id, 'quit\r')
    await wait(() => expect(shells.agents.get(id)).toBeNull())
  })

  describe('in the background core', () => {
    beforeAll(async () => {
      term.setBackgroundDir(path.join(root, 'core'))
      term.setBackground(true, await coreProgram())
    })
    afterAll(async () => {
      await term.quitCompletely()
      term.setBackground(false)
    })

    it('go on when the window closes, and are there again with their screen', async () => {
      const id = shells.open(work)
      const [shell] = await pids(id, 'echo before; echo $$')
      await wait(() => expect(screen(id)).toContain('before'))
      expect(shells.get(id)!.session!.isKept()).toBe(true)
      await shells.detach()
      expect(processAlive(shell!)).toBe(true)

      shells = Shells.restore(new Store(work))
      await wait(() => expect(screen(id)).toContain('before'))
      expect(shells.get(id)!.session!.pid()).toBe(shell)
      shells.runLine(id, 'echo after-$((1+1))')
      await wait(() => expect(screen(id)).toContain('after-2'))
      await shells.shutdown()
      await wait(() => expect(processAlive(shell!)).toBe(false))
      // Ended with Cosmo, not by themselves: the next one opens them again.
      shells = Shells.restore(new Store(work))
      shells.runLine(id, 'echo again-$((1+2))')
      await wait(() => expect(screen(id)).toContain('again-3'))
      expect(shells.get(id)!.session!.pid()).not.toBe(shell)
    })

    it('start over below their screen when the core is gone', async () => {
      const id = shells.open(work)
      const [first] = await pids(id, 'echo before; echo $$')
      await wait(() => expect(screen(id)).toContain('before'))
      const was = shells.get(id)!.session
      // Older than what counts as "again and again".
      vi.spyOn(performance, 'now').mockReturnValue(performance.now() + 60_000)
      const { pid } = JSON.parse(fs.readFileSync(path.join(root, 'core/ptyd.json'), 'utf8')) as { pid: number }
      process.kill(pid, 'SIGKILL')
      await wait(() => expect(shells.get(id)).toMatchObject({ status: 'running' }))
      await wait(() => expect(shells.get(id)!.session === was).toBe(false))
      vi.restoreAllMocks()
      shells.runLine(id, 'echo after-$((1+1))')
      await wait(() => expect(screen(id)).toMatch(/before[^]*after-2/))
      expect(processAlive(first!)).toBe(false)
    })
  })
})
