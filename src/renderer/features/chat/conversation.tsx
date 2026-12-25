import { useVirtualizer } from '@tanstack/react-virtual'
import { type KeyboardEvent, memo, type MouseEvent, type ReactNode, type RefObject, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { selectionQuote } from '../../../core/session/composer_text'
import type { ChatEntry } from '../../../core/session/types'
import type { SessionKey } from '../../../shared/session'
import { IconButton } from '../../kit/button'
import { cx } from '../../kit/cx'
import { Leaving } from '../../kit/leave'
import { type MarkdownHost, MarkdownHostContext } from '../../kit/markdown'
import { MenuItem, MenuLine, useContextMenu } from '../../kit/menu'
import { useCommand } from '../../lib/commands'
import { t } from '../../lib/i18n'
import { usePrefs } from '../../lib/prefs'
import { SendMenus } from '../work/send_menus'
import type { Acts } from './acts'
import { type Block, blocksOf, sameBlocks, textOf } from './blocks'
import styles from './chat.module.css'
import { addToDraft, focusBox, replyTo } from './drafts'
import { useFind } from './find'
import { takeFirst } from './find_first'
import { fileOf, linkHost } from './links'
import { Saying } from './saying'
import { EditedFiles, Steps } from './steps'
import { TaskCards } from './tasks'

/** This close to the end counts as at the end: what comes next is followed. */
const NEAR_END = 60
const WIDTHS = { narrow: 600, normal: 720, wide: 960, full: 4000 }

interface ConversationProps {
  session: SessionKey
  /** The folder the agent works in, which its links start from. */
  cwd: string
  name: string
  entries: readonly ChatEntry[]
  /** Its last turn goes on. */
  working: boolean
  acts: Acts
  /** Under the last thing said: what happens now. */
  now?: ReactNode
  /** Messages sent from the box below since the page opened: each brings the end into view. */
  sent?: number
  /** Ends the turn: Escape does it from here too, once nothing else is open. */
  onStop?: () => void
}

/** A conversation from its first message to its last. Only what is in view is drawn. */
export function Conversation({ session, cwd, name, entries, working, acts, now, sent = 0, onStop }: ConversationProps) {
  const { text_size, width } = usePrefs((prefs) => prefs.chat)
  const blocks = useBlocks(entries, working)
  const [opened, setOpened] = useState<ReadonlySet<string>>(new Set())
  const toggle = useCallback((key: string) => setOpened((set) => {
    const next = new Set(set)
    if (!next.delete(key)) next.add(key)
    return next
  }), [])
  const isFresh = useFresh(blocks)
  const box = useRef<HTMLDivElement>(null)
  const list = useVirtualizer({
    count: blocks.length + 1, getScrollElement: () => box.current, estimateSize: (i) => (blocks[i]?.kind === 'text' ? 160 : 48), overscan: 6, gap: 16, paddingStart: 20, paddingEnd: 12,
    getItemKey: (i) => blocks[i]?.key ?? 'end'
  })
  const { atEnd, onScroll, toEnd } = useStickToEnd(box, list.getTotalSize())
  useEffect(() => {
    if (sent > 0) toEnd()
  }, [sent, toEnd])
  const host = useMemo<MarkdownHost>(() => linkHost(session, cwd), [session, cwd])
  const [first] = useState(() => takeFirst(session))
  const find = useFind(first, blocks, (i) => list.scrollToIndex(i, { align: 'center' }), box)
  useCommand('chat.show', (text) => {
    const at = blocks.findLastIndex((block) => textOf(block) === text)
    if (at < 0) return false
    list.scrollToIndex(at, { align: 'center' })
  })
  const [menu, openMenu] = useMessageMenu(session, acts, host)
  const onContextMenu = (event: MouseEvent): void => {
    const row = (event.target as Element).closest<HTMLElement>('[data-index]')
    openMenu(event, row ? blocks[Number(row.dataset.index)] : undefined)
  }
  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key !== 'Escape' || event.defaultPrevented || event.repeat || (event.target as Element).closest('[popover]')) return
    const act = find.bar ? find.close : onStop
    if (!act) return
    event.preventDefault()
    event.stopPropagation()
    act()
  }

  return (
    <div className={styles.view}>
      {find.bar}
      <div
        ref={box} className={styles.scroll} onScroll={onScroll} onContextMenu={onContextMenu} onKeyDown={onKeyDown} tabIndex={-1} role="log" aria-label={name}
        style={{ ['--chat-size' as string]: `${text_size + 1}px`, ['--chat-width' as string]: `${WIDTHS[width]}px` }}
      >
        <MarkdownHostContext value={host}>
          <div style={{ position: 'relative', height: list.getTotalSize() }}>
            {list.getVirtualItems().map(({ key, index, start }) => (
              <div key={key} ref={list.measureElement} data-index={index} className={styles.row} style={{ transform: `translateY(${start}px)` }}>
                <div className={cx(styles.column, isFresh(key as string) && styles.fresh)}>{index < blocks.length ? <Row session={session} cwd={cwd} block={blocks[index]!} acts={acts} opened={opened} toggle={toggle} /> : now}</div>
              </div>
            ))}
          </div>
        </MarkdownHostContext>
      </div>
      {!atEnd && <Leaving as={IconButton} className={styles.latest} icon="arrow-down" size={32} iconSize={16} tip={t('chat.to_end')} onClick={toEnd} />}
      {menu}
    </div>
  )
}

/** The blocks of a chat; those that did not change stay the same objects, so that only what changed is drawn again. */
function useBlocks(entries: readonly ChatEntry[], working: boolean): readonly Block[] {
  const before = useRef<readonly Block[]>([])
  return useMemo(() => (before.current = sameBlocks(before.current, blocksOf(entries, working))), [entries, working])
}

/** Within this after it came a block is new, and rises into view. */
const FRESH_MS = 500

/** Which blocks have just come at the end; not those that were there, nor one that is drawn again after scrolling. */
function useFresh(blocks: readonly Block[]): (key: string) => boolean {
  const came = useRef<Map<string, number> | null>(null)
  const known = came.current
  came.current ??= new Map(blocks.map(({ key }) => [key, -Infinity]))
  if (known) for (const { key } of blocks.slice(-3)) if (!known.has(key)) known.set(key, performance.now())
  return (key) => performance.now() - (came.current!.get(key) ?? -Infinity) < FRESH_MS
}

interface RowProps {
  session: SessionKey
  cwd: string
  block: Block
  acts: Acts
  opened: ReadonlySet<string>
  toggle: (key: string) => void
}

/** Not said by anybody: small, and without a frame. */
const Notes = ({ notes }: Pick<Extract<Block, { kind: 'notes' }>, 'notes'>) => (
  <div className={styles.notes}>{notes.map(({ seq, item }) => <p key={seq}>{item.text}</p>)}</div>
)

const Row = memo(function Row({ session, cwd, block, acts, opened, toggle }: RowProps) {
  if (block.kind === 'steps') return <Steps cwd={cwd} block={block} opened={opened} toggle={toggle} onSubagent={acts.onSubagent} />
  if (block.kind === 'notes') return <Notes notes={block.notes} />
  if (block.kind === 'edited') return <EditedFiles files={block.files} onOpen={acts.onOpenChanges} />
  if (block.kind === 'tasks') return <TaskCards root={session.root} tasks={block.tasks} />
  return <Saying session={session} block={block} open={opened.has(block.key)} toggle={toggle} acts={acts} />
})

/** The end stays in view while the user is there; reading further up, nothing moves under them. */
function useStickToEnd(box: RefObject<HTMLDivElement | null>, size: number) {
  const sticks = useRef(true)
  const [atEnd, setAtEnd] = useState(true)
  const toEnd = useCallback(() => {
    sticks.current = true
    setAtEnd(true)
    if (box.current) box.current.scrollTop = box.current.scrollHeight
  }, [box])
  useLayoutEffect(() => {
    if (sticks.current && box.current) box.current.scrollTop = box.current.scrollHeight
  }, [size, box])
  // What stands under the talk grows and shrinks: the queue, a question.
  useEffect(() => {
    const observer = new ResizeObserver(() => {
      if (sticks.current && box.current) box.current.scrollTop = box.current.scrollHeight
    })
    observer.observe(box.current!)
    return () => observer.disconnect()
  }, [box])
  const onScroll = (): void => {
    const { scrollTop, scrollHeight, clientHeight } = box.current!
    sticks.current = scrollHeight - scrollTop - clientHeight < NEAR_END
    setAtEnd(sticks.current)
  }
  return { atEnd, onScroll, toEnd }
}

const copy = (text: string): void => void navigator.clipboard.writeText(text)

interface Clicked {
  selected: string
  said: string | null
  link: string | null
}

/** The menu of a message, of what is selected in it, and of a link in it. */
function useMessageMenu(session: SessionKey, { canReply }: Acts, host: MarkdownHost): [ReactNode, (event: MouseEvent, block: Block | undefined) => void] {
  const [menu, open] = useContextMenu<Clicked>(({ selected, said, link }) => (
    <>
      {link && <LinkItems link={link} open={host.open} />}
      {link && (selected || said) && <MenuLine />}
      {selected && <MenuItem icon="copy" onClick={() => copy(selected)}>{t('chat.copy')}</MenuItem>}
      {selected && canReply && <MenuItem icon="text-quote" onClick={() => (addToDraft(session, selectionQuote(selected)), focusBox())}>{t('chat.add_to_chat')}</MenuItem>}
      {selected && <SendMenus root={session.root} from={session} text={selectionQuote(selected)} />}
      {selected && said && <MenuLine />}
      {said && canReply && <MenuItem icon="reply" onClick={() => replyTo(session, said)}>{t('chat.reply_to_message')}</MenuItem>}
      {said && <MenuItem icon="copy" onClick={() => copy(said)}>{t('chat.copy_message')}</MenuItem>}
    </>
  ))
  return [menu, (event, block) => {
    const link = (event.target as Element).closest('a')?.getAttribute('href') ?? null
    const target = { selected: getSelection()?.toString().trim() ?? '', said: block && block.kind !== 'steps' && block.kind !== 'edited' ? textOf(block) : null, link }
    if (target.selected || target.said || link) open(event, target)
  }]
}

function LinkItems({ link, open }: { link: string; open: (link: string) => void }) {
  const file = fileOf(link)?.file
  return (
    <>
      <MenuItem icon={file ? 'file-code' : 'external-link'} hint={link.length > 60 ? `${link.slice(0, 60)}…` : link} onClick={() => open(link)}>{t(file ? 'term.open_file' : 'term.open_link')}</MenuItem>
      <MenuItem icon="link" onClick={() => copy(file ?? link)}>{t(file ? 'term.copy_path' : 'term.copy_link')}</MenuItem>
    </>
  )
}
