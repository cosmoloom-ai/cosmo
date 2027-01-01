import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { folder, write } from './util/session'
import { context, follow, items, readAll, until } from './util/session_reader'
import type { Emit } from '../../src/core/session/emit'
import { text } from '../../src/core/session/json'
import type { Json } from '../../src/core/session/json'
import type { Created } from '../../src/core/session/locate'
import { TranscriptReader } from '../../src/core/session/transcript'
import type { TranscriptFormat } from '../../src/core/session/transcript'
import { LineReader } from '../../src/core/util/line_reader'

/** An agent whose records are `{ "say": … }`, with the files and folders it is told. */
class Plain implements TranscriptFormat {
  looks = 0
  constructor(private readonly files: () => (Created & { folder: string | null })[]) {}

  async recent(): Promise<Created[]> {
    this.looks++
    return this.files()
  }

  async byId(session: string): Promise<string | null> {
    return this.files().find(({ file }) => path.basename(file, '.jsonl') === session)?.file ?? null
  }

  async about(file: string): Promise<{ session: string | null; folder: string | null }> {
    return { session: path.basename(file, '.jsonl'), folder: this.files().find((f) => f.file === file)!.folder }
  }

  record(v: Json, out: Emit, _: string, offset: number): void {
    out.reply(`at:${offset}`, text(v.say))
    if (v.end) out.signal({ kind: 'turn_ended' })
  }
}

const say = (words: string, more: object = {}): string => JSON.stringify({ say: words, ...more })
const none = new Plain(() => [])

describe('lines', () => {
  it('come with the bytes they start at; an unfinished one waits', async () => {
    const file = write(path.join(folder(), 'r.jsonl'), 'one\r\n\u00e7ay\n\nthr')
    const lines = new LineReader(file)
    expect(await lines.read()).toEqual({ lines: ['one', '\u00e7ay', ''], starts: [0, 5, 10], restarted: false })
    expect(lines.offset).toBe(11)
    fs.appendFileSync(file, 'ee\n')
    expect(await lines.read()).toEqual({ lines: ['three'], starts: [11], restarted: false })
    expect((await lines.read()).lines).toEqual([])
  })

  it('come piece by piece when they are many', async () => {
    const all = Array.from({ length: 5000 }, (_, i) => `line ${i} ${'x'.repeat(i % 90)}`)
    const file = write(path.join(folder(), 'r.jsonl'), all)
    const reader = new LineReader(file)
    const got: string[] = []
    let reads = 0
    for (let read = await reader.read(4096); read.lines.length > 0; read = await reader.read(4096)) {
      got.push(...read.lines)
      reads++
    }
    expect(got).toEqual(all)
    expect(reads).toBeGreaterThan(20)
  })

  it('leave out one that is too long, and only that', async () => {
    const file = path.join(folder(), 'r.jsonl')
    const long = 9 << 20
    fs.writeFileSync(file, `one\n${'x'.repeat(long)}`)
    const reader = new LineReader(file)
    expect((await reader.read()).lines).toEqual(['one'])
    // Still being written: it is not given up yet.
    expect(reader.offset).toBe(4)
    fs.appendFileSync(file, '\nnext\n')
    expect(await reader.read()).toEqual({ lines: ['next'], starts: [4 + long + 1], restarted: false })
    expect(reader.offset).toBe(fs.statSync(file).size)
  })

  it('start anew when the file was cut or replaced', async () => {
    const file = write(path.join(folder(), 'r.jsonl'), ['one', 'two'])
    const reader = new LineReader(file)
    await reader.read()
    write(`${file}.new`, ['three', 'four', 'five'])
    fs.renameSync(`${file}.new`, file)
    expect(await reader.read()).toMatchObject({ lines: ['three', 'four', 'five'], restarted: true })
    fs.writeFileSync(file, 'x\n')
    expect(await reader.read()).toMatchObject({ lines: ['x'], restarted: true })
  })
})

describe('reading', () => {
  it('goes on after a record that is too long, and says where it is', async () => {
    const cwd = folder()
    const source = path.join(cwd, 'a.jsonl')
    fs.writeFileSync(source, `${say('before')}\n${say('x'.repeat(9 << 20))}\nnot json\n${say('after')}\n`)
    const reader = new TranscriptReader(context(cwd, { source }), none)
    const { chat } = await readAll(reader)
    expect(items(chat)).toEqual([{ type: 'agent_text', text: 'before' }, { type: 'agent_text', text: 'after' }])
    expect(reader.position()).toEqual([source, fs.statSync(source).size])
    // From there a restart reads only what is new.
    fs.appendFileSync(source, `${say('later')}\n`)
    const again = await readAll(new TranscriptReader(context(cwd, { source, offset: reader.position()[1] }), none))
    expect(items(again.chat)).toEqual([{ type: 'agent_text', text: 'later' }])
  })

  it('is told of new records at once, not at the next look', async () => {
    const cwd = folder()
    const source = write(path.join(cwd, 'a.jsonl'), [say('0')])
    const got = follow(new TranscriptReader(context(cwd, { source }), none))
    await until(() => got.chat.entries().length === 1)
    const began = Date.now()
    for (let i = 1; i <= 10; i++) {
      fs.appendFileSync(source, `${say(String(i))}\n`)
      await until(() => got.chat.entries().length === i + 1)
    }
    // Looks alone, one in 1.5 s, would take 15 s.
    expect(Date.now() - began).toBeLessThan(12_000)
  })

  it('goes on in a file that was replaced', async () => {
    const cwd = folder()
    const source = write(path.join(cwd, 'a.jsonl'), [say('one')])
    const got = follow(new TranscriptReader(context(cwd, { source }), none))
    await until(() => got.chat.entries().length === 1)
    for (const words of ['two', 'three']) {
      const before = fs.readFileSync(source, 'utf8')
      fs.writeFileSync(`${source}.new`, `${before}${say(words)}\n`)
      fs.renameSync(`${source}.new`, source)
      await until(() => items(got.chat).some((item) => item.type === 'agent_text' && item.text === words))
    }
    expect(got.chat.entries()).toHaveLength(3)
  })

  it('gives a long record in pieces and the end of the turn after all of it', async () => {
    const cwd = folder()
    const count = 20_000
    const source = write(path.join(cwd, 'a.jsonl'), Array.from({ length: count }, (_, i) => say(`${i} ${'x'.repeat(60)}`, i === count - 1 ? { end: true } : {})))
    const reader = new TranscriptReader(context(cwd, { source }), none)
    let [ops, deliveries, longest, last] = [0, 0, 0, performance.now()]
    let ended = -1
    reader.start((more, signals) => {
      ops += more.length
      deliveries++
      longest = Math.max(longest, performance.now() - last)
      if (signals.length > 0) ended = ops
      last = performance.now()
    })
    await reader.finish()
    expect([ops, ended]).toEqual([count, count])
    expect(deliveries).toBeGreaterThan(5)
    expect(longest).toBeLessThan(500)
  })

  it('stops at once: a reader that was replaced delivers nothing and stays where it was', async () => {
    const cwd = folder()
    const source = write(path.join(cwd, 'a.jsonl'), [say('one')])
    const reader = new TranscriptReader(context(cwd, { source }), none)
    let delivered = 0
    reader.start(() => void delivered++)
    reader.stop()
    // Another account goes on in the same file.
    const next = follow(new TranscriptReader(context(cwd, { source }), none))
    await until(() => next.chat.entries().length === 1)
    fs.appendFileSync(source, `${say('two')}\n`)
    await until(() => next.chat.entries().length === 2)
    await reader.finish()
    expect(delivered).toBe(0)
  })
})

describe('finding', () => {
  const at = Date.now()

  it('takes the newest file of the run\'s folder, through links too', async () => {
    const cwd = folder()
    const link = `${cwd}-link`
    fs.symlinkSync(cwd, link)
    const [mine, other] = [write(path.join(cwd, 'mine.jsonl'), [say('mine')]), write(path.join(cwd, 'other.jsonl'), [say('other')])]
    const format = new Plain(() => [{ file: mine, at, folder: cwd }, { file: other, at: at + 1, folder: path.dirname(cwd) }])
    const got = await readAll(new TranscriptReader(context(link), format))
    expect(got.signals).toEqual([{ kind: 'session_id', value: 'mine' }, { kind: 'source_path', value: mine }])
  })

  it('takes a file that names no folder only when it still does not after a while', async () => {
    const cwd = folder()
    const file = write(path.join(cwd, 'a.jsonl'), [say('a')])
    let made = Date.now()
    const format = new Plain(() => [{ file, at: made, folder: null }])
    const ctx = context(cwd)
    expect((await readAll(new TranscriptReader(ctx, format))).signals).toEqual([])
    made -= 6000
    expect((await readAll(new TranscriptReader(ctx, format))).chat.entries()).toHaveLength(1)
  })

  it('gives two runs in one folder two files', async () => {
    const cwd = folder()
    const files = ['a', 'b'].map((name, i) => ({ file: write(path.join(cwd, `${name}.jsonl`), [say(name)]), at: at + i, folder: cwd }))
    const ctx = context(cwd)
    const got = await Promise.all([1, 2].map(() => readAll(new TranscriptReader(ctx, new Plain(() => files)))))
    const ids = got.flatMap((g) => g.signals.filter((s) => s.kind === 'session_id').map((s) => s.value))
    // Both looked at the same moment: one may have to look again, but never do both read the same.
    expect(new Set(ids).size).toBe(ids.length)
    const third = await readAll(new TranscriptReader(ctx, new Plain(() => files)))
    expect(ctx.claimed.size).toBe(2)
    expect(ids.length + third.signals.filter((s) => s.kind === 'session_id').length).toBe(2)
  })
})
