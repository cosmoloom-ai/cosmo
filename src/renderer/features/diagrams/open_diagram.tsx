import { type ReactNode, type RefObject, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { Difference } from '../../../core/diagrams/drift'
import { Kind } from '../../../core/diagrams/kinds'
import { Diagram, type Pos } from '../../../core/diagrams/model'
import type { DiagramNote } from '../../../shared/diagrams'
import { PageHead } from '../../app/page_head'
import { Button, IconButton } from '../../kit/button'
import { Field } from '../../kit/field'
import { Icon } from '../../kit/icon'
import { Menu, MenuItem, MenuLine, useContextMenu } from '../../kit/menu'
import { Busy } from '../../kit/status'
import { Empty } from '../../kit/text'
import { attempt } from '../../kit/toasts'
import { t } from '../../lib/i18n'
import { api, live, useLive } from '../../lib/ipc'
import { goTo } from '../../lib/nav'
import { setPrefs, usePrefs } from '../../lib/prefs'
import { AskBar } from './canvas/ask_bar'
import { Banners } from './canvas/banners'
import { Bottom } from './canvas/bottom'
import { Canvas, type Tools } from './canvas/canvas'
import styles from './canvas/canvas.module.css'
import { KeysDialog } from './canvas/keys_dialog'
import { LabelEditor } from './canvas/label_editor'
import { CanvasMenu, ExportMenu } from './canvas/menus'
import { NoteDialog } from './canvas/note_dialog'
import { SourceDialog } from './canvas/source_dialog'
import { Toolbar } from './canvas/toolbar'
import * as actions from './editor/actions'
import { type Editor, editorOf } from './editor/editor'
import { PopOutItem } from '../pop_outs/elsewhere'
import { deleteDiagram, duplicateDiagram } from './files'
import { buildIt, compareIt } from './inspector/code_part'
import { Inspector } from './inspector/inspector'
import { KindIcon } from './looks'
import { problemsOf } from './model/problems'
import { rectToScreen } from './model/view'
import own from './open_diagram.module.css'
import { useIconPacks } from './packs'

const NO_NOTES: readonly DiagramNote[] = []
const toGallery = (): void => goTo({ place: 'design', view: 'diagrams' })

type Asked = { kind: 'source' } | { kind: 'keys' } | { kind: 'note'; on: string | null; note: DiagramNote | null }

const NONE: readonly Difference[] = []

/** Canvases narrower than this show the panel only for what is selected, or when it is asked for. */
const WIDE = 860
function useIsWide(element: RefObject<HTMLElement | null>, isThere: boolean): boolean {
  const [isWide, setIsWide] = useState(true)
  useLayoutEffect(() => {
    if (!element.current) return
    setIsWide(element.current.clientWidth >= WIDE)
    const observer = new ResizeObserver(([entry]) => setIsWide(entry!.contentRect.width >= WIDE))
    observer.observe(element.current)
    return () => observer.disconnect()
  }, [element, isThere])
  return isWide
}

/** A diagram on its canvas, with everything that belongs to it. */
export function OpenDiagram({ root, item }: { root: string; item: string }) {
  const editor = useMemo(() => editorOf({ root, key: item }), [root, item])
  useEffect(() => editor.open(), [editor])
  const state = editor.use()
  const { doc, status, error, nodes, edges, key } = state
  useEffect(() => {
    if (key !== item) goTo({ place: 'design', view: 'diagrams', item: key })
  }, [key, item])
  const notes = useLive(live.diagrams.notes, editor.ref) ?? NO_NOTES
  const [tools, setTools] = useState<Tools | null>(null)
  const [asked, setAsked] = useState<Asked | null>(null)
  const wantsDetails = usePrefs((prefs) => prefs.diagram_details)
  const [isAbout, setIsAbout] = useState(false)
  const stage = useRef<HTMLDivElement>(null)
  const isWide = useIsWide(stage, doc !== null)
  const details = wantsDetails && (isWide || isAbout || nodes.length + edges.length > 0)
  const width = usePrefs((prefs) => prefs.diagram_details_width)
  const addButton = useRef<HTMLButtonElement>(null)
  const askField = useRef<HTMLTextAreaElement>(null)
  const [side, setSide] = useState<'left' | 'right'>('right')
  const [left, right] = [details && side === 'left' ? width + 88 : 72, details && side === 'right' ? width + 32 : 16]
  const room = useMemo(() => ({ left, top: 24, right, bottom: 80 }), [left, right])
  const ready = useCallback((next: Tools | null) => setTools(next), [])
  // In a narrow window the panel comes with a selection and must not cover it; in a wide one it has its own place. It stays on its side while things are moved.
  useLayoutEffect(() => {
    const area = tools?.board.areaOf(nodes, edges)
    if (!tools || !area || isWide) return setSide('right')
    const { view, size } = tools.board.stage
    const r = rectToScreen(view, area)
    setSide(r.x + r.w > size.w - width - 32 && r.x > width + 88 ? 'left' : 'right')
  }, [tools, nodes, edges, width, isWide])
  const [menu, openMenu] = useContextMenu<Pos>((at) => tools && <CanvasMenu tools={tools} state={editor.state} at={at} onNote={(on) => setAsked({ kind: 'note', on, note: null })} />)
  const packs = useIconPacks()
  const problems = useMemo(() => (doc ? problemsOf(doc).length : 0), [doc])
  const drift = useLive(live.diagrams.drift, editor.ref) ?? NONE

  const back = <IconButton icon="arrow-left" tip={t('diagrams.all')} data-testid="diagram-back" onClick={toGallery} />
  if (!doc) {
    return (
      <>
        <PageHead>{back}<b className="cut">{item.slice(item.lastIndexOf('/') + 1)}</b></PageHead>
        {status === 'broken' ? (
          <Empty icon="circle-alert" title={t('diagrams.open_failed')} hint={error ?? undefined}><Button onClick={() => void attempt(() => api.diagrams.reveal(editor.ref))}>{t('diagrams.show_file')}</Button></Empty>
        ) : status === 'gone' ? <Empty icon="file-x" title={t('diagrams.gone')}><Button onClick={toGallery}>{t('diagrams.all')}</Button></Empty> : <div className={own.wait}><Busy>{t('diagrams.opening')}</Busy></div>}
      </>
    )
  }
  const toggleDetails = (): void => {
    setIsAbout(!details)
    void setPrefs({ diagram_details: !details })
  }
  const selection = [...nodes, ...edges]
  return (
    <>
      <PageHead controls={
        <>
          <Menu align="end" trigger={<Button kind="ghost" icon="share" data-testid="diagram-export">{t('diagrams.export')}</Button>}>{tools && <ExportMenu tools={tools} doc={doc} hasSelection={nodes.length > 0} />}</Menu>
          <IconButton icon="panel-right" tip={t('diagrams.with_key', { name: t('diagrams.inspector'), key: 'I' })} pressed={details} data-testid="diagram-details" onClick={toggleDetails} />
          <Menu align="end" trigger={<IconButton icon="ellipsis" tip={t('diagrams.more')} data-testid="diagram-more" />}>{tools && <More tools={tools} editor={editor} doc={doc} drift={drift} packs={packs.menu} onAsk={setAsked} />}</Menu>
        </>
      }>
        {back}
        <Title value={doc.title} onChange={(title) => editor.change((d) => void (d.title = title))} />
        <span className={own.kind}><KindIcon kind={doc.kind} size={13} /><span className="cut">{t(`dkind.${Diagram.kind(doc)}`)}</span></span>
        {problems > 0 && (
          <button type="button" className={own.problems} data-testid="diagram-problem-count" onClick={() => { editor.select([]); if (!details) toggleDetails() }}><Icon name="circle-alert" size={13} />{t(problems === 1 ? 'diagrams.problem_one' : 'diagrams.problems', { n: problems })}</button>
        )}
        {drift.length > 0 && (
          <button type="button" className={own.problems} data-testid="diagram-drift-count" onClick={() => { editor.select([]); if (!details) toggleDetails() }}><Icon name="git-compare" size={13} />{t(drift.length === 1 ? 'diagrams.drift_one' : 'diagrams.drift_n', { n: drift.length })}</button>
        )}
      </PageHead>
      <div ref={stage} className={styles.stage} style={{ ['--right' as string]: `${right}px`, ['--left' as string]: `${left}px` }}>
        <Canvas
          editor={editor} notes={notes} room={room} onReady={ready} label={selection.length ? t('diagrams.canvas_selected', { title: doc.title, names: actions.namesOf(doc, selection) }) : doc.title}
          onMenu={(event) => {
            if (!tools) return
            const box = event.currentTarget.getBoundingClientRect()
            openMenu(event, tools.board.toWorld({ x: event.clientX - box.left, y: event.clientY - box.top }))
          }}
          host={{
            newNote: (on) => { editor.setTool('select'); setAsked({ kind: 'note', on, note: null }) },
            openNote: (id) => setAsked({ kind: 'note', on: null, note: notes.find((note) => note.id === id) ?? null }),
            palette: () => addButton.current?.click(), inspector: toggleDetails, ask: () => askField.current?.focus(), keys: () => setAsked({ kind: 'keys' }),
            escape: () => {
              if (details) toggleDetails()
              return details
            }
          }}
        >
          {tools && (
            <>
              {state.editing && <LabelEditor key={state.editing} tools={tools} doc={doc} id={state.editing} />}
              {!doc.nodes.length && <div className={styles.start}><strong>{t('diagrams.start_title')}</strong><small>{t(doc.kind === 'uml-sequence' ? 'diagrams.start_sequence' : 'diagrams.start_hint')}</small></div>}
              <Toolbar tools={tools} doc={doc} tool={state.tool} add={addButton} />
              <Banners tools={tools} state={state} />
              <Bottom tools={tools} canUndo={state.canUndo} canRedo={state.canRedo}><AskBar key={key} root={root} editor={editor} doc={doc} focus={selection} notes={notes} field={askField} /></Bottom>
              {details && <Inspector board={tools.board} doc={doc} nodes={nodes} edges={edges} side={side} notes={notes} onNote={(note) => setAsked({ kind: 'note', on: null, note })} onClose={toggleDetails} />}
            </>
          )}
        </Canvas>
        <span role="status" className={own.hidden}>{selection.length > 0 && actions.namesOf(doc, selection)}</span>
      </div>
      {menu}
      {packs.question}
      <Dialogs asked={asked} editor={editor} doc={doc} onClose={() => setAsked(null)} />
    </>
  )
}

function Dialogs({ asked, editor, doc, onClose }: { asked: Asked | null; editor: Editor; doc: Diagram; onClose: () => void }): ReactNode {
  switch (asked?.kind) {
    case 'source':
      return <SourceDialog editor={editor} doc={doc} onClose={onClose} />
    case 'keys':
      return <KeysDialog onClose={onClose} />
    case 'note':
      return <NoteDialog at={editor.ref} doc={doc} on={asked.on} note={asked.note} onClose={onClose} />
    default:
      return null
  }
}

/** The name in the head: a click makes it a field. */
function Title({ value, onChange }: { value: string; onChange: (title: string) => void }) {
  const [draft, setDraft] = useState<string | null>(null)
  if (draft === null) return <button type="button" className={`${own.title} cut`} data-tip={value} data-tip-when="cut" data-testid="diagram-title" aria-label={t('diagrams.rename')} onClick={() => setDraft(value)}>{value || t('diagrams.untitled')}</button>
  const finish = (): void => {
    if (draft.trim() && draft.trim() !== value) onChange(draft.trim())
    setDraft(null)
  }
  return <Field autoFocus small className={own.titleField} value={draft} onChange={setDraft} onFocus={(event) => event.currentTarget.select()} onEnter={finish} onEscape={() => setDraft(null)} onBlur={finish} aria-label={t('diagrams.f_title')} />
}

function More({ tools: { board }, editor, doc, drift, packs, onAsk }: { drift: readonly Difference[]; tools: Tools; editor: Editor; doc: Diagram; packs: ReactNode; onAsk: (asked: Asked) => void }) {
  const duplicate = async (): Promise<void> => {
    await editor.flush()
    const made = await duplicateDiagram(editor.ref)
    if (made) goTo({ place: 'design', view: 'diagrams', item: made })
  }
  const remove = async (): Promise<void> => {
    await editor.flush()
    if (await deleteDiagram(editor.ref, doc.title)) toGallery()
  }
  return (
    <>
      {!Kind.isWhole(Diagram.kind(doc)) && <MenuItem icon="wand-sparkles" disabled={doc.nodes.length < 2} onClick={() => actions.arranged(board)}>{t('diagrams.auto_layout')}</MenuItem>}
      <MenuItem icon="sparkles" disabled={doc.nodes.length === 0} onClick={() => buildIt(editor.ref, [])}>{t('diagrams.build_all')}</MenuItem>
      <MenuItem icon="git-compare" disabled={doc.nodes.length === 0} onClick={() => compareIt(editor.ref, doc, [], drift)}>{t(drift.length > 0 ? 'diagrams.drift_fix' : 'diagrams.compare')}</MenuItem>
      <MenuItem icon="message-square-plus" onClick={() => onAsk({ kind: 'note', on: null, note: null })}>{t('diagrams.add_note')}</MenuItem>
      <MenuItem icon="braces" onClick={() => onAsk({ kind: 'source' })}>{t('diagrams.source')}</MenuItem>
      <MenuItem icon="keyboard" trail="?" onClick={() => onAsk({ kind: 'keys' })}>{t('diagrams.keys')}</MenuItem>
      {packs}
      <MenuLine />
      <MenuItem icon="copy" onClick={() => void duplicate()}>{t('diagrams.duplicate')}</MenuItem>
      <PopOutItem root={editor.ref.root} page={{ place: 'design', view: 'diagrams', item: editor.ref.key }} />
      <MenuItem icon="folder-open" onClick={() => void attempt(() => api.diagrams.reveal(editor.ref))}>{t('diagrams.show_file')}</MenuItem>
      <MenuItem icon="trash" danger onClick={() => void remove()}>{t('diagrams.delete')}</MenuItem>
    </>
  )
}
