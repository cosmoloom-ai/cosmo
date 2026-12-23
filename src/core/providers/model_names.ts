/** `200k`, `1m`. */
const CONTEXT_SUFFIX = /^(.*)\[(\d+[km])\]$/i
/** `5` or `12`, not `05`. */
const VERSION_PART = /^(\d|[1-9]\d)$/

function capitalised(word: string): string {
  if (word.toLowerCase() === 'gpt') return 'GPT'
  // Sizes and the like: `70b`, `4o`.
  if (word.length <= 3 && /^\d/.test(word)) return word.toUpperCase()
  return word.charAt(0).toUpperCase() + word.slice(1)
}

/**
 * A readable name for a model id: words capitalised, version numbers joined with dots (`claude-opus-5-5` → `Claude Opus 5.5`),
 * a context size spelled out (`opus[1m]` → `Opus (1M context)`). Runs of two-digit numbers (dates) stay apart.
 */
export function labelFromId(id: string): string {
  const [, base = id, size] = CONTEXT_SUFFIX.exec(id) ?? []
  const parts = base.split(/[/-]/).filter(Boolean)
  const words: string[] = []
  for (let i = 0; i < parts.length; ) {
    const word = parts[i++]!
    words.push(capitalised(word))
    if (!/^[a-z]+$/i.test(word)) continue
    let end = i
    while (end < parts.length && VERSION_PART.test(parts[end]!)) end++
    const version = parts.slice(i, end)
    if (version.length < 2 || version.every((part) => part.length === 2)) continue
    words.push(version.join('.'))
    i = end
  }
  return words.join(' ') + (size ? ` (${size.toUpperCase()} context)` : '')
}

/** `claude-opus-5-5-20261001` → `Opus 5.5`; `Claude 3.5 Sonnet` keeps its vendor. */
export const claudeName = (id: string): string => labelFromId(id.replace(/-\d{8}$/, '')).replace(/^Claude (?=[A-Za-z])/, '')
