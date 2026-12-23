import { useEffect } from 'react'
import { type Notice, STAY_MS } from '../../../shared/notices'
import type { ToastPosition } from '../../../shared/prefs'
import type { Ask, Work } from '../../../shared/work'
import { Icon } from '../../kit/icon'
import { AgentGlyph } from '../../kit/status'
import { dismissToast, toast } from '../../kit/toasts'
import { useCommand } from '../../lib/commands'
import { follow, live } from '../../lib/ipc'
import { pageOf, useNav } from '../../lib/nav'
import { currentPrefs } from '../../lib/prefs'
import { playSound } from '../../lib/sound'
import { answerByKey, AskAnswers, AskText } from '../work/asks'
import { openWork, useWork } from '../work/work'
import styles from './notices.module.css'
import { openNotice, openTarget, sentenceOf, waitingFor } from './notices'

/** The corner a card comes up in, and how long one waits for the pointer to leave it. */
const CORNER = { width: 380, height: 240 }
const LONGEST_HOLD_MS = 4000
const MOVING_MS = 1500

let pointer = { x: -1, y: -1, at: 0 }
/** Cards that wait for the pointer to leave their corner; what is dealt with meanwhile never comes. */
const held = new Map<string, number>()
/** The cards that came, until what they say is settled. */
const shown = new Map<string, Notice>()
/** What the cards on screen ask, for the keys that answer. */
const asking = new Map<string, { work: Work; ask: Ask }>()

/** The screen has it already, with the same buttons: the open bell all of it, Home what waits, the Inbox what agents ask. */
function isShownBy(nav: ReturnType<typeof useNav.getState>, { kind, run_id, mission_id }: Notice): boolean {
  const { overlay, notices } = nav
  if (notices) return true
  if (kind !== 'needs_you' || (run_id === null && mission_id === null)) return false
  if (overlay) return overlay.kind === 'inbox' && run_id !== null
  const page = pageOf(nav)
  return page.place === 'home' && page.view === 'now'
}

/** The user is about to press something there. */
function isInTheWay(place: ToastPosition): boolean {
  const { x, y, at } = pointer
  if (performance.now() - at > MOVING_MS) return false
  const [vertical, horizontal] = place.split('-')
  return (horizontal === 'left' ? x < CORNER.width : x > innerWidth - CORNER.width) && (vertical === 'top' ? y < CORNER.height : y > innerHeight - CORNER.height)
}

function show(notice: Notice, since = performance.now()): void {
  held.delete(notice.id)
  if (isShownBy(useNav.getState(), notice)) return
  if (isInTheWay(currentPrefs().notices.position) && performance.now() - since < LONGEST_HOLD_MS) return void held.set(notice.id, window.setTimeout(show, 250, notice, since))
  const said = sentenceOf(notice)
  shown.set(notice.id, notice)
  toast({
    id: notice.id, title: notice.title, stay: STAY_MS[notice.kind], tone: notice.kind === 'failed' ? 'err' : 'info',
    lead: notice.agent ? <AgentGlyph agent={notice.agent} size={18} /> : notice.kind === 'needs_you' ? <Icon name="circle-question-mark" color="var(--wait)" size={16} /> : undefined,
    ...(notice.kind === 'needs_you' && notice.run_id ? { body: <Asked notice={notice} /> } : { detail: [said, notice.text].filter(Boolean).join(said && notice.text ? ': ' : '') }),
    onClick: notice.root ? () => void openNotice(notice) : undefined, onKeyDown: (event) => {
      const asked = asking.get(notice.id)
      if (asked) answerByKey(event, asked.work, asked.ask)
      if (event.key === 'Enter' && event.target === event.currentTarget && notice.root) {
        dismissToast(notice.id)
        void openNotice(notice)
      }
    }
  })
}

/** What an agent asks, to be answered right here. */
function Asked({ notice }: { notice: Notice }) {
  const work = waitingFor(notice, useWork())
  const ask = work?.asks[0]
  useEffect(() => {
    if (work && ask) asking.set(notice.id, { work, ask })
    return () => void asking.delete(notice.id)
  }, [notice.id, work, ask])
  if (!work || !ask) return <p className="dim">{[sentenceOf(notice), notice.text].filter(Boolean).join(': ')}</p>
  return (
    <div className={styles.asked}>
      <AskText work={work} ask={ask} />
      <div className={styles.answers}><AskAnswers work={work} ask={ask} small keys /></div>
    </div>
  )
}

/** Shows what the app tells the user, and plays its sounds. */
export function NoticeCards() {
  useCommand('notifications.openTarget', openTarget)
  useCommand('notifications.open', (notice) => void openNotice(notice as Notice))
  useCommand('session.show', (work) => openWork(work as Pick<Work, 'root' | 'id' | 'mission'>))
  useEffect(() => {
    const moved = ({ clientX: x, clientY: y }: PointerEvent): void => void (pointer = { x, y, at: performance.now() })
    window.addEventListener('pointermove', moved, { passive: true })
    const stop = follow(live.notices.told, 'all', (update) => {
      if (!('patch' in update)) return
      const { patch } = update
      if (patch.kind === 'show') show(patch.notice)
      else if (patch.kind === 'ring') void playSound(patch.sound, currentPrefs().notices.volume).catch(() => {})
      else {
        window.clearTimeout(held.get(patch.id))
        held.delete(patch.id)
        shown.delete(patch.id)
        dismissToast(patch.id)
      }
    })
    const left = useNav.subscribe((nav) => shown.forEach((notice, id) => isShownBy(nav, notice) && dismissToast(id)))
    return () => {
      left()
      window.removeEventListener('pointermove', moved)
      stop()
    }
  }, [])
  return null
}
