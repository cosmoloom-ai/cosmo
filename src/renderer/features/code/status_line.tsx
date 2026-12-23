import { type ReactNode, useContext, useEffect, useRef, useState } from 'react'
import type { EditorSettings } from '../../../core/editor_settings'
import type { BlameInfo } from '../../../shared/files'
import { Icon } from '../../kit/icon'
import { Field } from '../../kit/field'
import { Menu, MenuItem } from '../../kit/menu'
import { attempt, toast } from '../../kit/toasts'
import { ago, t } from '../../lib/i18n'
import { api } from '../../lib/ipc'
import { type Doc, OnSide, useCursor, useDocInfo } from './doc'
import { showLine, useGoToLine } from './editor/go_to_line'
import styles from './file_view.module.css'

/** git is asked when the cursor has been on a line this long. */
const BLAME_MS = 300

type Blamed = BlameInfo | 'uncommitted' | null

/** Who wrote the line with the cursor; null while the text is not saved, for git knows only what is on the disk. */
function useBlame(doc: Doc, line: number, on: boolean): Blamed | undefined {
  const { path, unsaved } = useDocInfo(doc)
  const [found, setFound] = useState<{ of: string; blame: Blamed } | null>(null)
  const of = on && !unsaved ? `${path}:${line}` : null
  useEffect(() => {
    if (!of) return
    let isCurrent = true
    const timer = window.setTimeout(() => void api.files.blame(doc.root, path, line).then((blame) => isCurrent && setFound({ of, blame }), () => {}), BLAME_MS)
    return () => {
      isCurrent = false
      window.clearTimeout(timer)
    }
  }, [doc, path, line, of])
  return found && found.of === of ? found.blame : undefined
}

function Blame({ doc, line, on }: { doc: Doc; line: number; on: boolean }) {
  const blame = useBlame(doc, line, on)
  if (!blame) return null
  if (blame === 'uncommitted') return <span className={styles.blame} data-testid="blame"><Icon name="git-commit-horizontal" size={12} /><span className="cut">{t('code.blame_uncommitted')}</span></span>
  const copy = async (): Promise<void> => {
    await navigator.clipboard.writeText(blame.sha)
    toast({ title: t('code.sha_copied'), tone: 'ok' })
  }
  return (
    <button type="button" className={styles.blame} data-tip={`${blame.sha.slice(0, 10)}  ${blame.summary}`} onClick={copy} data-testid="blame">
      <Icon name="git-commit-horizontal" size={12} /><span className="cut">{blame.author}, {ago(blame.time)} · {blame.summary}</span>
    </button>
  )
}

/** `12` or `12:4`. */
const placeIn = (text: string): [line: number, column: number] | null => {
  const [, line, column] = /^\s*(\d+)(?:\s*[:,]\s*(\d+))?\s*$/.exec(text) ?? []
  return line ? [Number(line), Number(column ?? 1)] : null
}

function GoToLine({ doc }: { doc: Doc }) {
  const { line, column, selected } = useCursor(doc)
  const [text, setText] = useState('')
  const button = useRef<HTMLButtonElement>(null)
  const form = useRef<HTMLDivElement>(null)
  const { side } = useContext(OnSide)
  const asked = useGoToLine((state) => state.doc === doc && state.side === side)
  useEffect(() => {
    if (!asked) return
    useGoToLine.setState({ doc: null })
    button.current?.click()
  }, [asked])
  const go = (): void => {
    const place = placeIn(text)
    if (!place) return
    form.current?.closest<HTMLElement>('[popover]')?.hidePopover()
    showLine(doc, ...place)
    doc.view?.focus()
  }
  return (
    <Menu
      role="dialog" side="top" align="end" onOpenChange={() => setText('')}
      trigger={<button ref={button} type="button" className={styles.status} data-tip={t('code.go_to_line')} data-testid="cursor">{selected ? t('code.selected', { n: selected }) : t('code.ln_col', { ln: line, col: column })}</button>}
    >
      <div ref={form} className={styles.goTo}><Field small data-go-to-line value={text} onChange={setText} onEnter={go} placeholder={t('code.go_to_line_hint', { n: doc.state?.doc.lines ?? 1 })} aria-label={t('code.go_to_line')} invalid={text !== '' && !placeIn(text)} /></div>
    </Menu>
  )
}

/** Under the text: who wrote this line, where the keyboard is, and how the file ends its lines. */
export function StatusLine({ doc, settings, children }: { doc: Doc; settings: Readonly<EditorSettings>; children?: ReactNode }) {
  const { disk, opened } = useDocInfo(doc)
  const { line } = useCursor(doc)
  if (!disk || opened?.kind !== 'text') return null
  const setWrap = (): void => void attempt(() => api.editorSettings.set({ word_wrap: !settings.word_wrap }))
  const isPaused = disk.held === 'changed' || disk.held === 'gone' || disk.held === 'failed'
  return (
    <footer className={styles.statusLine}>
      {isPaused ? <span className={styles.paused}>{t('code.autosave_paused')}</span> : children || <Blame doc={doc} line={line} on={settings.inline_blame} />}
      <span className="grow" />
      <GoToLine doc={doc} />
      <Menu side="top" align="end" trigger={<button type="button" className={styles.status} disabled={opened.readOnly} data-tip={t('code.eol')}>{disk.eol.toUpperCase()}</button>}>
        {(['lf', 'crlf'] as const).map((eol) => <MenuItem key={eol} checked={disk.eol === eol} hint={t(`code.eol_${eol}`)} onClick={() => void attempt(() => doc.setEol(eol))}>{eol.toUpperCase()}</MenuItem>)}
      </Menu>
      <button type="button" className={styles.status} aria-pressed={settings.word_wrap} data-tip={t('code.word_wrap')} onClick={setWrap}>{t('code.wrap')}</button>
    </footer>
  )
}
