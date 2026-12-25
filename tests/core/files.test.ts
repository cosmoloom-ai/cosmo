import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import * as files from '../../src/core/files'
import { copyName } from '../../src/core/files/ops'
import { trashOnLinux } from '../../src/core/files/trash'
import { IgnoreRules } from '../../src/core/files/ignore_rules'
import { which } from '../../src/core/process'

let base: string
const homeBefore = process.env.COSMO_HOME_DIR

beforeAll(() => {
  base = fs.mkdtempSync(path.join(os.tmpdir(), 'cosmo-'))
  process.env.COSMO_HOME_DIR = path.join(base, 'home')
})
afterAll(() => {
  if (homeBefore === undefined) delete process.env.COSMO_HOME_DIR
  else process.env.COSMO_HOME_DIR = homeBefore
  fs.rmSync(base, { recursive: true, force: true })
})

/** A folder with these files (a value `null`: an empty folder). */
function tree(name: string, contents: Record<string, string | null>): string {
  const root = path.join(base, name)
  fs.mkdirSync(root, { recursive: true })
  for (const [rel, text] of Object.entries(contents)) {
    const file = path.join(root, rel)
    fs.mkdirSync(text === null ? file : path.dirname(file), { recursive: true })
    if (text !== null) fs.writeFileSync(file, text)
  }
  return root
}

const shown = async (root: string): Promise<string[]> => (await files.list(root)).filter((e) => !e.dir).map((e) => e.path).sort()

describe('ignore rules', () => {
  it('read patterns as git does', () => {
    // Pattern, paths it ignores, paths it does not (a trailing `/`: a folder).
    const cases: [pattern: string, yes: string[], no: string[]][] = [
      ['*.log', ['a.log', 'x/b.log', '.log'], ['a.logs', 'log']],
      ['*.min.js', ['a.min.js', 'x/b.c.min.js'], ['min.js', 'a.js']],
      ['/top', ['top', 'top/'], ['x/top']],
      ['any/', ['any/', 'x/any/'], ['any', 'x/any']],
      ['a/b', ['a/b'], ['x/a/b', 'a/b/c']],
      ['**/deep/x', ['deep/x', 'p/q/deep/x'], ['deep/y']],
      ['mid/**/end', ['mid/end', 'mid/1/end', 'mid/1/2/end'], ['mid/ends', 'x/mid/end']],
      ['inside/**', ['inside/f', 'inside/f/g'], ['inside/', 'x/inside/f']],
      ['q?.txt', ['q1.txt', 'x/qé.txt'], ['q12.txt', 'q/.txt']],
      ['[ab]c', ['ac', 'x/bc'], ['cc', '/c']],
      ['[!ab]c', ['cc'], ['ac']],
      ['[]x]y', [']y', 'xy'], ['y']],
      ['[a-c0-9]z', ['bz', '5z'], ['-z', 'dz']],
      ['[[:digit:]]n', ['5n'], ['an', ':n']],
      ['a\\[b', ['a[b'], ['ab']],
      ['\\#hash', ['#hash'], []],
      ['\\!bang', ['!bang'], []],
      ['blank   ', ['blank'], ['blank   ']],
      ['kept\\ ', ['kept '], ['kept']],
      ['br{a,b}', ['br{a,b}'], ['bra']],
      ['a**b', ['ab', 'axxb'], ['a/b']],
      ['# note', [], ['# note', 'note']],
      ['broken[', [], ['broken[', 'broken']]
    ]
    for (const [pattern, yes, no] of cases) {
      const rules = IgnoreRules.parse(`${pattern}\r\n`)
      const match = (p: string): boolean => rules.match(p.replace(/\/$/, ''), p.endsWith('/')) === true
      for (const p of yes) expect(match(p), `${pattern} ignores ${p}`).toBe(true)
      for (const p of no) expect(match(p), `${pattern} leaves ${p}`).toBe(false)
    }
  })

  it('let the last matching pattern win', () => {
    const rules = IgnoreRules.parse('*.log\n!keep.log\nk*.log\n!/keep.log\ndir/\n!dir')
    expect(rules.match('a.log', false)).toBe(true)
    expect(rules.match('x/keep.log', false)).toBe(true)
    expect(rules.match('keep.log', false)).toBe(false)
    expect(rules.match('dir', true)).toBe(false)
    expect(rules.match('other', false)).toBeNull()
  })

  it('take braces in globs', () => {
    const globs = IgnoreRules.fromGlobs(['*.{ts,tsx}', '!{dist,out}'])
    expect(globs.match('src/a.tsx', false)).toBe(true)
    expect(globs.match('out', true)).toBe(false)
    expect(globs.match('a.js', false)).toBeNull()
    expect(() => IgnoreRules.fromGlobs(['{a'])).toThrow('unclosed')
  })
})

describe('listing', () => {
  it('leaves out what git ignores and lists it apart', async () => {
    const root = tree('ignored', { '.gitignore': 'out/\n*.tmp\n', 'out/x.js': '', 'out/.gitignore': '!x.js', 'a.tmp': '', 'keep.rs': '', '.env': '', empty: null, '.git/HEAD': '' })
    expect(await shown(root)).toEqual(['.env', '.gitignore', 'keep.rs'])
    expect(await files.list(root)).toContainEqual({ path: 'empty', dir: true })
    expect((await files.listIgnored(root)).sort()).toEqual(['a.tmp', 'out/.gitignore', 'out/x.js'])
  })

  it('combines nested files, repositories, excludes and the user’s own', async () => {
    const root = tree('nested', {
      '.gitignore': '*.log\n/local\n',
      '.git/info/exclude': 'private\n',
      'a.log': '',
      local: '',
      private: '',
      'mine.swp': '',
      'top.bak': '',
      'sub/.gitignore': '!b.log\nonly\n',
      'sub/b.log': '',
      'sub/local': '',
      'sub/only': '',
      'sub/top.bak': '',
      'sub/x/only': '',
      'rg/.ignore': '!c.log\nhidden\n',
      'rg/c.log': '',
      'rg/hidden': '',
      'other/.git/HEAD': '',
      'other/d.log': '',
      'other/private': '',
      'other/mine.swp': ''
    })
    tree('home', { '.gitconfig': '[core]\n\texcludesFile = "~/my excludes" # mine\n', 'my excludes': '*.swp\n/top.bak\n' })
    expect(await shown(root)).toEqual(['.gitignore', 'other/d.log', 'other/private', 'rg/.ignore', 'rg/c.log', 'sub/.gitignore', 'sub/b.log', 'sub/local', 'sub/top.bak'])
    fs.rmSync(path.join(base, 'home'), { recursive: true })
  })

  it('counts the ignore files above the root, but looks into an ignored root', async () => {
    const root = tree('above', { '.git/info/exclude': '*.x\n', '.gitignore': 'trees/\n*.log\n/trees/one/skip\n', 'trees/one/a.log': '', 'trees/one/a.x': '', 'trees/one/b': '', 'trees/one/skip': '' })
    expect(await shown(path.join(root, 'trees/one'))).toEqual(['b'])
    // A linked worktree: its `.git` is a file, and the excludes are the main repository's.
    fs.mkdirSync(path.join(root, '.git/worktrees/one'), { recursive: true })
    fs.writeFileSync(path.join(root, '.git/worktrees/one/commondir'), '../..\n')
    fs.writeFileSync(path.join(root, 'trees/one/.git'), `gitdir: ${root}/.git/worktrees/one\n`)
    expect(await shown(path.join(root, 'trees/one'))).toEqual(['a.log', 'b', 'skip'])
  })

  it.runIf(which('git'))('agrees with git', async () => {
    const root = tree('git', { '.gitignore': '*.o\n!keep.o\n/a/**/z\nb/*\n!b/c\n**/tmp\n[Dd]ebug/\n' })
    const paths = ['x.o', 'keep.o', 'a/z', 'a/1/z', 'a/1/2/z', 'z', 'b/c/d', 'b/e/f', 'n/tmp/x', 'tmp', 'Debug/x', 'n/debug/x', 'debugger/x', 'b.txt']
    for (const p of paths) tree('git', { [p]: '' })
    const git = (...args: string[]): string => execFileSync('git', ['-c', 'core.excludesFile=', ...args], { cwd: root, env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' } }).toString()
    git('init', '-q')
    expect(await shown(root)).toEqual(git('ls-files', '-co', '-z', '--exclude-standard').split('\0').filter(Boolean).sort())
  })

  it('hands over what it finds as it goes, stops at the limit and when told to', async () => {
    const root = tree('many', Object.fromEntries(Array.from({ length: 300 }, (_, i) => [`d${i % 7}/f${i}`, ''])))
    const got: string[] = []
    const all = await files.list(root, { onFound: (found) => got.push(...found.map((e) => e.path)) })
    expect(all).toHaveLength(307)
    expect(got).toEqual(all.map((e) => e.path))
    expect(await files.list(root, { limit: 10 })).toHaveLength(10)
    const stop = new AbortController()
    stop.abort()
    expect(await files.list(root, { signal: stop.signal })).toEqual([])
    expect(await files.list(path.join(root, 'nowhere'))).toEqual([])
  })
})

describe('file operations', () => {
  it('create, rename, move, import and delete', async () => {
    const root = tree('ops', {})
    expect(files.createDir(root, '', 'src')).toBe('src')
    expect(files.createFile(root, 'src', ' a.rs ')).toBe('src/a.rs')
    expect(() => files.createFile(root, 'src', 'a.rs'), 'no overwrite').toThrow('src/a.rs')
    expect(files.createFile(root, 'src', 'parts/wheel.rs'), 'brings its folder along').toBe('src/parts/wheel.rs')
    fs.rmSync(path.join(root, 'src/parts'), { recursive: true })
    for (const bad of ['../x', '..', '', 'a/../b', '/a', 'a/', 'a\\b']) expect(() => files.createFile(root, '', bad), bad).toThrow()
    expect(() => files.resolve(root, 'src/../../x')).toThrow()
    expect(files.rename(root, 'src/a.rs', 'b.rs')).toBe('src/b.rs')
    expect(files.rename(root, 'src/b.rs', 'B.rs'), 'another case').toBe('src/B.rs')
    expect(fs.readdirSync(path.join(root, 'src'))).toEqual(['B.rs'])
    files.createDir(root, '', 'lib')
    expect(files.moveInto(root, 'src/B.rs', 'lib')).toBe('lib/B.rs')
    expect(files.moveInto(root, 'lib/B.rs', 'lib'), 'the same place').toBe('lib/B.rs')
    expect(files.moveInto(root, 'lib/B.rs', '')).toBe('B.rs')
    files.createDir(root, 'lib', 'inner')
    expect(() => files.moveInto(root, 'lib', 'lib')).toThrow()
    expect(() => files.moveInto(root, 'lib', 'lib/inner')).toThrow()

    const outside = tree('outside', { 'n.txt': 'x', 'dir/a': '1' })
    fs.symlinkSync('a', path.join(outside, 'dir/link'))
    expect(await files.import_(root, path.join(outside, 'n.txt'), 'lib')).toBe('lib/n.txt')
    expect(await files.import_(root, path.join(outside, 'n.txt'), 'lib')).toBe('lib/n copy.txt')
    expect(await files.import_(root, path.join(outside, 'n.txt'), 'new/folder')).toBe('new/folder/n.txt')
    expect(await files.import_(root, path.join(outside, 'dir'), '')).toBe('dir')
    expect(fs.readlinkSync(path.join(root, 'dir/link')), 'links inside stay links').toBe('a')
    await files.deletePermanently(path.join(root, 'lib'))
    expect(fs.existsSync(path.join(root, 'lib'))).toBe(false)
  })

  it('never write over a link that points nowhere', async () => {
    const root = tree('broken', {})
    fs.symlinkSync('gone', path.join(root, 'link'))
    expect(() => files.createFile(root, '', 'link')).toThrow('link')
    await files.deletePermanently(path.join(root, 'link'))
    expect(fs.readdirSync(root)).toEqual([])
  })

  it('refuse to copy a folder into itself, through a link too', async () => {
    const root = tree('self', { lib: null })
    const link = path.join(tree('self-out', {}), 'to-root')
    fs.symlinkSync(root, link)
    await expect(files.import_(root, link, 'lib')).rejects.toThrow()
    await expect(files.import_(root, root, 'lib')).rejects.toThrow()
    const loud = path.join(path.dirname(root), path.basename(root).toUpperCase())
    // Where letter case does not matter, that is the same folder.
    if (fs.existsSync(loud)) await expect(files.import_(root, loud, 'lib')).rejects.toThrow()
    expect(fs.readdirSync(path.join(root, 'lib'))).toEqual([])
  })

  it('name copies', () => {
    expect([copyName('a.txt', 1), copyName('a.txt', 2), copyName('.env', 1), copyName('Makefile', 3)]).toEqual(['a copy.txt', 'a copy 2.txt', '.env copy', 'Makefile copy 3'])
  })

  it('save through links and keep permissions', () => {
    const root = tree('save', { 'run.sh': 'old' })
    const [real, link, other] = ['run.sh', 'link.sh', 'hard.sh'].map((n) => path.join(root, n)) as [string, string, string]
    fs.chmodSync(real, 0o755)
    fs.symlinkSync(real, link)
    files.saveFile(link, 'new')
    expect(fs.lstatSync(link).isSymbolicLink()).toBe(true)
    expect(fs.readFileSync(real, 'utf8')).toBe('new')
    if (process.platform !== 'win32') expect(fs.statSync(real).mode & 0o777).toBe(0o755)
    fs.linkSync(real, other)
    files.saveFile(real, 'both')
    expect(fs.readFileSync(other, 'utf8'), 'both names of the file').toBe('both')
    expect(fs.readdirSync(root).sort(), 'nothing left beside them').toEqual(['hard.sh', 'link.sh', 'run.sh'])
  })

  it('compare the disk with the editor, two at a time', async () => {
    const [one, two] = await Promise.all([files.compare('a\nb\n', 'a\nc\n'), files.compare('x\n', 'x\ny\n')])
    expect(one.filter((l) => l.kind !== 'context' && l.kind !== 'hunk').map((l) => [l.kind, l.text])).toEqual([['removed', 'b'], ['added', 'c']])
    expect(two.some((l) => l.kind === 'added' && l.text === 'y')).toBe(true)
  })
})

describe.skipIf(process.platform === 'win32')('the trash of Linux', () => {
  it('takes files with a note of where they were', async () => {
    const root = tree('trash', { 'a b.txt': '1', 'sub/a b.txt': '2', 'dir/x': '3' })
    const folder = path.join(base, 'data/Trash')
    for (const f of ['a b.txt', 'sub/a b.txt', 'dir']) await trashOnLinux(path.join(root, f), folder)
    expect(fs.readdirSync(path.join(folder, 'files')).sort()).toEqual(['a b copy.txt', 'a b.txt', 'dir'])
    expect(fs.readFileSync(path.join(folder, 'files/a b copy.txt'), 'utf8')).toBe('2')
    const note = fs.readFileSync(path.join(folder, 'info/a b.txt.trashinfo'), 'utf8')
    expect(note).toMatch(/^\[Trash Info\]\nPath=\/.*\/trash\/a%20b\.txt\nDeletionDate=\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\n$/)
    expect(fs.readdirSync(root)).toEqual(['sub'])
  })
})

describe('Quick Open', () => {
  it('reads a place after the path', () => {
    const cases: [query: string, path: string, line: number | null, column: number | null][] = [
      ['src/a.rs:12', 'src/a.rs', 12, null],
      [' src/a.rs:12:4 ', 'src/a.rs', 12, 4],
      ['a.rs', 'a.rs', null, null],
      ['C:12', 'C:12', null, null],
      ['a::12', 'a::12', null, null],
      ['a.rs:0', 'a.rs:0', null, null],
      ['a.rs:3:0', 'a.rs:3:0', null, null]
    ]
    for (const [query, p, line, column] of cases) expect(files.parseTarget(query), query).toEqual({ path: p, line, column })
  })

  it('ranks file names and history first', () => {
    const all = ['a/m_a_i_n.rs', 'src/main.rs', 'src/ui/menu.rs', 'README.md']
    expect(files.rank('main', all, 10)).toEqual(['src/main.rs', 'a/m_a_i_n.rs'])
    expect(files.rank('ui men', all, 10)[0], 'words match across folders').toBe('src/ui/menu.rs')
    expect(files.rank('./SRC\\main', all, 10)[0]).toBe('src/main.rs')
    expect(files.rankWithHistory('m', all, ['src/ui/menu.rs', 'gone.rs'], 10)[0]).toBe('src/ui/menu.rs')
    expect(files.rankWithHistory('', all, [], 2)).toEqual(['a/m_a_i_n.rs', 'README.md'])
  })

  it('shows the first names of a long list', () => {
    const many = Array.from({ length: 1000 }, (_, i) => `f${(i * 617) % 1000}.ts`)
    expect(files.rank('', many, 50)).toEqual(Array.from({ length: 50 }, (_, i) => `f${i}.ts`))
  })
})

describe('text', () => {
  it('names sort by their numbers', () => {
    expect(['100', '9', '99', 'a10', 'a2', 'B', 'a', 'A'].sort(files.naturalCmp)).toEqual(['9', '99', '100', 'A', 'a', 'a2', 'a10', 'B'])
  })

  it('line endings and the last line', () => {
    expect([files.detectEol('a\r\nb'), files.detectEol('a\nb'), files.detectEol('ab'), files.detectEol('\n')]).toEqual(['\r\n', '\n', null, '\n'])
    expect(files.textForSave('a\r\nb', '\r\n', false)).toBe('a\r\nb')
    expect(files.textForSave('a\nb', '\n', true)).toBe('a\nb\n')
    expect(files.textForSave('', '\n', true)).toBe('')
    expect(files.defaultEol('auto', 'x.txt', 'win32')).toBe('\r\n')
    expect(files.defaultEol('auto', 'x.sh', 'win32')).toBe('\n')
    expect(files.defaultEol('auto', 'home/.zshrc', 'win32')).toBe('\n')
    expect(files.defaultEol('auto', 'x.txt', 'linux')).toBe('\n')
    expect(files.defaultEol('crlf', 'x.sh')).toBe('\r\n')
  })
})
