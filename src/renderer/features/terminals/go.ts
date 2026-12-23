import type { LinkTarget, TerminalKey } from '../../../shared/terminals'
import { attempt } from '../../kit/toasts'
import { api } from '../../lib/ipc'
import { ALONE } from '../../lib/alone'
import { goTo, type Page } from '../../lib/nav'
import { openBeside } from '../browser/beside'

/** The workspace whose terminals this window shows alone; null in every other window. */
export const POPPED = ALONE?.page.place === 'terminals' ? ALONE.root : null

const pageOf = (target: NonNullable<LinkTarget>): Page =>
  target.kind === 'session' ? { place: 'task', run: target.id } : { place: 'code', file: target.path, ...(target.line !== null && { line: target.line }) }

/** Opens what a link in a terminal names. */
export const openLink = (at: TerminalKey, link: string): Promise<void> => attempt(async () => {
  if (openBeside(link)) return
  const target = await api.terminals.openLink(at, link)
  if (target) goTo(pageOf(target), target.root)
}).then(() => {})

/** What a terminal says, as a message quotes it. */
export const quote = (text: string): string => `Terminal output:\n\`\`\`\n${text.trimEnd()}\n\`\`\``
