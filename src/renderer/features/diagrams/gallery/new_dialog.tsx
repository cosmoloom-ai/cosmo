import { useEffect, useMemo, useRef, useState } from 'react'
import { blank, emptyCanvas } from '../../../../core/diagrams/blank'
import { Format } from '../../../../core/diagrams/import'
import { Group, Kind } from '../../../../core/diagrams/kinds'
import { Diagram } from '../../../../core/diagrams/model'
import { Button } from '../../../kit/button'
import { Dialog } from '../../../kit/dialog'
import { Field } from '../../../kit/field'
import { Icon } from '../../../kit/icon'
import { Select } from '../../../kit/menu'
import { toast } from '../../../kit/toasts'
import { t } from '../../../lib/i18n'
import { api } from '../../../lib/ipc'
import { goTo } from '../../../lib/nav'
import { plain } from '../../../lib/plain'
import { ChatPicker, showChat, useChat } from '../../design/chat'
import { engine } from '../engine/client'
import { KindIcon } from '../looks'
import styles from './new_dialog.module.css'

export interface NewOptions {
  /** Pasted or dropped. */
  text?: string
  /** The name of the file it came from. */
  file?: string
}

/** What was written and chosen last, kept until it is used: closing the dialog loses nothing. */
let draft: { text: string; kinds: readonly Kind[] } = { text: '', kinds: [] }

/** What the text is, when it is not a description. */
type Source = { as: 'mermaid'; diagram: Diagram } | { as: 'mermaid_other' } | { as: 'format'; format: Format } | { as: 'cosmo'; diagram: Diagram } | null

const MERMAID = /^\s*(?:---[\s\S]*?---\s*|%%.*\n\s*)*(flowchart|graph|sequenceDiagram|classDiagram|stateDiagram|erDiagram|mindmap|journey|gantt|gitGraph|C4\w+|block-beta|architecture-beta)\b/
/** Mermaid as it stands in Markdown. */
const unfenced = (text: string): string => /^\s*```(?:mermaid)?\s*\n([\s\S]*?)\n\s*```\s*$/.exec(text)?.[1] ?? text

async function sourceOf(text: string): Promise<Source> {
  const inner = unfenced(text)
  if (MERMAID.test(inner)) {
    const diagram = await engine.ask('mermaid', inner)
    return diagram?.nodes.length ? { as: 'mermaid', diagram } : { as: 'mermaid_other' }
  }
  if (/^\s*\{/.test(text)) {
    try {
      const raw = JSON.parse(text) as { nodes?: unknown }
      if (Array.isArray(raw.nodes)) return { as: 'cosmo', diagram: Diagram.from(raw) }
    } catch {
      // Not JSON: it may still be one of the formats.
    }
  }
  if (text.length < 40) return null
  const format = await api.diagrams.detect(text)
  return format && { as: 'format', format }
}

/** A new diagram: described to an agent, started blank, or made from Mermaid or a file of another program. */
export function NewDialog({ root, options, onClose }: { root: string; options: NewOptions; onClose: () => void }) {
  const [text, setText] = useState(options.text ?? draft.text)
  const [name, setName] = useState(options.file ?? null)
  const [kinds, setKinds] = useState(draft.kinds)
  const [source, setSource] = useState<Source>(null)
  const [format, setFormat] = useState<Format | null>(null)
  const chat = useChat(root)
  const [isBusy, setIsBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const file = useRef<HTMLInputElement>(null)
  // A file is a source whatever is in it; its format can be chosen when it is not recognised.
  const isFile = name !== null
  const chosen = format ?? (source?.as === 'format' ? source.format : null)
  const isOther = source?.as === 'mermaid_other'
  const isSource = !isOther && (isFile || source !== null)

  useEffect(() => {
    let isLate = false
    void sourceOf(text).then((found) => { if (!isLate) setSource(found) }, () => {})
    return () => { isLate = true }
  }, [text])
  const write = (next: string): void => {
    setText(next)
    setError(null)
    if (!next) {
      setName(null)
      setFormat(null)
    }
    draft = { ...draft, text: next }
  }
  const toggle = (kind: Kind): void => {
    const next = kinds.includes(kind) ? kinds.filter((other) => other !== kind) : [...kinds, kind]
    setKinds(next)
    draft = { ...draft, kinds: next }
  }
  const run = async (work: () => Promise<() => void>): Promise<void> => {
    setIsBusy(true)
    setError(null)
    try {
      const show = await work()
      draft = { text: '', kinds }
      onClose()
      show()
    } catch (reason) {
      setError((reason as Error).message)
    } finally {
      setIsBusy(false)
    }
  }

  const subject = text.trim()
  const toDiagram = (item: string): void => goTo({ place: 'design', view: 'diagrams', item }, root)
  /** An agent draws in a chat, which then shows; what it draws is here as soon as it is saved. */
  const draw = (): Promise<void> => run(async () => {
    const about = { kinds: kinds.map((kind) => `${t(Kind.key(kind))} (\`${kind}\`)`).join(', '), subject: subject || t('diagrams.this_project') }
    const id = await chat.send(t(kinds.length ? 'diagrams.ask_draw' : 'diagrams.ask_draw_any', about), subject || about.kinds.replaceAll('`', ''))
    return () => showChat(root, id)
  })
  /** One of each chosen kind; without a choice an empty canvas. */
  const startBlank = (): Promise<void> => run(async () => {
    const title = subject.split('\n')[0]!.slice(0, 80)
    let first: string | null = null
    for (const kind of kinds.length ? kinds : (['freeform'] as const)) {
      const label = title || t(kind === 'freeform' ? 'diagrams.untitled' : Kind.key(kind))
      const made = await api.diagrams.create(root, `${kind} ${title}`.trim(), kind === 'freeform' ? emptyCanvas(label) : blank(kind, label, t))
      first ??= made
    }
    return () => first && toDiagram(first)
  })
  const take = (): Promise<void> => run(async () => {
    const stem = name?.replace(/\.[^.]+$/, '') ?? ''
    if (source?.as === 'mermaid' || source?.as === 'cosmo') {
      const { diagram } = source
      const title = diagram.title || stem || t(Kind.key(Diagram.kind(diagram)))
      const taken = await api.diagrams.create(root, title, { ...diagram, title })
      return () => toDiagram(taken)
    }
    if (!chosen) throw new Error(t('diagrams.import_unknown'))
    const made = await api.diagrams.import(text, chosen)
    if (!made) throw new Error(t('diagrams.import_none', { format: Format.name(chosen) }))
    const title = made.diagram.title || made.name || stem
    const key = await api.diagrams.create(root, title, { ...made.diagram, title })
    const notes = made.warnings.map(({ code, n, name: about }) => t(`diagrams.warn_${code}`, { n: n ?? '', name: about ?? '' }))
    if (made.omitted) notes.unshift(t('diagrams.omitted', { n: made.omitted }))
    toast({ title: t('diagrams.imported', { items: made.items, links: made.links }), detail: notes.join(' · ') || undefined, tone: 'ok', ...(notes.length > 0 && { stay: 15_000 }) })
    return () => toDiagram(key)
  })

  const takesFile = async (picked: File | undefined): Promise<void> => {
    if (!picked) return
    write(await picked.text())
    setName(picked.name)
  }
  const canTake = source?.as === 'mermaid' || source?.as === 'cosmo' || chosen !== null
  const canDraw = kinds.length > 0 || subject !== ''
  return (
    <Dialog name={t('diagrams.new')} width={680} onClose={onClose}>
      <textarea
        autoFocus className={styles.text} value={text} data-code={isSource || isOther || undefined} spellCheck={false} placeholder={t('diagrams.describe')} aria-label={t('diagrams.describe')} data-testid="diagram-describe" onChange={(event) => write(event.target.value)}
        onKeyDown={(event) => {
          if (event.key !== 'Enter' || !(event.metaKey || event.ctrlKey) || isBusy) return
          event.preventDefault()
          if (isSource ? canTake : canDraw) void (isSource ? take() : draw())
        }}
      />
      {isSource && <Found source={source} name={name} format={chosen} onFormat={setFormat} />}
      {isOther && <p className={styles.other}>{t('diagrams.mermaid_unknown')}</p>}
      {!isSource && <Kinds kinds={kinds} onToggle={toggle} />}
      {error && <p role="alert" className={styles.error}>{error}</p>}
      <footer className={styles.footer}>
        <input ref={file} type="file" hidden data-testid="diagram-file" onChange={(event) => { void takesFile(event.target.files?.[0]); event.target.value = '' }} />
        <Button kind="ghost" icon="file-text" onClick={() => file.current!.click()}>{t('diagrams.open_file')}</Button>
        <span className="grow" />
        {!isSource && kinds.length > 0 && !subject && <small className={styles.hint}>{t('diagrams.draws_project')}</small>}
        {!isSource && <Button disabled={isBusy} data-testid="diagram-blank" onClick={() => void startBlank()}>{t(kinds.length > 1 ? 'diagrams.blank_n' : 'diagrams.start_blank', { n: kinds.length })}</Button>}
        {!isSource && <ChatPicker chat={chat} />}
        {isSource
          ? <Button kind="primary" disabled={!canTake || isBusy} data-testid="diagram-take" onClick={() => void take()}>{t(isBusy ? 'diagrams.importing' : 'diagrams.make')}</Button>
          : <Button kind="primary" disabled={!canDraw || isBusy} data-testid="diagram-draw" onClick={() => void draw()}>{t(kinds.length > 1 ? 'diagrams.draw_n' : 'diagrams.draw', { n: kinds.length })}</Button>}
      </footer>
    </Dialog>
  )
}

function Kinds({ kinds, onToggle }: { kinds: readonly Kind[]; onToggle: (kind: Kind) => void }) {
  const [query, setQuery] = useState('')
  const groups = useMemo(() => {
    const words = plain(query).split(/\s+/).filter(Boolean)
    const found = Kind.all().filter((kind) => {
      const text = plain(`${t(Kind.key(kind))} ${t(`${Kind.key(kind)}.desc`)} ${t(Group.key(Kind.group(kind)))} ${Kind.tag(kind)} ${kind}`)
      return words.every((word) => text.includes(word))
    })
    return Group.all().map((group) => ({ group, list: found.filter((kind) => Kind.group(kind) === group) })).filter(({ list }) => list.length > 0)
  }, [query])
  const only = groups.length === 1 && groups[0]!.list.length === 1 ? groups[0]!.list[0]! : null
  return (
    <div className={styles.kinds}>
      <Field icon="search" className={styles.search} value={query} onChange={setQuery} placeholder={t('diagrams.kind_search', { n: Kind.all().length })} aria-label={t('diagrams.kind_search', { n: Kind.all().length })} data-testid="diagram-kind-search" onEnter={() => only && onToggle(only)} />
      <div className={styles.list}>
        {!groups.length && <p className={styles.none}>{t('diagrams.kind_none')}</p>}
        {groups.map(({ group, list }) => (
          <section key={group}>
            <h3>{t(Group.key(group))}</h3>
            <div className={styles.grid}>
              {list.map((kind) => (
                <button key={kind} type="button" role="checkbox" aria-checked={kinds.includes(kind)} className={styles.kind} data-tip={t(`${Kind.key(kind)}.desc`)} data-testid={`diagram-kind-${kind}`} onClick={() => onToggle(kind)}>
                  <KindIcon kind={kind} size={16} /><span className="cut">{t(Kind.key(kind))}</span>{kinds.includes(kind) && <Icon name="check" size={14} />}
                </button>
              ))}
            </div>
          </section>
        ))}
      </div>
    </div>
  )
}

/** What the pasted or opened text is. */
function Found({ source, name, format, onFormat }: { source: Source; name: string | null; format: Format | null; onFormat: (format: Format) => void }) {
  const diagram = source?.as === 'mermaid' || source?.as === 'cosmo' ? source.diagram : null
  const kind = diagram ? Diagram.kind(diagram) : format ? Kind.fromId(Format.kind(format)) : null
  const title = diagram ? t(source?.as === 'mermaid' ? 'diagrams.is_mermaid' : 'diagrams.is_diagram') : format ? Format.name(format) : t('diagrams.import_unknown')
  const about = diagram ? t('diagrams.counts', { boxes: diagram.nodes.length, links: diagram.edges.length }) : kind ? t(Kind.key(kind)) : t('diagrams.paste_formats')
  return (
    <div className={styles.found} data-testid="diagram-found">
      {kind ? <KindIcon kind={kind} size={20} /> : <Icon name="file-text" size={20} />}
      <div><b className="cut">{name ?? title}</b><small>{name ? `${title} · ${about}` : about}</small></div>
      {name !== null && !diagram && <Select name={t('diagrams.format')} className={styles.format} value={format} placeholder={t('diagrams.format')} options={Format.all().map((one) => ({ value: one, label: Format.name(one) }))} onChange={onFormat} />}
    </div>
  )
}
