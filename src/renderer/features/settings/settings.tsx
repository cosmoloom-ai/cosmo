import { type KeyboardEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { WorkspaceInfo } from '../../../shared/app'
import type { OverlayProps } from '../../app/overlays'
import { IconButton } from '../../kit/button'
import { Dialog } from '../../kit/dialog'
import { Field } from '../../kit/field'
import { Icon } from '../../kit/icon'
import { useStill } from '../../kit/mark'
import { Cut } from '../../kit/text'
import { t } from '../../lib/i18n'
import { useWorkspace, useWorkspaceName } from '../workspaces/workspaces'
import { SettingsContext } from './page'
import { Resize, useSettingsSize } from './resize'
import { findSettings } from './search'
import { General, GROUPS, type Section, SECTIONS } from './sections'
import styles from './settings.module.css'

// The page that is seen first.
General.preload()

/** The pages as they are listed: group after group. */
const LISTED = GROUPS.flatMap((group) => SECTIONS.filter((section) => section.group === group))

interface Place {
  section: string
  /** The row to show when the page is there. */
  row: string | null
}
/** The page that was open last, for the next time. */
let last = SECTIONS[0]!.id

/** Everything that is set once: the pages at the left, found by the search too, and the chosen one at the right. */
export default function Settings({ section, row, onClose }: OverlayProps<'settings'>) {
  const [place, setPlace] = useState<Place>(() => {
    if (LISTED.some(({ id }) => id === section)) last = section!
    return { section: last, row: row ?? null }
  })
  const [query, setQuery] = useState('')
  const [picked, setPicked] = useState(0)
  const back = useRef<(() => void) | null>(null)
  const box = useRef<HTMLDivElement>(null)
  const [width, height] = useSettingsSize()
  const hits = findSettings(query)

  const open = useCallback((to: string, at: string | null = null) => {
    last = to
    setPlace({ section: to, row: at })
  }, [])
  // The other pages are there before they are asked for: changing to one shows no empty page.
  useEffect(() => {
    const waiting = requestIdleCallback(() => LISTED.forEach(({ View }) => View.preload()))
    return () => cancelIdleCallback(waiting)
  }, [])
  const frame = useMemo(() => ({ section: place.section, open, setBack: (next: (() => void) | null) => void (back.current = next) }), [place.section, open])
  const search = (text: string): void => {
    setQuery(text)
    setPicked(0)
  }
  const pick = (at: number): void => {
    const hit = hits[at]
    if (!hit) return
    setPicked(at)
    open(hit.section, hit.row)
  }
  /** Up and down go through the pages, or through what was found, from the search field as from the list. */
  const byKey = (event: KeyboardEvent): void => {
    const by = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0
    if (!by) return
    event.preventDefault()
    if (query.trim()) return setPicked(Math.min(hits.length - 1, Math.max(0, picked + by)))
    const next = LISTED[LISTED.findIndex(({ id }) => id === last) + by]
    if (next) open(next.id)
  }
  /** Escape leaves a page inside a page first; an open menu or question comes before it. */
  const byEscape = (event: KeyboardEvent): void => {
    const inThis = (event.target as Element).closest('dialog') === box.current!.closest('dialog')
    if (event.key !== 'Escape' || !back.current || !inThis || document.querySelector('[popover=auto]:popover-open')) return
    event.preventDefault()
    back.current()
  }
  useReveal(box, place)
  const page = useRef<HTMLElement>(null)
  useStill(page, place.section)

  const { View } = SECTIONS.find(({ id }) => id === place.section)!
  return (
    // Escape comes here when what had the keyboard is gone (a row that was removed).
    <Dialog keep yields={() => !back.current} name={t('place.settings')} className={styles.dialog} onClose={() => (back.current ?? onClose)()}>
      <div ref={box} className={styles.frame} style={{ '--w': `${width}px`, '--h': `${height}px` } as React.CSSProperties} onKeyDown={byEscape}>
        <nav className={styles.nav} aria-label={t('place.settings')} onKeyDown={byKey}>
          <Field autoFocus icon="search" data-testid="settings-search" aria-label={t('settings.search')} placeholder={t('settings.search')} value={query} onChange={search} onEnter={() => pick(picked)} onEscape={query ? () => search('') : undefined} />
          <div className={styles.list}>
            {query.trim()
              ? hits.length ? hits.map((hit, i) => <Found key={`${hit.section} ${hit.row}`} label={hit.label} page={hit.row ? t(`settings.${hit.section}`) : null} on={i === picked} onClick={() => pick(i)} />) : <p className={styles.none}>{t('settings.no_match')}</p>
              : GROUPS.map((group) => <Group key={group} group={group} current={place.section} onOpen={open} />)}
          </div>
        </nav>
        <SettingsContext value={frame}>
          <main ref={page} key={place.section} className={styles.page}><View /></main>
        </SettingsContext>
        <IconButton icon="x" className={styles.close} tip={t('common.close')} onClick={onClose} />
        <Resize box={box} />
      </div>
    </Dialog>
  )
}

function Group({ group, current, onOpen }: { group: Section['group']; current: string; onOpen: (section: string) => void }) {
  const workspace = useWorkspace()
  const sections = SECTIONS.filter((section) => section.group === group)
  if (!sections.length) return null
  return (
    <div className={styles.group}>
      {group !== 'app' && group !== 'end' && <h3>{t(`settings.group_${group}`)}</h3>}
      {sections.map(({ id, icon }) => {
        const on = id === current
        return <button key={id} type="button" ref={on ? inView : undefined} className={styles.item} data-testid={`settings-${id}`} aria-current={on ? 'page' : undefined} tabIndex={on ? 0 : -1} onClick={() => onOpen(id)}><Icon name={icon} size={16} />{id === 'project' && workspace ? <ProjectName workspace={workspace} /> : <Cut>{t(`settings.${id}`)}</Cut>}</button>
      })}
    </div>
  )
}

const ProjectName = ({ workspace }: { workspace: WorkspaceInfo }) => <Cut>{useWorkspaceName(workspace)}</Cut>

const Found = ({ label, page, on, onClick }: { label: string; page: string | null; on: boolean; onClick: () => void }) => (
  <button type="button" ref={on ? inView : undefined} className={styles.found} data-testid="settings-hit" aria-current={on || undefined} tabIndex={on ? 0 : -1} onClick={onClick}>{label}{page && <small>{page}</small>}</button>
)

/** The chosen page or hit stays in sight, and has the keyboard when the one before had it. */
function inView(button: HTMLButtonElement | null): void {
  if (!button) return
  button.scrollIntoView({ block: 'nearest' })
  if (document.activeElement?.tagName === 'BUTTON' && button.closest('nav')?.contains(document.activeElement)) button.focus()
}

const SHOWN_MS = 1600

/** Scrolls to the wanted row once the page has drawn it, marks it for a moment and puts the keyboard on its control. */
function useReveal(box: React.RefObject<HTMLDivElement | null>, place: Place): void {
  useEffect(() => {
    if (!place.row) return
    let timer = 0
    const show = (): boolean => {
      const row = box.current!.querySelector<HTMLElement>(`[data-setting="${place.row}"]`)
      if (!row) return false
      row.scrollIntoView({ block: 'center' })
      row.dataset.found = ''
      timer = window.setTimeout(() => delete row.dataset.found, SHOWN_MS)
      row.querySelector<HTMLElement>('button, input, textarea, [tabindex="0"]')?.focus({ preventScroll: true })
      return true
    }
    const watcher = new MutationObserver(() => show() && watcher.disconnect())
    if (!show()) watcher.observe(box.current!, { childList: true, subtree: true })
    return () => {
      watcher.disconnect()
      window.clearTimeout(timer)
    }
  }, [box, place])
}
