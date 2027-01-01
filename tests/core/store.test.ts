import fs from 'node:fs'
import path from 'node:path'
import { fork } from 'node:child_process'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { folder } from './util/sandbox'
import * as store from '../../src/core/store'
import { fields, listOf, num, str } from '../../src/core/util/fields'
import { within } from '../limits'

const unix = process.platform !== 'win32'
let dir: string
const at = (...names: string[]): string => path.join(dir, ...names)
const kept = (prefix: string): string[] => fs.readdirSync(dir).filter((n) => n.startsWith(prefix))
const count = (raw: unknown): { n: number } => ({ n: num(fields(raw).n, 0) })

beforeEach(() => void (dir = folder('store')))
afterEach(() => vi.unstubAllEnvs())

describe('reading', () => {
  it('tells where a damaged file is kept', () => {
    const told: { file: string; kept: string }[] = []
    const stop = store.damaged.on('file', (one) => void told.push(one))
    fs.writeFileSync(at('n.json'), '{ "n": ')
    expect(store.readJson(at('n.json'), count)).toEqual({ n: 0 })
    stop()
    expect(told).toEqual([{ file: at('n.json'), kept: at(kept('n.json.corrupt-')[0]!) }])
  })

  it('gives the default for a missing or empty file, and reads past a byte-order mark', () => {
    expect(store.readJson(at('no.json'), count)).toEqual({ n: 0 })
    fs.writeFileSync(at('n.json'), '  \n')
    expect(store.readJson(at('n.json'), count)).toEqual({ n: 0 })
    fs.writeFileSync(at('n.json'), '\uFEFF{"n": 42}')
    expect(store.readJson(at('n.json'), count)).toEqual({ n: 42 })
    expect(kept('n.json')).toEqual(['n.json'])
  })

  it.each([
    ['cut off', Buffer.from('[{"id": ')],
    ['not UTF-8', Buffer.from('["caf\xe9"]', 'latin1')],
    ['not a list', Buffer.from('{"id": "t-1"}')],
    ['a required field missing', Buffer.from('[{}]')]
  ])('keeps a damaged file (%s) aside and never writes over it', (_, bytes) => {
    const read = listOf((raw) => str(fields(raw).id))
    fs.writeFileSync(at('tasks.json'), bytes)
    let ran = false
    expect(() => store.updateJson(at('tasks.json'), read, () => void (ran = true))).toThrow(/kept as/)
    expect(ran).toBe(false)
    expect(fs.existsSync(at('tasks.json'))).toBe(false)
    expect(fs.readFileSync(at(kept('tasks.json.corrupt-')[0]!))).toEqual(bytes)
    fs.writeFileSync(at('tasks.json'), bytes)
    expect(store.readJson(at('tasks.json'), read)).toEqual([])
  })

  it('leaves a file it cannot read where it is', () => {
    fs.mkdirSync(at('app.json'))
    expect(() => store.updateJson(at('app.json'), count, (v) => void v.n++)).toThrow(/could not read/)
    expect(() => store.replaceJson(at('app.json'), { n: 1 })).toThrow()
    expect(fs.statSync(at('app.json')).isDirectory()).toBe(true)
  })

  it('keeps the three newest recovery copies', () => {
    for (const n of [10, 20, 30, 40]) fs.writeFileSync(at(`t.json.corrupt-${n}`), 'x')
    fs.writeFileSync(at('t.json'), '{ no')
    store.readJson(at('t.json'), count)
    expect(kept('t.json.corrupt-')).toHaveLength(3)
    expect(kept('t.json.corrupt-')).not.toContain('t.json.corrupt-20')
  })
})

describe('writing', () => {
  it('changes a file in place and writes nothing when nothing changed', () => {
    store.updateJson(at('n.json'), count, () => {})
    expect(fs.existsSync(at('n.json'))).toBe(false)
    expect(store.updateJson(at('n.json'), count, (v) => ++v.n)).toBe(1)
    expect(fs.readFileSync(at('n.json'), 'utf8')).toBe('{\n  "n": 1\n}')
    const before = fs.statSync(at('n.json')).ino
    store.updateJson(at('n.json'), count, () => {})
    store.replaceJson(at('n.json'), { n: 1 })
    expect(fs.statSync(at('n.json')).ino).toBe(before)
    expect(fs.readdirSync(dir)).toEqual(['n.json'])
  })

  it('sets some fields and keeps the others as they are on disk', () => {
    store.setJsonFields(at('s.json'), { a: 1 })
    fs.writeFileSync(at('s.json'), '{"a": 1, "b": "kept"}')
    store.setJsonFields(at('s.json'), { a: [2] })
    expect(JSON.parse(fs.readFileSync(at('s.json'), 'utf8'))).toEqual({ a: [2], b: 'kept' })
    fs.writeFileSync(at('s.json'), '[1]')
    expect(() => store.setJsonFields(at('s.json'), { a: 3 })).toThrow(/not a JSON object/)
    expect(fs.readFileSync(at('s.json'), 'utf8')).toBe('[1]')
  })

  it('writes maps as objects', () => {
    expect(JSON.parse(store.toJson({ m: new Map([['a', new Set([1])]]) }))).toEqual({ m: { a: [1] } })
  })

  it.runIf(unix)('keeps links, hard links and permissions, and refuses a file that changed', () => {
    fs.writeFileSync(at('run.sh'), 'one')
    fs.chmodSync(at('run.sh'), 0o750)
    fs.symlinkSync(at('run.sh'), at('link.sh'))
    expect(store.replaceFile(at('link.sh'), 'two', 'other')).toBe(false)
    expect(store.replaceFile(at('link.sh'), 'two', 'one')).toBe(true)
    expect(fs.lstatSync(at('link.sh')).isSymbolicLink()).toBe(true)
    expect(fs.readFileSync(at('run.sh'), 'utf8')).toBe('two')
    store.writeAtomic(at('run.sh'), 'two')
    expect(fs.statSync(at('run.sh')).mode & 0o777).toBe(0o750)
    fs.linkSync(at('run.sh'), at('hard.sh'))
    expect(store.replaceUnchanged(at('run.sh'), 'three', 'one')).toBe(false)
    expect(store.replaceUnchanged(at('run.sh'), 'three', 'two')).toBe(true)
    expect(fs.readFileSync(at('hard.sh'), 'utf8')).toBe('three')
    expect(fs.readdirSync(dir)).toHaveLength(3)
  })

  it('leaves the old file, and no temporary one, when it fails', () => {
    fs.mkdirSync(at('taken'))
    expect(() => store.writeAtomic(at('taken'), 'x')).toThrow(/^could not write .*taken/)
    expect(fs.readdirSync(dir)).toEqual(['taken'])
  })

  it('takes a layout snapshot at once, then only when old enough and different', () => {
    const file = at('terminals.json')
    const snaps = (): string[] => fs.readdirSync(at('session-snapshots')).sort()
    const save = (text: string): void => {
      fs.writeFileSync(file, text)
      store.rollingSnapshot(file)
    }
    save('[1]')
    save('[2]')
    expect(snaps()).toHaveLength(1)
    fs.renameSync(at('session-snapshots', snaps()[0]!), at('session-snapshots', 'terminals.json.1000'))
    save('[1]')
    expect(snaps()).toHaveLength(1)
    for (let i = 0; i < 60; i++) fs.writeFileSync(at('session-snapshots', `terminals.json.${2000 + i}`), `[${i}]`)
    save('[3]')
    expect(snaps()).toHaveLength(48)
  })
})

describe('managed block', () => {
  it('is replaced in place, in the line endings of the file', () => {
    fs.writeFileSync(at('CLAUDE.md'), '# Mine\r\nline\r\n')
    store.upsertManagedBlock(at('CLAUDE.md'), 'one')
    store.upsertManagedBlock(at('CLAUDE.md'), 'a\nb')
    const text = '# Mine\r\nline\r\n\r\n<!-- cosmo:begin -->\r\na\r\nb\r\n<!-- cosmo:end -->\r\n'
    expect(fs.readFileSync(at('CLAUDE.md'), 'utf8')).toBe(text)
    const before = fs.statSync(at('CLAUDE.md')).ino
    store.upsertManagedBlock(at('CLAUDE.md'), 'a\nb')
    expect(fs.statSync(at('CLAUDE.md')).ino).toBe(before)
    store.upsertManagedBlock(at('new', 'AGENTS.md'), 'y')
    expect(fs.readFileSync(at('new', 'AGENTS.md'), 'utf8')).toBe('<!-- cosmo:begin -->\ny\n<!-- cosmo:end -->\n')
  })

  it('refuses a file that is not text', () => {
    const bytes = Buffer.from('# Mine \xff\xfe\n', 'latin1')
    fs.writeFileSync(at('GEMINI.md'), bytes)
    expect(() => store.upsertManagedBlock(at('GEMINI.md'), 'x')).toThrow(/not UTF-8/)
    expect(fs.readFileSync(at('GEMINI.md'))).toEqual(bytes)
  })

  // F8
  it.runIf(unix && process.getuid?.() !== 0)('refuses a file it cannot read, which is no empty one', () => {
    fs.writeFileSync(at('CLAUDE.md'), '# Mine\n')
    fs.chmodSync(at('CLAUDE.md'), 0o200)
    expect(() => store.upsertManagedBlock(at('CLAUDE.md'), 'x')).toThrow(/could not read/)
    fs.chmodSync(at('CLAUDE.md'), 0o600)
    expect(fs.readFileSync(at('CLAUDE.md'), 'utf8')).toBe('# Mine\n')
  })

  it.runIf(unix)('is written through a link', () => {
    fs.writeFileSync(at('shared.md'), '# Shared\n')
    fs.symlinkSync(at('shared.md'), at('AGENTS.md'))
    store.upsertManagedBlock(at('AGENTS.md'), 'x')
    expect(fs.lstatSync(at('AGENTS.md')).isSymbolicLink()).toBe(true)
    expect(fs.readFileSync(at('shared.md'), 'utf8')).toMatch(/^# Shared\n\n<!-- cosmo:begin -->\nx\n/)
  })
})

describe('lock', () => {
  it.each([
    ['whose program is gone', '2000000000 1', 0],
    ['older than any change takes, even when its process id is in use again', `${process.ppid} 1`, 11_000]
  ])('%s is taken over at once', (_, held, age) => {
    fs.writeFileSync(at('n.json.lock'), held)
    const then = new Date(Date.now() - age)
    fs.utimesSync(at('n.json.lock'), then, then)
    const from = performance.now()
    const inside = store.withLock(at('n.json'), () => fs.readFileSync(at('n.json.lock'), 'utf8'))
    expect(performance.now() - from).toBeLessThan(within(1000))
    expect(inside).toMatch(new RegExp(`^${process.pid} `))
    expect(fs.existsSync(at('n.json.lock'))).toBe(false)
  })

  it('held by another writer: nothing is written without it', () => {
    fs.writeFileSync(at('n.json'), '{"n": 1}')
    const theirs = `${process.ppid} 1`
    fs.writeFileSync(at('n.json.lock'), theirs)
    const from = performance.now()
    expect(() => store.updateJson(at('n.json'), count, (v) => void v.n++)).toThrow(/could not lock/)
    expect(performance.now() - from).toBeGreaterThanOrEqual(2900)
    expect(() => store.replaceJson(at('n.json'), { n: 2 })).toThrow(/could not lock/)
    expect(fs.readFileSync(at('n.json'), 'utf8')).toBe('{"n": 1}')
    expect(fs.readFileSync(at('n.json.lock'), 'utf8')).toBe(theirs)
  })

  it('taken over meanwhile stays with its new holder', () => {
    store.withLock(at('n.json'), () => fs.writeFileSync(at('n.json.lock'), 'theirs'))
    expect(fs.readFileSync(at('n.json.lock'), 'utf8')).toBe('theirs')
  })

  it('keeps every change of several processes', async () => {
    const script = at('add.mjs')
    // The protocol as another program follows it.
    fs.writeFileSync(
      script,
      `import fs from 'node:fs'
const file = process.argv[2], cell = new Int32Array(new SharedArrayBuffer(4))
for (let i = 0; i < 20; ) {
  try { fs.writeFileSync(file + '.lock', process.pid + ' ' + i, { flag: 'wx' }) } catch { Atomics.wait(cell, 0, 0, 2); continue }
  fs.writeFileSync(file, JSON.stringify({ n: (fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')).n : 0) + 1 }))
  fs.unlinkSync(file + '.lock'); i++
}`
    )
    const others = [1, 2, 3].map(() => fork(script, [at('n.json')]))
    const ended = others.map((c) => new Promise((done) => c.once('exit', done)))
    for (let i = 0; i < 20; i++) {
      store.updateJson(at('n.json'), count, (v) => void v.n++)
      await new Promise((go) => setTimeout(go, 3))
    }
    await Promise.all(ended)
    expect(store.readJson(at('n.json'), count).n).toBe(80)
  })
})

it('finds the workspace above a folder, but never in the home folder of worktrees', () => {
  vi.stubEnv('COSMO_HOME_DIR', dir)
  const loose = at('code', 'app')
  fs.mkdirSync(loose, { recursive: true })
  fs.mkdirSync(at('.cosmo', 'worktrees', 'repo'), { recursive: true })
  expect(store.findWorkspace(loose)).toBe(loose)
  fs.mkdirSync(at('code', '.cosmo'))
  expect(store.findWorkspace(loose)).toBe(at('code'))
  expect(store.findWorkspace(at('.cosmo', 'worktrees', 'repo'))).toBe(at('.cosmo', 'worktrees', 'repo'))
})

it('logs warnings to the log file and rotates it', () => {
  vi.stubEnv('COSMO_CONFIG_DIR', dir)
  fs.writeFileSync(at('cosmo.log'), 'x'.repeat((1 << 20) + 1))
  store.logWarn('something odd')
  store.logDebug('not kept')
  expect(fs.readFileSync(at('cosmo.log'), 'utf8')).toMatch(/^\d+ something odd\n$/)
  expect(store.logFiles()).toEqual([at('cosmo.log'), at('cosmo.log.1')])
})
