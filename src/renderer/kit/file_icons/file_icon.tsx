import { memo } from 'react'
import { type Drawing, FOLDER, type GlyphName, GLYPHS, OPEN_FOLDER } from './glyphs'
import styles from './file_icon.module.css'
import { LOGOS } from './logos'
import { type Look, lookOfFile, lookOfFolder } from './names'

function Picture({ of }: { of: Look[0] }) {
  if (of.startsWith('@')) return <path d={LOGOS.get(of.slice(1))} />
  const { fill, line }: Drawing = GLYPHS[of as GlyphName]
  return <>{fill?.map((d) => <path key={d} d={d} />)}{line && <path d={line} className={styles.line} />}</>
}

/** The icon of a file: what it is written in, or what it is for. */
export const FileIcon = memo(function FileIcon({ path, size = 16 }: { path: string; size?: number }) {
  const [picture, tone] = lookOfFile(path)
  // A logo fills its whole square, and would look larger than the drawings.
  return <svg width={size} height={size} viewBox={picture.startsWith('@') ? '-1.5 -1.5 27 27' : '0 0 24 24'} data-tone={tone} data-icon={picture} className={styles.icon} aria-hidden><Picture of={picture} /></svg>
})

/** A folder, open or closed, with a sign on it that says what is in it when its name does. */
export const FolderIcon = memo(function FolderIcon({ path, open = false, size = 16 }: { path: string; open?: boolean; size?: number }) {
  const look = lookOfFolder(path)
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" data-tone={look?.[1] ?? 'slate'} data-icon={look?.[0] ?? 'folder'} data-open={open || undefined} className={styles.icon} aria-hidden>
      {open ? <><path d={OPEN_FOLDER.back} className={styles.back} /><path d={OPEN_FOLDER.front} /></> : <path d={FOLDER} />}
      {look && <g className={styles.sign} transform={open ? 'translate(8.6 11) scale(0.36)' : 'translate(9.4 8.4) scale(0.45)'}><Picture of={look[0]} /></g>}
    </svg>
  )
})
