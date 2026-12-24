import { memo, type ReactNode, useLayoutEffect, useRef, useState } from 'react'
import { GLIDE } from './glide'
import { isMoving } from './leave'

/** While it closes it shows what was in it last: what it was about may be gone already. */
const Held = memo(({ children }: { open: boolean; children: ReactNode }) => children, (_, { open }) => !open)

/** What a click unfolds under a line and folds away again. What is in it is drawn only while it can be seen. */
export function Fold({ open, className, children }: { open: boolean; className?: string; children: ReactNode }) {
  const [drawn, setDrawn] = useState(open)
  const box = useRef<HTMLDivElement>(null)
  const was = useRef(open)
  const way = useRef<Animation>(null)
  if (open && !drawn) setDrawn(true)
  useLayoutEffect(() => {
    if (was.current === open) return
    was.current = open
    const { current } = box
    // On a page that was just chosen it is there with the rest.
    if (!current || !isMoving() || current.closest('[data-still]')) return setDrawn(open)
    // Turned round on its way: it goes on from where it is.
    const from = way.current?.playState === 'running' ? current.getBoundingClientRect().height : null
    way.current?.cancel()
    const full = current.getBoundingClientRect().height
    const shut = { height: '0px', opacity: 0, overflow: 'clip' }
    const start = from === null ? (open ? shut : { height: `${full}px`, opacity: 1, overflow: 'clip' }) : { height: `${from}px`, opacity: from / (full || 1), overflow: 'clip' }
    way.current = current.animate([start, open ? { height: `${full}px`, opacity: 1, overflow: 'clip' } : shut], { ...GLIDE, fill: open ? 'none' : 'forwards' })
    if (!open) way.current.onfinish = () => setDrawn(false)
  }, [open])
  // The outer box is the one that grows: it has no padding of its own to stay behind. It takes a line of its own, whatever it lies in.
  return drawn && <div ref={box} data-fold style={{ display: 'flow-root', flex: 'none', width: '100%' }} inert={!open}><Held open={open}>{className ? <div className={className}>{children}</div> : children}</Held></div>
}
