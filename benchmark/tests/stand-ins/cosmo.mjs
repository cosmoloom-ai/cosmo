#!/usr/bin/env node
// Stands in for Cosmo in the tests: a mission that asks once and leaves its work in a branch.
import { execFileSync } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const args = process.argv.slice(2)
if (args[0] === '--version') {
  console.log('0.0.0 (made up)')
  process.exit()
}
const git = (...words) => execFileSync('git', words, { encoding: 'utf8' })
const file = join(process.env.COSMO_HOME_DIR, 'mission.json')
appendFileSync(join(process.env.COSMO_HOME_DIR, 'calls'), JSON.stringify(args) + '\n')
const [, what] = args
if (what === 'new') {
  const model = args[args.indexOf('--model') + 1]
  writeFileSync(file, JSON.stringify({ id: 'm1', goal: args[2], branch: 'cosmo/m1', state: 'plan', steps: [], seat: { agent: 'claude', model, effort: process.env.STAND_IN === 'other effort' ? 'low' : 'high' } }))
} else if (what === 'retry') {
  writeFileSync(join(process.env.COSMO_HOME_DIR, 'answer'), args[4])
} else if (what === 'run') {
  if (!existsSync(join(process.env.COSMO_HOME_DIR, 'answer'))) {
    console.error('12:00  Step got stuck. `cosmo mission retry m1 s1 "what to do differently"` or `cosmo mission drop m1 s1`')
    process.exit(3)
  }
  const folder = join(process.env.CLAUDE_CONFIG_DIR, 'projects', 'made-up', 'session', 'subagents')
  mkdirSync(folder, { recursive: true })
  const usage = { input_tokens: 20, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 20 }
  writeFileSync(join(folder, 'agent-1.jsonl'), JSON.stringify({ type: 'assistant', message: { id: 'msg_3', model: 'claude-opus-5-6', usage, content: [] } }) + '\n')
  git('checkout', '-q', '-b', 'cosmo/m1')
  mkdirSync('.cosmo', { recursive: true })
  writeFileSync('.cosmo/notes', 'x')
  writeFileSync('sum.mjs', 'export const sum = (a, b) => a + b\n')
  git('add', '-A', '-f', 'sum.mjs', '.cosmo')
  git('commit', '-q', '-m', 'Sum')
  git('checkout', '-q', 'main')
}
if (args.includes('--json')) console.log(readFileSync(file, 'utf8'))
