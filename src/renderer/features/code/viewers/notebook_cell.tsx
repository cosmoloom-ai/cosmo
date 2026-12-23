import { memo, type MouseEvent, type ReactNode, useEffect, useMemo, useRef, useState } from 'react'
import { type Cell, changeCell, type JsonObject, setKind } from '../../../../core/notebook/document'
import { shown } from '../../../../core/notebook/output'
import { IconButton } from '../../../kit/button'
import { cx } from '../../../kit/cx'
import { Markdown } from '../../../kit/markdown'
import { Menu, MenuItem, MenuLine } from '../../../kit/menu'
import { highlight, highlighted, languageNamed, type Line } from '../../../lib/highlight'
import { t, useLocale } from '../../../lib/i18n'
import { CodeField } from '../editor/code_field'
import type { Book } from './notebook_book'
import styles from './notebook.module.css'

/** Of a long text only so many lines are shown; the file has them all. */
const MOST_LINES = 2000

interface NotebookCellProps {
  cell: Cell
  own: Book
  language: string
  readOnly: boolean
  picked: boolean
  edited: boolean
  /** Its place in what is to run; -1: it is not. */
  waits: number
  runs: boolean
  isFirst: boolean
  isLast: boolean
  onPick: () => void
  onEdit: (on: boolean) => void
  onRunAndGo: () => void
  onMove: (by: 1 | -1) => void
  onRemove: () => void
  insert: ReactNode
}

export function NotebookCell({ cell, own, language, readOnly, picked, edited, waits, runs, isFirst, isLast, onPick, onEdit, onRunAndGo, onMove, onRemove, insert }: NotebookCellProps) {
  const { key, kind, source, outputs, execution_count } = cell
  const box = useRef<HTMLDivElement>(null)
  /** Where the code was clicked: the cursor goes there. */
  const [point, setPoint] = useState<{ x: number; y: number } | null>(null)
  useEffect(() => {
    if (picked) box.current?.scrollIntoView({ block: 'nearest' })
  }, [picked])
  const open = (event: MouseEvent): void => {
    if (readOnly || window.getSelection()?.toString()) return
    setPoint({ x: event.clientX, y: event.clientY })
    onEdit(true)
  }
  const change = (text: string): void => own.edit((book) => changeCell(book, key, { source: text }), true)
  const keys = {
    'Mod-Enter': () => (own.run([key]), kind !== 'code' && onEdit(false), true),
    'Shift-Enter': () => (onRunAndGo(), true),
    Escape: () => (onEdit(false), true)
  }
  return (
    <section ref={box} className={styles.cell} data-kind={kind} data-picked={picked || undefined} data-testid="cell" onMouseDown={onPick}>
      {insert}
      <div className={styles.gutter}>
        {kind === 'code' && (
          <>
            <span className={styles.count} data-runs={waits === 0 || undefined}>[{waits >= 0 ? '*' : (execution_count ?? ' ')}]</span>
            <IconButton icon={runs ? 'square' : 'play'} size={24} iconSize={12} className={styles.run} tip={t(runs ? 'nb.interrupt' : 'nb.run')} onClick={() => (runs ? own.interrupt() : own.run([key]))} data-testid="run-cell" />
          </>
        )}
      </div>
      <div className={styles.body}>
        {edited && !readOnly ? (
          <CodeField grow autoFocus={point ?? true} value={source} onChange={change} language={kind === 'code' ? language : 'markdown'} keys={keys} className={styles.editor} name={t('nb.source')} wrap={kind !== 'code'} />
        ) : kind === 'code' ? <div className={styles.code} onClick={open}><Coloured code={source} language={language} /></div>
          : kind === 'raw' ? <pre className={styles.code} onClick={open}>{source}</pre>
          : <div className={styles.markdown} onDoubleClick={open}>{source.trim() ? <Markdown text={source} /> : <p className="dim">{t('nb.empty_markdown')}</p>}</div>}
        {outputs.length > 0 && <Outputs outputs={outputs} />}
      </div>
      {!readOnly && (
        <div className={styles.actions}>
          <IconButton icon="arrow-up" size={24} iconSize={12} tip={t('nb.move_up')} disabled={isFirst} onClick={() => onMove(-1)} />
          <IconButton icon="arrow-down" size={24} iconSize={12} tip={t('nb.move_down')} disabled={isLast} onClick={() => onMove(1)} />
          <Menu align="end" trigger={<IconButton icon="ellipsis" size={24} iconSize={12} tip={t('code.more')} />}>
            {(['code', 'markdown', 'raw'] as const).map((to) => <MenuItem key={to} checked={kind === to} onClick={() => own.edit((book) => setKind(book, key, to))}>{t(`nb.${to}`)}</MenuItem>)}
            <MenuLine />
            <MenuItem icon="trash" danger onClick={onRemove}>{t('nb.delete')}</MenuItem>
          </Menu>
        </div>
      )}
    </section>
  )
}

function Coloured({ code, language }: { code: string; language: string }) {
  const [lines, setLines] = useState<readonly Line[] | undefined>(() => highlighted(code, language))
  useEffect(() => {
    let isCurrent = true
    void highlight(code, languageNamed(language), language).then((next) => isCurrent && setLines(next))
    return () => {
      isCurrent = false
    }
  }, [code, language])
  return <pre>{lines?.map((line, i) => <span key={i}>{i > 0 && '\n'}{line.map((span, j) => <span key={j} className={span.className || undefined}>{span.text}</span>)}</span>) ?? code}{!code && ' '}</pre>
}

const Outputs = memo(({ outputs }: { outputs: readonly JsonObject[] }) => <div className={styles.outputs} data-testid="cell-output">{outputs.map((output, i) => <Output key={i} output={output} />)}</div>)

const Output = memo(({ output }: { output: JsonObject }) => {
  useLocale()
  const it = useMemo(() => shown(output), [output])
  if (!it) return null
  if (it.kind === 'markdown') return <Markdown text={it.text} />
  if (it.kind === 'image') return <img src={it.src} alt="" />
  const lines = it.text.replace(/\n$/, '').split('\n')
  return <pre className={cx(styles.text)} data-error={it.error || undefined}>{lines.length > MOST_LINES ? `${lines.slice(0, MOST_LINES).join('\n')}\n… ${t('nb.more_lines', { n: lines.length - MOST_LINES })}` : lines.join('\n')}</pre>
})
