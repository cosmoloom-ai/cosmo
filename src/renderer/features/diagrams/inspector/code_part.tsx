import { useEffect, useState } from 'react'
import type { Difference } from '../../../../core/diagrams/drift'
import type { Diagram, Node } from '../../../../core/diagrams/model'
import type { DiagramRef } from '../../../../shared/diagrams'
import { FileIcon } from '../../../kit/file_icons/file_icon'
import { Icon } from '../../../kit/icon'
import { t } from '../../../lib/i18n'
import { api, live, useLive } from '../../../lib/ipc'
import { goTo } from '../../../lib/nav'
import { askAgent } from '../../design/chat'
import type { Board } from '../editor/board'
import { Drift, driftAt, driftText } from './drift'
import styles from './inspector.module.css'

const NONE: readonly string[] = []

/** `"Order API" (`api`)`: boxes as the user knows them, and as an agent finds them. */
const named = (nodes: readonly Node[]): string => nodes.map(({ id, label }) => (label && label !== id ? `"${label}" (\`${id}\`)` : `\`${id}\``)).join(', ')

/** Asks an agent to write what the diagram, or some of its boxes, shows. */
export const buildIt = ({ key }: DiagramRef, nodes: readonly Node[]): void =>
  askAgent(nodes.length > 0 ? t('diagrams.build_prefill', { names: named(nodes), file: key }) : t('diagrams.build_all_prefill', { file: key }))

/** Asks an agent to make the diagram say what the code does. With what Cosmo found (`known`) it need not look for that. What it changes is shown, and can be taken back. */
export const compareIt = ({ key }: DiagramRef, doc: Diagram, nodes: readonly Node[], known: readonly Difference[]): void =>
  askAgent(known.length > 0 ? t('diagrams.drift_prefill', { file: key, list: known.map((one) => `- ${driftText(one, (id) => named(doc.nodes.filter((node) => node.id === id)))}`).join('\n') }) : nodes.length > 0 ? t('diagrams.compare_prefill', { names: named(nodes), file: key }) : t('diagrams.compare_all_prefill', { file: key }))

/** Where in the code a box is, and what an agent can do about the two. */
export function CodePart({ board, doc, ids }: { board: Board; doc: Diagram; ids: readonly string[] }) {
  const at = board.editor.ref
  const drift = useLive(live.diagrams.drift, at)
  const known = driftAt(drift ?? [], ids)
  const nodes = doc.nodes.filter(({ id }) => ids.includes(id))
  const paths = nodes.length === 1 ? (nodes[0]!.data.code ?? NONE) : NONE
  const asked = paths.join('\n')
  const [found, setFound] = useState<{ asked: string; files: (string | null)[] } | null>(null)
  useEffect(() => {
    let isOld = false
    if (asked) void api.diagrams.codeOf(at.root, asked.split('\n')).then((files) => isOld || setFound({ asked, files }))
    return () => void (isOld = true)
  }, [at.root, asked])
  // Until it is known, a path is neither there nor missing.
  const files = found?.asked === asked ? found.files : null
  if (doc.nodes.length === 0) return null
  return (
    <>
    {known.length > 0 && <Drift board={board} doc={doc} found={known} />}
    <section className={styles.rows} data-testid="diagram-code">
      <h3>{t('diagrams.in_the_code')}</h3>
      {paths.map((path, i) => {
        const file = files?.[i]
        const line = Number(/:(\d+)/.exec(path)?.[1] ?? 0)
        return (
          <button key={path} type="button" className={styles.row} disabled={!file} data-tone={file === null ? 'wait' : undefined} data-tip={file === null ? t('diagrams.no_such_code') : undefined} onClick={() => file && goTo({ place: 'code', file, ...(line > 0 && { line }) })}>
            {file ? <FileIcon path={file} /> : <Icon name={file === null ? 'file-x' : 'file-code'} size={14} />}<span className="grow cut">{path}</span>
          </button>
        )
      })}
      {drift && known.length === 0 && paths.length === 0 && <p className={styles.same} data-testid="diagram-same"><Icon name="check" size={14} />{t('diagrams.drift_none')}</p>}
      <button type="button" className={styles.row} data-testid="diagram-build" onClick={() => buildIt(at, nodes)}><Icon name="sparkles" size={14} /><span className="grow">{t(nodes.length > 0 ? 'diagrams.build' : 'diagrams.build_all')}</span></button>
      <button type="button" className={styles.row} data-testid="diagram-compare" onClick={() => compareIt(at, doc, nodes, known)}><Icon name="git-compare" size={14} /><span className="grow">{t(known.length > 0 ? 'diagrams.drift_fix' : 'diagrams.compare')}</span></button>
    </section>
    </>
  )
}
