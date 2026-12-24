import type { ChatEntry, ChatItem, DiffHunk } from '../../../core/session/types'

type Item<Type extends ChatItem['type']> = Extract<ChatItem, { type: Type }>
export type Entry<Type extends ChatItem['type'] = ChatItem['type']> = Omit<ChatEntry, 'item'> & { item: Item<Type> }

/** What the agent did between two things worth reading. */
export type Step = Entry<'tool_call' | 'thinking' | 'diff' | 'plan' | 'permission_request' | 'status' | 'agent_text'>

/** A file an agent changed in one turn. */
export interface Edited {
  file: string
  added: number
  removed: number
}

/** A chat as it is drawn: what is worth reading stands alone, the work between folds into one line. Keys stay while a chat grows. */
export type Block =
  | { kind: 'user'; key: string; entry: Entry<'user_message'> }
  | { kind: 'text'; key: string; entry: Entry<'agent_text'> }
  /** `ms`: how long it took, once something came after it or the turn is over; null while it goes on. */
  | { kind: 'steps'; key: string; steps: Step[]; ms: number | null; failed: number }
  /** What Cosmo noted beside the talk ("Interrupted"), when no work follows it. */
  | { kind: 'notes'; key: string; notes: Entry<'status'>[] }
  | { kind: 'edited'; key: string; files: Edited[] }
  | { kind: 'ask'; key: string; entry: Entry<'ask'> }
  | { kind: 'message'; key: string; entry: Entry<'message'> }
  | { kind: 'error'; key: string; entry: Entry<'error'> }
  /** Work the agent handed to others. */
  | { kind: 'tasks'; key: string; tasks: Entry<'task'>[] }

const STEPS: ReadonlySet<ChatItem['type']> = new Set(['tool_call', 'thinking', 'diff', 'plan', 'permission_request', 'status'])
const isStep = (entry: ChatEntry): entry is Step => STEPS.has(entry.item.type)
/** Handing work over: the card of the task says it. */
const handsOver = ({ item }: ChatEntry): boolean => item.type === 'tool_call' && item.status !== 'error' && item.name.includes('delegate_task')
const is = <Type extends ChatItem['type']>(entry: ChatEntry, type: Type): entry is ChatEntry & { item: Item<Type> } => entry.item.type === type

/** The blocks of a chat. `working`: its last turn goes on. */
export function blocksOf(entries: readonly ChatEntry[], working: boolean): Block[] {
  const blocks: Block[] = []
  for (let from = 0; from < entries.length;) {
    let to = from + 1
    while (to < entries.length && !is(entries[to]!, 'user_message')) to++
    turn(entries.slice(from, to), working && to === entries.length, blocks)
    from = to
  }
  return blocks
}

/** `next`, with the blocks of `before` where they are the same. */
export function sameBlocks(before: readonly Block[], next: readonly Block[]): Block[] {
  const known = new Map(before.map((block) => [block.key, block]))
  return next.map((block) => {
    const old = known.get(block.key)
    return old && isSame(old, block) ? old : block
  })
}

function isSame(a: Block, b: Block): boolean {
  if (a.kind === 'steps') return b.kind === 'steps' && a.ms === b.ms && a.steps.length === b.steps.length && a.steps.every((step, i) => step === b.steps[i])
  if (a.kind === 'notes') return b.kind === 'notes' && a.notes.length === b.notes.length && a.notes.every((note, i) => note === b.notes[i])
  if (a.kind === 'tasks') return b.kind === 'tasks' && a.tasks.length === b.tasks.length && a.tasks.every((task, i) => task === b.tasks[i])
  if (a.kind === 'edited') return b.kind === 'edited' && a.files.length === b.files.length && a.files.every((file, i) => file.file === b.files[i]!.file && file.added === b.files[i]!.added && file.removed === b.files[i]!.removed)
  return a.kind === b.kind && a.entry === (b as typeof a).entry
}

/** One turn: the user's message, if it began with one, and all that came of it. */
function turn(entries: readonly ChatEntry[], open: boolean, blocks: Block[]): void {
  const [first] = entries
  // Once it is over, a remark on the way is part of the work; its last words are the answer, and what it explained at length stays.
  const answer = open ? -1 : entries.findLastIndex((entry) => is(entry, 'agent_text'))
  let steps: Step[] = []
  let began = first!.ts
  const fold = (goesOn = false): void => {
    const work = steps.slice(0, steps.findLastIndex((step) => !is(step, 'status')) + 1)
    const notes = steps.slice(work.length).filter((step) => is(step, 'status'))
    if (work.length > 0) {
      const failed = work.filter(({ item }) => item.type === 'tool_call' && item.status === 'error').length
      blocks.push({ kind: 'steps', key: `s${work[0]!.seq}`, steps: work, ms: goesOn ? null : Math.max(0, work.at(-1)!.ts - began), failed })
    }
    if (notes.length > 0) blocks.push({ kind: 'notes', key: `n${notes[0]!.seq}`, notes })
    steps = []
  }
  entries.forEach((entry, i) => {
    const key = String(entry.seq)
    if (handsOver(entry)) return
    if (isStep(entry)) return void (isWaiting(entry) || steps.push(entry))
    if (is(entry, 'agent_text') && !open && i < answer && isRemark(entry.item.text)) return void steps.push(entry)
    // The answer to a question is on its card already.
    if (is(entry, 'message') && entry.item.from === 'you' && isAnswer(entries, i, entry.item.text)) return
    if (is(entry, 'ask') && entry.item.state === 'pending') return
    const before = blocks.at(-1)
    if (is(entry, 'task') && steps.length === 0 && before?.kind === 'tasks') return void before.tasks.push(entry)
    fold()
    began = entry.ts
    if (is(entry, 'user_message')) blocks.push({ kind: 'user', key, entry })
    else if (is(entry, 'agent_text')) blocks.push({ kind: 'text', key, entry })
    else if (is(entry, 'ask')) blocks.push({ kind: 'ask', key, entry })
    else if (is(entry, 'message')) blocks.push({ kind: 'message', key, entry })
    else if (is(entry, 'error')) blocks.push({ kind: 'error', key, entry })
    else if (is(entry, 'task')) blocks.push({ kind: 'tasks', key, tasks: [entry] })
  })
  fold(open)
  const files = open ? [] : editedIn(entries)
  if (files.length > 0) blocks.push({ kind: 'edited', key: `e${first!.seq}`, files })
}

/** "Let me look at the tests." */
const isRemark = (text: string): boolean => text.length <= 240 && !text.trim().includes('\n')

/** What waits for the user stands above the message box, not in the text. */
const isWaiting = ({ item }: Step): boolean => item.type === 'permission_request' && item.state === 'pending'

const isAnswer = (entries: readonly ChatEntry[], before: number, text: string): boolean =>
  entries.slice(0, before).some(({ item }) => item.type === 'ask' && item.reply?.trim() === text.trim())

export function countLines(hunks: readonly DiffHunk[]): { added: number; removed: number } {
  const lines = hunks.flatMap((hunk) => hunk.lines)
  return { added: lines.filter(({ kind }) => kind === 'added').length, removed: lines.filter(({ kind }) => kind === 'removed').length }
}

function editedIn(entries: readonly ChatEntry[]): Edited[] {
  const files = new Map<string, Edited>()
  for (const { item } of entries) {
    if (item.type !== 'diff') continue
    const { added, removed } = countLines(item.hunks)
    const known = files.get(item.file)
    files.set(item.file, { file: item.file, added: added + (known?.added ?? 0), removed: removed + (known?.removed ?? 0) })
  }
  return [...files.values()]
}

/** The plan the agent follows now: the last one it wrote. */
export function planOf(entries: readonly ChatEntry[]): Item<'plan'>['steps'] | null {
  const last = entries.findLast(({ item }) => item.type === 'plan')
  return last?.item.type === 'plan' && last.item.steps.length > 0 ? last.item.steps : null
}

/** What a turn did, in order, without the diffs that belong to a tool call right before them. */
export const shownSteps = (steps: readonly Step[]): Step[] => steps.filter(({ item }, i) => !(item.type === 'tool_call' && steps[i + 1]?.item.type === 'diff' && item.status !== 'error'))

/** What a block can be found and copied by. */
export function textOf(block: Block): string {
  switch (block.kind) {
    case 'user': case 'text': case 'message': case 'error': return block.entry.item.text
    case 'ask': return [block.entry.item.text, block.entry.item.reply ?? ''].join('\n')
    case 'tasks': return block.tasks.map(({ item }) => item.title).join('\n')
    case 'edited': return block.files.map(({ file }) => file).join('\n')
    case 'notes': return block.notes.map(({ item }) => item.text).join('\n')
    case 'steps': return block.steps.map(({ item }) => {
      if (item.type === 'tool_call') return `${item.name} ${item.input}`
      if (item.type === 'diff') return item.file
      return 'text' in item ? item.text : ''
    }).join('\n')
  }
}
