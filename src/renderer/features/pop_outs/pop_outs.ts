import type { Page } from '../../../shared/page'
import { popKey, type PopOut } from '../../../shared/pop_outs'
import { attempt } from '../../kit/toasts'
import { ALONE } from '../../lib/alone'
import { api, live, useLive } from '../../lib/ipc'
import { useNav } from '../../lib/nav'
import { closeTabs, codeOf } from '../code/code_state'
import { setDraft } from '../chat/drafts'

/** The window of its own a page is in; undefined while it is in none. */
export function usePopOut(root: string, page: Page): PopOut | undefined {
  const list = useLive(live.popOuts.list, 'all')
  const key = popKey(root, page)
  return key === null ? undefined : list?.find((one) => popKey(one.root, one.page) === key)
}

/** Opens a page in a window of its own, or shows the one it is in. */
export async function popOut(root: string, page: Page): Promise<void> {
  await attempt(async () => {
    await api.popOuts.open(root, page)
    // A file is written in at one place only.
    if (page.place === 'code') closeTabs(root, codeOf(root).tabs.filter(({ path }) => path === page.file).map(({ id }) => id))
  })
}

/** What this window shows was renamed: it stays the same window. */
export function renameOwn(page: Page): void {
  const { root, pages } = useNav.getState()
  if (!ALONE || !root) return
  void api.popOuts.renamed(root, pages[root]!, page)
  useNav.setState({ pages: { [root]: page } })
}

const DRAFT = /^draft (.+) (\S+)$/
/** What is written into a message box in one window is in that box in every other one. */
export function shareDrafts(): void {
  window.addEventListener('storage', ({ key, newValue }) => {
    const [, root, id] = DRAFT.exec(key ?? '') ?? []
    if (root && id) setDraft({ root, id }, newValue ? (JSON.parse(newValue) as object) : { text: '', files: [], reply: null, cards: [] })
  })
}
