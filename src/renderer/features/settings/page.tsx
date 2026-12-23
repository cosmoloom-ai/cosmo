import { createContext, type ReactNode, use, useEffect, useRef } from 'react'
import { IconButton } from '../../kit/button'
import { t } from '../../lib/i18n'
import styles from './settings.module.css'

interface SettingsFrame {
  /** The page on screen. */
  section: string
  /** Shows another page, at one of its rows. */
  open: (section: string, row?: string) => void
  /** What Escape does while a page inside a page is open. */
  setBack: (back: (() => void) | null) => void
}
export const SettingsContext = createContext<SettingsFrame>({ section: '', open: () => {}, setBack: () => {} })
export const useSettings = (): SettingsFrame => use(SettingsContext)

/** As a `ref`: brings what opens inside a page into sight whole, a form at the end of the page too. */
export function inSight(element: HTMLElement | null): void {
  // It returns a promise, which React would take for what cleans up.
  void element?.scrollIntoView({ block: 'nearest' })
}

interface PageProps {
  /** Without one, the name of the page in the list at the left. */
  title?: string
  /** For a page inside a page (one agent, one server): how to go back to it. Its arrow and Escape do this. */
  onBack?: () => void
  /** At the right of the title. */
  controls?: ReactNode
  /** What the page is for, when its name does not say it. */
  intro?: ReactNode
  children: ReactNode
}

/** A page of the settings: its title, and groups of rows that scroll under it. */
export function SettingsPage({ title, onBack, controls, intro, children }: PageProps) {
  const { section, setBack } = useSettings()
  const back = useRef(onBack)
  useEffect(() => {
    back.current = onBack
  })
  const inside = onBack !== undefined
  useEffect(() => {
    if (!inside) return
    setBack(() => back.current?.())
    return () => setBack(null)
  }, [inside, setBack])
  return (
    <>
      <header className={styles.head}>
        {onBack && <IconButton icon="arrow-left" tip={t('settings.back')} onClick={onBack} />}
        <h2 className="cut">{title ?? t(`settings.${section}`)}</h2>
        {controls}
      </header>
      {/* A page inside a page starts at its top. */}
      <div key={String(inside)} className={styles.scroll}>
        <div className={styles.column}>
          {intro && <p className={styles.intro}>{intro}</p>}
          {children}
        </div>
      </div>
    </>
  )
}
