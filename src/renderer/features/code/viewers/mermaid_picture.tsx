import { type ReactNode, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { CodeBlock } from '../../../kit/markdown'
import { t, textsOf } from '../../../lib/i18n'
import { currentTheme, onTheme } from '../../../lib/theme'
import { lookOf, paletteOf } from '../../diagrams/paint/look'
import type { Drawing, MermaidQuestion, MermaidReply } from './mermaid_worker'
import styles from './mermaid.module.css'

let worker: Worker | null = null
let last = 0
const waiting = new Map<number, (drawing: Drawing | null) => void>()

function ask(text: string): Promise<Drawing | null> {
  if (!worker) {
    worker = new Worker(new URL('./mermaid_worker.ts', import.meta.url), { type: 'module' })
    worker.onmessage = ({ data }: MessageEvent<MermaidReply>) => {
      waiting.get(data.id)?.(data.drawing)
      waiting.delete(data.id)
    }
    worker.onerror = () => {
      for (const answer of waiting.values()) answer(null)
      waiting.clear()
      worker = null
    }
  }
  return new Promise((answer) => {
    const id = ++last
    waiting.set(id, answer)
    worker!.postMessage({ id, text, palette: { ...paletteOf(lookOf(currentTheme())), background: null }, texts: textsOf('dnode.', 'dpart.', 'diagrams.') } satisfies MermaidQuestion)
  })
}

/** The drawing of a Mermaid text in the theme on screen; undefined while it is made, null when this kind cannot be drawn. */
export function useMermaid(text: string): Drawing | null | undefined {
  const theme = useSyncExternalStore(onTheme, currentTheme)
  const [drawing, setDrawing] = useState<Drawing | null>()
  useEffect(() => {
    let isCurrent = true
    void ask(text).then((next) => isCurrent && setDrawing(next))
    return () => {
      isCurrent = false
    }
  }, [text, theme])
  return drawing
}

/** A drawing as part of the page, so its texts are in the app's fonts. */
export function Drawn({ drawing: { svg } }: { drawing: Drawing }) {
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const parsed = new DOMParser().parseFromString(svg, 'image/svg+xml').documentElement
    box.current!.replaceChildren(document.importNode(parsed, true))
  }, [svg])
  return <div ref={box} className={styles.drawn} role="img" aria-label={t('code.diagram')} />
}

/** A Mermaid block in a text: its drawing, or its source where that cannot be drawn. */
export function MermaidPicture({ text, inline }: { text: string; inline?: boolean }): ReactNode {
  const drawing = useMermaid(text)
  if (drawing === undefined) return <div className={styles.waiting} />
  if (!drawing) return <div className={styles.source}><CodeBlock code={text} language="mermaid" /><p>{t('code.mermaid_unknown')}</p></div>
  return <figure className={styles.figure} data-inline={inline || undefined} style={{ ['--width' as string]: `${drawing.w}px` }}><Drawn drawing={drawing} /></figure>
}
