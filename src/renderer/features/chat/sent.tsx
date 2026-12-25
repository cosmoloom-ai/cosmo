import { use, useState } from 'react'
import type { SessionKey } from '../../../shared/session'
import { Dialog } from '../../kit/dialog'
import { FileIcon } from '../../kit/file_icons/file_icon'
import { Icon } from '../../kit/icon'
import { MarkdownHostContext } from '../../kit/markdown'
import { t } from '../../lib/i18n'
import { isPicture, nameOf, usePicture } from './attachments'
import styles from './sent.module.css'
import type { SaidNote } from './said'

/** The files that went with a message: pictures to look at, the others open in Code. */
export function SentFiles({ session, files }: { session: SessionKey; files: readonly string[] }) {
  const { open } = use(MarkdownHostContext)
  return (
    <div className={styles.files}>
      {files.map((file) => isPicture(file)
        ? <Picture key={file} session={session} file={file} />
        : <button key={file} type="button" className={styles.file} data-tip={file} onClick={() => open(file)}><FileIcon path={file} size={14} /><span className="cut">{nameOf(file)}</span></button>)}
    </div>
  )
}

function Picture({ session, file }: { session: SessionKey; file: string }) {
  const url = usePicture(session, file)
  const [large, setLarge] = useState(false)
  return (
    <>
      <button type="button" data-wave className={styles.picture} disabled={!url} aria-label={nameOf(file)} onClick={() => setLarge(true)}>{url ? <img src={url} alt="" /> : <Icon name={url === null ? 'image-off' : 'image'} />}</button>
      {large && url && <Dialog title={nameOf(file)} width={960} onClose={() => setLarge(false)}><img className={styles.large} src={url} alt={nameOf(file)} /></Dialog>}
    </>
  )
}

/** Notes on code, each with its place. */
export function SentNotes({ notes }: { notes: readonly SaidNote[] }) {
  const { open } = use(MarkdownHostContext)
  return (
    <ul className={styles.notes}>
      {notes.map(({ path, lines, body }, i) => (
        <li key={i}>
          <button type="button" data-tip={path} onClick={() => open(lines ? `${path}:${lines}` : path)}><FileIcon path={path} size={14} /><span className="cut">{nameOf(path)}</span><small>{lines || t('chat.whole_file')}</small></button>
          {body && <p>{body}</p>}
        </li>
      ))}
    </ul>
  )
}
