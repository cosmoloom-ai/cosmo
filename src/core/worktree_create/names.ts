import { fileSlug, slug } from '../model'
import { resourceText } from '../resources_dir'
import { withoutAccents } from '../worktrees/create'

interface Emojis {
  byCode: Map<string, string>
  /** An emoji's first code. */
  codes: Map<string, string>
}

let loaded: Emojis | null = null

function emojis(): Emojis {
  if (loaded) return loaded
  loaded = { byCode: new Map(), codes: new Map() }
  for (const line of resourceText('data/emoji_shortcodes.tsv').split('\n')) {
    const [code, emoji] = line.trimEnd().split('\t')
    if (!code || !emoji) continue
    if (!loaded.byCode.has(code)) loaded.byCode.set(code, emoji)
    if (!loaded.codes.has(emoji)) loaded.codes.set(emoji, code)
  }
  return loaded
}

/** Emoji whose shortcode starts with `prefix`, the shortest code first (the suggestions while typing). */
export function shortcodeMatches(prefix: string, limit: number): [code: string, emoji: string][] {
  const start = prefix.replaceAll(':', '').toLowerCase()
  if (!start) return []
  const found = [...emojis().byCode].filter(([code]) => code.startsWith(start))
  return found.sort(([a], [b]) => a.length - b.length || (a < b ? -1 : 1)).slice(0, limit)
}

/** The shortcode being typed at the end of `text` (`fix :rock` → `rock`). */
export const typingShortcode = (text: string): string | null => /:([a-z0-9_+-]{1,32})$/i.exec(text)?.[1] ?? null

/** `text` with an emoji for each shortcode that is one. */
export function expandShortcodes(text: string): string {
  const parts = text.split(':')
  let out = parts[0]!
  for (let i = 1; i < parts.length; i++) {
    const emoji = i + 1 < parts.length && emojis().byCode.get(parts[i]!)
    // Its closing colon starts no other one.
    out += emoji ? emoji + parts[++i]! : `:${parts[i]}`
  }
  return out
}

/** A branch name for a workspace name: an emoji reads as its shortcode (🚀 → `rocket`), an accented letter as the plain one. */
export function branchFromName(name: string): string {
  const { codes } = emojis()
  // What is one sign on screen, joined emoji and flags too.
  const signs = [...new Intl.Segmenter().segment(name)].map(({ segment }) => {
    const code = codes.get(segment) ?? codes.get(segment.replaceAll('\u{fe0f}', ''))
    return code ? ` ${code} ` : segment
  })
  const words = signs.join('')
  // In a script without Latin letters the name stays as it is written.
  return /[a-z0-9]/i.test(withoutAccents(words)) ? slug(withoutAccents(words)) : fileSlug(words)
}

/** A name for a workspace without one: a sea creature no branch or folder has, with `-2`, `-3`… once all are taken. */
export function generatedName(taken: readonly string[]): string {
  const used = new Set(taken.map((name) => name.toLowerCase()))
  const pool = resourceText('data/creatures.txt').split('\n').map((line) => line.trim().toLowerCase()).filter(Boolean)
  for (let n = 1; ; n++) {
    const free = pool.map((name) => (n === 1 ? name : `${name}-${n}`)).filter((name) => !used.has(name))
    if (free.length) return free[Math.floor(Math.random() * free.length)]!
  }
}
