import { bin, program, root } from './util/sandbox'
import { ended, endLater, sh, shows, text, until } from './util/terminal'
import { idOf, SH, WINDOWS } from './util/windows'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { probe } from '../../src/core/foreground'
import { processTable } from '../../src/core/process_table'
import { killAll, liveCount, setTheme, startSize, TermSession } from '../../src/core/term'
import { allToldOf } from '../../src/core/term/pty'
import { sleep } from '../../src/core/util/async'
import { processAlive } from '../../src/core/util/process_alive'
import { Theme } from '../../src/core/vt'
import { within } from '../limits'

/** Resolves when none of `pids` runs. */
async function gone(pids: number[]): Promise<void> {
  while (pids.some(processAlive)) await new Promise((resolve) => setTimeout(resolve, 20))
}
const printed = (session: TermSession): number[] => (text(session).match(/\d+/g) ?? []).map(Number)

describe('a program', () => {
  it('shows what it prints and how it ended, after its last output', async () => {
    const session = sh('i=0; while [ $i -lt 5000 ]; do echo "line $i"; i=$((i+1)); done; exit 3')
    await ended(session)
    expect([session.tryWait(), session.lost(), session.lines().at(-1)]).toEqual([false, false, 'line 4999'])
    const well = sh('echo fine')
    await ended(well)
    expect([well.tryWait(), text(well)]).toEqual([true, 'fine'])
  })

  it('that cannot start says why', () => {
    const start = (name: string, cwd: string) => () => TermSession.spawn(name, [], cwd, [], 80, 24)
    expect(start('no-such-agent', root)).toThrow('no-such-agent')
    expect(start(SH, path.join(root, 'nowhere'))).toThrow(`the folder ${path.join(root, 'nowhere')} does not exist`)
    fs.writeFileSync(path.join(bin, 'plain.txt'), '')
    expect(start(path.join(bin, 'plain.txt'), root)).toThrow('plain.txt')
    expect(liveCount()).toBe(0)
  })

  it('knows its terminal, and nothing of the one Cosmo was started in', async () => {
    Object.assign(process.env, { CLAUDECODE: '1', TMUX: '/tmp/x,1,0', WT_SESSION: 'x', ITERM_SESSION_ID: 'w0', FROM_USER: 'yes', ELECTRON_RUN_AS_NODE: '1' })
    try {
      const session = sh('env > "$OUT"', [['OUT', path.join(root, 'env')], ['GIVEN', 'too']])
      await ended(session)
      const env = new Map(fs.readFileSync(path.join(root, 'env'), 'utf8').split('\n').map((line) => [line.split('=')[0], line.slice(line.indexOf('=') + 1)]))
      // Programs of Windows ask the system for its colours.
      const wanted = { TERM: 'xterm-256color', ...(!WINDOWS && { COLORTERM: 'truecolor' }), TERM_PROGRAM: 'cosmo', FORCE_HYPERLINK: '1', COLORFGBG: '15;0', fish_handle_reflow: '0', FROM_USER: 'yes', GIVEN: 'too' }
      expect(Object.fromEntries(Object.keys(wanted).map((name) => [name, env.get(name)]))).toEqual(wanted)
      expect(env.has('CLAUDE_CODE_FORCE_TERMINAL_IMAGES')).toBe(true)
      for (const name of ['CLAUDECODE', 'TMUX', 'WT_SESSION', 'ITERM_SESSION_ID', 'ELECTRON_RUN_AS_NODE']) expect(env.has(name), name).toBe(false)
    } finally {
      for (const name of ['CLAUDECODE', 'TMUX', 'WT_SESSION', 'ITERM_SESSION_ID', 'FROM_USER', 'ELECTRON_RUN_AS_NODE']) delete process.env[name]
    }
  })

  it('gets the size of the terminal, and hears of a new one', async () => {
    // Windows sends no signal.
    const session = sh(WINDOWS ? 'stty size; read go; stty size' : 'trap "stty size; exit" WINCH; stty size; while :; do sleep 0.05; done')
    await shows(session, '24 80')
    session.resize(100, 40)
    if (WINDOWS) session.input('\r')
    await ended(session)
    expect([session.lines().filter(Boolean), session.size()]).toEqual([['24 80', '40 100'], [100, 40]])
    // A new one starts like that, but never tiny.
    expect(startSize()).toEqual([100, 40])
    session.resize(5, 1)
    expect([session.size(), startSize()]).toEqual([[20, 5], [60, 12]])
  })
})

describe('input', () => {
  it('waits for a program that does not read, and nothing else does', async () => {
    const go = path.join(root, 'go')
    // The console of Windows takes in some 7,000 characters a second.
    const size = WINDOWS ? 20_000 : 400_000
    const session = sh(`stty raw -echo; echo ready; while [ ! -e "$GO" ]; do sleep 0.05; done; head -c ${size} | ${WINDOWS ? 'sha1sum' : 'shasum'}`, [['GO', go]])
    await shows(session, 'ready')
    const input = crypto.randomBytes(size / 2).toString('hex')
    const before = performance.now()
    for (let at = 0; at < input.length; at += 1000) session.write(input.slice(at, at + 1000))
    expect(performance.now() - before).toBeLessThan(within(200))
    fs.writeFileSync(go, '')
    await shows(session, crypto.createHash('sha1').update(input).digest('hex'))
  })

  it('messages in quick succession arrive whole, one after the other', async () => {
    const session = sh('stty raw -echo; printf "\\033[?2004hready\\r\\n"; cat -v')
    await until(session, () => session.with((vt) => vt.bracketedPaste()) && text(session).includes('ready'))
    session.sendPrompt('one\r\nmore')
    session.sendMessage('two')
    await until(session, () => (text(session).match(/\^M/g) ?? []).length === 2)
    expect(text(session).replace(/\s+/g, ' ')).toBe('ready ^[[200~one more^[[201~^M^[[200~two^[[201~^M')
  })
})

/**
 * A program that prints the id of one it leaves behind, and ends. No shell: git's on Windows now and then never ends itself while
 * something of it is left (7 in 600, on GitHub's computers).
 */
const leavesOne = (): TermSession => endLater(TermSession.spawn(program('leaves', `
  const left = require('child_process').spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'inherit' })
  left.on('spawn', () => { console.log(left.pid + '\\nbye'); process.exit() })`), [], root, [], 80, 24))

describe('ending', () => {
  it('takes everything along that the program started', async () => {
    // One that ignores the hangup, and one in a group of its own.
    const session = sh(`(trap '' HUP; sleep 300; sleep 300) & echo ${idOf('$!')}; set -m; sleep 301 & echo ${idOf('$!')}; trap '' HUP; echo ${idOf('$$')}; while :; do sleep 0.1; done`)
    await until(session, () => printed(session).length === 3)
    const pids = printed(session)
    expect(pids.every(processAlive)).toBe(true)
    await session.kill()
    await ended(session)
    await gone(pids)
    expect(session.tryWait()).toBe(false)
  })

  it('is heard of also when something of the program stays behind, which goes too', async () => {
    const session = leavesOne()
    await ended(session)
    expect([session.tryWait(), session.lines().at(-1)]).toEqual([true, 'bye'])
    await gone(printed(session))
  })

  it.runIf(WINDOWS)('leaves no console behind, nor what is still in it', async () => {
    const waits = 'read line; echo "still $line"'
    const [one, stays, left, stays2, other] = [sh('echo 1'), sh(waits), leavesOne(), sh(waits), sh('exit 3')]
    const stay = [stays, stays2]
    await Promise.all([one, left, other].map(ended))
    await gone(printed(left))
    // Those of the others are not touched.
    for (const one of stay) one.input('here\r')
    await Promise.all(stay.map((one) => shows(one, 'still here')))
    await Promise.all(stay.map(ended))
    const consoles = async (): Promise<unknown[]> => {
      const table = await processTable(0)
      return table.children(process.pid).map(table.get).filter((one) => /^(conhost|OpenConsole)/i.test(one!.name))
    }
    await vi.waitFor(async () => expect(await consoles()).toEqual([]), { interval: 200 })
  })

  // Windows has no hangup.
  it.skipIf(WINDOWS)('lets a shell say goodbye first', async () => {
    const session = sh('trap "echo saved > \\"$OUT\\"; exit" HUP; echo ready; while :; do sleep 0.05; done', [['OUT', path.join(root, 'saved')]])
    await shows(session, 'ready')
    await session.kill()
    expect(fs.readFileSync(path.join(root, 'saved'), 'utf8')).toBe('saved\n')
  })

  it('of all terminals is one call', async () => {
    const sessions = [sh('sleep 300'), sh('sleep 300')]
    expect(liveCount()).toBe(2)
    await killAll()
    await Promise.all(sessions.map(ended))
    expect(liveCount()).toBe(0)
  })

  it('of many at once, as they start and at rest, takes nothing else down (T21)', async () => {
    const [shell, args]: [string, string[]] = WINDOWS ? ['cmd.exe', []] : ['/bin/sh', []]
    for (const age of [0, 150, 600]) {
      const all = Array.from({ length: 15 }, () => endLater(TermSession.spawn(shell, args, root, [], 80, 24)))
      await sleep(age)
      await Promise.all(all.map((session) => session.kill()))
      expect(all.map((session) => session.tryWait())).not.toContain(null)
    }
  })

  it('that was closed a moment ago and does not want to go is waited for, too', async () => {
    const session = sh('trap "" HUP; echo ready; while :; do sleep 0.05; done')
    await shows(session, 'ready')
    const pid = session.pid()!
    session.forget()
    expect([liveCount(), processAlive(pid), await allToldOf(0)]).toEqual([0, true, false])
    // Whatever node-pty tells after this would crash an app that ends.
    expect(await killAll()).toBe(true)
    expect([processAlive(pid), await allToldOf(0)]).toEqual([false, true])
  })
})

describe('its agent', () => {
  it('is found in a real terminal', async () => {
    const session = sh(`set -m; '${program('claude', 'setTimeout(() => {}, 30_000)')}'; true`)
    const agent = async (): Promise<unknown> => {
      for (;;) {
        const found = (await probe([session.pid()!])).get(session.pid()!)
        if (found?.kind === 'agent') return found.value
        await new Promise((resolve) => setTimeout(resolve, 50))
      }
    }
    expect(await agent()).toMatchObject({ agent: 'claude' })
  })

  it('is read by the rules made for it, also those about its progress', async () => {
    const go = path.join(root, 'next')
    const session = sh('printf "\\033]9;4;1;-1\\007drawing"; while [ ! -e "$GO" ]; do sleep 0.05; done; printf "\\033]9;4;0;0\\007done"', [['GO', go]])
    session.setAgent('grok')
    await shows(session, 'drawing')
    expect(session.reading()).toEqual(['working', true])
    fs.writeFileSync(go, '')
    await shows(session, 'done')
    expect(session.reading()).toEqual(['idle', true])
    expect(session.explain('grok')).toMatchObject({ verdict: 'idle', decided_by: 'screen rules', winner: { id: 'progress-cleared' } })
  })

  it('is believed before its screen', async () => {
    const session = sh('printf "\\033]2;✳ Claude Code\\007Do you want to proceed? (y/n)"; sleep 30')
    await shows(session, 'proceed')
    expect([session.reading(), session.asks(), session.title()]).toEqual([['idle', true], true, '✳ Claude Code'])
    const generation = session.generation()
    session.withReports((reports) => reports.report('cosmo:pi', 'pi', 'working', null, 's1', 1, null))
    expect([session.reading(), session.asks(), session.generation() > generation]).toEqual([['working', true], false, true])
    expect(session.explain('claude')).toMatchObject({ verdict: 'working', decided_by: 'agent report', report: { source: 'cosmo:pi', state: 'working', session: 's1' } })
  })

  it('works while it prints, when nothing else tells', async () => {
    const session = sh('echo hello; sleep 30')
    await shows(session, 'hello')
    expect(session.reading()).toEqual(['working', false])
    expect(session.explain('no-such-agent').decided_by).toBe('output age')
  })
})

it('every live terminal hears of a new theme', async () => {
  const session = sh('stty raw -echo; printf "\\033[?2031h\\033]11;?\\007ready"; cat -v')
  await shows(session, 'ready')
  setTheme(Theme.light())
  try {
    await shows(session, '^[[?997;2n')
    // The console of Windows keeps this question to itself.
    if (!WINDOWS) expect(text(session)).toContain('^[]11;rgb:1616/1818/1d1d')
    expect(session.with((vt) => vt.theme().bg)).toBe(Theme.light().bg)
  } finally {
    setTheme(Theme.dark())
  }
})

it('a new terminal starts below what the last one showed, without its state', async () => {
  const old = sh('printf "\\033]2;✳ old\\007\\033]7501;state=working\\007\\033[?1000h\\033[31msaved-screen"; exec sleep 30')
  await shows(old, 'saved-screen')
  const session = sh('sleep 0.2; echo new; sleep 30', [], old.snapshot())
  await until(session, () => text(session) !== '')
  expect([session.lines(), session.quietFor(), session.title()]).toEqual([['saved-screen'], null, ''])
  await shows(session, 'new')
  expect(session.lines()).toEqual(['saved-screen', 'new'])
  expect(session.with((vt) => [vt.programStatus(), vt.snapshot().includes('?1000h')])).toEqual([null, false])
})

it('programs of the sandbox run', async () => {
  const session = endLater(TermSession.spawn(program('agent', 'console.log(args.join())'), ['a b', '"c"'], root, [], 80, 24))
  await ended(session)
  expect(text(session)).toBe('a b,"c"')
})
