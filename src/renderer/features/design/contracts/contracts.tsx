import { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react'
import type { ContractFile, ContractInfo, Doc } from '../../../../shared/contracts'
import { PageHead } from '../../../app/page_head'
import { Button, IconButton } from '../../../kit/button'
import { Field } from '../../../kit/field'
import { VirtualList } from '../../../kit/list'
import { Markdown } from '../../../kit/markdown'
import { cx } from '../../../kit/cx'
import { Icon } from '../../../kit/icon'
import { Leaving } from '../../../kit/leave'
import { Select } from '../../../kit/menu'
import { Empty, Note } from '../../../kit/text'
import { useCommand } from '../../../lib/commands'
import { counted, t } from '../../../lib/i18n'
import { live, useLive, useLiveState } from '../../../lib/ipc'
import { later } from '../../../lib/later'
import { goTo } from '../../../lib/nav'
import { askAgent } from '../chat'
import { takeKeys } from '../list_keys'
import type { ViewProps } from '../design'
import shared from '../design.module.css'
import styles from './contracts.module.css'
import { entriesOf, type Entry, entryKey, lineOf } from './find'
import { Fields, Method, Operation } from './operation'
import { Updated } from '../updated'

const CodeField = later(async () => ({ default: (await import('../../code/editor/code_field')).CodeField }))
const ROW = 30

/** The API contracts of the project: what can be called, with what, and what comes back. */
export function Contracts({ root, item, head }: ViewProps) {
  const files = useLive(live.contracts.list, root)
  const broken = useLive(live.contracts.broken, root)
  const file = files?.find(({ rel }) => rel === item) ?? files?.[0]
  const { value: contract } = useLiveState(live.contracts.doc, file ? { root, rel: file.rel } : null)
  const [source, setSource] = useState(false)
  const controls = file && (
    <>
      <Button small kind="ghost" icon="sparkles" onClick={() => askAgent(t('contracts.ask_prefill', { file: file.rel }))}>{t('design.ask_agent')}</Button>
      <IconButton icon="code" tip={t('contracts.show_source')} pressed={source} onClick={() => setSource(!source)} />
      <IconButton icon="file-pen" tip={t('contracts.edit')} onClick={() => goTo({ place: 'code', file: file.rel })} />
    </>
  )
  return (
    <>
      <PageHead controls={controls}>{head}</PageHead>
      {files && !file && (
        <div className={shared.empty}>
          <Empty icon="braces" title={t('contracts.empty')} hint={t('contracts.empty_hint')}>
            <div className={shared.start}>
              <Button kind="primary" onClick={() => askAgent(t('contracts.design_prefill'))}>{t('contracts.design')}</Button>
              <Button kind="ghost" onClick={() => askAgent(t('contracts.packets_prefill'))}>{t('contracts.packets')}</Button>
              <Button kind="ghost" onClick={() => askAgent(t('contracts.from_code_prefill'))}>{t('contracts.from_code')}</Button>
            </div>
          </Empty>
        </div>
      )}
      {file && <Updated key={`updated ${file.rel}`} root={root} part="contracts" rel={file.rel} />}
      {file && contract && <Contract key={file.rel} files={files!} broken={broken ?? []} file={file} contract={contract} source={source} onSource={setSource} />}
    </>
  )
}

interface ContractProps {
  files: readonly ContractFile[]
  /** The files that cannot be read. */
  broken: readonly string[]
  file: ContractFile
  contract: ContractInfo
  source: boolean
  onSource: (open: boolean) => void
}

function Contract({ files, broken, file, contract: { text, doc, error, line: wrongLine }, source, onSource }: ContractProps) {
  const [query, setQuery] = useState('')
  const [chosen, setChosen] = useState<string | null>(null)
  const search = useRef<HTMLInputElement>(null)
  const wanted = useDeferredValue(query)
  const shapes = t(doc?.spec === 'packets' ? 'contracts.types' : doc?.spec === 'asyncapi' ? 'contracts.messages' : 'contracts.schemas')
  const entries = useMemo(() => (doc ? entriesOf(doc, wanted, shapes) : []), [doc, wanted, shapes])
  const every = useMemo(() => (doc ? entriesOf(doc, '', '') : []), [doc])
  const entry = every.find(({ key }) => key === chosen) ?? null
  const at = entries.findIndex(({ key }) => key === chosen)
  const line = useMemo(() => (error ? wrongLine : entry && source ? lineOf(text, entry) : null), [error, wrongLine, entry, source, text])
  const page = useRef<HTMLDivElement>(null)
  useCommand('view.find', () => search.current?.focus())
  useEffect(() => void page.current?.scrollTo(0, 0), [chosen])
  const step = (by: number): void => {
    for (let n = at + by; n >= 0 && n < entries.length; n += by) if (entries[n]!.kind !== 'title') return setChosen(entries[n]!.key)
    if (by < 0) setChosen(null)
  }
  const row = (one: Entry) => one.kind === 'title'
    ? <h3 className={styles.group}>{one.label}</h3>
    : (
        <button type="button" tabIndex={-1} className={shared.item} data-on={one.key === chosen || undefined} onClick={() => setChosen(one.key)}>
          {one.kind === 'op' ? <><Method name={one.op.method} /><span className="cut mono" data-deprecated={one.op.deprecated || undefined} data-tip={one.op.path} data-tip-when="cut">{one.op.path}</span></> : <span className="cut mono">{one.label}</span>}
        </button>
      )
  const isOpen = source || error !== null
  const others = files.filter(({ rel }) => rel !== file.rel && broken.includes(rel))
  return (
    <div className={shared.split} data-source={isOpen || undefined}>
      <nav className={cx(styles.nav, shared.keys)} tabIndex={-1} aria-label={file.name} onClick={takeKeys} onKeyDown={(event) => {
        if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
        event.preventDefault()
        takeKeys(event)
        step(event.key === 'ArrowDown' ? 1 : -1)
      }}>
        {files.length > 1 && <Select name={t('project.contracts')} value={file.rel} onChange={(rel) => goTo({ place: 'design', view: 'contracts', item: rel })} options={files.map(({ rel, name }) => ({ value: rel, label: name, hint: rel === name ? undefined : rel, ...(broken.includes(rel) && { icon: 'circle-x' as const }) }))} />}
        {others.map(({ rel, name }) => (
          <button key={rel} type="button" className={styles.wrong} onClick={() => goTo({ place: 'design', view: 'contracts', item: rel })}>
            <Icon name="circle-x" size={13} color="var(--err)" /><span className="cut">{t('contracts.file_unreadable', { file: name })}</span>
          </button>
        ))}
        {doc && <Field ref={search} bare small icon="search" value={query} onChange={setQuery} onEscape={query ? () => setQuery('') : undefined} placeholder={t('contracts.search')} aria-label={t('contracts.search')} />}
        {doc && <button type="button" className={shared.item} data-on={!entry || undefined} onClick={() => setChosen(null)}><span className="cut">{t('contracts.overview')}</span></button>}
        <div className={styles.entries}>
          {doc && !entries.length && <p className={shared.hint}>{t('design.nothing_found')}</p>}
          <VirtualList items={entries} keyOf={({ key }) => key} rowHeight={(one) => (one.kind === 'title' ? 34 : ROW)} active={at}>{row}</VirtualList>
        </div>
      </nav>
      <div className={styles.page} ref={page}>
        {error !== null && <div className={styles.column}><Note tone="err"><b>{t('contracts.unreadable')}</b><p className="selectable">{error}</p><div className="row gap6"><Button small onClick={() => goTo({ place: 'code', file: file.rel, ...(wrongLine && { line: wrongLine }) })}>{t('contracts.edit')}</Button><Button small kind="ghost" onClick={() => askAgent(t('contracts.fix_prefill', { file: file.rel, error }))}>{t('design.ask_agent')}</Button></div></Note></div>}
        {doc && !entry && <Overview doc={doc} file={file} onLine={() => onSource(true)} onOpen={setChosen} />}
        {entry?.kind === 'op' && <Operation key={entry.key} op={entry.op} />}
        {entry?.kind === 'schema' && doc && <article className={styles.column}><h1 className={styles.name}>{entry.label}</h1><Fields body={doc.schemas[entry.at]!} /></article>}
      </div>
      {isOpen && text && (
        <Leaving as="aside" className={styles.source} aria-label={t('contracts.source')}>
          <header><code className="cut">{file.rel}</code><span className="grow" />{!error && <IconButton icon="x" size={24} tip={t('common.close')} onClick={() => onSource(false)} />}</header>
          <CodeField value={text} language={file.name.endsWith('.json') ? 'json' : 'yaml'} lineNumbers {...(line && { line })} marks={error && wrongLine ? [{ line: wrongLine, tone: 'err', text: error }] : (doc?.repaired ?? []).map((n) => ({ line: n, tone: 'wait' as const, text: t('contracts.repaired_line') }))} />
        </Leaving>
      )}
    </div>
  )
}

/** What the whole contract offers, each operation in a line. */
function Overview({ doc, file, onLine, onOpen }: { doc: Doc; file: ContractFile; onLine: () => void; onOpen: (key: string) => void }) {
  return (
    <article className={styles.column}>
      <h1 className={styles.name}>{doc.title || file.name}</h1>
      <p className={styles.facts}>{[doc.spec_version, doc.version, counted(doc.spec === 'packets' ? 'contracts.n_messages' : 'contracts.operations', doc.op_count), doc.schemas.length ? counted(doc.spec === 'packets' ? 'contracts.n_types' : 'contracts.n_schemas', doc.schemas.length) : ''].filter(Boolean).join(' · ')}</p>
      {doc.repaired.length > 0 && (
        <Note tone="wait">
          <p>{t('contracts.repaired', { lines: doc.repaired.slice(0, 12).join(', ') + (doc.repaired.length > 12 ? '…' : '') })}</p>
          <div className="row gap6"><Button small kind="ghost" onClick={onLine}>{t('contracts.show_source')}</Button><Button small kind="ghost" onClick={() => askAgent(t('contracts.repair_prefill', { file: file.rel, lines: doc.repaired.slice(0, 40).join(', ') }))}>{t('design.ask_agent')}</Button></div>
        </Note>
      )}
      {doc.description && <Markdown text={doc.description} />}
      {doc.servers.length > 0 && <section className={styles.part}><h2>{t(doc.spec === 'packets' ? 'contracts.endpoints' : 'contracts.servers')}</h2>{doc.servers.map((server) => <code key={server} className="selectable">{server}</code>)}</section>}
      {doc.sections.map(({ title, description, ops }, at) => (
        <section key={title} className={styles.part}>
          {title && <h2>{title}</h2>}
          {description && <Markdown text={description} />}
          <div className={styles.ops}>
            {ops.map((op, n) => (
              <button key={n} type="button" onClick={() => onOpen(entryKey(op, at, n))}>
                <Method name={op.method} /><code className="cut" data-deprecated={op.deprecated || undefined}>{op.path}</code><span className="cut">{op.summary}</span>
              </button>
            ))}
          </div>
        </section>
      ))}
    </article>
  )
}
