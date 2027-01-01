import { createRequire } from 'node:module'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import { folder, write } from './util/sandbox'
import { describe, expect, it } from 'vitest'
import { imageSize, ImageStream, sixelSize } from '../../src/core/inline_images'
import { ImageRelay } from '../../src/core/inline_images/relay'
import { Vt } from '../../src/core/vt'
import { type KittyImages, placeholderPart, placeholders, placementCells, placementOrigin } from '../../src/core/vt/kitty'
import { TerminalView, type ViewTerminal } from '../../src/core/vt/view'
import type { Line } from '../../src/core/vt/xterm'
import { within } from '../limits'

const { Terminal } = createRequire(import.meta.url)('@xterm/headless') as typeof import('@xterm/headless')

const b64 = (bytes: Uint8Array | string): string => Buffer.from(bytes).toString('base64')
const rgb = (width: number, height: number): string => b64(Buffer.alloc(width * height * 3, 7))

function png(width: number, height: number): Buffer {
  const chunk = (type: string, data: Buffer): Buffer => {
    const body = Buffer.concat([Buffer.from(type), data])
    const [length, crc] = [Buffer.alloc(4), Buffer.alloc(4)]
    length.writeUInt32BE(data.length)
    crc.writeUInt32BE(zlib.crc32(body))
    return Buffer.concat([length, body, crc])
  }
  const header = Buffer.from([0, 0, 0, 0, 0, 0, 0, 0, 8, 6, 0, 0, 0])
  header.writeUInt32BE(width, 0)
  header.writeUInt32BE(height, 4)
  const pixels = zlib.deflateSync(Buffer.alloc((width * 4 + 1) * height))
  return Buffer.concat([Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'), chunk('IHDR', header), chunk('IDAT', pixels), chunk('IEND', Buffer.alloc(0))])
}

/** 20 × 10 cells of 10 × 20 pixels, and what it answered. */
function terminal(images = true): { vt: Vt; feed(text: string): string } {
  const vt = new Vt(20, 10, { images, scrollback: 100 })
  vt.resize(20, 10, 10, 20)
  return {
    vt,
    feed(text) {
      let said = ''
      const off = vt.on('reply', (reply) => (said += reply))
      vt.write(text)
      off()
      return said
    }
  }
}

/** The images a terminal shows, seen by a window that attaches now. */
async function shown(vt: Vt): Promise<{ view: TerminalView; screen: InstanceType<typeof Terminal>; images: unknown[] }> {
  const screen = new Terminal({ cols: 5, rows: 5, allowProposedApi: true, logLevel: 'off' })
  const input: string[] = []
  const view = new TerminalView(screen as ViewTerminal, { images: true, cellSize: () => [10, 20], input: (data) => input.push(data), imagesChanged: () => {} })
  const [cols, rows] = vt.size()
  await new Promise<void>((done) => view.show({ kind: 'screen', seq: 0, cols, rows, data: vt.snapshot() }, done))
  expect(input, 'a window answers nothing').toEqual([])
  return { view, screen, images: list(view.images!) }
}

const list = (images: KittyImages): unknown[] =>
  [...images.placements('normal')].map((p) => {
    const { columns, rows } = placementCells(p, [10, 20])
    return [p.image.id, placementOrigin(p)!.column, placementOrigin(p)!.row, columns, rows, p.z]
  })

describe('image sequences in a stream', () => {
  const collect = (chunks: Uint8Array[]): string[] => {
    const all: string[] = []
    const stream = new ImageStream()
    for (const chunk of chunks) {
      stream.feed(
        chunk,
        (part) => {
          if (all.at(-1)?.startsWith('text:')) all[all.length - 1] += Buffer.from(part).toString('latin1')
          else all.push(`text:${Buffer.from(part).toString('latin1')}`)
        },
        (protocol, body) => all.push(`${protocol}:${Buffer.from(body).toString('latin1')}`)
      )
    }
    return all
  }

  it('come out whole wherever they are cut', () => {
    const text = Buffer.from('a\x1b[1mb\x1bP1;2q#1~~\x1b\\c\x1b]0;title\x07\x1b]1337;File=inline=1:AAAA\x07d\x1b_Gi=1;AA\x1b\\\x1bP$qm\x1b\\\x1b_x\x1b\\e', 'latin1')
    const whole = collect([text])
    expect(whole).toEqual([
      'text:a\x1b[1mb', 'sixel:P1;2q#1~~', 'text:c\x1b]0;title\x07', 'iterm2:]1337;File=inline=1:AAAA', 'text:d', 'kitty:_Gi=1;AA', 'text:\x1bP$qm\x1b\\\x1b_x\x1b\\e'
    ])
    for (let at = 1; at < text.length; at++) expect(collect([text.subarray(0, at), text.subarray(at)]), `cut at ${at}`).toEqual(whole)
    expect(collect([...text].map((byte) => Uint8Array.of(byte)))).toEqual(whole)
  })

  it('that are cancelled or too long are dropped', () => {
    expect(collect([Buffer.from('a\x1bPq~~\x18b')])).toEqual(['text:ab'])
    expect(collect([Buffer.from('a\x1bPq~~\x1b[1mb')]), 'another sequence ends it').toEqual(['text:a', 'sixel:Pq~~', 'text:\x1b[1mb'])
    const long = Buffer.concat([Buffer.from('a\x1bPq'), Buffer.alloc(9 << 20, 0x7e), Buffer.from('\x1b\\b')])
    expect(collect([long])).toEqual(['text:ab'])
  })
})

describe('sizes', () => {
  it('of picture files', () => {
    expect(imageSize(png(300, 40))).toEqual([300, 40])
    expect(imageSize(Buffer.from('GIF89a\x10\x00\x20\x00', 'latin1'))).toEqual([16, 32])
    const jpeg = Buffer.from('ffd8ffe000040000ffc0001108002a0064030111000211010311010000', 'hex')
    expect(imageSize(jpeg)).toEqual([100, 42])
    expect([imageSize(Buffer.from('nothing at all here')), imageSize(Buffer.alloc(0))]).toEqual([null, null])
  })

  it('of Sixel images, which may not keep a window busy', () => {
    const size = (body: string): unknown => sixelSize(Buffer.from(body))
    expect([size('Pq~~-~'), size('Pq!40~$!10~-!7~'), size('Pq"1;1;33;17#0~'), size('Pq'), size('Pq!99999~')]).toEqual([[2, 12], [40, 12], [33, 17], null, null])
    expect(size('P;1q#1~~$#2~~$#3~~'), 'a pass for each colour').toEqual([2, 6])
    // The same rows painted over and over need no memory, but time.
    const start = performance.now()
    expect(size(`Pq${'!9999~$'.repeat(200_000)}`)).toBeNull()
    expect(performance.now() - start).toBeLessThan(within(100))
  })
})

describe('Kitty graphics', () => {
  it('answers programs that ask for support', () => {
    const { feed } = terminal()
    expect(feed('\x1b_Gi=31,s=1,v=1,a=q,t=d,f=24;AAAA\x1b\\\x1b[c')).toBe('\x1b_Gi=31;OK\x1b\\\x1b[?62;22;4c')
    expect(feed('\x1b[?1;1;0S\x1b[?2;1;0S')).toBe('\x1b[?1;0;256S\x1b[?2;0;200;200S')
    expect(terminal(false).feed('\x1b_Gi=31,s=1,v=1,a=q,t=d,f=24;AAAA\x1b\\\x1b[c'), 'images are off').toBe('\x1b[?62;22c')
    expect(feed('\x1b_Gi=3,s=9,v=9,a=T,f=24;AAAA\x1b\\')).toBe('\x1b_Gi=3;EINVAL: insufficient image data\x1b\\')
    expect(feed('\x1b_Gi=3,a=p\x1b\\')).toBe('\x1b_Gi=3;ENOENT: image not found\x1b\\')
    expect(feed('\x1b_Gi=3,a=p,q=2\x1b\\')).toBe('')
    expect(feed(`\x1b_GI=9,s=1,v=1,f=24,a=t;AAAA\x1b\\`), 'told its id').toMatch(/^\x1b_Gi=\d+,I=9;OK\x1b\\$/)
  })

  it('shows an image at the cursor, which moves past it', async () => {
    const { vt, feed } = terminal()
    const data = rgb(30, 40)
    feed(`\x1b[3;4H\x1b_Ga=T,f=24,s=30,v=40,i=5,q=2,m=1;${data.slice(0, 2000)}\x1b\\\x1b_Gm=0;${data.slice(2000)}\x1b\\`)
    expect(vt.cursorScreen()).toEqual([6, 3])
    feed('\x1b[1;1H\x1b_Ga=p,i=5,p=2,c=4,r=1,q=2\x1b\\')
    expect((await shown(vt)).images).toEqual([[5, 0, 0, 4, 1, 0], [5, 3, 2, 3, 2, 0]])
    // At the edge the cursor goes to the next row; a program can keep it where it is.
    feed('\x1b[5;19H\x1b_Ga=p,i=5,q=2\x1b\\')
    expect(vt.cursorScreen()).toEqual([0, 6])
    feed('\x1b[5;19H\x1b_Ga=p,i=5,C=1,q=2\x1b\\')
    expect(vt.cursorScreen()).toEqual([18, 4])
  })

  it('images go into the history with the text and come back in a window that attaches', async () => {
    const { vt, feed } = terminal()
    feed(`one\r\n\x1b[3;5H\x1b_Ga=T,f=24,s=10,v=20,i=4,p=1,z=-3,q=2;${rgb(10, 20)}\x1b\\`)
    feed(`\x1b_Ga=T,U=1,i=7,f=32,s=1,v=1,c=1,r=1,q=2;${b64(Uint8Array.of(1, 2, 3, 4))}\x1b\\`)
    feed(`\x1b[8;1H\x1bPq#1;2;0;0;100#1~~\x1b\\\x1b[10;1H${'\n'.repeat(12)}end`)
    const { view, screen, images } = await shown(vt)
    expect(images).toEqual([[4, 4, 2, 1, 1, -3]])
    expect(view.images!.virtual(7, 0)?.image.data).toEqual(Uint8Array.of(1, 2, 3, 4))
    expect(vt.snapshot().includes('\x1bPq#1;2;0;0;100#1~~\x1b\\')).toBe(true)
    expect([screen.buffer.active.cursorX, screen.buffer.active.baseY + screen.buffer.active.cursorY], 'the cursor stays put').toEqual(vt.cursorScreen())
    // Out of the history with their rows.
    feed('\n'.repeat(200))
    expect((await shown(vt)).images).toEqual([])
  })

  it('deleting, clearing and resetting', async () => {
    const { vt, feed } = terminal()
    const put = (id: number, more = ''): string => `\x1b_Ga=T,f=24,s=1,v=1,i=${id},q=2${more};${rgb(1, 1)}\x1b\\`
    const ids = async (): Promise<unknown[]> => (await shown(vt)).images.map((image) => (image as number[])[0])
    feed(put(5) + put(6) + put(7, ',z=4') + '\x1b_Ga=d,d=i,i=5\x1b\\\x1b_Ga=d,d=z,z=4\x1b\\')
    expect(await ids()).toEqual([6])
    expect(feed('\x1b_Ga=p,i=5\x1b\\'), 'only shown no more').toContain('OK')
    expect(feed('\x1b_Ga=d,d=I,i=5\x1b\\\x1b_Ga=p,i=5\x1b\\'), 'and now gone').toContain('ENOENT')
    feed('\x1b[2J')
    expect(await ids()).toEqual([])
    expect(feed('\x1b_Ga=p,i=6\x1b\\')).toContain('OK')
    feed('\x1bc')
    expect(feed('\x1b_Ga=p,i=6\x1b\\')).toContain('ENOENT')
  })

  it('one placement hangs on another', async () => {
    const { vt, feed } = terminal()
    feed(`\x1b[2;2H\x1b_Ga=T,f=24,s=1,v=1,i=1,p=1,q=2;${rgb(1, 1)}\x1b\\\x1b_Ga=p,i=1,p=2,P=1,Q=1,H=3,V=2,q=2\x1b\\`)
    expect((await shown(vt)).images).toEqual([[1, 1, 1, 1, 1, 0], [1, 4, 3, 1, 1, 0]])
    expect(feed('\x1b_Ga=p,i=1,p=3,P=1,Q=9\x1b\\')).toContain('ENOPARENT')
    feed('\x1b_Ga=d,d=i,i=1,p=1\x1b\\')
    expect((await shown(vt)).images).toEqual([])
  })

  it('animations', async () => {
    const { vt, feed } = terminal()
    feed(`\x1b_Ga=T,f=24,s=2,v=1,i=9,q=2;${rgb(2, 1)}\x1b\\`)
    expect(feed(`\x1b_Ga=f,i=9,f=24,s=1,v=1,x=1,z=80,X=1,c=1;${rgb(1, 1)}\x1b\\`)).toBe('\x1b_Gi=9,r=2;OK\x1b\\')
    feed('\x1b_Ga=c,i=9,r=2,c=1,w=1,h=1,x=1,q=2\x1b\\\x1b_Ga=a,i=9,s=3,v=1,r=1,z=30,q=2\x1b\\')
    const { view } = await shown(vt)
    const [placement] = view.images!.placements('normal')
    expect(placement!.image).toMatchObject({
      animation: { state: 'running', loops: 0 },
      gaps: [30, 80],
      edits: [
        { kind: 'pixels', frame: 2, made: { base: 1 }, x: 1, replace: true, pixels: { width: 1, height: 1 } },
        { kind: 'copy', frame: 1, made: null, from: 2, x: 1, width: 1, height: 1 }
      ]
    })
    expect(feed('\x1b_Ga=c,i=9,r=5,c=1\x1b\\')).toContain('ENOENT: source frame')
  })

  it('placeholder characters show the parts of an image', async () => {
    const { vt, feed } = terminal()
    feed(`\x1b_Ga=T,U=1,i=7,f=24,s=20,v=20,c=2,r=2,q=2;${rgb(20, 20)}\x1b\\`)
    feed('\x1b[2;4H\x1b[38;5;7m\u{10EEEE}\u0305\u0305\u{10EEEE}\x1b[3;4H\u{10EEEE}\u030D\u0305\u{10EEEE}\u030D\u030D\x1b[0m')
    expect(vt.activeLines().join('').trim(), 'they are no text').toBe('')
    const { view, screen } = await shown(vt)
    const row = (y: number): unknown[] => {
      const line = (screen as unknown as { _core: { buffer: { lines: { get(y: number): Line } } } })._core.buffer.lines.get(y)
      return [...placeholders(line)].map((p) => [p.x, p.image, p.row, p.column])
    }
    expect([row(1), row(2)]).toEqual([[[3, 7, 0, 0], [4, 7, 0, 1]], [[3, 7, 1, 0], [4, 7, 1, 1]]])
    // 20 × 20 pixels centred in 2 × 2 cells of 10 × 20.
    const image = view.images!.virtual(7, 0)!
    expect(placeholderPart(image, 0, 1, [10, 20])).toEqual({ source: { x: 10, y: 0, width: 10, height: 10 }, at: { x: 0, y: 10, width: 10, height: 10 } })
    expect(placeholderPart(image, 2, 0, [10, 20])).toBeNull()
  })
})

describe('Sixel and iTerm2', () => {
  it('leave the cursor on the last row of the image', () => {
    const { vt, feed } = terminal()
    feed('\x1b[2;2H\x1bPq#1;2;100;0;0#1!4~-!4~\x1b\\after')
    expect(vt.activeLines()[1]).toBe(' after')
    feed(`\x1b[6;1H\x1b]1337;File=inline=1;size=70;width=10px:${b64(png(10, 45))}\x07`)
    expect(vt.cursorScreen()).toEqual([0, 7])
    feed(`\x1b[1;1H\x1b]1337;File=inline=0;size=70:${b64(png(10, 45))}\x07`)
    expect(vt.cursorScreen(), 'a download').toEqual([0, 0])
  })

  it('a new picture in the same place takes the old one along', () => {
    const { vt, feed } = terminal()
    for (let i = 0; i < 5; i++) feed(`\x1b[1;1H\x1bPq#1!${20 + i}~\x1b\\`)
    expect(vt.snapshot().toString().match(/\x1bPq/g)).toHaveLength(1)
    feed('\x1b[2J')
    expect(vt.snapshot().toString()).not.toContain('\x1bPq')
  })
})

describe('the relay', () => {
  const relay = async (text: string): Promise<string> => Buffer.from(await new ImageRelay().relay(Buffer.from(text))).toString('latin1')

  it('passes everything else through unchanged, without waiting', () => {
    const bytes = Buffer.from(`text \x1b[1m\x1b]0;t\x07\x1b_Ga=T,f=24,s=1,v=1;AAAA\x1b\\\x1bPq~\x1b\\\x1b]1337;File=inline=1;size=3:AAAA\x1b\\`)
    expect(new ImageRelay().relay(Buffer.from('plain'))).toEqual(Buffer.from('plain'))
    expect(Buffer.from(new ImageRelay().relay(bytes) as Uint8Array).toString()).toBe(bytes.toString())
  })

  it('gives iTerm2 images the size programs leave out, and drops Sixel images that take too long', async () => {
    expect(await relay('\x1b]1337;File=inline=1:AAAAAA==\x07')).toBe('\x1b]1337;File=inline=1;size=4:AAAAAA==\x1b\\')
    expect(await relay(`a\x1bPq${'!9999~$'.repeat(2000)}\x1b\\b`)).toBe('ab')
  })

  it('reads files and temporary files as the protocol allows', async () => {
    const pixel = Buffer.from([255, 0, 0, 255])
    const dir = folder()
    const command = (medium: string, file: string, more = ''): string => `\x1b_Ga=T,f=32,s=1,v=1,t=${medium},i=1${more};${b64(file)}\x1b\\`
    const inline = `\x1b_Ga=T,f=32,s=1,v=1,i=1,m=0;${b64(pixel)}\x1b\\`
    const file = write(path.join(dir, 'a.rgba'), Buffer.concat([Buffer.from('xx'), pixel]))
    expect(await relay(`1${command('f', file, ',O=2,S=4')}2`), 'in its place').toBe(`1${inline}2`)
    expect(fs.existsSync(file), 'left alone').toBe(true)

    const temporary = write(path.join(os.tmpdir(), 'tty-graphics-protocol-1'), pixel)
    expect(await relay(command('t', temporary))).toBe(inline)
    expect(fs.existsSync(temporary), 'the protocol says the terminal deletes it').toBe(false)
    // What is not meant for a terminal is neither read nor deleted.
    const refused = [command('t', file), command('f', path.join(dir, 'gone')), command('f', dir), command('f', 'a.rgba'), command('s', '/../etc/passwd')]
    if (process.platform !== 'win32') {
      const link = path.join(os.tmpdir(), 'tty-graphics-protocol-2')
      fs.symlinkSync(file, link)
      refused.push(command('t', link), command('t', write(path.join(dir, 'tty-graphics-protocol-3'))), command('f', '/dev/null'))
    }
    for (const text of refused) expect(await relay(text)).toBe(text)
    expect(fs.existsSync(file)).toBe(true)
    // The terminal then says so.
    expect(terminal().feed(refused[0]!)).toBe('\x1b_Gi=1;EBADF: the image cannot be read\x1b\\')
  })
})
