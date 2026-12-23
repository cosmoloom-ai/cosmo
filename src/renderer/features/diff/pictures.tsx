import { type CSSProperties, useEffect, useState } from 'react'
import type { FileDiff } from '../../../shared/review'
import { Segments } from '../../kit/choice'
import { t } from '../../lib/i18n'
import styles from './diff.module.css'

type Mode = 'side_by_side' | 'swipe' | 'onion'
const TYPES: Record<string, string> = { svg: 'image/svg+xml', jpg: 'image/jpeg', ico: 'image/x-icon' }

/** The bytes of a side as an address an `<img>` takes; undefined until they are there, null when that side has none. */
function usePicture(path: string, side: 'old' | 'new', load: (side: 'old' | 'new') => Promise<Uint8Array | null>): { url: string; size: number } | null | undefined {
  const [picture, setPicture] = useState<{ url: string; size: number } | null>()
  useEffect(() => {
    let url: string | null = null
    let gone = false
    const type = path.split('.').at(-1)!.toLowerCase()
    load(side).then((bytes) => {
      if (gone) return
      if (bytes) url = URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type: TYPES[type] ?? `image/${type}` }))
      setPicture(bytes && url ? { url, size: bytes.byteLength } : null)
    }, () => !gone && setPicture(null))
    return () => {
      gone = true
      if (url) URL.revokeObjectURL(url)
    }
    // It is drawn anew for another diff.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path, side])
  return picture
}

/** A picture before and after: beside each other, or one over the other. */
export function PictureDiff({ diff: { path, old_path }, load }: { diff: FileDiff; load: (side: 'old' | 'new') => Promise<Uint8Array | null> }) {
  const [before, after] = [usePicture(old_path ?? path, 'old', load), usePicture(path, 'new', load)]
  const [mode, setMode] = useState<Mode>('side_by_side')
  const [at, setAt] = useState(50)
  if (before === undefined || after === undefined) return null
  const both = before && after
  return (
    <div className={styles.pictures}>
      {both && (
        <div className={styles.pictureHead}>
          <Segments label={t('diff.options')} value={mode} onChange={setMode} items={(['side_by_side', 'swipe', 'onion'] as const).map((value) => ({ value, label: t(`diff.${value}`) }))} />
          {mode !== 'side_by_side' && <input type="range" min={0} max={100} value={at} aria-label={t(`diff.${mode}`)} onChange={(event) => setAt(Number(event.target.value))} />}
        </div>
      )}
      {!both || mode === 'side_by_side' ? (
        <div className={styles.sides} style={both ? undefined : { paddingTop: 12 }}>
          {before && <Side name={t('diff.before')} {...before} />}
          {after && <Side name={t('diff.after')} {...after} />}
          {!before && !after && <div className={styles.quiet}>{t('diff.no_image')}</div>}
        </div>
      ) : (
        <div className={styles.sides}>
          <div className={styles.canvas} style={{ '--at': mode === 'swipe' ? `${at}%` : at / 100 } as CSSProperties}>
            <img src={before.url} alt={t('diff.before')} />
            <img src={after.url} alt={t('diff.after')} className={mode === 'swipe' ? styles.over : styles.onion} />
            {mode === 'swipe' && <i className={styles.edge} />}
          </div>
        </div>
      )}
    </div>
  )
}

function Side({ name, url, size }: { name: string; url: string; size: number }) {
  const [pixels, setPixels] = useState('')
  return (
    <figure className={styles.side}>
      <figcaption><span>{name}</span><span>{pixels}</span><span>{size < 1024 ? `${size} B` : `${(size / 1024).toFixed(size < 10_240 ? 1 : 0)} KB`}</span></figcaption>
      <div className={styles.canvas}><img src={url} alt={name} onLoad={({ currentTarget: { naturalWidth, naturalHeight } }) => setPixels(`${naturalWidth} × ${naturalHeight}`)} /></div>
    </figure>
  )
}
