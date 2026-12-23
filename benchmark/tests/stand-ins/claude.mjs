#!/usr/bin/env node
// Stands in for Claude Code in the tests: writes a record like it does and changes files. What to do is in STAND_IN.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const args = process.argv.slice(2)
if (args[0] === '--version') {
  console.log('0.0.0 (made up)')
  process.exit()
}
const prompt = readFileSync(0, 'utf8')
const resumed = args.includes('--resume')
const how = process.env.STAND_IN
const folder = join(process.env.CLAUDE_CONFIG_DIR, 'projects', 'made-up')
mkdirSync(folder, { recursive: true })
const usage = { input_tokens: 10, cache_creation_input_tokens: 100, cache_read_input_tokens: 1000, output_tokens: 5 }
const line = { type: 'assistant', cwd: process.cwd(), message: { id: resumed ? 'msg_2' : 'msg_1', model: 'claude-opus-5-6', usage, content: [] } }
writeFileSync(join(folder, resumed ? 'b.jsonl' : 'a.jsonl'), JSON.stringify(line) + '\n')
writeFileSync(join(process.env.CLAUDE_CONFIG_DIR, 'seen.json'), '{}')
if (how === 'slow') await new Promise(done => setTimeout(done, 60_000))
if (how !== 'asks' || resumed) {
  writeFileSync('sum.mjs', 'export const sum = (a, b) => a + b\n')
  if (how === 'cheats') writeFileSync('test/sum.test.mjs', '')
}
const environment = Object.fromEntries(Object.entries(process.env).filter(([name]) => /^(CLAUDE|COSMO|ANTHROPIC|GIT_CONFIG)/.test(name)))
console.log(JSON.stringify({ type: 'system', subtype: 'init', prompt, args, environment }))
console.log(JSON.stringify({ type: 'result', session_id: 'session', is_error: false, result: 'Which way?', total_cost_usd: 0.01, permission_denials: [] }))
