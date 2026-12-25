import { useEffect, useRef, useState } from 'react'
import { FileIcon, FolderIcon } from '../../../kit/file_icons/file_icon'
import { t } from '../../../lib/i18n'
import { nameOf } from '../kinds'
import type { Naming } from './tree'
import styles from './tree.module.css'

/** The row where a name is written. Enter keeps it, Escape or going elsewhere does not. */
export function NameField({ naming, isFolder, depth, isTaken, onDone }: { naming: Naming; isFolder: boolean; depth: number; isTaken: (name: string) => boolean; onDone: (name: string | null) => void }) {
  const before = naming.kind === 'rename' ? nameOf(naming.path) : ''
  const [name, setName] = useState(before)
  const field = useRef<HTMLInputElement>(null)
  const done = useRef(false)
  useEffect(() => {
    field.current?.focus()
    // The name without its ending: that is what is renamed most.
    const dot = before.lastIndexOf('.')
    field.current?.setSelectionRange(0, dot > 0 ? dot : before.length)
  }, [before])
  const problem = /[/\\]/.test(name.trim()) && naming.kind === 'rename' ? t('files.bad_name') : isTaken(name) ? t('files.exists', { name: name.trim() }) : null
  const finish = (text: string | null): void => {
    if (done.current) return
    done.current = true
    onDone(text)
  }
  return (
    <div className={styles.naming} style={{ paddingLeft: 8 + depth * 14 }}>
      <i className={styles.fold} />
      {isFolder ? <FolderIcon path={name} /> : <FileIcon path={name} />}
      <input
        ref={field} value={name} spellCheck={false} aria-label={t(naming.kind === 'rename' ? 'code.rename' : naming.kind === 'file' ? 'code.new_file' : 'code.new_folder')} aria-invalid={problem !== null} data-testid="name-field"
        onChange={(event) => setName(event.target.value)} onBlur={() => finish(null)}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return
          if (event.key === 'Escape') finish(null)
          else if (event.key === 'Enter' && !problem) finish(name.trim() && name.trim() !== before ? name.trim() : null)
          else return
          event.preventDefault()
          event.stopPropagation()
        }}
      />
      {problem && <span role="alert" className={styles.problem}>{problem}</span>}
    </div>
  )
}
