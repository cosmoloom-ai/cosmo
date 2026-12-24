import type { IDisposable, ILink, Terminal } from '@xterm/xterm'
import type { TextLink } from '../../../../shared/terminals'
import { type Cell, lineAt } from './cells'

/** Lines looked at a moment ago: the pointer goes over the same rows again and again. */
const REMEMBERED = 200

export interface Links extends IDisposable {
  /** The link in a cell of the screen's text; null when there is none. */
  at(cell: Cell): Promise<string | null>
}

/** Finds what leads somewhere in the line under the pointer: addresses, files with a line, sessions. The core says what is one. */
export function linkProvider(terminal: Terminal, find: (line: string) => Promise<TextLink[]>, activate: (event: MouseEvent, link: string) => void, hover: (event: MouseEvent, link: string) => void, leave: () => void): Links {
  const known = new Map<string, Promise<TextLink[]>>()
  const linksOf = (text: string): Promise<TextLink[]> => {
    const before = known.get(text)
    if (before) return before
    if (known.size >= REMEMBERED) known.delete(known.keys().next().value!)
    const asked = find(text)
    known.set(text, asked)
    asked.catch(() => known.delete(text))
    return asked
  }
  const provider = terminal.registerLinkProvider({
    provideLinks(row, answer) {
      const line = lineAt(terminal.buffer.active, row - 1, terminal.cols)
      if (!line.text.trim()) return answer(undefined)
      linksOf(line.text).then((links) => answer(links.map(({ start, end }): ILink => {
        const [from, to] = [line.cell(start), line.cell(end - 1)]
        return { text: line.text.slice(start, end), range: { start: { x: from[0] + 1, y: from[1] + 1 }, end: { x: to[0] + 1, y: to[1] + 1 } }, activate, hover, leave }
      })), () => answer(undefined))
    }
  })
  return {
    dispose: () => provider.dispose(),
    async at([x, y]) {
      const line = lineAt(terminal.buffer.active, y, terminal.cols)
      const place = ([column, row]: Cell): number => row * terminal.cols + column
      const found = (await linksOf(line.text)).find(({ start, end }) => place(line.cell(start)) <= place([x, y]) && place([x, y]) <= place(line.cell(end - 1)))
      return found ? line.text.slice(found.start, found.end) : null
    }
  }
}
