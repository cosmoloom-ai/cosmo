import type { HistoryAgent } from './session_files'
import type { Tokens } from './usage_ledger'

/** USD per million tokens: input, output, cache read, cache write (five minutes). */
type Rates = readonly [input: number, output: number, cacheRead: number, cacheWrite: number]

const PRICES: Record<HistoryAgent, Record<string, Rates>> = {
  claude: {
    'claude-fable-5-2': [8, 40, 0.2, 10],
    'claude-mythos-5-2': [8, 40, 0.2, 10],
    'claude-fable-5-1': [10, 50, 0.25, 12.5],
    'claude-mythos-5-1': [10, 50, 0.25, 12.5],
    'claude-fable-5': [10, 50, 1, 12.5],
    'claude-mythos-5': [10, 50, 1, 12.5],
    'claude-opus-5-6': [4, 20, 0.2, 5],
    'claude-opus-5-5': [4, 20, 0.2, 5],
    'claude-opus-5': [5, 25, 0.5, 6.25],
    'claude-sonnet-5-6': [2, 10, 0.1, 2.5],
    'claude-sonnet-5-5': [2, 10, 0.1, 2.5],
    'claude-sonnet-5': [2, 10, 0.2, 2.5],
    'claude-opus-4-8': [5, 25, 0.5, 6.25],
    'claude-opus-4-7': [5, 25, 0.5, 6.25],
    'claude-opus-4-6': [5, 25, 0.5, 6.25],
    'claude-opus-4-5': [5, 25, 0.5, 6.25],
    'claude-opus-4-1': [15, 75, 1.5, 18.75],
    'claude-opus-4': [15, 75, 1.5, 18.75],
    'claude-sonnet-4-6': [3, 15, 0.3, 3.75],
    'claude-sonnet-4-5': [3, 15, 0.3, 3.75],
    'claude-sonnet-4': [3, 15, 0.3, 3.75],
    'claude-sonnet-3-7': [3, 15, 0.3, 3.75],
    'claude-sonnet-3-5': [3, 15, 0.3, 3.75],
    'claude-haiku-5-5': [0.1, 0.5, 0.01, 0.125],
    'claude-haiku-4-5': [1, 5, 0.1, 1.25],
    'claude-haiku-3-5': [0.8, 4, 0.08, 1],
    'claude-haiku-3': [0.25, 1.25, 0.03, 0.3]
  },
  codex: {
    'gpt-5': [1.25, 10, 0.125, 0],
    'gpt-5.1': [1.25, 10, 0.125, 0],
    'gpt-5.1-codex': [1.25, 10, 0.125, 0],
    'gpt-5.1-codex-max': [1.25, 10, 0.125, 0],
    'gpt-5.2': [1.75, 14, 0.175, 0],
    'gpt-5.2-pro': [21, 168, 21, 0],
    'gpt-5.2-codex': [1.75, 14, 0.175, 0],
    'gpt-5.3': [1.75, 14, 0.175, 0],
    'gpt-5.3-codex': [1.75, 14, 0.175, 0],
    'gpt-5.3-codex-spark': [1.75, 14, 0.175, 0],
    'gpt-5.4-mini': [0.75, 4.5, 0.075, 0],
    'gpt-5.4-nano': [0.2, 1.25, 0.02, 0],
    'gpt-5.4-pro': [30, 180, 30, 0],
    'gpt-5.4': [2.5, 15, 0.25, 0],
    'gpt-5.5-pro': [30, 180, 30, 0],
    'gpt-5.5': [5, 30, 0.5, 0],
    'gpt-5.6-sol': [5, 30, 0.5, 0],
    'gpt-5.6-terra': [2, 12, 0.2, 0],
    'gpt-5.6-luna': [0.2, 1.2, 0.02, 0],
    'gpt-6-astra': [10, 50, 1, 0],
    'gpt-6-sol': [2, 10, 0.2, 0],
    'gpt-6.1-sol': [2, 10, 0.1, 0],
    'gpt-6.1-terra': [1, 5, 0.05, 0],
    'gpt-6.2-astra': [8, 40, 0.4, 0],
    'gpt-6.3-astra': [8, 40, 0.4, 0],
    'gpt-6.2-sol': [2, 10, 0.1, 0],
    'gpt-6-luna': [0.1, 0.5, 0.01, 0]
  }
}

/** Models of agents that keep no record of their requests. What Google's models write to their cache is billed as fresh input. */
const OTHERS: Record<string, Rates> = {
  'gemini-4-carbon': [4, 20, 0.2, 4],
  'gemini-4-neon': [3, 15, 0.15, 3],
  'gemini-4-hydrogen': [1.5, 7.5, 0.075, 1.5],
  'gemini-helium': [1.5, 7.5, 0.075, 1.5],
  'grok-4.7': [2, 6, 0.5, 2],
  'grok-4.6': [2, 6, 0.5, 2]
}

/** What is written to Claude's cache for an hour costs this many times fresh input. */
const FOR_AN_HOUR = 2
/** Models that cost more when a request sends more than `above` tokens: `sent` times as much for what it sends, `answered` for the answer. */
const LONG: Partial<Record<string, { above: number; sent: number; answered: number }>> = { 'claude-haiku-5-5': { above: 100_000, sent: 5, answered: 5 } }
/** The same for every model of OpenAI since GPT-5.5. */
const LONG_CODEX = { above: 272_000, sent: 2, answered: 1.5 }
const hasLongPrice = (key: string): boolean => /^gpt-(5\.[56]|6)/.test(key)

/** Estimated USD for one request to `model`; `hour`: how much of `cache_write` is kept for an hour. Null when its price is not known. */
export function estimateCost(agent: HistoryAgent, model: string, t: Tokens, hour = 0): number | null {
  const key = agent === 'claude' ? claudePriceKey(model) : codexPriceKey(model)
  if (key === null) return null
  const [input, output, cacheRead, cacheWrite] = PRICES[agent][key]!
  const long = LONG[key] ?? (hasLongPrice(key) ? LONG_CODEX : null)
  const { sent, answered } = long && t.input + t.cache_read + t.cache_write > long.above ? long : { sent: 1, answered: 1 }
  const written = (t.cache_write - hour) * cacheWrite + hour * input * FOR_AN_HOUR
  return ((t.input * input + t.cache_read * cacheRead + written) * sent + t.output * output * answered) / 1_000_000
}

/**
 * Estimated USD for all requests of a turn to `model`, which may have its vendor before it (`openai/gpt-6-sol`). Whether one of them was
 * so long that it costs more, the sum of a turn does not say.
 */
export function estimateTurn(model: string, t: Tokens): number | null {
  const name = model.slice(model.lastIndexOf('/') + 1).toLowerCase()
  const [claude, codex] = [claudePriceKey(name), codexPriceKey(name)]
  const other = Object.keys(OTHERS).find((known) => name === known || name.startsWith(`${known}-`))
  const rates = claude ? PRICES.claude[claude] : codex ? PRICES.codex[codex] : other && OTHERS[other]
  if (!rates) return null
  const [input, output, cacheRead, cacheWrite] = rates
  return (t.input * input + t.output * output + t.cache_read * cacheRead + t.cache_write * cacheWrite) / 1_000_000
}

const FAMILY = '(fable|mythos|opus|sonnet|haiku)'
/** `claude-opus-4-5-20251101`, `claude-opus-4.5`. */
const FAMILY_FIRST = new RegExp(`\\b${FAMILY}-(\\d{1,2})(?!\\d)(?:-(\\d{1,2})(?!\\d))?`)
/** `claude-3-5-sonnet-20241022`. */
const VERSION_FIRST = new RegExp(`\\b(\\d{1,2})(?:-(\\d{1,2}))?-${FAMILY}\\b`)

/** A Claude model's name in the table: family, major and minor version (`4.0` is `4`). */
export function claudePriceKey(model: string): string | null {
  const name = model.toLowerCase().replaceAll('.', '-')
  const newer = FAMILY_FIRST.exec(name)
  const older = newer ? null : VERSION_FIRST.exec(name)
  const [family, major, minor] = newer ? [newer[1], newer[2], newer[3]] : [older?.[3], older?.[1], older?.[2]]
  const key = `claude-${family}-${major}${minor && Number(minor) > 0 ? `-${minor}` : ''}`
  return key in PRICES.claude ? key : null
}

const TIER_IN_BRACKETS = / *\( *(?:minimal|low|medium|high|xhigh|auto|none|max|ultra) *\)$/
const TIER_AT_END = /(?:-(?:minimal|low|medium|high|xhigh|auto|none))+$/
const CODEX_NAMES = Object.keys(PRICES.codex).sort((a, b) => b.length - a.length)

/** A Codex model's name in the table: without the reasoning level, the longest name it is or starts with. */
export function codexPriceKey(model: string): string | null {
  const name = model.trim().toLowerCase().replace(TIER_IN_BRACKETS, '').replace(TIER_AT_END, '')
  return CODEX_NAMES.find((known) => name === known || name.startsWith(`${known}-`)) ?? null
}
