import { type KeyboardEvent, type ReactNode, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { type CellKind, deleteCell, insertCell, languageOf, moveCell, newCell } from '../../../../core/notebook/document'
import { Button, IconButton } from '../../../kit/button'
import { Icon } from '../../../kit/icon'
import { Select } from '../../../kit/menu'
import { WorkingDots } from '../../../kit/status'
import { Empty } from '../../../kit/text'
import { attempt } from '../../../kit/toasts'
import { t } from '../../../lib/i18n'
import { type Doc, useDocInfo } from '../doc'
import { type Book, type BookState, bookOf } from './notebook_book'
import { NotebookCell } from './notebook_cell'
import styles from './notebook.module.css'

/** A notebook: its cells to read, change and run. */
export function NotebookView({ doc, bar, banner }: { doc: Doc; bar: (tools?: ReactNode) => ReactNode; banner: ReactNode }) {
  const own = bookOf(doc)
  const state = useSyncExternalStore(own.onChange, () => own.state)
  const { opened } = useDocInfo(doc)
  const readOnly = opened?.kind === 'text' && opened.readOnly
  const [picked, setPicked] = useState<number | null>(null)
  const [edited, setEdited] = useState<number | null>(null)
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => void attempt(() => own.loadPythons()), [own])
  const { book, queue, kernel } = state
  if (!book) return <>{bar()}{banner}<Empty icon="notebook" title={t('nb.unreadable')} hint={t('nb.unreadable_hint')} /></>

  const { cells } = book
  const at = cells.findIndex(({ key }) => key === picked)
  const focusPicked = (): void => box.current?.focus()
  const insert = (place: number, kind: CellKind): void => {
    const cell = newCell(book, kind)
    own.edit((now) => insertCell(now, place, cell))
    setPicked(cell.key)
    setEdited(cell.key)
  }
  /** Runs a cell and goes on to the next, or to a new one after the last. */
  const runAndGo = (key: number): void => {
    const place = cells.findIndex((cell) => cell.key === key)
    own.run([key])
    const next = cells[place + 1]
    if (!next) return insert(cells.length, 'code')
    setPicked(next.key)
    setEdited(null)
    focusPicked()
  }
  const remove = (key: number): void => {
    const place = cells.findIndex((cell) => cell.key === key)
    own.edit((now) => deleteCell(now, key))
    setPicked((cells[place + 1] ?? cells[place - 1])?.key ?? null)
    setEdited(null)
    focusPicked()
  }
  const byKey = (event: KeyboardEvent): void => {
    if (event.target !== event.currentTarget || event.nativeEvent.isComposing) return
    const cell = cells[at]
    const mod = event.metaKey || event.ctrlKey
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') setPicked(cells[Math.min(cells.length - 1, Math.max(0, at + (event.key === 'ArrowDown' ? 1 : -1)))]?.key ?? null)
    else if (!cell) return
    else if (event.key === 'Enter' && mod) own.run([cell.key])
    else if (event.key === 'Enter' && event.shiftKey) runAndGo(cell.key)
    else if (event.key === 'Enter' && !readOnly) setEdited(cell.key)
    else return
    event.preventDefault()
    event.stopPropagation()
  }
  return (
    <>
      {bar(<Tools own={own} state={state} isRunning={queue.length > 0} onRunAll={() => own.run(cells.map(({ key }) => key))} />)}
      {banner}
      <Notices own={own} state={state} />
      <div ref={box} className={styles.scroll} tabIndex={0} onKeyDown={byKey} data-testid="notebook">
        <div className={styles.cells}>
          {cells.map((cell, i) => (
            <NotebookCell
              key={cell.key} cell={cell} own={own} language={languageOf(book)} readOnly={readOnly} picked={cell.key === picked} edited={cell.key === edited} waits={queue.indexOf(cell.key)} runs={queue[0] === cell.key && kernel !== 'off'}
              onPick={() => setPicked(cell.key)} onEdit={(on) => { setPicked(cell.key); setEdited(on ? cell.key : null); if (!on) focusPicked() }} onRunAndGo={() => runAndGo(cell.key)}
              onMove={(by) => own.edit((now) => moveCell(now, cell.key, i + by))} onRemove={() => remove(cell.key)} isFirst={i === 0} isLast={i === cells.length - 1}
              insert={!readOnly && <Insert onInsert={(kind) => insert(i, kind)} />}
            />
          ))}
          {cells.length === 0 && <Empty icon="notebook" title={t('nb.empty')} />}
          {!readOnly && <div className={styles.add}><Button small kind="ghost" icon="plus" onClick={() => insert(cells.length, 'code')}>{t('nb.code')}</Button><Button small kind="ghost" icon="plus" onClick={() => insert(cells.length, 'markdown')}>{t('nb.markdown')}</Button></div>}
        </div>
      </div>
    </>
  )
}

/** Between two cells, on hover: a new one goes here. */
const Insert = ({ onInsert }: { onInsert: (kind: CellKind) => void }) => (
  <div className={styles.insert}><button type="button" onClick={() => onInsert('code')}><Icon name="plus" size={11} />{t('nb.code')}</button><button type="button" onClick={() => onInsert('markdown')}><Icon name="plus" size={11} />{t('nb.markdown')}</button></div>
)

function Tools({ own, state: { kernel, pythons, python, book }, isRunning, onRunAll }: { own: Book; state: BookState; isRunning: boolean; onRunAll: () => void }) {
  const says = t(`nb.kernel_${kernel}`)
  const hasOutputs = book!.cells.some(({ outputs }) => outputs.length > 0)
  return (
    <div className={styles.tools}>
      <span className={styles.kernel} data-state={kernel} data-wide={kernel === 'off' || kernel === 'idle' || undefined} role="status" aria-label={says} data-tip={says} data-testid="kernel-state">{(kernel === 'busy' || kernel === 'starting') && <WorkingDots />}<span data-wide>{says}</span></span>
      {pythons && pythons.length > 0 ? <Select bare name={t('nb.python')} value={python} options={pythons.map(({ label, program }) => ({ value: label, label, hint: program }))} onChange={(label) => void own.choosePython(label)} className={styles.python} /> : pythons && <span className="dim">{t('nb.no_python_short')}</span>}
      {isRunning ? <Button small icon="square" aria-label={t('nb.interrupt')} onClick={() => own.interrupt()}><span data-wide>{t('nb.interrupt')}</span></Button> : <Button small icon="play" aria-label={t('nb.run_all')} tip={t('nb.run_all')} onClick={onRunAll}><span data-wide>{t('nb.run_all')}</span></Button>}
      <IconButton icon="rotate-ccw" size={26} iconSize={13} tip={t('nb.restart')} disabled={kernel === 'off'} onClick={() => void own.restart()} />
      <IconButton icon="eraser" size={26} iconSize={13} tip={t('nb.clear_outputs')} disabled={!hasOutputs || isRunning} onClick={() => own.clear()} />
    </div>
  )
}

function Notices({ own, state: { notice, python, installing } }: { own: Book; state: BookState }) {
  if (!notice) return null
  const tone = notice.kind === 'said' ? notice.tone : 'wait'
  return (
    <div className={styles.notice} data-tone={tone} role={tone === 'err' ? 'alert' : 'status'} data-testid="notebook-notice">
      <p>{notice.kind === 'trust' ? t('nb.trust', { python: python ?? 'Python' }) : notice.kind === 'missing' ? t('nb.missing', { python: python ?? 'Python' }) : notice.text}</p>
      {notice.kind === 'trust' && <Button small kind="primary" onClick={() => own.trust()}>{t('nb.trust_run')}</Button>}
      {notice.kind === 'missing' && <Button small disabled={installing} onClick={() => void own.install()}>{t(installing ? 'nb.installing' : 'nb.install')}</Button>}
      <IconButton icon="x" size={26} iconSize={13} tip={t('nb.dismiss')} onClick={() => own.dismiss()} />
    </div>
  )
}
