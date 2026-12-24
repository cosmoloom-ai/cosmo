import { folder } from './util/sandbox'
import { describe, expect, it } from 'vitest'
import * as termSettings from '../../src/core/term_settings'
import { contrast, RESET_INPUT_MODES, Theme, Vt, type VtEvents } from '../../src/core/vt'

const OPTIONS = { images: true, scrollback: 1000 }

function terminal(cols: number, rows: number, text = '', options = OPTIONS): Vt {
  const vt = new Vt(cols, rows, options)
  vt.write(text)
  return vt
}

/** Everything `vt` says of one kind while `act` runs. */
function heard<K extends keyof VtEvents>(vt: Vt, event: K, act: () => void): VtEvents[K][] {
  const all: VtEvents[K][] = []
  const off = vt.on(event, (value) => all.push(value))
  act()
  off()
  return all
}

const replies = (vt: Vt, text: string): string => heard(vt, 'reply', () => vt.write(text)).join('')

/** The rows of a screen with their styles. */
const styled = (vt: Vt): string[] => vt.rowsText(0, vt.screenRows() - 1, true, false).split('\n')

describe('text', () => {
  it('wide characters, emoji sequences and flags take two columns', () => {
    const vt = terminal(20, 3, '\u4e16a')
    expect(vt.cursorScreen()[0]).toBe(3)
    for (const [text, width] of [['👩‍💻', 2], ['✍️', 2], ['🇹🇷', 2], ['👍🏽', 2], ['1️⃣', 2], ['é', 1], ['e\u0301', 1], ['ﷺ', 1]] as const) {
      expect(terminal(20, 3, text).cursorScreen()[0], text).toBe(width)
      expect(terminal(20, 3, text).activeLines(), text).toEqual([text])
    }
  })

  it('output scrolls into the history, up to its limit', () => {
    const vt = terminal(20, 3, Array.from({ length: 30 }, (_, i) => `line${i}`).join('\r\n'), { ...OPTIONS, scrollback: 10 })
    expect(vt.screenRows()).toBe(13)
    expect(vt.activeLines()).toEqual(['line27', 'line28', 'line29'])
    expect(vt.historyText().split('\n')[0]).toBe('line17')
  })

  it('a new width wraps the text again', () => {
    const vt = terminal(10, 4, '0123456789abcde\r\n')
    expect(vt.activeLines()).toEqual(['0123456789', 'abcde'])
    vt.resize(20, 4, 8, 16)
    expect(vt.activeLines()).toEqual(['0123456789abcde'])
  })

  it('rows read back with styles and joined where they wrapped', () => {
    const vt = terminal(10, 4, 'plain \x1b[1;31mred\x1b[0m\r\n0123456789abc\r\n')
    expect(vt.rowsText(0, 1, true, false).split('\n')[0]).toMatch(/^plain \x1b\[[\d;]*31[\d;]*mred\x1b\[/)
    expect(vt.rowsText(0, 3, false, false)).toBe('plain red\n0123456789\nabc')
    expect(vt.rowsText(0, 3, false, true)).toBe('plain red\n0123456789abc')
    const wide = terminal(5, 4, 'abcd世x')
    expect(wide.rowsText(0, 3, false, true), 'no gap where a wide character did not fit').toBe('abcd世x')
  })

  it('the screen is read again only after output', () => {
    const vt = terminal(10, 2, 'one')
    expect(vt.activeLines()).toBe(vt.activeLines())
    vt.write('!')
    expect(vt.activeLines()).toEqual(['one!'])
  })

  it('knows when a program is in the middle of drawing', () => {
    const vt = terminal(20, 3, 'first\x1b[?2026h\x1b[2J\x1b[Hhalf')
    expect(vt.drawing()).toBe(true)
    const copy = terminal(20, 3, vt.snapshot().toString())
    expect(copy.drawing(), 'a window that attaches waits for the end too').toBe(true)
    copy.write(' done\x1b[?2026l')
    expect([copy.drawing(), copy.activeLines()]).toEqual([false, ['half done']])
  })
})

describe('programs and the terminal', () => {
  it('answers queries', () => {
    const vt = terminal(20, 5, 'ab')
    expect(replies(vt, '\x1b[6n')).toBe('\x1b[1;3R')
    expect(replies(vt, '\x1b[c')).toBe('\x1b[?62;22;4c')
    expect(replies(terminal(9, 9, '', { ...OPTIONS, images: false }), '\x1b[c'), 'no Sixel while images are off').toBe('\x1b[?62;22c')
    expect(replies(vt, '\x1b[>q')).toMatch(/^\x1bP>\|cosmo \d/)
    expect(replies(vt, '\x1b[18t'), 'also before a window said how large a character is').toBe('\x1b[8;5;20t')
    expect(replies(vt, '\x1b[14t')).toBe('')
    vt.resize(20, 5, 9, 18)
    expect(replies(vt, '\x1b[14t\x1b[16t')).toBe('\x1b[4;90;180t\x1b[6;18;9t')
    expect(replies(vt, '\x1b[?2026$p\x1b[?2027$p')).toBe('\x1b[?2026;2$y\x1b[?2027;3$y')
  })

  it('title, status and progress', () => {
    const vt = terminal(20, 5)
    expect(heard(vt, 'title', () => vt.write('\x1b]0;\u2733 Claude\x07\x1b]2;\u2733 Claude\x07'))).toEqual(['\u2733 Claude'])
    expect(vt.title()).toBe('\u2733 Claude')
    expect(heard(vt, 'status', () => vt.write('\x1b]7501;state=working\x1b\\'))).toEqual(['working'])
    vt.write('\x1b]7501;state=blocked:id=sub/1\x07')
    expect(vt.programStatus(), 'a child record says nothing about the agent').toBe('working')
    vt.write('\x1b]7501;state=clear\x07')
    expect(vt.programStatus()).toBeNull()
    expect(heard(vt, 'progress', () => vt.write('\x1b]9;4;1;40\x07\x1b]9;4;1;40\x07\x1b]9;4;1;41\x07'))).toEqual(['4;1;40', '4;1;41'])
    expect(vt.progress()).toBe('4;1;41')
  })

  it('folders, bells, command marks and notifications', () => {
    const vt = terminal(20, 5)
    const dir = folder('with space')
    const url = `file://host${process.platform === 'win32' ? '/' : ''}${encodeURI(dir)}`
    expect(heard(vt, 'cwd', () => vt.write(`\x1b]7;${url}\x07\x1b]7;${url}\x07`)), 'told once').toEqual([dir])
    expect(vt.pwd()).toBe(dir)
    expect(heard(vt, 'cwd', () => vt.write('\x1b]7;file://host/no/such/folder\x07'))).toEqual([])
    expect(heard(vt, 'cwd', () => vt.write(`\x1b]9;9;"${dir}"\x07\x1b]1337;CurrentDir=${dir}\x07`))[0]).toBe(dir)
    expect(heard(vt, 'bell', () => vt.write('\x07'))).toHaveLength(1)
    expect(heard(vt, 'command', () => vt.write('\x1b]133;A\x07$ \x1b]133;B\x07ls\x1b]133;C\x07\x1b]133;D;1\x07'))).toEqual([
      { phase: 'prompt', exit_code: null },
      { phase: 'input', exit_code: null },
      { phase: 'running', exit_code: null },
      { phase: 'done', exit_code: 1 }
    ])
    const told = heard(vt, 'notification', () => vt.write('\x1b]9;done\x07\x1b]777;notify;Build;it; works\x07\x1b]99;i=1:d=0;Title\x07\x1b]99;i=1:p=body;Body\x07'))
    expect(told).toEqual([
      { title: '', body: 'done' },
      { title: 'Build', body: 'it; works' },
      { title: 'Title', body: 'Body' }
    ])
  })

  it('takes clipboard writes when allowed and never answers reads', () => {
    const vt = terminal(20, 3)
    const said = heard(vt, 'clipboard', () => vt.write('\x1b]52;c;aGVsbG8=\x07'))
    expect(said).toEqual([{ target: 'clipboard', text: 'hello' }])
    expect(replies(vt, '\x1b]52;c;?\x07')).toBe('')
    termSettings.set((settings) => (settings.clipboard_write = false))
    expect(heard(vt, 'clipboard', () => vt.write('\x1b]52;c;aGVsbG8=\x07'))).toEqual([])
    termSettings.set((settings) => (settings.clipboard_write = true))
  })

  it('tells programs that asked about a new theme', () => {
    const vt = terminal(20, 4)
    vt.setTheme(Theme.dark())
    expect(replies(vt, '\x1b[?996n')).toBe('\x1b[?997;1n')
    expect(heard(vt, 'reply', () => vt.setTheme(Theme.light())), 'nobody asked').toEqual([])
    vt.write('\x1b[?2031h')
    expect(heard(vt, 'reply', () => vt.setTheme(Theme.dark()))).toEqual(['\x1b[?997;1n'])
    expect(replies(vt, '\x1b]11;?\x1b\\')).toContain('rgb:1616/1818/1d1d')
    expect(heard(vt, 'reply', () => vt.setTheme({ ...Theme.dark(), cursor: '#010203' })), 'still dark').toEqual([])
    expect([Theme.colorfgbg(Theme.light()), Theme.colorfgbg(Theme.dark())]).toEqual(['0;15', '15;0'])
    expect(contrast('#000000', '#ffffff')).toBeCloseTo(21)
  })

  it('a program may set colours, and gets them back', () => {
    const vt = terminal(20, 4, '\x1b]11;#102030\x07\x1b]4;1;rgb:ff/00/00\x07')
    expect(replies(vt, '\x1b]11;?\x07\x1b]4;1;?\x07')).toBe('\x1b]11;rgb:1010/2020/3030\x1b\\\x1b]4;1;rgb:ffff/0000/0000\x1b\\')
    vt.write('\x1b]111\x07')
    expect(replies(vt, '\x1b]11;?\x07')).not.toContain('1010/2020')
  })
})

describe('keeping a terminal usable', () => {
  it('clearing keeps the line of the cursor and drops the history', () => {
    const vt = terminal(10, 4, `${Array.from({ length: 8 }, (_, i) => `out${i}\r\n`).join('')}$ ls`)
    expect(vt.historyText()).toContain('out0')
    vt.write(vt.clearSequence()!)
    expect([vt.activeLines(), vt.screenRows(), vt.cursorScreen()]).toEqual([['$ ls'], 4, [4, 0]])
    const wrapped = terminal(10, 4, 'a\r\nb\r\n$ 23456789012')
    wrapped.write(wrapped.clearSequence()!)
    expect(wrapped.activeLines(), 'with the rows it wrapped from').toEqual(['$ 23456789', '012'])
    vt.write('\x1b[?1049h')
    expect(vt.clearSequence(), 'a full-screen program is left alone').toBeNull()
  })

  it('a reset turns off what a crashed program left on, and keeps the text', () => {
    const vt = terminal(20, 3, 'keep\r\n\x1b[?1000h\x1b[?1006h\x1b[?2004h\x1b[?1h\x1b[?2031h\x1b[?2048h\x1b[>1u\x1b[>4;2m\x1b[?1049h\x1b[>5u\x1b[?25l\x1b[1;31m')
    vt.write(RESET_INPUT_MODES)
    expect([vt.altScreen(), vt.bracketedPaste(), vt.appCursor()]).toEqual([false, false, false])
    expect(vt.encodeKey('i', null, { shift: false, ctrl: true, alt: false, super_key: false }).toString()).toBe('\t')
    expect(replies(vt, '\x1b[?1000$p\x1b[?2031$p\x1b[?2048$p')).toBe('\x1b[?1000;2$y\x1b[?2031;2$y\x1b[?2048;2$y')
    vt.write('plain')
    expect(styled(vt)).toEqual(['keep', 'plain'])
  })

  it('and it writes on the whole screen in plain letters again', () => {
    const vt = terminal(20, 5, 'one\r\ntwo\r\n\x1b[2;3r\x1b[?6h\x1b[4h\x1b[?7l\x1b(0\x1b)0\x0e\x1b[2;1Hqqq')
    const at = vt.cursorScreen()
    vt.write(RESET_INPUT_MODES)
    expect(vt.cursorScreen()).toEqual(at)
    vt.write('\r\nplain\r\n\x0eletters\x0f\r\nlast')
    expect(vt.activeLines()).toEqual(['two', '───', 'plain', 'letters', 'last'])
  })
})

/** What must be the same in a terminal and in one brought there by its snapshot. */
function state(vt: Vt): unknown {
  return {
    rows: styled(vt),
    count: vt.screenRows(),
    unwrapped: vt.historyText(),
    cursor: vt.cursorScreen(),
    alternate: vt.altScreen(),
    paste: vt.bracketedPaste(),
    arrows: vt.appCursor(),
    title: vt.title(),
    status: vt.programStatus(),
    progress: vt.progress()
  }
}

function copyOf(vt: Vt): Vt {
  const copy = new Vt(...vt.size(), OPTIONS)
  expect(heard(copy, 'reply', () => copy.write(vt.snapshot())), 'a snapshot asks nothing').toEqual([])
  return copy
}

describe('snapshots', () => {
  it('bring a fresh terminal to the same place', () => {
    const vt = terminal(20, 4, Array.from({ length: 10 }, (_, i) => `line${i}\r\n`).join(''))
    vt.write('\x1b[31mred\x1b[0m> \x1b[?2004h\x1b[?1h\x1b]0;my title\x07\x1b]7501;state=working\x07\x1b]9;4;1;50\x07')
    expect(state(copyOf(vt))).toEqual(state(vt))
    // A full-screen program, and the shell's screen under it when it ends.
    vt.write('\x1b[?1049h\x1b[H\x1b[44mfull screen\x1b[0m')
    const copy = copyOf(vt)
    expect(state(copy)).toEqual(state(vt))
    for (const t of [vt, copy]) t.write('\x1b[?1049lback')
    expect(state(copy)).toEqual(state(vt))
    expect(copy.activeLines().at(-1)).toBe('red> back')
  })

  it('keep the cursor waiting at the end of a line', () => {
    const vt = terminal(5, 3, 'abcde')
    const copy = copyOf(vt)
    for (const t of [vt, copy]) t.write('f')
    expect(copy.activeLines()).toEqual(['abcde', 'f'])
    expect(state(copy)).toEqual(state(vt))
  })

  it('keep margins, tab stops, the saved cursor and the keyboard', () => {
    const vt = terminal(20, 6, 'one\r\n\x1b[2;4r\x1b[3g\x1b[1;5H\x1bH\x1b[2;3H\x1b[35m\x1b7\x1b[0m\x1b[3;1Hx\x1b[>1u\x1b(0')
    const copy = copyOf(vt)
    for (const t of [vt, copy]) t.write('q\x1b(B\r\n\r\n\r\nscrolled\x1b[H\tT\x1b8S')
    expect(state(copy)).toEqual(state(vt))
    const ctrl = { shift: false, ctrl: true, alt: false, super_key: false }
    expect(copy.encodeKey('i', null, ctrl).toString()).toBe('\x1b[105;5u')
  })

  it('keep links, and lines that do not wrap', () => {
    const vt = terminal(10, 3, 'see \x1b]8;id=a;https://example.com\x1b\\this\x1b]8;;\x1b\\\r\n\x1b[?7l0123456789abc')
    const copy = copyOf(vt)
    expect(styled(copy)).toEqual(['see \x1b]8;id=a;https://example.com\x1b\\this\x1b]8;;\x1b\\', '012345678c'])
    copy.write('XYZ')
    expect(copy.activeLines()[1]).toBe('012345678Z')
  })

  it('give the same screen whatever a program did', () => {
    // A small generator, so that a failure can be repeated.
    let seed = 42
    const random = (max: number): number => (seed = (seed * 48271) % 0x7fffffff) % max
    const pick = <T>(all: readonly T[]): T => all[random(all.length)]!
    const words = ['hello', 'a', '世界', '👩‍💻', ' ', '  two', 'x'.repeat(23), 'é', '🇹🇷', '─┼']
    const steps: (() => string)[] = [
      () => pick(words), () => pick(words), () => pick(words), () => '\r\n', () => '\r\n', () => '\n',
      () => `\x1b[${random(8) + 1};${random(24) + 1}H`,
      () => `\x1b[${pick([0, 1, 3, 4, 7, 9, 22, 27, 30 + random(8), 40 + random(8), 90 + random(8)])}m`,
      () => `\x1b[38;5;${random(256)}m`, () => `\x1b[48;2;${random(256)};${random(256)};${random(256)}m`, () => '\x1b[4:3m\x1b[58;5;9m', () => '\x1b[0m',
      () => `\x1b[${pick(['K', '1K', '2K', 'J', '1J', '2J', '2L', '2M', '3P', '3@', '4X', 'S', 'T'])}`,
      () => `\x1b[${random(3) + 1};${random(4) + 5}r`, () => '\x1b[r', () => '\x1b7', () => '\x1b8', () => '\t',
      () => pick(['\x1b[?1049h', '\x1b[?1049l', '\x1b[?1049l', '\x1b[?6h', '\x1b[?6l', '\x1b[4h', '\x1b[4l'])
    ]
    for (let round = 0; round < 120; round++) {
      const vt = terminal(24, 8)
      let said = ''
      for (let i = 0; i < 60; i++) {
        const step = pick(steps)()
        said += step
        vt.write(step)
      }
      const copy = copyOf(vt)
      expect(state(copy), JSON.stringify(said)).toEqual(state(vt))
      const more = Array.from({ length: 10 }, () => pick(steps)()).join('')
      for (const t of [vt, copy]) t.write(more)
      expect(state(copy), `${JSON.stringify(said)} then ${JSON.stringify(more)}`).toEqual(state(vt))
    }
  })

  it('come in parts, so that a long history holds nothing up', () => {
    const vt = terminal(80, 24, Array.from({ length: 1000 }, (_, i) => `\x1b[3${i % 8}mline ${i}\x1b[0m\r\n`).join(''))
    let longest = 0
    const parts = vt.snapshotParts()
    for (let done = false; !done; ) {
      const start = performance.now()
      done = parts.next().done === true
      longest = Math.max(longest, performance.now() - start)
    }
    expect(longest).toBeLessThan(30)
  })
})
