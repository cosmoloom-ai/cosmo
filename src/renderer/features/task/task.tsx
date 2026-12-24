import { Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { RunInfo } from '../../../core/orchestrator'
import { agentName } from '../../lib/agent_names'
import { DEFAULT_PREFS } from '../../../shared/prefs'
import type { ChatAbout, SessionKey } from '../../../shared/session'
import { flat, type Work } from '../../../shared/work'
import type { PageProps } from '../../app/pages'
import { PageHead } from '../../app/page_head'
import { Boundary } from '../../kit/boundary'
import { Button, IconButton } from '../../kit/button'
import { Icon } from '../../kit/icon'
import { Leaving } from '../../kit/leave'
import { Menu, MenuItem } from '../../kit/menu'
import { Grip } from '../../kit/split'
import { Empty } from '../../kit/text'
import { attempt } from '../../kit/toasts'
import { runCommand, useCommand } from '../../lib/commands'
import { t } from '../../lib/i18n'
import { api, live, useLive } from '../../lib/ipc'
import { later } from '../../lib/later'
import { goTo } from '../../lib/nav'
import { setPrefs, usePrefs } from '../../lib/prefs'
import { reuse } from '../../lib/reuse'
import type { Acts } from '../chat/acts'
import { BrowserToggle, useBrowserShown } from '../browser/toggle'
import { AgentTerminal, useAgentTerminal } from '../chat/agent_terminal'
import { AskBar, PlanStrip, TerminalBar } from '../chat/ask_bar'
import { SessionBars } from '../chat/bars'
import { ChatMenu } from '../chat/chat_menu'
import { useChat } from '../chat/chat_state'
import { ChatView } from '../chat/chat_view'
import { Composer } from '../chat/composer'
import { Rewind } from '../chat/rewind'
import { type Subagent, SubagentView } from '../chat/subagent'
import { ComputerButton } from '../computer/computer_button'
import { answerByKey } from '../work/asks'
import { type Asking, asksOf, openWork, useWork } from '../work/work'
import { useWorkQuestion, WorkMenu } from '../work/work_menu'
import styles from './task.module.css'

const Browser = later(async () => ({ default: (await import('../browser/browser')).Browser }))
const HelpersPanel = later(async () => ({ default: (await import('../helpers/helpers')).Helpers }))
const Changes = later(async () => ({ default: (await import('../review/changes')).Changes }))
const SessionTerminal = later(async () => ({ default: (await import('../terminals/session_terminal')).SessionTerminal }))

/** An agent whose words Cosmo neither hears nor finds in a record shows them in its terminal alone. */
const speaksInTerminal = (run: RunInfo): boolean => !run.connected && run.chat_source === 'terminal' && !(run.can.switch && (run.starting || run.state === 'queued'))

/** Whether a folder is in a git repository, as it was told last: a page opens as it stays, without the changes coming and going. */
const inRepository = new Map<string, boolean>()

/** One task: the talk with its agent, and what it changed beside it. */
export function TaskPage({ workspace: { root }, page: { run: id } }: PageProps<'task'>) {
  const key: SessionKey = { root, id }
  const run = useLive(live.sessions.run, key)
  const here = flat(useWork() ?? []).filter((one) => one.root === root)
  if (run === undefined) return <PageHead />
  if (!run) return <><PageHead title={t('place.task')} /><Empty icon="inbox" title={t('task.gone')} hint={t('task.gone_hint')}><Button onClick={() => goTo({ place: 'home', view: 'now' })}>{t('place.home')}</Button></Empty></>
  // Another session has a page of its own: nothing of one shows in the other.
  return <Task key={id} session={key} run={run} work={here.find((one) => one.id === id)} parent={here.find(({ helpers }) => helpers.some((helper) => helper.id === id))} />
}

interface TaskProps {
  session: SessionKey
  run: RunInfo
  work: Work | undefined
  /** The one that handed this work over. */
  parent: Work | undefined
}

function Task({ session, run, work, parent }: TaskProps) {
  const { root, id } = session
  const chat = useChat(session)
  const [rewind, setRewind] = useState<number | null>(null)
  const changes = usePrefs((prefs) => prefs.changes_open)
  const [about, setAbout] = useState<ChatAbout>({ fork: false, rewind: false, account: null, repository: inRepository.get(run.cwd) ?? false })
  const [sent, setSent] = useState(0)
  const [subagent, setSubagent] = useState<Subagent | null>(null)
  const question = useWorkQuestion()
  const computer = useLive(live.computer.state, id)
  const name = agentName(run.agent)
  const canChange = Boolean(run.cwd)
  const [terminal, showTerminal] = useAgentTerminal(!run.connected && (run.screen_prompt || run.stalled !== null))
  // Where there is no room for both, or nothing to show yet, the talk comes first, and the changes only when they are asked for.
  const page = useRef<HTMLDivElement>(null)
  const isNarrow = useIsNarrow(page)
  const [asked, setAsked] = useState(false)
  const [showsBrowser, showBrowser] = useBrowserShown(root, run.cwd || root, isNarrow)
  const [wantsHelpers, setWantsHelpers] = useState(false)
  const showsHelpers = wantsHelpers && Boolean(work?.helpers.length)
  const showsChanges = canChange && !showsBrowser && !showsHelpers && (isNarrow || !about.repository ? asked : changes)

  // While it is on screen, what ends here counts as seen, and a sleeping agent comes back.
  useEffect(() => {
    void api.sessions.look({ root, id })
    return () => void api.sessions.look(null)
  }, [root, id])
  useEffect(() => {
    void api.chat.about({ root, id }).then((next) => {
      inRepository.set(run.cwd, next.repository)
      setAbout((now) => reuse(now, next))
    }, () => {})
  }, [root, id, run.cwd, run.session, run.state])
  const showChanges = (show: boolean): void => {
    showBrowser(false)
    setWantsHelpers(false)
    if (page.current!.clientWidth < BOTH || !about.repository) setAsked(show)
    else void setPrefs({ changes_open: show })
  }
  const toggleChanges = (): void => showChanges(!showsChanges)
  const toggleBrowser = (): void => {
    setWantsHelpers(false)
    showBrowser(showsHelpers || !showsBrowser)
  }
  /** Something of the page went into the message: the box is to be seen. */
  const toMessage = (): void => {
    if (isNarrow) showBrowser(false)
  }
  useCommand('changes.toggle', toggleChanges, canChange)
  useCommand('browser.toggle', toggleBrowser)
  useCommand('browser.show', (url) => {
    showBrowser(true)
    void attempt(() => api.browser.open({ root, cwd: run.cwd || root }, url as string))
  })
  useCommand('session.remove', () => work && question.ask({ kind: 'remove', work }), work !== undefined)

  const asks = work ? asksOf(work) : []
  const asking = useFirst(asks)
  const acts = useMemo<Acts>(() => ({
    canReply: true,
    onOpenChanges: () => showChanges(true),
    onSendAgain: (seq) => void attempt(() => api.sessions.sendAgain({ root, id }, seq)),
    ...(about.rewind && { onRewind: setRewind }),
    ...(about.fork && {
      onFork: async (seq) => {
        const made = await attempt(() => api.chat.fork({ root, id }, seq))
        if (made) goTo({ place: 'task', run: made }, root)
      }
    }),
    // Claude keeps a record of the helpers it starts.
    ...(run.chat_source === 'claude_transcript' && { onSubagent: (tool, name) => setSubagent({ tool, name }) })
  }), [root, id, about.rewind, about.fork, about.repository, run.chat_source])
  const isRunning = (tool: string): boolean => run.state === 'working' && Boolean(chat?.entries.some(({ item }) => item.type === 'tool_call' && item.id === tool && item.status === 'running'))
  return (
    <div ref={page} className={styles.page} onKeyDown={(event) => asking && answerByKey(event, asking.work, asking.ask)}>
      <PageHead
        title={run.title}
        controls={<>
          {canChange && <button type="button" className={styles.toggle} aria-pressed={showsChanges} onClick={toggleChanges}>{t('task.changes')}</button>}
          {computer?.allowed && <ComputerButton session={id} />}
          <BrowserToggle root={root} cwd={run.cwd || root} on={showsBrowser && !showsHelpers} onToggle={toggleBrowser} className={styles.toggle} />
          {work && <Menu align="end" trigger={<IconButton icon="ellipsis" tip={t('task.more')} />}><ChatMenu session={session} run={run} account={about.account} />{computer?.supported && <MenuItem icon="monitor" onClick={() => runCommand('computer.allow')}>{t('shortcut.computer_allow')}</MenuItem>}<WorkMenu work={work} ask={question.ask} /></Menu>}
        </>}
      >
        {work && <span className={styles.state} data-group={work.group}>{t(work.group === 'earlier' && work.live ? 'task.ready' : `task.${work.group}`)}</span>}
        {parent && <button type="button" className={styles.other} aria-label={t('task.back_to', { name: parent.title })} onClick={() => openWork(parent)}><Icon name="arrow-left" size={13} /><span className="cut">{parent.title}</span></button>}
        {work && work.helpers.length > 0 && <button type="button" className={styles.other} aria-pressed={showsHelpers} data-tip={t('task.helpers')} aria-label={t('task.helpers')} onClick={() => setWantsHelpers(!showsHelpers)}><Icon name="users" size={13} />{flat(work.helpers).length}</button>}
        {run.branch && <span className={styles.branch}><Icon name="git-branch" size={13} /><span className="cut" data-tip={run.branch} data-tip-when="cut">{run.branch}</span></span>}
      </PageHead>
      <Sides
        of={showsHelpers ? 'helpers' : showsBrowser ? 'browser' : 'changes'}
        left={speaksInTerminal(run)
          ? <Boundary part="session terminal"><Suspense><SessionTerminal session={session} run={run} /></Suspense>{asking && asking.work.id !== id && <div className={styles.under}><AskBar session={id} asking={asking} all={asks.length} /></div>}</Boundary>
          : chat && (
            <Boundary part="chat">
              <ChatView session={session} run={run} chat={chat} acts={acts} sent={sent} />
              <Composer session={session} run={run} chat={chat} onSent={() => setSent((n) => n + 1)}>
                <PlanStrip entries={chat.entries} />
                <SessionBars session={session} run={run} account={about.account} onTerminal={() => showTerminal(true)} />
                {terminal && !run.connected && <AgentTerminal session={session} run={run} agent={name} onClose={() => showTerminal(false)} />}
                {asking ? <AskBar session={id} asking={asking} all={asks.length} /> : run.screen_prompt && !terminal && <TerminalBar agent={name} onOpen={() => showTerminal(true)} />}
              </Composer>
              {subagent && <SubagentView session={session} cwd={run.cwd} subagent={subagent} working={isRunning(subagent.tool)} onClose={() => setSubagent(null)} />}
            </Boundary>
          )}
        right={showsHelpers && work ? <Boundary part="helpers"><Suspense><HelpersPanel session={session} run={run} work={work} onClose={() => setWantsHelpers(false)} /></Suspense></Boundary> : showsBrowser ? <Boundary part="browser"><Suspense><Browser root={root} cwd={run.cwd || root} run={id} onWritten={toMessage} onClose={toggleBrowser} /></Suspense></Boundary> : showsChanges && <Boundary part="changes"><Suspense><Changes root={root} cwd={run.cwd} run={id} onClose={toggleChanges} /></Suspense></Boundary>}
      />
      {rewind !== null && <Rewind session={session} seq={rewind} onClose={() => setRewind(null)} />}
      {question.question}
    </div>
  )
}

/** Pages narrower than this have no room for the talk and the changes beside each other (see `task.module.css`). */
const BOTH = 860

function useIsNarrow(page: React.RefObject<HTMLElement | null>): boolean {
  const [isNarrow, setIsNarrow] = useState(false)
  useLayoutEffect(() => {
    const look = (): void => setIsNarrow(page.current!.clientWidth < BOTH)
    look()
    const observer = new ResizeObserver(look)
    observer.observe(page.current!)
    return () => observer.disconnect()
  }, [page])
  return isNarrow
}

/** The talk and what stands beside it: the changes, the browser or the agents. The line between them moves. */
function Sides({ left, right, of }: { left: React.ReactNode; right: React.ReactNode; of: 'changes' | 'browser' | 'helpers' }) {
  const kept = of === 'browser' ? 'browser_width' : 'changes_width'
  const width = usePrefs((prefs) => prefs[kept])
  const box = useRef<HTMLDivElement>(null)
  const start = useRef(0)
  const share = (): number => Number.parseFloat(box.current!.style.getPropertyValue('--changes'))
  return (
    <div ref={box} className={styles.split} style={{ ['--changes' as string]: `${width}%` }}>
      <div className={styles.talk}>{left}</div>
      {right && (
        <>
          <Grip
            orientation="vertical" label={t(of === 'browser' ? 'browser.width' : of === 'helpers' ? 'helpers.width' : 'task.changes_width')} onStart={() => void (start.current = share())}
            onDrag={(delta) => box.current!.style.setProperty('--changes', `${Math.min(70, Math.max(28, start.current - (delta / box.current!.clientWidth) * 100))}%`)}
            onEnd={() => void setPrefs({ [kept]: Math.round(share()) })} onDoubleClick={() => void setPrefs({ [kept]: DEFAULT_PREFS[kept] })}
          />
          <Leaving className={styles.changes} data-of={of}>{right}</Leaving>
        </>
      )}
    </div>
  )
}

/** The question on screen: it stays there until it is settled, whoever asks something meanwhile. A click must not meet another one. */
function useFirst(asks: readonly Asking[]): Asking | undefined {
  const [shown, setShown] = useState<string>()
  const first = asks.find(({ ask }) => ask.item === shown) ?? asks[0]
  if (first?.ask.item !== shown) setShown(first?.ask.item)
  return first
}
