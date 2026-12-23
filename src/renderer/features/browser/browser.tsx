/**
 * The browser of a task, beside its talk.
 *
 * `<Browser root cwd run onWritten onClose />` fills its parent, a flex column.
 *   root, cwd  the workspace and the worktree: each worktree has a browser of its own, with its tabs
 *   run        the session whose message box gets what the user marks
 *   onWritten  it got something: it may lie under this
 *
 * The page itself is a view of the main process (`src/main/browser`) that lies over `Stage`.
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import { shownAddress } from '../../../core/browser/address'
import { errorsText } from '../../../core/browser/marks'
import type { BrowserKey, LogEntry } from '../../../shared/browser'
import { attempt } from '../../kit/toasts'
import { useCommand } from '../../lib/commands'
import { t } from '../../lib/i18n'
import { api, live, useLive } from '../../lib/ipc'
import type { DraftCard } from '../chat/cards'
import { addCard, focusBox } from '../chat/drafts'
import { ActingBar, AskStrip, FindBar, Tabs } from './bars'
import styles from './browser.module.css'
import { Console } from './console'
import { MarksBar, NoteBox } from './marks'
import { isFromPage, Stage } from './stage'
import { Failed, noteHad, Start } from './start'
import { Toolbar } from './toolbar'

interface BrowserProps {
  root: string
  cwd: string
  run: string
  onWritten: () => void
  onClose: () => void
}

export function Browser({ root, cwd, run, onWritten, onClose }: BrowserProps) {
  const at = useMemo((): BrowserKey => ({ root, cwd }), [root, cwd])
  const state = useLive(live.browser.state, at)
  const panel = useRef<HTMLElement>(null)
  const [address, setAddress] = useState(0)
  /** Counts up whenever the find bar is asked for; 0: it is closed. */
  const [find, setFind] = useState(0)
  const [logs, setLogs] = useState(false)
  const url = state?.url ?? ''
  const hasPage = url !== ''
  useEffect(() => {
    if (hasPage) noteHad(at)
  }, [hasPage, at])

  const session = useMemo(() => ({ root, id: run }), [root, run])
  const write = (card: DraftCard): void => {
    addCard(session, card)
    onWritten()
    focusBox()
  }
  const sendMarks = async (): Promise<void> => {
    const card = await attempt(() => api.browser.takeMarks(at, run))
    if (card) write({ icon: 'mouse-pointer-click', ...card })
  }
  const sendErrors = (entries: readonly LogEntry[]): void => {
    const last = entries.findLast(({ level }) => level === 'error') ?? entries.at(-1)!
    write({ icon: 'circle-x', title: t('browser.errors_card', { n: entries.length }), detail: last.level === 'request' ? `${last.text} ${shownAddress(last.source)}` : last.text, picture: null, text: errorsText(url, entries) })
  }

  /** The keyboard is in the panel, or in the page over it. */
  const isHere = (): boolean => isFromPage() || (panel.current?.contains(document.activeElement) ?? false)
  const command = (work: () => unknown) => (): void => void attempt(async () => work())
  useCommand('view.find', () => {
    if (!isHere() || !hasPage) return false
    void api.browser.leave(at)
    setFind((n) => n + 1)
    return true
  })
  useCommand('browser.address', command(async () => {
    await api.browser.leave(at)
    setAddress((n) => n + 1)
  }))
  useCommand('browser.point', command(() => api.browser.point(at, !state?.pointing)), hasPage)
  useCommand('browser.reload', command(() => api.browser.go(at, 'reload')), hasPage)
  useCommand('browser.back', command(() => api.browser.go(at, 'back')), hasPage)
  useCommand('browser.forward', command(() => api.browser.go(at, 'forward')), hasPage)
  useCommand('browser.newTab', command(() => api.browser.newTab(at, '')), hasPage)
  useCommand('browser.closeTab', command(() => (state?.active ? api.browser.closeTab(at, state.active) : undefined)), hasPage)
  useCommand('browser.zoomIn', command(() => api.browser.zoom(at, 1)), hasPage)
  useCommand('browser.zoomOut', command(() => api.browser.zoom(at, -1)), hasPage)
  useCommand('browser.zoomReset', command(() => api.browser.zoom(at, 0)), hasPage)
  useCommand('browser.inspect', command(() => api.browser.inspect(at)), hasPage)

  if (!state) return <section className={styles.panel} aria-label={t('browser.title')} />
  const writing = state.marks.find(({ id }) => id === state.writing)
  const waiting = state.marks.filter(({ note }) => note)
  return (
    <section
      ref={panel} className={styles.panel} aria-label={t('browser.title')} data-context="browser"
      onKeyDown={(event) => event.key === 'Escape' && !event.defaultPrevented && (state.pointing ? void api.browser.point(at, false) : undefined)}
    >
      <Toolbar at={at} state={state} asked={address} onFind={() => setFind((n) => n + 1)} onConsole={() => setLogs(!logs)} consoleOpen={logs} onClose={onClose} />
      <Tabs at={at} state={state} />
      {state.acting && <ActingBar at={at} acting={state.acting} />}
      {state.ask && <AskStrip key={state.ask.id} at={at} ask={state.ask} />}
      {find > 0 && hasPage && <FindBar at={at} found={state.find} asked={find} onClose={() => { setFind(0); void api.browser.focus(at) }} />}
      <span className={styles.progress} data-on={state.loading || undefined} />
      {!hasPage ? <Start at={at} /> : state.failure ? <Failed at={at} failure={state.failure} /> : (
        <Stage at={at} state={state}>{(fitted) => writing && <NoteBox key={writing.id} at={at} fitted={fitted} mark={writing} onSend={() => void sendMarks()} />}</Stage>
      )}
      {logs && <Console at={at} onSend={sendErrors} onClose={() => setLogs(false)} />}
      {waiting.length > 0 && !writing && <MarksBar at={at} marks={waiting} onSend={() => void sendMarks()} />}
    </section>
  )
}
