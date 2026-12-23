import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, expect, it } from 'vitest'
import { TextDocument } from '../../src/core/files'

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cosmo-document-'))
afterAll(() => fs.rmSync(root, { recursive: true, force: true }))

let n = 0
function file(content: string | Uint8Array): string {
  const at = path.join(root, `${n++}.txt`)
  fs.writeFileSync(at, content)
  return at
}
const disk = (at: string): string => fs.readFileSync(at, 'utf8')
const open = async (at: string): Promise<TextDocument> => (await TextDocument.open(at))!

it('a file that is not UTF-8 opens read only and is never written', async () => {
  const at = file(Buffer.from('caf\xe9\r\nx', 'latin1'))
  const doc = await open(at)
  expect(doc).toMatchObject({ read_only: true, text: 'caf\ufffd\nx', eol: '\r\n' })
  expect(await doc.save('cafe', true)).toEqual({ kind: 'conflict', disk: null })
  expect(await doc.changed()).toBeNull()
  expect(fs.readFileSync(at)).toEqual(Buffer.from('caf\xe9\r\nx', 'latin1'))
})

it('keeps a byte order mark and the line endings it is given', async () => {
  const at = file('\ufeffa\r\nb')
  const doc = await open(at)
  expect(doc).toMatchObject({ read_only: false, text: 'a\nb', eol: '\r\n' })
  expect(await doc.save('a\r\nc')).toEqual({ kind: 'saved' })
  expect(disk(at)).toBe('\ufeffa\r\nc')
  expect(doc.text).toBe('a\nc')
})

it('binary, missing and huge files are no text', async () => {
  expect(await TextDocument.open(file(Buffer.from([65, 0, 66])))).toBeNull()
  expect(await TextDocument.open(path.join(root, 'gone'))).toBeNull()
  expect(await TextDocument.open(file(Buffer.alloc(5 * 1024 * 1024 + 1, 65)))).toBeNull()
})

it('saves follow each other: the newest text lands last and one of its own is no conflict', async () => {
  const at = file('one')
  const doc = await open(at)
  const all = await Promise.all([doc.save('two'), doc.save('three'), doc.save('four')])
  expect(all.map((saved) => saved.kind)).toEqual(['superseded', 'superseded', 'saved'])
  expect(await doc.save('five')).toEqual({ kind: 'saved' })
  expect(disk(at)).toBe('five')
})

it('a file that changed, vanished or became binary is a conflict and is not written over', async () => {
  const at = file('mine')
  const doc = await open(at)
  fs.writeFileSync(at, 'theirs')
  expect(await doc.changed()).toEqual({ disk: 'theirs' })
  expect(await doc.save('more')).toEqual({ kind: 'conflict', disk: 'theirs' })
  expect(disk(at)).toBe('theirs')
  fs.writeFileSync(at, Buffer.from([0, 1]))
  expect(await doc.save('more')).toEqual({ kind: 'conflict', disk: null })
  fs.rmSync(at)
  expect(await doc.save('more')).toEqual({ kind: 'conflict', disk: null })
  expect(fs.existsSync(at)).toBe(false)
  expect(await doc.save('more', true)).toEqual({ kind: 'saved' })
  expect(disk(at)).toBe('more')
})

it('two editors of one file do not write over each other', async () => {
  const at = file('start')
  const [a, b] = [await open(at), await open(at)]
  const saved = await Promise.all([a.save('from a'), b.save('from b')])
  expect(saved.map((s) => s.kind).sort()).toEqual(['conflict', 'saved'])
})

it('edits left behind go into the file, or into a copy when that is not possible', async () => {
  const at = file('start')
  const copies = path.join(root, 'recovered')
  const doc = await open(at)
  void doc.save('older')
  expect(await doc.leave('newest', copies)).toBeNull()
  expect(disk(at)).toBe('newest')
  const kept = await doc.leave('paused', copies, true)
  expect([disk(kept!), disk(at)]).toEqual(['paused', 'newest'])
  fs.writeFileSync(at, 'theirs')
  const copy = await doc.leave('mine', copies)
  expect([disk(copy!), disk(at)]).toEqual(['mine', 'theirs'])
})
