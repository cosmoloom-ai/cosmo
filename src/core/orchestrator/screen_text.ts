import { isRule } from '../detect/places'
import { clip } from '../session'
import type { Stall } from './types'

// What the lines of an agent's terminal say.

const ESCAPES = /\x1b(?:\[[^@-~]*[@-~]?|\][^\x07\x1b]*(?:\x07|\x1b\\?)?|[^[\]]?)/g
const CONTROLS = /[\x00-\x08\x0a-\x1f\x7f-\x9f]/g

/** Text without terminal escape sequences and control characters. */
const plain = (line: string): string => line.replace(ESCAPES, '').replace(CONTROLS, '')

const HINT = /\s*[·•,]?\s*esc to interrupt/g
/** Words of the program's own frame: the footer with the permission mode and key hints. */
const CHROME = /shift\+tab|\? for shortcuts|accept edits on|bypass permissions on|plan mode on|auto-accept edits|ctrl[+-]t to|⏎ send/i
const FRAME_START = /^(?:[❯>›│╭╰┃⏸]|⏵⏵|▸▸)/

function isFrame(line: string): boolean {
  const text = line.trim()
  return isRule(text) || /^[─━═\-╭╮╰╯│ ]*$/.test(text) || FRAME_START.test(text) || CHROME.test(text)
}

/** What an agent's terminal says it is doing: its last line that is not the program's own frame. */
export function statusLine(lines: readonly string[]): string | null {
  const line = lines.findLast((l) => !isFrame(l))
  return line?.trim().replace(HINT, '').replaceAll('()', '').trim() || null
}

/** Lines of an agent's last words shown when it fails. */
const EXIT_LINES = 6

/**
 * What an agent said last before it exited: the last block of meaningful lines, without escape sequences, box drawing and
 * decoration. Empty when it printed nothing useful.
 */
export function exitMessage(lines: readonly string[]): string {
  const block: string[] = []
  for (let i = lines.length - 1; i >= 0 && block.length < EXIT_LINES; i--) {
    const text = plain(lines[i]!).replace(/[\u2500-\u259f]/g, ' ').trim()
    // The command it was started with, not its own words.
    if (text.startsWith('$ ')) break
    if (/^[\s\-=_*~|+.:·•>❯›]*$/.test(text)) {
      if (block.length > 0) break
      continue
    }
    block.unshift(clip(text, 200))
  }
  return block.join('\n')
}

/** Minutes without output before a working run counts as stuck. */
export const STALL_SILENCE_MINUTES = 10
/** The same error line this many times in the recent output counts as stuck. */
export const STALL_REPEATS = 5

/** Whether recent output, or how long there was none, says that a run is stuck. */
export function detectStall(recent: readonly string[], silentFor: number): Stall | null {
  const seen = new Map<string, number>()
  for (const line of recent) {
    if (!/error|failed|panic/i.test(line)) continue
    // "error at line 12" and "error at line 13" are the same error.
    const error = line.toLowerCase().replace(/\d/g, '#').trim()
    if (error.length <= 8) continue
    const times = (seen.get(error) ?? 0) + 1
    if (times >= STALL_REPEATS) return 'repeating_error'
    seen.set(error, times)
  }
  return silentFor >= STALL_SILENCE_MINUTES * 60_000 ? 'silent' : null
}
