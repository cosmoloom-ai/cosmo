import { type KeyboardEvent, type MouseEvent, useEffect, useRef, useState } from 'react'
import type { DiagramInfo, DiagramRef } from '../../../../shared/diagrams'
import { IconButton } from '../../../kit/button'
import { Field } from '../../../kit/field'
import { Icon } from '../../../kit/icon'
import { Menu, MenuItem, MenuLine } from '../../../kit/menu'
import { attempt } from '../../../kit/toasts'
import { MAC } from '../../../lib/commands'
import { ago, t } from '../../../lib/i18n'
import { api } from '../../../lib/ipc'
import { goTo } from '../../../lib/nav'
import { currentTheme, onTheme } from '../../../lib/theme'
import { deleteDiagram, duplicateDiagram } from '../files'
import { kindIcon } from '../looks'
import styles from './gallery.module.css'
import { knownPicture, wantPicture } from './thumbnails'

/** The drawing, small. It is made when the card comes into view. */
function Picture({ at, info }: { at: DiagramRef; info: DiagramInfo }) {
  const box = useRef<HTMLDivElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const [picture, setPicture] = useState<ImageBitmap | null>(() => knownPicture(at, info.version) ?? null)
  const [theme, setTheme] = useState(currentTheme)
  const { root, key } = at
  useEffect(() => onTheme(() => setTheme(currentTheme())), [])
  useEffect(() => {
    if (info.error || !info.boxes) return
    const known = knownPicture({ root, key }, info.version)
    if (known !== undefined) return setPicture(known)
    let giveUp: (() => void) | null = null
    const observer = new IntersectionObserver(([entry]) => {
      giveUp?.()
      giveUp = entry!.isIntersecting ? wantPicture({ root, key }, info.version, setPicture) : null
    }, { rootMargin: '200px' })
    observer.observe(box.current!)
    return () => {
      observer.disconnect()
      giveUp?.()
    }
  }, [root, key, info.version, info.error, info.boxes, theme])
  useEffect(() => {
    const ctx = canvas.current?.getContext('2d')
    if (!ctx || !picture?.width) return
    Object.assign(ctx.canvas, { width: picture.width, height: picture.height })
    ctx.drawImage(picture, 0, 0)
  }, [picture])
  return (
    <div ref={box} data-wave className={styles.picture}>
      {picture ? <canvas ref={canvas} aria-hidden /> : (info.error || !info.boxes) && <Icon name={info.error ? 'circle-alert' : kindIcon(info.kind)} size={24} />}
    </div>
  )
}

interface CardProps {
  root: string
  info: DiagramInfo
  onMenu: (event: MouseEvent, info: DiagramInfo) => void
  isRenamed: boolean
  onRename: (key: string | null) => void
}

export function Card({ root, info, onMenu, isRenamed, onRename }: CardProps) {
  const at = { root, key: info.key }
  const open = (): void => goTo({ place: 'design', view: 'diagrams', item: info.key })
  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key === 'F2') onRename(info.key)
    else if (event.key === 'Delete' || (event.key === 'Backspace' && !event.repeat)) void deleteDiagram(at, info.title)
    else if ((MAC ? event.metaKey : event.ctrlKey) && event.key.toLowerCase() === 'd') void duplicateDiagram(at)
    else return
    event.preventDefault()
  }
  return (
    <div className={styles.card} data-testid="diagram-card" data-key={info.key} onContextMenu={(event) => onMenu(event, info)}>
      <button type="button" className={styles.open} aria-label={info.title || t('diagrams.untitled')} data-card onClick={open} onKeyDown={onKeyDown}>
        <Picture at={at} info={info} />
        {!isRenamed && <span className={styles.name}><span className="cut" data-tip={info.title} data-tip-when="cut">{info.title || t('diagrams.untitled')}</span>{info.news && <span className={styles.news} data-tip={t('diagrams.news')} aria-label={t('diagrams.news')} />}{info.faults > 0 && <Icon name="circle-alert" size={13} />}</span>}
      </button>
      {isRenamed && <Rename at={at} info={info} onDone={() => onRename(null)} />}
      {info.error
        ? <div className={styles.about} data-tone="err"><span className="cut" data-tip={info.error} data-tip-when="cut">{t('diagrams.open_failed')}</span></div>
        : <div className={styles.about}><Icon name={kindIcon(info.kind)} size={12} /><span className="cut">{t('diagrams.kind_ago', { kind: t(`dkind.${info.kind}`), ago: ago(info.changed) })}</span></div>}
      <Menu align="end" trigger={<IconButton icon="ellipsis" size={26} className={styles.more} tip={t('diagrams.more')} />}><CardMenu root={root} info={info} onRename={onRename} /></Menu>
    </div>
  )
}

export function CardMenu({ root, info, onRename }: { root: string; info: DiagramInfo; onRename: (key: string) => void }) {
  const at = { root, key: info.key }
  return (
    <>
      {!info.error && <MenuItem icon="pencil" trail="F2" onClick={() => onRename(info.key)}>{t('diagrams.rename')}</MenuItem>}
      {!info.error && <MenuItem icon="copy" trail={MAC ? '⌘D' : 'Ctrl D'} onClick={() => void duplicateDiagram(at)}>{t('diagrams.duplicate')}</MenuItem>}
      <MenuItem icon="folder-open" onClick={() => void attempt(() => api.diagrams.reveal(at))}>{t('diagrams.show_file')}</MenuItem>
      <MenuLine />
      <MenuItem icon="trash" danger onClick={() => void deleteDiagram(at, info.title)}>{t('common.delete')}</MenuItem>
    </>
  )
}

function Rename({ at, info, onDone }: { at: DiagramRef; info: DiagramInfo; onDone: () => void }) {
  const [title, setTitle] = useState(info.title)
  const isDone = useRef(false)
  const finish = async (keep: boolean): Promise<void> => {
    if (isDone.current) return
    isDone.current = true
    if (keep && title.trim() && title.trim() !== info.title) await attempt(() => api.diagrams.rename(at, title.trim()))
    onDone()
  }
  return <Field autoFocus small className={styles.rename} value={title} onChange={setTitle} onFocus={(event) => event.currentTarget.select()} onEnter={() => void finish(true)} onEscape={() => void finish(false)} onBlur={() => void finish(true)} aria-label={t('diagrams.f_title')} data-testid="diagram-rename" />
}
