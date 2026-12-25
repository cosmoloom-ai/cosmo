import { type ClipboardEvent, type DragEvent, useEffect, useState } from 'react'
import type { Recipient } from '../../../shared/launch'
import type { SessionKey } from '../../../shared/session'
import { IconButton } from '../../kit/button'
import { FileIcon } from '../../kit/file_icons/file_icon'
import { Icon } from '../../kit/icon'
import { attempt } from '../../kit/toasts'
import { t } from '../../lib/i18n'
import { api } from '../../lib/ipc'
import { Annotate } from './annotate'
import styles from './composer.module.css'
import { addToDraft } from './drafts'

const PICTURE = /\.(png|jpe?g|gif|webp|bmp|avif)$/i
export const isPicture = (file: string): boolean => PICTURE.test(file)
export const nameOf = (file: string): string => file.slice(Math.max(file.lastIndexOf('/'), file.lastIndexOf('\\')) + 1)

interface AttachmentsProps {
  session: SessionKey
  files: readonly string[]
  onChange: (files: string[]) => void
}

/** The files that go with the next message; a picture can be drawn on. */
export function Attachments({ session, files, onChange }: AttachmentsProps) {
  const [open, setOpen] = useState<string | null>(null)
  const remove = (file: string): void => onChange(files.filter((other) => other !== file))
  return (
    <div className={styles.files}>
      {files.map((file) => isPicture(file)
        ? <Picture key={file} session={session} file={file} onOpen={() => setOpen(file)} onRemove={() => remove(file)} />
        : <span key={file} className={styles.file} data-tip={file}><FileIcon path={file} size={14} /><span className="cut">{nameOf(file)}</span><IconButton icon="x" size={22} tip={t('common.remove')} onClick={() => remove(file)} /></span>)}
      {open && (
        <Annotate
          session={session} file={open} onClose={() => setOpen(null)}
          onDone={(drawn, notes) => {
            onChange(files.map((file) => (file === open ? drawn : file)))
            if (notes) addToDraft(session, notes)
          }}
        />
      )}
    </div>
  )
}

/** The ways files get into a message: chosen, pasted, dropped on its box. `add` gets their paths. */
export function useAttach(to: Recipient, add: (paths: readonly string[]) => void) {
  const attach = async (files: readonly File[]): Promise<void> => {
    for (const file of files) {
      // A file from the disk goes by its own path; a pasted picture has none yet.
      const path = window.cosmo.pathOf(file) || (await attempt(async () => api.chat.attach(to, file.name, new Uint8Array(await file.arrayBuffer())), t('chat.attach_failed')))
      if (path) add([path])
    }
  }
  const take = (event: ClipboardEvent | DragEvent, { files }: DataTransfer): void => {
    if (files.length === 0) return
    event.preventDefault()
    void attach([...files])
  }
  return {
    choose: async (): Promise<void> => add((await attempt(() => api.chat.pick(to))) ?? []),
    onPaste: (event: ClipboardEvent): void => take(event, event.clipboardData),
    /** For the element files are dropped on. */
    drop: { onDragOver: (event: DragEvent): unknown => event.dataTransfer.types.includes('Files') && event.preventDefault(), onDrop: (event: DragEvent): void => take(event, event.dataTransfer) }
  }
}

/** A picture from the disk as an address the window can show; null when it cannot be read. */
export function usePicture(session: SessionKey, file: string): string | null | undefined {
  const [url, setUrl] = useState<string | null>()
  useEffect(() => {
    let made: string | null = null
    let current = true
    void api.chat.picture(session, file).then((bytes) => {
      if (!current) return
      made = URL.createObjectURL(new Blob([bytes as Uint8Array<ArrayBuffer>]))
      setUrl(made)
    }, () => current && setUrl(null))
    return () => {
      current = false
      if (made) URL.revokeObjectURL(made)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session.root, session.id, file])
  return url
}

function Picture({ session, file, onOpen, onRemove }: { session: SessionKey; file: string; onOpen: () => void; onRemove: () => void }) {
  const url = usePicture(session, file)
  return (
    <span className={styles.picture}>
      <button type="button" data-wave data-tip={t('chat.annotate')} aria-label={`${t('chat.annotate')}: ${nameOf(file)}`} disabled={!url} onClick={onOpen}>{url ? <img src={url} alt="" /> : <Icon name={url === null ? 'image-off' : 'image'} />}</button>
      <IconButton icon="x" size={20} tip={t('chat.remove_image')} onClick={onRemove} />
    </span>
  )
}
