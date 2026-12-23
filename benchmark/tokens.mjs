// Adds up the tokens in Claude Code's own records (.jsonl), sub-agents included.
// node tokens.mjs <file or folder ...> [--json]
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { bench, isMain, options, readJson } from './lib/common.mjs'

export const kinds = ['input', 'written5m', 'written1h', 'read', 'output']
const nothing = () => ({ input: 0, written5m: 0, written1h: 0, read: 0, output: 0 })
const sum = tokens => kinds.reduce((all, kind) => all + tokens[kind], 0)

export function recordsIn(paths) {
  return paths.flatMap(path => {
    if (!existsSync(path)) return []
    if (statSync(path).isFile()) return [path]
    return readdirSync(path, { recursive: true }).map(String).filter(file => file.endsWith('.jsonl')).map(file => join(path, file)).sort()
  })
}

export function linesOf(file) {
  return readFileSync(file, 'utf8').split('\n').flatMap(line => {
    try {
      return line.trim() ? [JSON.parse(line)] : []
    } catch {
      return [] // the last line of a run that was cut off
    }
  })
}

function tokensOf(usage) {
  const written = usage.cache_creation_input_tokens ?? 0
  // Without the split by time all of it counts as the cheaper 5 minutes.
  const written1h = usage.cache_creation?.ephemeral_1h_input_tokens ?? 0
  return {
    input: usage.input_tokens ?? 0,
    written5m: usage.cache_creation?.ephemeral_5m_input_tokens ?? written - written1h,
    written1h,
    read: usage.cache_read_input_tokens ?? 0,
    output: usage.output_tokens ?? 0,
  }
}

// One answer can hold several model calls (compaction, an adviser). `usage` alone leaves these out, `iterations` has all.
function callsOf({ model, usage }) {
  const calls = usage.iterations?.length ? usage.iterations : [usage]
  return calls.map(call => ({ model: call.model ?? model, fast: usage.speed === 'fast', us: usage.inference_geo === 'us', tokens: tokensOf(call) }))
}

export function costOf({ model, fast, us, tokens }, prices) {
  const name = model.replace(/\[.*\]$/, '').replace(/-\d{8}$/, '')
  const long = prices.longPrompts[name]
  const prompt = sum(tokens) - tokens.output
  const price = (fast && prices.fast[name]) || (long && prompt > long.above ? long.prices : prices.models[name])
  if (!price) return null
  return kinds.reduce((all, kind, i) => all + tokens[kind] * price[i], 0) / 1e6 * (us ? prices.usOnly : 1)
}

export function countTokens(paths, prices = readJson(join(bench, 'prices.json'))) {
  const answers = new Map()
  const files = recordsIn(paths)
  for (const file of files) {
    for (const line of linesOf(file)) {
      const { message } = line
      if (line.type !== 'assistant' || !message?.usage || message.model === '<synthetic>') continue
      // An answer stands in one line for each of its parts, and again in the record of a session that goes on from another.
      const key = message.id ?? line.uuid
      const before = answers.get(key)
      if (!before || (message.usage.output_tokens ?? 0) >= (before.usage.output_tokens ?? 0)) answers.set(key, message)
    }
  }
  const total = { files: files.length, answers: answers.size, ...nothing(), all: 0, dollars: 0, unpriced: [], models: {} }
  for (const answer of answers.values()) {
    const searches = (answer.usage.server_tool_use?.web_search_requests ?? 0) * prices.webSearch
    total.dollars += searches
    for (const call of callsOf(answer)) {
      const model = total.models[call.model] ??= { ...nothing(), dollars: 0 }
      for (const kind of kinds) {
        total[kind] += call.tokens[kind]
        model[kind] += call.tokens[kind]
      }
      const dollars = costOf(call, prices)
      if (dollars === null && !total.unpriced.includes(call.model)) total.unpriced.push(call.model)
      total.dollars += dollars ?? 0
      model.dollars += dollars ?? 0
    }
  }
  total.all = sum(total)
  return total
}

if (isMain(import.meta)) {
  const { _: paths, json } = options()
  if (!paths.length) throw new Error('node tokens.mjs <file or folder ...>')
  const total = countTokens(paths)
  if (json) console.log(JSON.stringify(total, null, 2))
  else {
    const row = (name, tokens) => console.log([name.padEnd(28), ...kinds.map(kind => tokens[kind].toLocaleString('en').padStart(13)), `$${tokens.dollars.toFixed(2)}`.padStart(9)].join(''))
    console.log(`${total.files} files, ${total.answers} answers\n${' '.repeat(28)}${kinds.map(kind => kind.padStart(13)).join('')}     cost`)
    for (const [model, tokens] of Object.entries(total.models)) row(model, tokens)
    row('all', total)
    if (total.unpriced.length) console.log(`No price for: ${total.unpriced.join(', ')}. Their cost is missing.`)
  }
}
