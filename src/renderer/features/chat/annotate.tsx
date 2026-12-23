import { type PointerEvent, useEffect, useRef, useState } from 'react'
import type { SessionKey } from '../../../shared/session'
import { Button, IconButton } from '../../kit/button'
import { Dialog } from '../../kit/dialog'
import { Field } from '../../kit/field'
import { Empty } from '../../kit/text'
import { attempt } from '../../kit/toasts'
import { t } from '../../lib/i18n'
import { api } from '../../lib/ipc'
import styles from './annotate.module.css'
import { usePicture } from './attachments'

/** A place in the picture, from 0 to 1 of its width and height; a box also has a size. */
interface Mark {
  x: number
  y: number
  w: number
  h: number
  note: string
}
/** A drag shorter than this is a click: a pin. */
const PIN = 0.012

/** What the agent reads with the picture: what each number stands for. */
export const notesOf = (marks: readonly Pick<Mark, 'note'>[]): string => marks.flatMap(({ note }, i) => (note.trim() ? [`${i + 1}. ${note.trim()}`] : [])).join('\n')

interface AnnotateProps {
  session: SessionKey
  file: string
  onClose: () => void
  /** The picture with the marks on it, and the notes in words. */
  onDone: (file: string, notes: string) => void
}

/** Marks on a picture that is in a message. */
export const Annotate = ({ session, file, ...rest }: AnnotateProps) => <AnnotatePicture url={usePicture(session, file)} keep={(png) => api.chat.attach(session, 'annotated.png', png)} {...rest} />

interface AnnotatePictureProps extends Pick<AnnotateProps, 'onClose' | 'onDone'> {
  /** Where the picture is shown from: a `blob:` address, for others cannot be drawn on. Null: it cannot be read. */
  url: string | null | undefined
  /** Saves the picture with its marks; its path. */
  keep: (png: Uint8Array) => Promise<string>
}

/** Points at things in a picture: a click sets a numbered pin, a drag draws a box, and each can say what is meant. */
export function AnnotatePicture({ url, keep, onClose, onDone }: AnnotatePictureProps) {
  const picture = useRef<HTMLImageElement>(null)
  const from = useRef<{ x: number; y: number } | null>(null)
  const [marks, setMarks] = useState<readonly Mark[]>([])
  const [drawing, setDrawing] = useState<Mark | null>(null)
  const [saving, setSaving] = useState(false)
  const notes = useRef<HTMLDivElement>(null)
  useEffect(() => notes.current?.querySelector<HTMLInputElement>('div:last-of-type > input, div:last-of-type input')?.focus(), [marks.length])

  const at = ({ clientX, clientY }: PointerEvent): { x: number; y: number } => {
    const box = picture.current!.getBoundingClientRect()
    const share = (n: number): number => Math.min(1, Math.max(0, n))
    return { x: share((clientX - box.left) / box.width), y: share((clientY - box.top) / box.height) }
  }
  const markTo = (event: PointerEvent): Mark => {
    const [a, b] = [from.current!, at(event)]
    const [w, h] = [Math.abs(b.x - a.x), Math.abs(b.y - a.y)]
    return w < PIN && h < PIN ? { ...a, w: 0, h: 0, note: '' } : { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w, h, note: '' }
  }
  const save = async (): Promise<void> => {
    setSaving(true)
    const drawn = await attempt(async () => keep(await draw(picture.current!, marks)))
    setSaving(false)
    if (!drawn) return
    onDone(drawn, notesOf(marks))
    onClose()
  }
  return (
    <Dialog
      title={t('chat.annotate_title')} width={860} keep={marks.length > 0} onClose={onClose}
      footer={<><span className={`start ${styles.hint}`}>{t('chat.annotate_hint')}</span><Button kind="ghost" onClick={onClose}>{t('common.cancel')}</Button><Button kind="primary" disabled={marks.length === 0 || saving} onClick={save}>{t(saving ? 'chat.annotate_saving' : 'chat.annotate_done')}</Button></>}
    >
      {url === null && <Empty icon="image-off" title={t('chat.annotate_unreadable')} />}
      {url && (
        <div
          className={styles.stage} onPointerDown={(event) => {
            event.currentTarget.setPointerCapture(event.pointerId)
            from.current = at(event)
          }}
          onPointerMove={(event) => from.current && setDrawing(markTo(event))}
          onPointerUp={(event) => {
            if (from.current) setMarks([...marks, markTo(event)])
            from.current = null
            setDrawing(null)
          }}
        >
          <img ref={picture} src={url} alt="" draggable={false} />
          {[...marks, ...(drawing ? [drawing] : [])].map((mark, i) => (
            <i key={i} data-box={mark.w > 0 || undefined} style={{ left: `${mark.x * 100}%`, top: `${mark.y * 100}%`, width: `${mark.w * 100}%`, height: `${mark.h * 100}%` }}><b>{i + 1}</b></i>
          ))}
        </div>
      )}
      <div ref={notes} className={styles.notes}>
        {marks.map((mark, i) => (
          <div key={i}>
            <b>{i + 1}</b>
            <Field value={mark.note} onChange={(note) => setMarks(marks.map((other, n) => (n === i ? { ...other, note } : other)))} onEnter={save} placeholder={t('chat.annotate_note', { n: i + 1 })} aria-label={t('chat.annotate_note', { n: i + 1 })} />
            <IconButton icon="x" size={26} tip={t('common.remove')} onClick={() => setMarks(marks.filter((_, n) => n !== i))} />
          </div>
        ))}
      </div>
    </Dialog>
  )
}

/** The picture in its full size with the marks on it. */
async function draw(picture: HTMLImageElement, marks: readonly Mark[]): Promise<Uint8Array> {
  const { naturalWidth: width, naturalHeight: height } = picture
  const canvas = new OffscreenCanvas(width, height)
  const context = canvas.getContext('2d')!
  context.drawImage(picture, 0, 0)
  const size = Math.max(11, Math.min(width, height) / 45)
  context.lineWidth = size / 4
  context.font = `600 ${size * 1.2}px system-ui, sans-serif`
  context.textAlign = 'center'
  context.textBaseline = 'middle'
  marks.forEach(({ x, y, w, h }, i) => {
    context.strokeStyle = context.fillStyle = '#e5484d'
    if (w > 0) context.strokeRect(x * width, y * height, w * width, h * height)
    context.beginPath()
    context.arc(x * width, y * height, size, 0, Math.PI * 2)
    context.fill()
    context.fillStyle = '#fff'
    context.fillText(String(i + 1), x * width, y * height)
  })
  return new Uint8Array(await (await canvas.convertToBlob({ type: 'image/png' })).arrayBuffer())
}
