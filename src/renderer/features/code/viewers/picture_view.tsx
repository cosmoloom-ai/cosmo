import { type ReactNode, useCallback, useEffect, useState } from 'react'
import { pictureUrl, typeOfPicture } from '../../../../shared/file_url'
import { Button } from '../../../kit/button'
import { Menu } from '../../../kit/menu'
import { Empty } from '../../../kit/text'
import { attempt } from '../../../kit/toasts'
import { t } from '../../../lib/i18n'
import { api, live, useLive } from '../../../lib/ipc'
import { goTo, openOverlay } from '../../../lib/nav'
import type { Work } from '../../../../shared/work'
import { AnnotatePicture } from '../../chat/annotate'
import { addToDraft, draftOf, setDraft } from '../../chat/drafts'
import { ReceiverItems, useReceivers } from '../send_box'
import { readBytes } from './read_bytes'
import { useZoom, ZoomStage, ZoomTools } from './zoom_stage'

/** A picture: as large as fits, or closer, with a way to point something out in it to an agent. */
export function PictureView({ root, path, bar }: { root: string; path: string; bar: (tools: ReactNode) => ReactNode }) {
  const version = useLive(live.files.version, { root, path })
  const zoom = useZoom()
  const [fits, setFits] = useState(1)
  const [size, setSize] = useState<{ w: number; h: number } | null>(null)
  const [broken, setBroken] = useState(false)
  const [to, setTo] = useState<Work | 'new' | null>(null)
  const receivers = useReceivers(root)
  const url = version === undefined ? null : pictureUrl(root, path, version)
  useEffect(() => void setBroken(false), [url])
  const isShown = typeOfPicture(path) !== null && !broken

  const send = useCallback(async (picture: string, notes: string) => {
    if (to === 'new') return openOverlay('launcher', { prefill: `@${picture}\n${notes}` })
    if (!to) return
    // It waits in the agent's message box: there the user sees it and can add to it.
    const key = { root: to.root, id: to.id }
    setDraft(key, { files: [...draftOf(key).files, picture] })
    if (notes) addToDraft(key, notes)
    goTo({ place: 'task', run: to.id }, to.root)
  }, [to])
  return (
    <>
      {bar(isShown && size && (
        <>
          <ZoomTools zoom={zoom} fits={fits} />
          <Menu align="end" trigger={<Button small icon="message-square-plus">{t('chat.annotate')}</Button>}>
            <ReceiverItems receivers={receivers} onPick={setTo} onNew={() => setTo('new')} />
          </Menu>
        </>
      ))}
      {isShown ? (
        <ZoomStage size={size} zoom={zoom} onFit={setFits} checkered>
          {url && <img src={url} alt={path} draggable={false} data-testid="picture" onError={() => setBroken(true)} onLoad={({ currentTarget: { naturalWidth, naturalHeight } }) => setSize((old) => (old?.w === naturalWidth && old.h === naturalHeight ? old : { w: naturalWidth || 300, h: naturalHeight || 150 }))} />}
        </ZoomStage>
      ) : <Empty icon="image-off" title={t('code.picture_unreadable')}><Button onClick={() => void attempt(() => api.files.openOutside(root, path))}>{t('code.open_outside')}</Button></Empty>}
      {to && <FileAnnotate root={root} path={path} onClose={() => setTo(null)} onDone={(picture, notes) => void send(picture, notes)} />}
    </>
  )
}

/** Marks on a picture of the project. It is read as bytes: a picture shown by its address cannot be drawn on. */
function FileAnnotate({ root, path, onClose, onDone }: { root: string; path: string; onClose: () => void; onDone: (picture: string, notes: string) => void }) {
  const [url, setUrl] = useState<string | null>()
  useEffect(() => {
    let made: string | null = null
    let isCurrent = true
    void readBytes(root, path).then((bytes) => {
      if (!isCurrent) return
      made = URL.createObjectURL(new Blob([bytes], { type: typeOfPicture(path)! }))
      setUrl(made)
    }, () => isCurrent && setUrl(null))
    return () => {
      isCurrent = false
      if (made) URL.revokeObjectURL(made)
    }
  }, [root, path])
  return <AnnotatePicture url={url} keep={(png) => api.files.keepPicture(root, png)} onClose={onClose} onDone={onDone} />
}
