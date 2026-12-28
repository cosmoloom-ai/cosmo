import type { SessionKey } from '../../../shared/session'
import type { MarkdownHost } from '../../kit/markdown'
import { attempt } from '../../kit/toasts'
import { api } from '../../lib/ipc'
import { goTo } from '../../lib/nav'
import { inProject } from '../../lib/paths'
import { openBeside } from '../browser/beside'
import { ChatDiagram } from './diagram'

/** `src/cart.ts:12`, `src/cart.ts#L12`, `file:///p/src/cart.ts`: the file and the line a link names; null for an address. */
export function fileOf(href: string): { file: string; line?: number } | null {
  if (/^(?!file:)[a-z][\w+.-]+:/i.test(href) || href.startsWith('#')) return null
  // `file:///C:/shop/cart.ts` is `C:/shop/cart.ts`.
  const plain = decodeURI(href.replace(/^file:\/\/(localhost)?/, '')).replace(/^\/(?=[a-z]:[\\/])/i, '')
  const [, file, line] = /^(.*?)(?:(?::|#L)(\d+)(?:[-:]L?\d+)*)?$/.exec(plain)!
  return file ? { file, ...(line && { line: Number(line) }) } : null
}

/** What links in a session's texts lead to: a file opens in Code, a page of this computer in the task's browser, another address outside. A Mermaid text is drawn. */
export const linkHost = ({ root }: SessionKey, cwd: string): MarkdownHost => ({
  open(href) {
    const target = fileOf(href)
    if (!target) return void (openBeside(href) || attempt(() => api.app.openLink(href)))
    // A file of the session's own folder (a worktree) is named from the project's folder.
    const absolute = target.file.startsWith('/') || /^[A-Z]:[\\/]/i.test(target.file)
    const file = absolute || cwd === root || !cwd ? target.file : `${cwd}/${target.file}`
    goTo({ place: 'code', ...target, file: inProject(root, file) }, root)
  },
  block: (language, code) => (language === 'mermaid' ? <ChatDiagram code={code} /> : null)
})
