import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { folder, write } from './util/sandbox'
import { spawn } from 'node:child_process'
import { built } from './util/core_program'
import * as proc from '../../src/core/process'
import { leftBy } from '../../src/core/process/tree'
import { batchCommandLine, parseCmdShim, pathForCmd } from '../../src/core/process/windows'
import { processAlive, processStarted, startedBy } from '../../src/core/pid'
import { ProcessTable, type Process } from '../../src/core/process_table'
import { sleep } from '../../src/core/util/async'

const unix = process.platform !== 'win32'
const dir = folder()

const node = (script: string): [string, string[]] => [process.execPath, ['-e', script]]
const failure = async (p: Promise<unknown>): Promise<proc.RunError> => p.then(() => Promise.reject(new Error('it ran')), (e: proc.RunError) => e)

describe('run', () => {
  it('returns what the program printed, or what it said was wrong', async () => {
    expect(await proc.run(...node('console.log("hi")'), dir)).toBe('hi\n')
    const e = await failure(proc.run(...node('console.error(" bad thing "); process.exit(3)'), { cwd: dir }))
    expect(e).toMatchObject({ kind: 'failed', code: 3, message: 'bad thing' })
    expect(await proc.capture(...node('console.log("out"); process.exit(2)'), { cwd: dir })).toEqual({ code: 2, success: false, stdout: 'out\n', stderr: '' })
    expect(await failure(proc.run('no-such-program-here', [], dir))).toMatchObject({ kind: 'not_started', message: 'could not start no-such-program-here: No such file or directory' })
  })

  it('tells each line of both outputs as it comes', async () => {
    const lines: string[] = []
    await proc.run(...node('console.log("one\\ntwo"); console.error("oops")'), { cwd: dir, line: (text) => void lines.push(text) })
    expect(lines.sort()).toEqual(['one', 'oops', 'two'])
  })

  it('does not stall on large input and output', async () => {
    const input = Array.from({ length: 40_000 }, (_, i) => `line ${i} of the input\n`).join('')
    expect(await proc.run(...node('process.stdin.pipe(process.stdout)'), { cwd: dir, input, limit: 20_000 })).toBe(input)
  })

  it('keeps whole last lines of a long output, and stops one without end', async () => {
    const print = 'for (let i = 0; i < 10000; i++) console.log("line " + i)'
    const tail = await proc.run(...node(print), { cwd: dir, tail: 100 })
    expect(tail.length).toBeLessThanOrEqual(100)
    expect(tail).toMatch(/^line \d+\n[^]*line 9999\n$/)
    expect(await proc.run(...node('console.log("short")'), { cwd: dir, tail: 100 })).toBe('short\n')
    expect(await failure(proc.run(...node('setInterval(() => console.log("x".repeat(1e5)), 0)'), { cwd: dir, max: 1e6 }))).toMatchObject({ kind: 'too_large' })
  })

  it.runIf(unix).each(['limit', 'cancel'])('kills the program and its children on %s', async (how) => {
    const pids = path.join(dir, `${how}.pids`)
    const stop = new AbortController()
    if (how === 'cancel') setTimeout(() => stop.abort(), 300)
    const e = await failure(proc.run('sh', ['-c', `sleep 30 & echo $$ $! > '${pids}'; wait`], { cwd: dir, signal: stop.signal, limit: how === 'limit' ? 300 : 60_000 }))
    expect(e.kind).toBe(how === 'limit' ? 'timed_out' : 'cancelled')
    const ids = fs.readFileSync(pids, 'utf8').trim().split(' ').map(Number)
    await expect.poll(() => ids.map(processAlive)).toEqual([false, false])
  })

  it.runIf(unix)('is not held up by what the program leaves running', async () => {
    const from = performance.now()
    expect(await proc.run('sh', ['-c', 'sleep 30 & echo done'], dir)).toBe('done\n')
    expect(performance.now() - from).toBeLessThan(15_000)
  })
})

it.runIf(unix)('leaves nothing behind that works on by itself, also when it is killed hard', async () => {
  const at = folder()
  const main = write(path.join(at, 'main.ts'), `
import { createInterface } from 'node:readline'
import { childEnded, spawn, ProcessTree } from ${JSON.stringify(path.resolve('src/core/process'))}
import { logWarn } from ${JSON.stringify(path.resolve('src/core/store'))}
let errors = 0
process.on('uncaughtException', (e) => (errors++, logWarn(e.message)))
const trees = new Map()
createInterface({ input: process.stdin }).on('line', (line) => {
  const [word, name, script] = line.split('|')
  if (word === 'start') {
    const child = spawn('sh', ['-c', script], { cwd: ${JSON.stringify(at)}, stdio: 'ignore' })
    trees.set(name, ProcessTree.guard(child.pid, childEnded(child)))
  }
  if (word === 'release') trees.get(name).release()
  if (word === 'warn') logWarn('something')
  if (word === 'errors') console.log(errors)
})`)
  const cosmo = spawn(process.execPath, [await built(main, 'guarded')], { env: { ...process.env, COSMO_CONFIG_DIR: at }, stdio: 'pipe' })
  let said = ''
  cosmo.stdout.on('data', (data: Buffer) => (said += data.toString()))
  const has = async (file: string): Promise<string> => {
    await expect.poll(() => fs.existsSync(path.join(at, file)) && fs.readFileSync(path.join(at, file), 'utf8').trim()).toBeTruthy()
    return fs.readFileSync(path.join(at, file), 'utf8').trim()
  }
  const start = async (name: string, before: string): Promise<number[]> => {
    cosmo.stdin.write(`start|${name}|${before}; sleep 60 & echo $$ $! > ${name}; while :; do sleep 0.05; done\n`)
    return (await has(name)).split(' ').map(Number)
  }
  const guards = async (): Promise<number[]> => (await proc.run('ps', ['-axo', 'pid=,ppid=,command='], at)).split('\n').map((line) => line.trim().split(/\s+/))
    .filter(([, parent, ...command]) => Number(parent) === cosmo.pid && command.includes('cosmo-guard')).map(([pid]) => Number(pid))

  const polite = await start('polite', 'trap "echo yes > asked; exit" TERM')
  const [guard] = await guards()
  // The guard itself was ended: the next program brings another one, for the first program, too.
  process.kill(guard!, 'SIGKILL')
  await expect.poll(guards).toEqual([])
  const stubborn = await start('stubborn', 'trap "" TERM')
  const free = await start('free', ':')
  cosmo.stdin.write('release|free\n')
  expect(await guards()).toHaveLength(1)

  // Nobody reads its warnings any more: they are no reason for more of them.
  cosmo.stderr.destroy()
  cosmo.stdin.write('warn\nwarn\n')
  await sleep(100)
  cosmo.stdin.write('errors\n')
  await expect.poll(() => said).toBe('0\n')

  cosmo.kill('SIGKILL')
  await expect.poll(() => [...polite, ...stubborn].filter(processAlive)).toEqual([])
  expect(await has('asked')).toBe('yes')
  expect(free.map(processAlive)).toEqual([true, true])
  process.kill(-free[0]!, 'SIGKILL')
})

describe('a program that ended on Windows, whose id another one has now (P25)', () => {
  it.skipIf(unix)('leaves that one alone', async () => {
    const other = spawn(...node('setInterval(() => {}, 1000)'), { stdio: 'ignore' })
    await proc.ProcessTree.contain(other.pid!, () => true).kill()
    await sleep(300)
    expect(other.exitCode).toBeNull()
    await proc.ProcessTree.contain(other.pid!, proc.childEnded(other)).kill()
    await expect.poll(() => other.exitCode).not.toBeNull()
  })

  it('takes along only what it started itself', () => {
    const one = (pid: number, ppid: number, started: number): Process => ({ pid, ppid, started, pgid: 0, tpgid: 0, name: 'x', cpu: 0, memory: 0 })
    const left = [one(20, 8, 6000), one(21, 20, 6500)]
    const others = [one(10, 8, 1000), one(30, 8, 9500), one(31, 30, 9600)]
    expect(leftBy(8, 5000, new ProcessTable([...left, ...others, one(8, 1, 9000)]))).toEqual([20, 21])
    expect(leftBy(8, 5000, new ProcessTable(left))).toEqual([20, 21])
  })
})

it('gives children a clean environment', async () => {
  process.env.ELECTRON_RUN_AS_NODE = '1'
  try {
    expect(proc.childEnv({ A: '1', HOME: null })).toMatchObject({ A: '1' })
    expect(proc.childEnv({ HOME: null })).not.toHaveProperty('HOME')
    expect(proc.childEnv([['B', '2']])).not.toHaveProperty('ELECTRON_RUN_AS_NODE')
    expect(proc.childEnv({ ELECTRON_RUN_AS_NODE: '1' })).toHaveProperty('ELECTRON_RUN_AS_NODE', '1')
  } finally {
    delete process.env.ELECTRON_RUN_AS_NODE
  }
})

it.runIf(unix)('finds programs behind a folder of PATH that lets nobody in (P23)', () => {
  const shut = path.join(dir, 'shut')
  fs.mkdirSync(shut, { mode: 0o000 })
  const PATH = process.env.PATH
  process.env.PATH = `${shut}${path.delimiter}${PATH}`
  try {
    expect(proc.which('sh')).toMatch(/\/sh$/)
  } finally {
    process.env.PATH = PATH
    fs.chmodSync(shut, 0o755)
  }
})

it.runIf(unix)('finds only programs that may run', () => {
  fs.writeFileSync(path.join(dir, 'tool'), '#!/bin/sh\n')
  const PATH = process.env.PATH
  process.env.PATH = `${dir}${path.delimiter}${PATH}`
  try {
    expect(proc.which('tool')).toBeNull()
    fs.chmodSync(path.join(dir, 'tool'), 0o755)
    expect(proc.which('tool')).toBe(path.join(dir, 'tool'))
  } finally {
    process.env.PATH = PATH
  }
})

it('tells a process from another one that got its id', async () => {
  const started = await processStarted(process.pid)
  expect(started).toBeGreaterThan(Date.now() / 1000 - 3600)
  expect(await startedBy(process.pid, Date.now() / 1000)).toBe(true)
  expect(await startedBy(process.pid, started! - 60)).toBe(false)
  expect(processAlive(2_000_000_000)).toBe(false)
})

describe('Windows', () => {
  const crlf = (...lines: string[]): string => lines.map((l) => `${l}\r\n`).join('')
  const npm = crlf('@ECHO off', 'GOTO start', ':find_dp0', 'SET dp0=%~dp0', 'EXIT /b', ':start', 'SETLOCAL', 'CALL :find_dp0', '', 'IF EXIST "%dp0%\\node.exe" (', '  SET "_prog=%dp0%\\node.exe"',
    ') ELSE (', '  SET "_prog=node"', '  SET PATHEXT=%PATHEXT:;.JS;=;%', ')', '', 'endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\node_modules\\@openai\\codex\\bin\\codex.js" %*')
  const pnpm = crlf('@SETLOCAL', '@IF NOT DEFINED NODE_PATH (', '  @SET "NODE_PATH=C:\\r\\node_modules\\.pnpm\\node_modules"', ') ELSE (', '  @SET "NODE_PATH=C:\\r\\node_modules\\.pnpm\\node_modules;%NODE_PATH%"', ')',
    '@IF EXIST "%~dp0\\node.exe" (', '  "%~dp0\\node.exe"  "%~dp0\\..\\vitest\\vitest.mjs" %*', ') ELSE (', '  @SET PATHEXT=%PATHEXT:;.JS;=;%', '  node  "%~dp0\\..\\vitest\\vitest.mjs" %*', ')')

  it('sees through the shims npm and pnpm write, and nothing else', () => {
    expect(parseCmdShim(npm)).toEqual({ kind: 'node', script: 'node_modules\\@openai\\codex\\bin\\codex.js', node_path: null })
    expect(parseCmdShim(pnpm)).toEqual({ kind: 'node', script: '..\\vitest\\vitest.mjs', node_path: 'C:\\r\\node_modules\\.pnpm\\node_modules' })
    expect(parseCmdShim(crlf('@ECHO off', '"%~dp0node_modules\\agent-browser\\bin\\agent.exe" %*'))).toEqual({ kind: 'direct', target: 'node_modules\\agent-browser\\bin\\agent.exe' })
    for (const other of [crlf('@echo off', 'pnpm %*'), crlf('@echo off', 'echo %* >> args.txt'), npm.replace('node_modules\\@openai', 'node_modules\\a&b'), npm.replace('%dp0%\\node_modules', '%dp0%\\C:\\node_modules')]) {
      expect(parseCmdShim(other)).toBeNull()
    }
  })

  it('knows which arguments cmd would change', () => {
    for (const safe of ['fix the login bug', 'Read C:\\Users\\a b\\R&D (x)\\r-1.md and follow it.', '--model=opus', '']) expect(proc.batchArgSafe(safe), safe).toBe(true)
    for (const bad of ['echo %PATH% please', 'hi! there', 'say "hi" & calc', 'a ^ b', 'two\nlines', 'a\tb', 'a&calc', 'x|more', 'f(x)']) expect(proc.batchArgSafe(bad), bad).toBe(false)
    expect(proc.unsafeBatchArg(['--resume', 'x&calc', 'fix it'])).toBe('x&calc')
  })

  it('writes command lines cmd passes on literally', () => {
    expect(batchCommandLine('C:\\a b\\x.cmd', ['--flag', 'two words', '%PATH% & echo', 'say "hi"', 'end\\', ''])).toBe(
      '/e:ON /v:OFF /d /c ""C:\\a b\\x.cmd" --flag "two words" "%%cd:~,%PATH%%cd:~,% & echo" "say ""hi""" "end\\\\" """'
    )
    expect(() => batchCommandLine('x.cmd', ['two\nlines'])).toThrow()
  })

  it('keeps PATH within what cmd can read', () => {
    const folders = (n: number, of = 'C:\\Tools\\a folder with a long name'): string[] => Array.from({ length: n }, (_, i) => `${of}\\${i}`)
    const usual = ['C:\\Windows', 'c:\\windows\\', ...folders(20)].join(';')
    expect(pathForCmd(usual)).toBe(usual)
    // Named twice, in any case and with a mark at the end: that alone is enough here.
    const twice = [...folders(150), ...folders(150).map((dir) => `${dir.toUpperCase()}\\`)]
    expect(pathForCmd(twice.join(';'), () => false)).toBe(folders(150).join(';'))
    // Then what is not there, wherever it stands.
    const gone = [...folders(200, 'C:\\build\\left over from a build long ago'), ...folders(50)]
    expect(pathForCmd(gone.join(';'), (dir) => dir.startsWith('C:\\Tools'))).toBe(folders(50).join(';'))
    // Cosmo's own folder and the system's come first and stay.
    const long = pathForCmd(['C:\\Cosmo\\bin', 'C:\\Windows\\System32', ...folders(400)].join(';'), () => true)
    expect(long.length).toBeLessThanOrEqual(8191)
    expect(long.length).toBeGreaterThan(8000)
    expect(long.startsWith('C:\\Cosmo\\bin;C:\\Windows\\System32;')).toBe(true)
  })
})
