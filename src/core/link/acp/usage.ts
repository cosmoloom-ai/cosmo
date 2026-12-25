import { number, text, type Json } from '../../session/json'
import type { TurnUsage } from '../../session/types'

/** Of Grok's unit there are so many in a dollar. */
const TICKS = 10_000_000_000

/**
 * What the answer to a prompt says the turn used; null: nothing. The protocol does not say whether what was read from the cache is part
 * of the input, nor whether thoughts are part of the output, and agents differ: their total tells.
 */
export function turnTokens({ usage, _meta }: Json): TurnUsage['tokens'] | null {
  const u = usage ?? _meta?.usage
  if (!u) return null
  const [input, output, cache_read] = [number(u.inputTokens), number(u.outputTokens), number(u.cachedReadTokens)]
  const cache_write = number(u.cachedWriteTokens) || number(u.cacheCreationTokens)
  const thought = number(u.thoughtTokens) || number(u.reasoningTokens)
  if (input + output + cache_read + cache_write === 0) return null
  const cached = cache_read + cache_write
  const beyond = number(u.totalTokens) - input - output
  return { input: beyond < cached ? Math.max(0, input - cached) : input, output: beyond === cached + thought ? output + thought : output, cache_read, cache_write }
}

/** What Grok says a turn cost, unless it knows only a part of it. */
export function turnCost({ _meta }: Json): TurnUsage['cost'] {
  const u = _meta?.usage
  const ticks = number(u?.costUsdTicks)
  return ticks > 0 && !u?.costIsPartial && !u?.usageIsIncomplete ? { usd: ticks / TICKS, of: 'turn' } : null
}

/** What an agent says the conversation cost so far, in USD. */
export const costSoFar = ({ cost }: Json): number | null => (text(cost?.currency) === 'USD' && typeof cost?.amount === 'number' ? cost.amount : null)
