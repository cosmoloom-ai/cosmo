import { type KeyboardEvent, type MouseEvent, type ReactNode, useEffect, useLayoutEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { create } from 'zustand'
import { t, useLocale } from '../lib/i18n'
import { Button, IconButton } from './button'
import { useTopDialog } from './dialog'
import { Icon } from './icon'
import { useShift } from './glide'
import { useLeave } from './leave'
import { liftOver } from './toast_lift'
import styles from './toasts.module.css'

export interface Toast {
  /** The same id replaces the toast that is there. */
  id: string
  title: string
  detail?: string
  /** More than words, under them: what an agent asks, with the ways to answer. */
  body?: ReactNode
  /** Keys pressed while the toast has the keyboard. */
  onKeyDown?: (event: KeyboardEvent) => void
  tone?: 'info' | 'ok' | 'err'
  /** Instead of the tone's icon: an agent's logo. */
  lead?: ReactNode
  /** Milliseconds it stays; it waits while the pointer is on it. `null` stays until closed. */
  stay?: number | null
  onClick?: () => void
  actions?: { label: string; run: () => void }[]
}
export type ToastPlace = 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right'

const STAY_MS = 5000
const MOST = 4
/** Whoever clicks this soon after it came meant what was there before. */
const SETTLE_MS = 500
const useToasts = create<{ list: readonly Toast[] }>(() => ({ list: [] }))

export function toast(next: Omit<Toast, 'id'> & { id?: string }): void {
  const made: Toast = { id: next.id ?? crypto.randomUUID(), ...next }
  useToasts.setState(({ list }) => ({ list: [...list.filter((old) => old.id !== made.id), made].slice(-MOST) }))
}
/** Is something said right now? */
export const useAnyToast = (): boolean => useToasts(({ list }) => list.length > 0)
export const dismissToast = (id: string): void => useToasts.setState(({ list }) => ({ list: list.filter((old) => old.id !== id) }))

/** Runs something the user asked for and says why when it fails. */
export async function attempt<T>(work: () => Promise<T>, title = t('common.failed')): Promise<T | undefined> {
  try {
    return await work()
  } catch (error) {
    toast({ title, detail: (error as Error).message, tone: 'err', stay: 10_000 })
    return undefined
  }
}

const ICONS = { info: ['info', 'var(--fg3)'], ok: ['circle-check', 'var(--done)'], err: ['circle-x', 'var(--err)'] } as const

function ToastCard({ toast: { id, title, detail, body, tone = 'info', lead, stay = STAY_MS, onClick, onKeyDown, actions } }: { toast: Toast }) {
  const card = useLeave<HTMLDivElement>()
  useEffect(() => {
    if (stay === null) return
    let timer = 0
    const wait = (): void => {
      timer = window.setTimeout(() => (card.current?.matches(':hover, :focus-within') ? wait() : dismissToast(id)), stay)
    }
    wait()
    return () => window.clearTimeout(timer)
  }, [card, id, stay, title, detail])
  // What it shows was made once: a change of the language makes it again.
  const locale = useLocale()
  const [came] = useState(() => performance.now())
  const early = (event: MouseEvent): void => {
    if (performance.now() - came < SETTLE_MS) event.stopPropagation()
  }
  const [icon, color] = ICONS[tone]
  const act = (run: () => void): void => {
    dismissToast(id)
    run()
  }
  return (
    <div ref={card} role={tone === 'err' ? 'alert' : 'status'} className={styles.toast} data-clickable={onClick ? '' : undefined} tabIndex={onKeyDown ? 0 : undefined} onKeyDown={onKeyDown} onClickCapture={early} onClick={onClick && (() => act(onClick))}>
      <span className={styles.lead}>{lead ?? <Icon name={icon} color={color} size={16} />}</span>
      <div className={styles.text}>
        <div className={styles.title}>{title}</div>
        {detail && <div className={styles.detail}>{detail}</div>}
        {body && <div key={locale} className={styles.body} onClick={(event) => event.stopPropagation()}>{body}</div>}
        {actions && <div className={styles.actions}>{actions.map(({ label, run }) => <Button key={label} small onClick={(event) => { event.stopPropagation(); act(run) }}>{label}</Button>)}</div>}
      </div>
      <IconButton icon="x" size={20} iconSize={12} tip={t('common.close')} onClick={(event) => { event.stopPropagation(); dismissToast(id) }} />
    </div>
  )
}

/** Over everything, and inside the dialog on top: the browser lets nobody press what is outside of that. */
export function Toasts({ place }: { place: ToastPlace }) {
  const list = useToasts((state) => state.list)
  const dialog = useTopDialog()
  const [stack] = useState(() => Object.assign(document.createElement('div'), { popover: 'manual', className: styles.stack }))
  useLayoutEffect(() => {
    // One that closes right after it opened is gone by now, and the browser shows nothing that is in no page. It is told next.
    const top = dialog?.isConnected ? dialog : undefined
    ;(top ?? document.body).append(stack)
    stack.showPopover()
    liftOver(top)
    return () => stack.remove()
  }, [dialog, stack])
  useLayoutEffect(() => {
    stack.dataset.at = place
  }, [place, stack])
  useShift(stack)
  return createPortal(list.map((item) => <ToastCard key={item.id} toast={item} />), stack)
}
