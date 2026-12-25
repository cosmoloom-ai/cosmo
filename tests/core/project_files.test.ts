import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { contentIn, deleteToTrash, duplicate, entryIn, listFolder, merge } from '../../src/core/files'
import { replaceInFiles, type Options } from '../../src/core/search'
import { replaceInText } from '../../src/core/search/replace'

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cosmo-project-files-')))
/** Windows makes and deletes some 500 files a second when it is busy. That is not what is measured here. */
const MANY_MS = 240_000
afterAll(() => fs.promises.rm(root, { recursive: true, force: true }), MANY_MS)

let n = 0
/** A new folder with these files; a name that ends in `/` is a folder. */
function tree(files: Record<string, string>): string {
  const dir = path.join(root, String(n++))
  fs.mkdirSync(dir)
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true })
    if (name.endsWith('/')) fs.mkdirSync(path.join(dir, name), { recursive: true })
    else fs.writeFileSync(path.join(dir, name), text)
  }
  return dir
}
const read = (...at: string[]): string => fs.readFileSync(path.join(...at), 'utf8')

describe.skipIf(process.platform === 'win32')('paths a window names', () => {
  it('stay in the project, through links too', () => {
    const out = tree({ 'secret.txt': 'x', 'dir/y': '' })
    const dir = tree({ 'a/b.txt': '1' })
    fs.symlinkSync(path.join(out, 'secret.txt'), path.join(dir, 'link.txt'))
    fs.symlinkSync(path.join(out, 'dir'), path.join(dir, 'folder'))
    fs.symlinkSync(path.join(out, 'not-yet'), path.join(dir, 'dangling'))
    fs.symlinkSync('a/b.txt', path.join(dir, 'inside.txt'))
    expect(contentIn(dir, 'a/b.txt')).toBe(path.join(dir, 'a/b.txt'))
    expect(contentIn(dir, 'inside.txt')).toBe(path.join(dir, 'inside.txt'))
    expect(contentIn(dir, 'new/one.txt')).toBe(path.join(dir, 'new/one.txt'))
    expect(contentIn(dir, '')).toBe(dir + path.sep === path.join(dir, '/') ? path.join(dir) : dir)
    for (const rel of ['link.txt', 'folder/y', 'folder', 'dangling', '../x', 'a/../../x']) expect(() => contentIn(dir, rel), rel).toThrow()
    // The link itself may go; what is behind it may not, nor the project.
    expect(entryIn(dir, 'link.txt')).toBe(path.join(dir, 'link.txt'))
    for (const rel of ['folder/y', '', '.', '..']) expect(() => entryIn(dir, rel), rel).toThrow()
  })
})

describe('one folder of the tree', () => {
  it('folders first, in name order, with what is ignored marked', async () => {
    const dir = tree({ '.gitignore': 'dist/\n*.log\n', 'b10.ts': '', 'b2.ts': '', 'A.ts': '', 'x.log': '', 'src/a.ts': '', 'dist/deep/out.js': '', '.git/HEAD': '' })
    expect((await listFolder(dir, '')).map((e) => [e.name, e.dir, e.ignored])).toEqual([
      ['dist', true, true], ['src', true, false], ['.gitignore', false, false], ['A.ts', false, false], ['b2.ts', false, false], ['b10.ts', false, false], ['x.log', false, true]
    ])
    expect(await listFolder(dir, 'dist/deep')).toEqual([{ name: 'out.js', dir: false, link: false, ignored: true }])
    expect(await listFolder(dir, 'src')).toEqual([{ name: 'a.ts', dir: false, link: false, ignored: false }])
    await expect(listFolder(dir, 'gone')).rejects.toThrow()
  })

  it('a folder of 50 000 files is there in a moment', async () => {
    const dir = path.join(root, 'many')
    fs.mkdirSync(dir)
    const make = async (first: number): Promise<void> => {
      for (let i = first; i < 50_000; i += 16) await fs.promises.writeFile(path.join(dir, `file ${i}.ts`), '')
    }
    await Promise.all(Array.from({ length: 16 }, (_, first) => make(first)))
    const start = performance.now()
    const found = await listFolder(dir, '')
    const took = performance.now() - start
    expect(found.slice(0, 11).map((e) => e.name)).toEqual(Array.from({ length: 11 }, (_, i) => `file ${i}.ts`))
    expect(took).toBeLessThan(1500)
  }, MANY_MS)
})

describe('deleting', () => {
  it('a copy is put back where the file was, unless something else is there', async () => {
    const dir = tree({ 'src/a.ts': 'one', 'src/deep/b.ts': 'two' })
    const copies = path.join(dir, 'copies')
    // Not the trash of whoever runs this: the file goes as `trash` would take it.
    const taken = await deleteWithout(path.join(dir, 'src'), copies)
    expect(fs.existsSync(path.join(dir, 'src'))).toBe(false)
    await taken.restore!()
    expect(read(dir, 'src/deep/b.ts')).toBe('two')
    expect(fs.readdirSync(copies)).toEqual([])
    const again = await deleteWithout(path.join(dir, 'src/a.ts'), copies)
    fs.writeFileSync(path.join(dir, 'src/a.ts'), 'new')
    await expect(again.restore!()).rejects.toThrow('a.ts')
    expect(read(dir, 'src/a.ts')).toBe('new')
    await again.forget()
    expect(fs.readdirSync(copies)).toEqual([])
  })

  const deleteWithout = (file: string, copies: string) => deleteToTrash(file, copies, (at) => fs.promises.rm(at, { recursive: true }))
})

it('duplicates beside the original under a free name', async () => {
  const dir = tree({ 'src/a.ts': 'one', 'src/deep/b.ts': 'two' })
  expect(await duplicate(dir, 'src/a.ts')).toBe('src/a copy.ts')
  expect(await duplicate(dir, 'src/a.ts')).toBe('src/a copy 2.ts')
  expect(await duplicate(dir, 'src')).toBe('src copy')
  expect(read(dir, 'src copy/deep/b.ts')).toBe('two')
})

describe('merging', () => {
  const labels = { mine: 'Mine', disk: 'Disk' }
  it('brings changes of different places together', async () => {
    expect(await merge('a\nb\nc\nd\ne\n', 'A\nb\nc\nd\ne\n', 'a\nb\nc\nd\nE\n', labels)).toEqual({ text: 'A\nb\nc\nd\nE\n', conflicts: 0 })
    // Without a line end after the last line, and with one side that adds it.
    expect((await merge('a\nb\nc', 'A\nb\nc', 'a\nb\nc', labels)).text).toBe('A\nb\nc')
    expect((await merge('a\nb\nc', 'A\nb\nc', 'a\nb\nc\n', labels)).text).toBe('A\nb\nc\n')
    expect((await merge('', 'x', '', labels)).text).toBe('x')
  })

  it('puts markers where both changed the same', async () => {
    const { text, conflicts } = await merge('a\nb\n', 'a\nmine\n', 'a\ndisk\n', labels)
    expect(conflicts).toBe(1)
    expect(text).toBe('a\n<<<<<<< Mine\nmine\n=======\ndisk\n>>>>>>> Disk\n')
  })
})

describe('replacing', () => {
  const options: Options = { case_sensitive: false, whole_word: false, regex: false, include: '', exclude: '' }
  const put = (text: string, query: string, insert: string, more: Partial<Options> = {}): string => replaceInText(text, { query, text: insert, options: { ...options, ...more } }).text

  it('takes plain text as it is and fills in what a pattern found', () => {
    expect(put('Foo foo\r\nbar foo', 'foo', '$1 $& x')).toBe('$1 $& x $1 $& x\r\nbar $1 $& x')
    expect(put('foo food', 'foo', 'bar', { whole_word: true })).toBe('bar food')
    expect(put('a1 b2', '([a-z])(\\d)', '$2$1$$$9', { regex: true })).toBe('1a$$9 2b$$9')
    expect(put('ab', '(?<x>a)(z)?', '[$<x>$2$&]', { regex: true })).toBe('[aa]b')
    expect(put('abc', 'x*', '-', { regex: true })).toBe('abc')
  })

  it('writes only the files and lines that were asked for, and puts them back', async () => {
    const dir = tree({ a: '\ufefffoo\r\nfoo\r\n', b: 'foo', c: 'none', d: 'foo' })
    const done = await replaceInFiles(dir, [{ path: 'a', lines: [2] }, { path: 'b', lines: null }, { path: 'c', lines: null }, { path: '../x', lines: null }], { query: 'foo', text: 'bar', options })
    expect(done).toMatchObject({ files: 2, matches: 2, failed: ['../x'] })
    expect([read(dir, 'a'), read(dir, 'b'), read(dir, 'd')]).toEqual(['\ufefffoo\r\nbar\r\n', 'bar', 'foo'])
    fs.writeFileSync(path.join(dir, 'b'), 'edited since')
    expect(await done.undo()).toEqual(['b'])
    expect([read(dir, 'a'), read(dir, 'b')]).toEqual(['\ufefffoo\r\nfoo\r\n', 'edited since'])
  })
})
