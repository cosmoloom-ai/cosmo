import type { LanguageDescription } from '@codemirror/language'
import { highlightTree } from '@lezer/highlight'
import { useEffect, useMemo, useState } from 'react'
import type { DiffLine } from '../../../core/git'
import { languageOfFile, tokens } from '../../lib/highlight'

/** A coloured piece of a line. */
export type Colour = readonly [from: number, to: number, className: string]

/** Longer texts stay plain: a bundle, a data file. */
const LONGEST = 3_000_000
/** The window draws between two slices of work. */
const SLICE_MS = 6

type Tree = Parameters<typeof highlightTree>[0]

/** One side of a file, read by its language in small slices; a line's colours are worked out when it is drawn. */
export class Side {
  private tree: Tree | null = null
  private readonly lines = new Map<number, readonly Colour[]>()

  /** `starts`: where each line, by its number, begins in the text. */
  constructor(private readonly text: string, private readonly starts: ReadonlyMap<number, number>) {}

  parse(language: NonNullable<LanguageDescription['support']>['language'], done: () => void): () => void {
    const parse = language.parser.startParse(this.text)
    let timer = 0
    const work = (): void => {
      const end = performance.now() + SLICE_MS
      do {
        this.tree = parse.advance()
      } while (!this.tree && performance.now() < end)
      if (this.tree) done()
      else timer = window.setTimeout(work)
    }
    work()
    return () => window.clearTimeout(timer)
  }

  line(no: number, length: number): readonly Colour[] {
    const start = this.starts.get(no)
    if (!this.tree || start === undefined) return NONE
    let colours = this.lines.get(no)
    if (!colours) {
      const found: Colour[] = []
      highlightTree(this.tree, tokens, (from, to, className) => found.push([Math.max(0, from - start), Math.min(length, to - start), className]), start, start + length)
      this.lines.set(no, (colours = found))
    }
    return colours
  }
}
const NONE: readonly Colour[] = []

function sideOf(lines: Iterable<readonly [no: number, text: string]>): Side | null {
  const starts = new Map<number, number>()
  const parts: string[] = []
  let at = 0
  for (const [no, text] of lines) {
    starts.set(no, at)
    parts.push(text)
    at += text.length + 1
  }
  return at > 0 && at < LONGEST ? new Side(parts.join('\n'), starts) : null
}

export interface Sides {
  old: Side | null
  new: Side | null
}

/**
 * The colours of a diff's two sides. A language needs what comes before a line to read it (an open comment, a string), so with the
 * whole file at hand its new side is read from that. While it is on its way (undefined) nothing is coloured, or it would be done twice.
 */
export function useColours(path: string, lines: readonly DiffLine[], file: readonly string[] | null | undefined): Sides {
  const sides = useMemo((): Sides => {
    if (file === undefined) return { old: null, new: null }
    function* side(number: 'old_no' | 'new_no'): Generator<readonly [number, string]> {
      for (const line of lines) if (line[number] !== null) yield [line[number], line.text]
    }
    return { old: sideOf(side('old_no')), new: file ? sideOf(file.map((text, i) => [i + 1, text] as const)) : sideOf(side('new_no')) }
  }, [lines, file])
  const [, redraw] = useState(0)
  useEffect(() => {
    let stops: (() => void)[] = []
    let gone = false
    const start = ({ language }: { language: Parameters<Side['parse']>[0] }): void => {
      if (gone) return
      stops = [sides.new, sides.old].filter((side) => side !== null).map((side) => side.parse(language, () => redraw((n) => n + 1)))
    }
    const language = languageOfFile(path)
    if (language?.support) start(language.support)
    else language?.load().then(start, () => {})
    return () => {
      gone = true
      stops.forEach((stop) => stop())
    }
  }, [path, sides])
  return sides
}
