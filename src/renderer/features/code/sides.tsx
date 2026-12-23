import { useEffect, useMemo, useRef, useState } from 'react'
import { create } from 'zustand'
import { useShallow } from 'zustand/shallow'
import { Segments } from '../../kit/choice'
import { Grip } from '../../kit/split'
import { CommandsHeard, useCommand } from '../../lib/commands'
import { t } from '../../lib/i18n'
import { closeSide, keepTab, sidesOf, switchSides, type Tab, useCode } from './code_state'
import { OnSide, type Side } from './doc'
import { FileView } from './file_view'
import { nameOf } from './kinds'
import styles from './sides.module.css'

/** Two files need this much room beside each other. With less, one of them is on screen, and a switch over it. */
const BOTH_FIT = 640
/** Neither of the two gets smaller than this part of the room. */
const LEAST = 0.2
const SHARE = 'code split'
const within = (share: number): number => Math.min(1 - LEAST, Math.max(LEAST, share))
/** The left file's part of the room, the same in every project. */
const useShare = create<{ share: number }>(() => ({ share: within(Number(localStorage.getItem(SHARE)) || 0.5) }))
const setShare = (share: number): void => {
  localStorage.setItem(SHARE, String(share))
  useShare.setState({ share })
}

/** The file that is worked in, and the one beside it. */
export function Sides({ root }: { root: string }) {
  const { tabs, active, side, other, isRight } = useCode(root, useShallow(({ tabs, active, side, other, isRight }) => ({ tabs, active, side, other, isRight })))
  const sides = sidesOf({ tabs, active, side, other, isRight })
  const { share } = useShare()
  const box = useRef<HTMLDivElement>(null)
  const start = useRef(0)
  const [isWide, setIsWide] = useState(true)
  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => setIsWide(entry!.contentRect.width >= BOTH_FIT))
    observer.observe(box.current!)
    return () => observer.disconnect()
  }, [])
  const areTwo = sides.length === 2
  useCommand('tab.otherSide', () => switchSides(root, true), areTwo)
  // The keyboard was in the side that is gone: the keys of the page go on working.
  useEffect(() => {
    if (document.activeElement === document.body) box.current?.closest<HTMLElement>('[data-context="tabs"]')?.focus()
  }, [areTwo, isWide])

  const shareNow = (): number => Number(box.current!.style.getPropertyValue('--share'))
  const [left, right] = sides
  const isSame = left?.tab === right?.tab
  return (
    <div ref={box} className={styles.sides} data-two={(areTwo && isWide) || undefined} style={{ ['--share' as string]: share }}>
      {areTwo && !isWide && (
        <Segments
          label={t('code.both_files')} value={isRight ? 'right' : 'left'} onChange={() => switchSides(root, true)} className={styles.switch}
          items={[{ value: 'left', label: isSame ? t('code.left') : nameOf(left!.tab.path) }, { value: 'right', label: isSame ? t('code.right') : nameOf(right!.tab.path) }]}
        />
      )}
      {sides.map(({ side, tab, used }, i) => (used || isWide) && [
        i === 1 && isWide && (
          <Grip
            key="line" orientation="vertical" label={t('code.sides_width')} onStart={() => void (start.current = shareNow())}
            onDrag={(delta) => box.current!.style.setProperty('--share', String(within(start.current + delta / box.current!.clientWidth)))}
            onEnd={() => setShare(shareNow())} onDoubleClick={() => setShare(0.5)}
          />
        ),
        <OneSide key={side} root={root} side={side} tab={tab} used={used} areTwo={areTwo} />
      ])}
    </div>
  )
}

function OneSide({ root, side, tab, used, areTwo }: { root: string; side: Side; tab: Tab; used: boolean; areTwo: boolean }) {
  const target = useCode(root, (code) => (used && code.target?.tab === tab.id ? code.target : null))
  const focus = useCode(root, (code) => used && code.focus)
  const on = useMemo(() => ({ side, used, onClose: areTwo ? () => closeSide(root, side) : undefined }), [root, side, used, areTwo])
  const work = (): void => {
    if (!used) switchSides(root)
  }
  return (
    <OnSide value={on}>
      <CommandsHeard value={used}>
        <div className={styles.side} data-testid="code-side" data-used={used || undefined} onPointerDownCapture={work} onFocusCapture={work}>
          <FileView key={tab.id} root={root} file={tab.path} focus={focus} line={target?.line ?? null} column={target?.column} again={target} onEdit={() => keepTab(root, tab.path)} />
        </div>
      </CommandsHeard>
    </OnSide>
  )
}
