#!/usr/bin/env node
// Stands in for the command line of Cosmo in the tests: an agent that ends once without having done anything, then hands work to another one.
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const args = process.argv.slice(2)
if (args[0] === '--version') {
  console.log('0.0.0 (made up)')
  process.exit()
}
const { COSMO_HOME_DIR: home, COSMO_CONFIG_DIR: settings, CLAUDE_CONFIG_DIR: records, STAND_IN: how } = process.env
if (!existsSync(join(home, 'app'))) {
  console.error('Cosmo is not running')
  process.exit(1)
}
const [, what] = args
const file = join(home, 'agents.json')
const read = () => existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : { looks: 0, agents: [] }
const [{ default_model }] = JSON.parse(readFileSync(join(settings, 'config.json'), 'utf8')).providers
const agent = (id, more) => ({ id, kind: 'claude', model: how === 'other model' ? 'small' : default_model, status: 'working', parent: null, last_line: '', ...more })
if (what !== 'list') appendFileSync(join(home, 'calls'), JSON.stringify(args) + '\n')
if (what === 'start') writeFileSync(file, JSON.stringify({ looks: 0, agents: [agent('r1', { status: how === 'waits' ? 'blocked' : 'done', last_line: 'Which way?' })] }))
if (what === 'send') writeFileSync(file, JSON.stringify({ looks: 2, agents: [agent('r1', { status: 'idle' }), agent('r2', { parent: 'r1' })] }))
if (what === 'list') {
  const now = read()
  if (now.looks && !--now.looks) {
    now.agents.forEach(one => { one.status = 'idle' })
    const folder = join(records, 'projects', 'made-up', 'session', 'subagents')
    mkdirSync(folder, { recursive: true })
    const usage = { input_tokens: 20, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 20 }
    writeFileSync(join(folder, 'agent-1.jsonl'), JSON.stringify({ type: 'assistant', message: { id: 'msg_3', model: 'claude-opus-5-6', usage, content: [] } }) + '\n')
    mkdirSync('.cosmo', { recursive: true })
    writeFileSync('.cosmo/notes', 'x')
    writeFileSync('sum.mjs', 'export const sum = (a, b) => a + b\n')
  }
  if (now.agents.length) writeFileSync(file, JSON.stringify(now))
  console.log(JSON.stringify({ agents: now.agents }))
}
