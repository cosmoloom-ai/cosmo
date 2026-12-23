import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { Kernel, type KernelEvent, interpreters } from '../../src/core/notebook'
import { changeCell, clearOutputs, deleteCell, insertCell, type JsonObject, languageOf, moveCell, newCell, parse, serialize, setKind } from '../../src/core/notebook/document'
import { readEvent } from '../../src/core/notebook/kernel'
import { forFile, shown, textOfHtml, withMessage, withoutCodes } from '../../src/core/notebook/output'

const NOTEBOOK = `${JSON.stringify({
  cells: [
    { cell_type: 'markdown', id: 'a1b2c3d4', metadata: {}, source: ['# Title\n', 'Some *text* ünïcode'] },
    {
      cell_type: 'code', execution_count: 3, id: 'e5f6a7b8', metadata: { tags: [] },
      outputs: [
        { name: 'stdout', output_type: 'stream', text: ['hi\n'] },
        { data: { 'image/png': 'iVBORw0KGgo=\n', 'text/plain': ['<Figure>'] }, metadata: {}, output_type: 'display_data' }
      ],
      source: ["print('hi')\n", 'x = 1']
    }
  ],
  metadata: { kernelspec: { display_name: 'Python 3', language: 'python', name: 'python3' } },
  nbformat: 4,
  nbformat_minor: 5
}, null, 1)}\n`

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cosmo-notebook-'))
afterAll(() => fs.rmSync(root, { recursive: true, force: true }))

describe('the file', () => {
  it('is written as it was read, byte for byte', () => {
    const book = parse(NOTEBOOK)
    expect(book.cells.map((c) => [c.kind, c.execution_count])).toEqual([['markdown', null], ['code', 3]])
    expect(book.cells[1]!.source).toBe("print('hi')\nx = 1")
    expect(languageOf(book)).toBe('python')
    expect(serialize(book)).toBe(NOTEBOOK)
    for (const text of [
      '{\n  "cells": [],\n  "metadata": {},\n  "nbformat": 4,\n  "nbformat_minor": 2\n}\n',
      // Numbers with their spelling, a source that is one string, no line end after the last line.
      '{\n "cells": [\n  {\n   "cell_type": "raw",\n   "metadata": {\n    "v": 1.0,\n    "big": 12345678901234567890\n   },\n   "source": "a\\nb"\n  }\n ],\n "metadata": {},\n "nbformat": 4\n}'
    ]) expect(serialize(parse(text))).toBe(text)
    for (const text of ['[1]', '{"x": 1}', '{']) expect(() => parse(text)).toThrow()
  })

  it('cells are added, moved, changed and removed, and the old notebook stays', () => {
    const book = parse(NOTEBOOK)
    const [text, code] = book.cells.map((c) => c.key) as [number, number]
    const cell = newCell(book, 'code', 'z')
    let next = moveCell(insertCell(changeCell(book, code, { source: 'y = 2\n' }), 2, cell), cell.key, 1)
    expect(next.cells.map((c) => c.key)).toEqual([text, cell.key, code])
    next = deleteCell(setKind(clearOutputs(next), text, 'code'), cell.key)
    const written = JSON.parse(serialize(next)) as { cells: Record<string, unknown>[] }
    expect(written.cells[0]).toMatchObject({ cell_type: 'code', outputs: [], execution_count: null })
    expect(written.cells[1]).toMatchObject({ source: ['y = 2\n'], outputs: [], execution_count: null, metadata: { tags: [] } })
    expect(serialize(book)).toBe(NOTEBOOK)
    const added = JSON.parse(serialize(insertCell(book, 0, newCell(book, 'markdown')))) as { cells: Record<string, unknown>[] }
    expect(Object.keys(added.cells[0]!)).toEqual(['cell_type', 'id', 'metadata', 'source'])
    expect(added.cells[0]!.id).toMatch(/^[\da-f]{8}$/)
    // Outputs go with code.
    expect(Object.keys((JSON.parse(serialize(setKind(book, code, 'markdown'))) as { cells: object[] }).cells[1]!)).toEqual(['cell_type', 'id', 'metadata', 'source'])
  })
})

describe('outputs', () => {
  it('are shown by their best form', () => {
    const [text, picture] = parse(NOTEBOOK).cells[1]!.outputs
    expect(shown(text!)).toEqual({ kind: 'text', text: 'hi\n', error: false })
    expect(shown(picture!)).toEqual({ kind: 'image', src: 'data:image/png;base64,iVBORw0KGgo=' })
    expect(shown({ output_type: 'display_data', data: { 'text/html': '<b>x</b>', 'text/plain': 'x' } })).toEqual({ kind: 'text', text: 'x', error: false })
    expect(shown({ output_type: 'display_data', data: { 'application/x-widget': {} } })).toBeNull()
    expect(withoutCodes('\x1b[1;32mok\x1b[0m \x1b]8;;http://a\x07link\x1b]8;;\x07')).toBe('ok link')
    expect(textOfHtml('<style>x{}</style><table><tr><th>a</th></tr><tr><td>1 &amp; 2</td></tr></table>')).toBe('\ta\n\t1 & 2')
  })

  it('what a kernel sends becomes outputs of the file', () => {
    const add = (list: readonly JsonObject[], ...[kind, content]: [Parameters<typeof withMessage>[1], JsonObject]) => withMessage(list, kind, content)
    let list = add([], 'stream', { name: 'stdout', text: 'a\n' })
    list = add(list, 'stream', { name: 'stdout', text: 'b' })
    list = add(list, 'execute_result', { data: { 'text/plain': '42' }, metadata: {}, execution_count: 7 })
    list = add(list, 'error', { ename: 'ValueError', evalue: 'bad', traceback: ['\x1b[31mValueError\x1b[0m: bad'] })
    expect(list).toHaveLength(3)
    expect(list[0]!.text).toEqual(['a\n', 'b'])
    expect(list[1]).toEqual({ data: { 'text/plain': ['42'] }, execution_count: 7, metadata: {}, output_type: 'execute_result' })
    expect(shown(list[2]!)).toEqual({ kind: 'text', text: 'ValueError: bad', error: true })
    // A progress bar keeps its last line.
    expect(add(add([], 'stream', { text: '10%\r' }), 'stream', { text: '100%\ndone' })[0]!.text).toEqual(['100%\n', 'done'])
    // A display that is drawn again takes the place of the first, and the file does not say which it was.
    const drawn = add([], 'display_data', { data: { 'text/plain': 'one' }, transient: { display_id: 'd' } })
    const again = add(drawn, 'update_display_data', { data: { 'text/plain': 'two' }, transient: { display_id: 'd' } })
    expect(forFile(again)).toEqual([{ data: { 'text/plain': ['two'] }, metadata: {}, output_type: 'display_data' }])
  })
})

describe('the kernel', () => {
  it('reads the events of its helper', () => {
    expect(readEvent('{"event":"ready"}')).toEqual({ kind: 'ready' })
    expect(readEvent('{"event":"no-jupyter","extra":1}')).toEqual({ kind: 'missing' })
    expect(readEvent('{"event":"finished","status":"error","execution_count":4}')).toEqual({ kind: 'done', status: 'error', execution_count: 4 })
    expect(readEvent('{"event":"finished","execution_count":null}')).toEqual({ kind: 'done', status: 'ok', execution_count: null })
    expect(readEvent('{"event":"output","msg_type":"stream","content":{"text":"x"}}')).toEqual({ kind: 'output', message: 'stream', content: { text: 'x' } })
    for (const line of ['', 'warning', '[]', '{"event":"output","msg_type":"comm_open","content":{}}', '{"event":"output","msg_type":"stream"}']) expect(readEvent(line)).toBeNull()
  })

  it('finds the environments up to the project, the nearest first', () => {
    const place = process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python'
    for (const env of ['.venv', 'a/.conda', 'a/b/.venv']) {
      fs.mkdirSync(path.join(root, env, path.dirname(place)), { recursive: true })
      fs.writeFileSync(path.join(root, env, place), '')
    }
    const found = (at: string): string[] => interpreters(path.join(root, at), root).map((p) => p.label).filter((label) => label.includes('.'))
    expect(found('a/b/n.ipynb')).toEqual(['a/b/.venv', 'a/.conda', '.venv'])
    expect(found('n.ipynb')).toEqual(['.venv'])
  })

  it('says why it could not start', async () => {
    const events: KernelEvent[] = []
    const kernel = Kernel.start({ program: path.join(root, 'no-python'), args: [], label: '' }, root, (event) => events.push(event))
    await kernel.close()
    expect(events).toEqual([{ kind: 'exit', said: expect.stringContaining('ENOENT') as string }])
  })

  // Needs an interpreter with ipykernel: COSMO_TEST_PYTHON=/path/to/python
  it.skipIf(!process.env.COSMO_TEST_PYTHON)('runs cells, tells errors and can be interrupted', { timeout: 90_000 }, async () => {
    const events: KernelEvent[] = []
    let heard = (): void => {}
    const until = async (is: () => boolean): Promise<void> => {
      while (!is()) await new Promise<void>((done) => (heard = done))
    }
    const done = (): number => events.filter((e) => e.kind === 'done').length
    const kernel = Kernel.start({ program: process.env.COSMO_TEST_PYTHON!, args: [], label: 'test' }, root, (event) => {
      events.push(event)
      heard()
    })
    try {
      await until(() => events.some((e) => e.kind === 'ready'))
      kernel.run('x = 20\nprint("hi")\nx + 1')
      kernel.run('1/0')
      kernel.run('import time\nprint("waiting", flush=True)\ntime.sleep(60)')
      await until(() => done() === 2 && events.some((e) => e.kind === 'output' && JSON.stringify(e.content).includes('waiting')))
      kernel.interrupt()
      await until(() => done() === 3)
      const outputs = events.reduce<readonly JsonObject[]>((list, e) => (e.kind === 'output' ? withMessage(list, e.message, e.content) : list), [])
      expect(outputs.map((o) => o.output_type)).toEqual(['stream', 'execute_result', 'error', 'stream', 'error'])
      expect(outputs[4]).toMatchObject({ ename: 'KeyboardInterrupt' })
    } finally {
      await kernel.close()
    }
    expect(events.at(-1)).toMatchObject({ kind: 'exit' })
  })
})
