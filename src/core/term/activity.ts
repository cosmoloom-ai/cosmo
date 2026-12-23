/** What an agent does, as far as its window title, its screen and its output tell without rules made for it. */
export type Activity =
  | 'working'
  /** It waits for the user: a permission, a question, a sign-in. */
  | 'blocked'
  /** At rest: its turn is over. */
  | 'idle'

/** The more urgent one wins when a title says two things. */
const BY_URGENCY: readonly Activity[] = ['blocked', 'working', 'idle']

/**
 * What agents show in their title: the frames of a spinner (Braille dots, ◐◓◑◒) or ✦ ⏲ while a request runs, ✋ for an
 * approval, ✳ (Claude Code) or ◇ (Gemini CLI) at rest.
 */
const MARKS: Record<Activity, RegExp> = { blocked: /✋/u, working: /[\u2800-\u28ff◐-◓✦⏲]/u, idle: /[✳◇]/u }

/** State words. Whole ones only: `ready-made` and `src/done.rs` say nothing. */
const WORDS: Record<Activity, RegExp> = {
  blocked: /^(?:permission|waiting)$/,
  working: /^(?:working|thinking|running)$/,
  idle: /^(?:ready|idle|done)$/
}

/** What a window title says: its marks first, then its words. */
export function titleActivity(title: string): Activity | null {
  const marked = BY_URGENCY.find((activity) => MARKS[activity].test(title))
  if (marked) return marked
  const lower = title.toLowerCase()
  if (lower.includes('action required')) return 'blocked'
  const words = lower.split(/\s+/).map((word) => word.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, ''))
  return BY_URGENCY.find((activity) => words.some((word) => WORDS[activity].test(word))) ?? null
}

/** Not "esc to cancel": Gemini and Antigravity show it while they work. */
const QUESTIONS =
  /\(y\/n\)|\[y\/n\]|\(yes\/no\)|do you want to|allow this|approve this|enter to confirm|press enter to continue|enter to select|do you trust/i
const RECENT_LINES = 8

/** A question or a menu (`❯ 1. Yes` above `2. No`) on the last lines of the screen. */
export function screenAsks(lines: readonly string[]): boolean {
  const recent = lines.filter((line) => line.trim()).slice(-RECENT_LINES)
  if (recent.some((line) => QUESTIONS.test(line))) return true
  const options = recent.filter((line) => /^\s*[❯›▸●]*\s*\d\./u.test(line))
  return options.length > 1 && options.some((line) => /^\s*[❯›▸●]/u.test(line))
}

/** Codex's composer: `›` and what is typed in it, or its hint. The cursor of a menu (`› 1. Yes`) is not one. */
export const isComposerLine = (line: string): boolean => /^\s*›(?:$| (?!\s*\d+\. ))/u.test(line)

/** Output this recent counts as work when nothing else tells. */
export const QUIET_AFTER_MS = 3000

export interface Signals {
  /** The agent's own word: a report, or its status (OSC 7501). */
  program: Activity | null
  /** What its screen rules read. */
  screen: Activity | null
  title: Activity | null
  /** A question or menu on the screen. */
  asks: boolean
  /** Cosmo has rules for its screen: showing none of its signs means that it rests, whatever it draws. */
  known: boolean
  /** Milliseconds since its last output; null before any. */
  quiet: number | null
}

/** What the signals say together, the strongest first. */
export function decide({ program, screen, title, asks, known, quiet }: Signals): Activity {
  const said = program ?? screen ?? title
  if (said) return said
  if (asks) return 'blocked'
  return known || (quiet !== null && quiet >= QUIET_AFTER_MS) ? 'idle' : 'working'
}

/** A message as it is typed into an agent: composers read a backslash before Enter as a new line, so it gets a space. */
export const promptText = (text: string): string => (text.endsWith('\\') ? `${text} ` : text)
