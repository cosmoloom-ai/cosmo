import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { processAlive } from '../../src/core/pid'
import { which } from '../../src/core/process'
import { type Found, type Options, search, splitGlobs } from '../../src/core/search'
import { searchBuiltIn } from '../../src/core/search/builtin'
import { matchesOf, MAX_LINE, Results } from '../../src/core/search/found'
import { rgArgs, searchWithRipgrep } from '../../src/core/search/ripgrep'

let root: string

const options = (o: Partial<Options> = {}): Options => ({ case_sensitive: false, whole_word: false, regex: false, include: '', exclude: '', ...o })

beforeAll(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'cosmo-'))
  const files: Record<string, string | Buffer> = {
    '.gitignore': 'out/\n',
    '.env': 'TOTAL=1\n',
    'src/a.rs': 'fn main() {\n    let Total = 1;\r\n    total += 2; // total\n}\n',
    'src/b.md': 'a total\n',
    'src/ürün.txt': 'yeni ürün, ürünler \u2028 total\n',
    'src/latin.txt': Buffer.from('caf\xe9 total\n', 'latin1'),
    'src/wide.txt': Buffer.from('\ufeffbir total\n', 'utf16le'),
    'src/binary.bin': Buffer.from('total\0total\n'),
    'src/x10.txt': 'last\n',
    'src/x9.txt': 'last\n',
    'out/c.rs': 'total\n',
    '.git/config': 'total\n',
    'big.log': `${'x'.repeat(6 * 1024 * 1024)} total\n`
  }
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true })
    fs.writeFileSync(path.join(root, rel), text)
  }
})
afterAll(() => fs.rmSync(root, { recursive: true, force: true }))

const hits = (f: Found): string[] => f.files.flatMap((file) => file.matches.map((m) => `${file.path}:${m.line}:${m.text.slice(m.start, m.end)}`))

const engines = [
  ['built in', searchBuiltIn],
  ['ripgrep', searchWithRipgrep]
] as const

describe.each(engines)('search, %s', (name, engine) => {
  const run = async (query: string, o: Partial<Options> = {}, scope = '', max = 2500, signal?: AbortSignal): Promise<Found> => {
    const results = new Results(max)
    await engine(root, scope, query, options(o), results, signal)
    return results.finish()
  }
  const enabled = name === 'built in' || which('rg') !== null

  it.runIf(enabled)('finds texts by the same rules', async () => {
    expect(hits(await run('total'))).toEqual([
      '.env:1:TOTAL',
      'src/a.rs:2:Total',
      'src/a.rs:3:total',
      'src/a.rs:3:total',
      'src/b.md:1:total',
      'src/latin.txt:1:total',
      'src/ürün.txt:1:total',
      'src/wide.txt:1:total'
    ])
    expect(hits(await run('last')), 'in the order of their names').toEqual(['src/x9.txt:1:last', 'src/x10.txt:1:last'])
    expect(hits(await run('Total', { case_sensitive: true }))).toEqual(['src/a.rs:2:Total'])
    expect(hits(await run('ürün', { whole_word: true }))).toEqual(['src/ürün.txt:1:ürün'])
    expect(hits(await run('tot', { whole_word: true }))).toEqual([])
    expect(hits(await run('t.t[ab]l( = 1)?;?$', { regex: true, include: '*.rs' }))).toEqual(['src/a.rs:2:Total = 1;', 'src/a.rs:3:total'])
    expect(hits(await run('total', { include: '*.{rs,md}', exclude: 'b.*' })).every((h) => h.startsWith('src/a.rs'))).toBe(true)
    expect(hits(await run('total', {}, 'out')), 'a folder that is asked for by name').toEqual(['out/c.rs:1:total'])
    expect(hits(await run('nothing like it'))).toEqual([])
  })

  it.runIf(enabled)('stops when full or told to, and says what is wrong', async () => {
    const two = await run('total', {}, '', 2)
    expect([two.total, two.truncated, hits(two).length]).toEqual([2, true, 2])
    const stop = new AbortController()
    const running = run('(a+)+$', { regex: true }, '', 2500, stop.signal)
    stop.abort()
    await running
    await expect(run('(', { regex: true })).rejects.toThrow(/unclosed group/)
    await expect(run('x', { include: '{a' })).rejects.toThrow(/glob/)
  })
})

describe('search', () => {
  it('reports files as they are found and refuses folders outside', async () => {
    const seen: string[] = []
    const found = await search(root, 'src/', 'total', options(), { onFound: (f) => seen.push(f.path) })
    expect(seen.sort()).toEqual(found.files.map((f) => f.path).sort())
    await expect(search(root, '../x', 'total', options())).rejects.toThrow()
    expect(await search(root, '', '', options())).toEqual({ files: [], total: 0, truncated: false })
    expect(await search(root, '', 'total', options(), { signal: AbortSignal.abort() })).toEqual({ files: [], total: 0, truncated: true })
  })

  it.skipIf(process.platform === 'win32')('stops ripgrep when it is told to, and when it has enough', async () => {
    const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'cosmo-rg-'))
    const pid = path.join(bin, 'pid')
    const match = JSON.stringify({ type: 'match', data: { path: { text: 'a' }, lines: { text: 'x\n' }, line_number: 1, submatches: [{ start: 0, end: 1 }] } })
    fs.writeFileSync(path.join(bin, 'rg'), `#!/bin/sh\nprintf '%s\\n' '${match}' '{"type":"end","data":{"path":{"text":"a"}}}'\necho $$ > '${pid}.new' && mv '${pid}.new' '${pid}'\nexec sleep 30\n`, { mode: 0o755 })
    vi.stubEnv('PATH', `${bin}:/bin:/usr/bin`)
    try {
      const stop = new AbortController()
      const running = search(root, '', 'x', options(), { signal: stop.signal })
      await vi.waitFor(() => expect(fs.existsSync(pid)).toBe(true), { timeout: 10_000 })
      stop.abort()
      expect(await running).toMatchObject({ total: 1, truncated: true })
      expect(processAlive(Number(fs.readFileSync(pid, 'utf8')))).toBe(false)
      expect(await search(root, '', 'x', options(), { max: 1 })).toMatchObject({ total: 1, truncated: true })
    } finally {
      vi.unstubAllEnvs()
      fs.rmSync(bin, { recursive: true })
    }
  })

  it('a pattern that takes for ever holds up nothing and can be stopped', async () => {
    fs.mkdirSync(path.join(root, 'slow'))
    fs.writeFileSync(path.join(root, 'slow/a.txt'), `${'a'.repeat(60)}!\n`)
    const stop = new AbortController()
    const results = new Results(10)
    const running = searchBuiltIn(root, 'slow', '(a|a)*$', options({ regex: true }), results, stop.signal)
    const from = performance.now()
    await new Promise((r) => setTimeout(r, 100))
    expect(performance.now() - from).toBeLessThan(1000)
    stop.abort()
    await running
    expect(results.finish().total).toBe(0)
    fs.rmSync(path.join(root, 'slow'), { recursive: true })
  })

  it('long lines are cut around each match', () => {
    const line = `${'x'.repeat(1000)}needle${'y'.repeat(1000)}needle😀${'z'.repeat(1000)}\r\n`
    const at = [1000, 2006].map((i) => [i, i + 6] as const)
    for (const m of matchesOf(7, line, at)) {
      expect(m.text.length).toBeLessThanOrEqual(MAX_LINE + 1)
      expect([m.line, m.text.slice(m.start, m.end)]).toEqual([7, 'needle'])
    }
    expect(matchesOf(1, `${'😀'.repeat(300)}a`, [[600, 601]])[0]!.text).toMatch(/^😀/u)
    expect(matchesOf(1, 'short\r\n', [[0, 5]])).toEqual([{ line: 1, start: 0, end: 5, text: 'short' }])
  })

  it('globs and ripgrep’s arguments', () => {
    expect(splitGlobs(' *.rs, src/**\n*.{ts,tsx} ,,')).toEqual(['*.rs', 'src/**', '*.{ts,tsx}'])
    const args = rgArgs('-x', '.', options({ include: '*.rs, #a', exclude: 'target' }), true).join(' ')
    expect(args).toContain('--ignore-case --fixed-strings --glob *.rs --glob \\#a --glob !target --glob !{.git,.jj} -- -x .')
    expect(args).not.toContain('--no-require-git')
    expect(rgArgs('x', '.', options({ regex: true, whole_word: true, case_sensitive: true }), false).join(' ')).toMatch(/--no-require-git --word-regexp --glob/)
  })
})
