import { type ReactNode, type RefObject, useEffect, useMemo, useState } from 'react'
import { folded } from '../../../core/util/folded'
import { IconButton } from '../../kit/button'
import { Field } from '../../kit/field'
import { Leaving } from '../../kit/leave'
import { useCommand } from '../../lib/commands'
import { t } from '../../lib/i18n'
import { type Block, textOf } from './blocks'
import styles from './chat.module.css'

/** Finding in a chat: in all of it, also what is not drawn. The matches in view are marked. `first`: what to look for from the start. */
export function useFind(first: string | null, blocks: readonly Block[], show: (index: number) => void, box: RefObject<HTMLElement | null>): { bar: ReactNode; close: () => void } {
  const [query, setQuery] = useState(first)
  const [at, setAt] = useState(0)
  const wanted = folded(query?.trim() ?? '')
  const found = useMemo(() => (wanted ? blocks.flatMap((block, i) => (folded(textOf(block)).includes(wanted) ? [i] : [])) : []), [blocks, wanted])
  useCommand('view.find', () => setQuery((now) => now ?? ''))

  const go = (to: number): void => {
    if (found.length === 0) return
    const next = (to + found.length) % found.length
    setAt(next)
    show(found[next]!)
  }
  // The newest first: that is where the user is. A chat that opens has nothing in it yet.
  const any = found.length > 0
  useEffect(() => {
    if (!any) return
    setAt(found.length - 1)
    show(found.at(-1)!)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wanted, any])
  useMarks(box, wanted, blocks)

  const close = (): void => setQuery(null)
  const bar = query !== null && (
    <Leaving className={styles.find} role="search">
      <Field
        autoFocus icon="search" small value={query} onChange={setQuery} placeholder={t('chat.find')} aria-label={t('chat.find')} onEscape={close}
        onEnter={(event) => go(at + (event.shiftKey ? 1 : -1))}
        end={wanted && <small>{found.length ? `${found.length - at} / ${found.length}` : t('chat.find_none')}</small>}
      />
      <IconButton icon="chevron-up" size={26} tip={t('chat.find_older')} disabled={!found.length} onClick={() => go(at - 1)} />
      <IconButton icon="chevron-down" size={26} tip={t('chat.find_newer')} disabled={!found.length} onClick={() => go(at + 1)} />
      <IconButton icon="x" size={26} tip={t('common.close')} onClick={close} />
    </Leaving>
  )
  return { bar, close }
}

/** Marks the words in what is drawn, without changing it: the browser paints ranges of its own accord. */
function useMarks(box: RefObject<HTMLElement | null>, wanted: string, blocks: readonly Block[]): void {
  useEffect(() => {
    const root = box.current
    if (!wanted || !root) return
    const mark = (): void => {
      const ranges: Range[] = []
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const text = folded(node.textContent!)
        for (let from = text.indexOf(wanted); from >= 0; from = text.indexOf(wanted, from + wanted.length)) {
          const range = document.createRange()
          range.setStart(node, from)
          range.setEnd(node, from + wanted.length)
          ranges.push(range)
        }
      }
      CSS.highlights.set('found', new Highlight(...ranges))
    }
    let frame = requestAnimationFrame(mark)
    const again = (): void => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(mark)
    }
    root.addEventListener('scroll', again, { passive: true })
    return () => {
      cancelAnimationFrame(frame)
      root.removeEventListener('scroll', again)
      CSS.highlights.delete('found')
    }
  }, [box, wanted, blocks])
}
