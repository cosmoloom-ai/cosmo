import fs from 'node:fs'
import path from 'node:path'

const DAY = 86_400_000

/** Records as Claude Code and Codex keep them, of `days` days up to today; every number is made up from the day. */
export function writeUsage(home: string, days: number, turns = 3): void {
  const claude = path.join(home, '.claude/projects/shop')
  fs.mkdirSync(claude, { recursive: true })
  const lines: string[] = []
  for (let back = days - 1; back >= 0; back--) {
    // Not every day is a working day.
    if (back % 7 === 5) continue
    const at = new Date(Date.now() - back * DAY).toISOString()
    for (let turn = 0; turn < turns; turn++) {
      const n = 1 + ((back * 7 + turn * 3) % 11)
      lines.push(JSON.stringify({
        type: 'assistant', timestamp: at, requestId: `r${back}-${turn}`,
        message: { id: `m${back}-${turn}`, model: turn % 3 ? 'claude-sonnet-4-5' : 'claude-opus-4-1', content: [{ type: 'text', text: 'Done.' }], usage: { input_tokens: n * 900, output_tokens: n * 2100, cache_read_input_tokens: n * 310_000, cache_creation_input_tokens: n * 21_000 } }
      }))
    }
  }
  fs.writeFileSync(path.join(claude, 'a.jsonl'), `${lines.join('\n')}\n`)

  for (let back = Math.min(days - 1, 12); back >= 0; back -= 2) {
    const at = new Date(Date.now() - back * DAY)
    const [year, month, day] = [at.getFullYear(), at.getMonth() + 1, at.getDate()].map((n) => String(n).padStart(2, '0'))
    const folder = path.join(home, '.codex/sessions', year!, month!, day!)
    fs.mkdirSync(folder, { recursive: true })
    const used = { input_tokens: 900_000 + back * 40_000, cached_input_tokens: 700_000, output_tokens: 24_000, total_tokens: 924_000 + back * 40_000 }
    fs.writeFileSync(path.join(folder, `rollout-${back}.jsonl`), [
      { type: 'turn_context', payload: { model: 'gpt-5-codex' } },
      {
        type: 'event_msg',
        payload: {
          type: 'token_count', info: { total_token_usage: used, last_token_usage: used },
          rate_limits: { primary: { used_percent: 42, window_minutes: 300, resets_in_seconds: 5400 }, secondary: { used_percent: 86, window_minutes: 10_080, resets_in_seconds: 200_000 } }
        }
      }
    ].map((record) => JSON.stringify({ timestamp: at.toISOString(), ...record })).join('\n') + '\n')
  }
}
