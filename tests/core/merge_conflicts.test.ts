import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { commit, git, read, repo, tempDir, write } from './util/repo'
import { blocks, ConflictKind, hasMarkers, markResolved, nextIndex, resolve, resolveFile, sections } from '../../src/core/merge_conflicts'

const TWO_WAY = 'a\n<<<<<<< HEAD\nours 1\nours 2\n=======\ntheirs\n>>>>>>> feature\nb\n'
const DIFF3 = 'x\r\n<<<<<<< HEAD\r\nmine\r\n||||||| base\r\norig\r\n=======\r\nyours\r\n>>>>>>> topic\r\ny\r\n'
const SEVERAL = `${TWO_WAY}mid\n<<<<<<< HEAD\n1\n=======\n2\n>>>>>>> f\n`

describe('conflict blocks', () => {
  it('are read with and without the common ancestor', () => {
    expect(blocks(TWO_WAY)).toEqual([{ start: 1, base: null, separator: 4, end: 6, current_label: 'HEAD', incoming_label: 'feature' }])
    expect(sections(TWO_WAY, blocks(TWO_WAY)[0]!)).toEqual({ current: ['ours 1', 'ours 2'], base: null, incoming: ['theirs'] })
    expect(blocks(DIFF3)[0]?.base).toBe(3)
    expect(sections(DIFF3, blocks(DIFF3)[0]!)).toEqual({ current: ['mine'], base: ['orig'], incoming: ['yours'] })
  })

  it('need all their markers', () => {
    const open = '<<<<<<< HEAD\nonly ours\n>>>>>>> x\nok\n'
    expect([blocks(open), hasMarkers(open)]).toEqual([[], true])
    expect(hasMarkers('plain\n====== not a marker\n<<<<<<<<< nine\n')).toBe(false)
    expect(blocks('<<<<<<< a\nlost\n<<<<<<< HEAD\nm\n=======\nt\n>>>>>>> b\n').map((b) => b.start)).toEqual([2])
  })

  it('may hold underlines and a conflict inside the ancestor', () => {
    const heading = '<<<<<<< HEAD\nm\n=======\nTitle\n=======\ntext\n>>>>>>> b\n'
    expect(resolve(heading, 0, 'incoming')).toBe('Title\n=======\ntext\n')
    const nested = '<<<<<<< HEAD\nm\n||||||| merged\n<<<<<<<<< one\nx\n=========\ny\n>>>>>>>>> two\n=======\nt\n>>>>>>> b\n'
    expect(resolve(nested, 0, 'both')).toBe('m\nt\n')
  })

  it('give way to either side or both, byte for byte', () => {
    expect((['current', 'incoming', 'both'] as const).map((side) => resolve(TWO_WAY, 0, side))).toEqual(['a\nours 1\nours 2\nb\n', 'a\ntheirs\nb\n', 'a\nours 1\nours 2\ntheirs\nb\n'])
    expect(resolve(TWO_WAY, 1, 'both')).toBeNull()
    expect(resolve(DIFF3, 0, 'both')).toBe('x\r\nmine\r\nyours\r\ny\r\n')
    expect(resolve(SEVERAL, 1, 'incoming')).toBe(`${TWO_WAY}mid\n2\n`)
    expect(resolve(SEVERAL, null, 'current')).toBe('a\nours 1\nours 2\nb\nmid\n1\n')
    expect(resolve('plain', null, 'current')).toBe('plain')
    expect(resolve('<<<<<<< HEAD\n=======\nt\n>>>>>>> f', 0, 'current')).toBe('')
  })
})

describe('a file', () => {
  // G9
  it('that says something else by now is left alone', () => {
    const file = path.join(tempDir(), 'f.txt')
    fs.writeFileSync(file, SEVERAL, { mode: 0o755 })
    const first = resolveFile(file, SEVERAL, 0, 'current')!
    expect(blocks(first)).toHaveLength(1)
    // The second click of a double click: block 1 of what was shown is no block now.
    expect(resolveFile(file, SEVERAL, 1, 'incoming')).toBeNull()
    expect(fs.readFileSync(file, 'utf8')).toBe(first)
    expect(() => resolveFile(file, first, 4, 'both')).toThrow('no conflict #5 in ')
    expect(resolveFile(file, first, null, 'incoming')).toMatch(/mid\n2\n$/)
    if (process.platform !== 'win32') expect(fs.statSync(file).mode & 0o777).toBe(0o755)
    // Not UTF-8: showing it already lost bytes, so writing it back would too.
    fs.writeFileSync(file, Buffer.concat([Buffer.from(TWO_WAY), Buffer.from([0xff, 0x0a])]))
    expect(resolveFile(file, fs.readFileSync(file, 'utf8'), 0, 'current')).toBeNull()
  })

  it('from a real merge is resolved and staged', async () => {
    const dir = repo()
    commit(dir, 'base', { 'f.txt': 'one\nshared\nthree\n', 'link': 'x', 'gone.txt': 'x\n' })
    git(dir, 'checkout', '-q', '-b', 'topic')
    commit(dir, 'topic', { 'f.txt': 'one\ntopic\nthree\n', 'gone.txt': 'y\n' })
    git(dir, 'checkout', '-q', 'main')
    fs.rmSync(path.join(dir, 'gone.txt'))
    commit(dir, 'main', { 'f.txt': 'one\nmain\nthree\n' })
    expect(() => git(dir, 'merge', 'topic')).toThrow()
    const codes = (): (ConflictKind | null)[] => git(dir, 'status', '--porcelain').split('\n').map((line) => ConflictKind.fromCode(line.slice(0, 2)))
    expect(codes()).toEqual(['both_modified', 'deleted_by_us'])
    expect(resolveFile(path.join(dir, 'f.txt'), read(dir, 'f.txt'), 0, 'both')).toBe('one\nmain\ntopic\nthree\n')
    await markResolved(dir, 'f.txt')
    fs.rmSync(path.join(dir, 'gone.txt'))
    await markResolved(dir, 'gone.txt')
    expect(codes()).toEqual([null])
    for (const bad of ['../x', '/etc/passwd', '', 'a/../../x']) await expect(markResolved(dir, bad)).rejects.toThrow('bad path')
  })

  it('is staged by its name, and a link that points nowhere is still there', async () => {
    const dir = repo()
    write(dir, { 'a[1].txt': 'x', 'a1.txt': 'x' })
    await markResolved(dir, 'a[1].txt')
    if (process.platform !== 'win32') {
      fs.symlinkSync('nowhere', path.join(dir, 'link'))
      await markResolved(dir, 'link')
    }
    expect(git(dir, 'diff', '--cached', '--name-only').split('\n')).toEqual(process.platform === 'win32' ? ['a[1].txt'] : ['a[1].txt', 'link'])
  })
})

it('names kinds and goes round the conflicts', () => {
  expect([ConflictKind.fromCode('UU'), ConflictKind.fromCode('DD'), ConflictKind.fromCode('M ')]).toEqual(['both_modified', 'both_deleted', null])
  expect(ConflictKind.labelKey('added_by_us')).toBe('conflict.kind_added_by_us')
  expect([nextIndex(null, false, 3), nextIndex(null, true, 3), nextIndex(2, false, 3), nextIndex(0, true, 3), nextIndex(9, false, 0), nextIndex(9, true, 3)]).toEqual([0, 2, 0, 2, null, 2])
})
