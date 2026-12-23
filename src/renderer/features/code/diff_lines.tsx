import { useEffect, useMemo, useState } from 'react'
import type { DiffLine } from '../../../shared/files'
import { VirtualList } from '../../kit/list'
import { Empty } from '../../kit/text'
import { highlight, languageOfFile, type Line } from '../../lib/highlight'
import { t } from '../../lib/i18n'
import styles from './diff_lines.module.css'

const SIGNS: Partial<Record<DiffLine['kind'], string>> = { added: '+', removed: '-' }

/** What differs between two versions of a file, line by line. Only the lines in view are drawn. */
export function DiffLines({ path, lines }: { path: string; lines: readonly DiffLine[] }) {
  const [coloured, setColoured] = useState<{ of: readonly DiffLine[]; lines: readonly Line[] } | null>(null)
  const longest = useMemo(() => lines.reduce((most, { text }) => Math.max(most, text.length), 0), [lines])
  useEffect(() => {
    let isCurrent = true
    void highlight(lines.map(({ text }) => text).join('\n'), languageOfFile(path)).then((next) => isCurrent && setColoured({ of: lines, lines: next }), () => {})
    return () => {
      isCurrent = false
    }
  }, [lines, path])
  if (!lines.length) return <Empty icon="file-diff" title={t('code.no_changes')} />
  const spans = coloured?.of === lines ? coloured.lines : null
  return (
    <VirtualList items={lines} keyOf={(_line, i) => i} rowHeight={20} className={styles.lines} style={{ ['--longest' as string]: `${longest}ch` }}>
      {({ kind, old_no, new_no, text }, i) => (
        <div className={styles.line} data-kind={kind}>
          <span className={styles.number}>{kind === 'removed' ? old_no : new_no}</span>
          <span className={styles.sign}>{SIGNS[kind]}</span>
          <code>{spans?.[i]?.map((span, n) => (span.className ? <span key={n} className={span.className}>{span.text}</span> : span.text)) ?? text}</code>
        </div>
      )}
    </VirtualList>
  )
}
