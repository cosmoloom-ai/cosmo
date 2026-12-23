import { useVirtualizer } from '@tanstack/react-virtual'
import { type PDFDocumentProxy, type PDFPageProxy, TextLayer } from 'pdfjs-dist'
import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Button } from '../../../kit/button'
import { Empty } from '../../../kit/text'
import { attempt } from '../../../kit/toasts'
import { t } from '../../../lib/i18n'
import { api, live, useLive } from '../../../lib/ipc'
import { openPdf } from './pdf_document'
import styles from './pdf.module.css'
import { useZoom, ZoomTools } from './zoom_stage'

const GAP = 12
const MARGIN = 24
/** Points of a PDF (72 in an inch) as pixels of a screen (96). */
const POINT = 96 / 72
const MOST_WIDE = 900

interface Size {
  w: number
  h: number
}

/** A PDF as it is printed. Its pages are read and drawn as they come into view, and their text can be selected. */
export function PdfView({ root, path, bar }: { root: string; path: string; bar: (tools: ReactNode) => ReactNode }) {
  const version = useLive(live.files.version, { root, path })
  const [pdf, setPdf] = useState<PDFDocumentProxy | null>(null)
  const [error, setError] = useState<Error | null>(null)
  useEffect(() => {
    if (version === undefined) return
    let close: (() => void) | null = null
    let isCurrent = true
    setError(null)
    openPdf(root, path, (failed) => isCurrent && setError(failed)).then((opened) => {
      if (!isCurrent) return opened.close()
      close = opened.close
      setPdf(opened.pdf)
    }, (failed: Error) => isCurrent && setError(failed))
    return () => {
      isCurrent = false
      close?.()
    }
  }, [root, path, version])

  if (error) {
    const title = error.name === 'PasswordException' ? 'pdf.encrypted' : error.name === 'InvalidPDFException' ? 'pdf.not_pdf' : 'pdf.unreadable'
    return <>{bar(null)}<Empty icon="file-x" title={t(title)}><Button onClick={() => void attempt(() => api.files.openOutside(root, path))}>{t('pdf.open_viewer')}</Button></Empty></>
  }
  return pdf ? <Pages pdf={pdf} bar={bar} /> : bar(null)
}

function Pages({ pdf, bar }: { pdf: PDFDocumentProxy; bar: (tools: ReactNode) => ReactNode }) {
  const box = useRef<HTMLDivElement>(null)
  const zoom = useZoom()
  const [width, setWidth] = useState(0)
  /** Pages are taken to be like the first one until they are read. */
  const [sizes, setSizes] = useState<readonly (Size | undefined)[]>([])
  const first = sizes[0]
  useEffect(() => {
    let isCurrent = true
    void pdf.getPage(1).then((page) => isCurrent && setSizes((old) => (old[0] ? old : [sizeOf(page)])), () => {})
    return () => {
      isCurrent = false
    }
  }, [pdf])
  useLayoutEffect(() => {
    const measure = (): void => setWidth(box.current!.clientWidth)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(box.current!)
    return () => observer.disconnect()
  }, [])

  const fits = first ? Math.max(0.1, Math.min(MOST_WIDE, width - MARGIN * 2) / first.w) : 1
  const scale = zoom.scale ?? fits
  const pageAt = (i: number): Size => {
    const { w, h } = sizes[i] ?? first ?? { w: 1, h: 1 }
    return { w: Math.floor(w * scale), h: Math.floor(h * scale) }
  }
  const pages = useVirtualizer({ count: first ? pdf.numPages : 0, getScrollElement: () => box.current, estimateSize: (i) => pageAt(i).h, gap: GAP, paddingStart: GAP, paddingEnd: MARGIN, overscan: 1 })
  // What was in the middle stays there when the pages change their size.
  const before = useRef(scale)
  useLayoutEffect(() => {
    const element = box.current!
    const middle = (element.scrollTop + element.clientHeight / 2) / before.current
    pages.measure()
    if (before.current !== scale && element.scrollTop > 0) element.scrollTop = middle * scale - element.clientHeight / 2
    before.current = scale
  }, [pages, scale, sizes])

  const shown = pages.getVirtualItems()
  const top = box.current?.scrollTop ?? 0
  const page = shown.find(({ end }) => end > top + 80)?.index ?? 0
  return (
    <>
      {bar(first && <><span className={styles.count} data-testid="pdf-page">{t('pdf.page_of', { n: page + 1, all: pdf.numPages })}</span><ZoomTools zoom={zoom} fits={fits} /></>)}
      <div ref={box} className={styles.pages} tabIndex={0} data-testid="pdf">
        <div className={styles.all} style={{ height: pages.getTotalSize(), minWidth: first ? pageAt(0).w + MARGIN * 2 : undefined }}>
          {shown.map(({ index, start }) => (
            <Page
              key={index} pdf={pdf} n={index + 1} scale={scale} top={start} size={pageAt(index)}
              onSize={(size) => setSizes((old) => {
                if (old[index]?.w === size.w && old[index].h === size.h) return old
                const next = [...old]
                next[index] = size
                return next
              })}
            />
          ))}
        </div>
      </div>
    </>
  )
}

const sizeOf = (page: PDFPageProxy): Size => {
  const { width, height } = page.getViewport({ scale: POINT })
  return { w: width, h: height }
}

function Page({ pdf, n, scale, top, size, onSize }: { pdf: PDFDocumentProxy; n: number; scale: number; top: number; size: Size; onSize: (size: Size) => void }) {
  const canvas = useRef<HTMLDivElement>(null)
  const words = useRef<HTMLDivElement>(null)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    let isCurrent = true
    let stop: (() => void) | null = null
    const draw = async (): Promise<void> => {
      const page = await pdf.getPage(n)
      if (!isCurrent) return
      onSize(sizeOf(page))
      const viewport = page.getViewport({ scale: scale * POINT })
      const ratio = window.devicePixelRatio
      // Drawn aside, so the page before stays until the sharp one is there.
      const next = document.createElement('canvas')
      next.width = Math.floor(viewport.width * ratio)
      next.height = Math.floor(viewport.height * ratio)
      const task = page.render({ canvas: next, viewport, transform: [ratio, 0, 0, ratio, 0, 0] })
      const text = new TextLayer({ textContentSource: page.streamTextContent(), container: document.createElement('div'), viewport })
      stop = () => {
        task.cancel()
        text.cancel()
      }
      await task.promise
      if (!isCurrent) return
      canvas.current!.replaceChildren(next)
      await text.render()
      if (isCurrent) words.current!.replaceChildren(...text.textDivs)
    }
    draw().catch(() => isCurrent && setFailed(true))
    return () => {
      isCurrent = false
      stop?.()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pdf, n, scale])
  return (
    <div className={styles.page} role="img" aria-label={t('pdf.page', { n })} style={{ width: size.w, height: size.h, transform: `translate(-50%, ${top}px)`, ['--total-scale-factor' as string]: scale * POINT }}>
      <div ref={canvas} className={styles.canvas} />
      <div ref={words} className={styles.words} />
      {failed && <p>{t('pdf.page_unreadable')}</p>}
    </div>
  )
}
