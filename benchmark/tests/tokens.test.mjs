import { deepEqual, equal, ok } from 'node:assert/strict'
import { test } from 'node:test'
import { join } from 'node:path'
import { root, write } from './made-up.mjs'
const { countTokens } = await import('../tokens.mjs')

const line = (id, usage, { model = 'claude-opus-5-6', ...more } = {}) => JSON.stringify({ type: 'assistant', requestId: `req_${id}`, message: { id: `msg_${id}`, model, usage, content: [] }, ...more })
const usage = (input, written5m, written1h, read, output) => ({
  input_tokens: input, cache_creation_input_tokens: written5m + written1h, cache_read_input_tokens: read, output_tokens: output,
  cache_creation: { ephemeral_5m_input_tokens: written5m, ephemeral_1h_input_tokens: written1h },
})
const count = (name, files) => {
  write(files, join(root, name))
  return countTokens([join(root, name)])
}
const four = ({ input, written5m, written1h, read, output }) => [input, written5m, written1h, read, output]
const near = (a, b) => ok(Math.abs(a - b) < 1e-9, `${a} is not ${b}`)

test('counts an answer once, though it stands in several lines and files', () => {
  const answer = usage(1, 2, 3, 4, 5)
  const total = count('once', {
    'p/a.jsonl': [line(1, { ...answer, output_tokens: 1 }), line(1, answer), line(1, answer), line(2, answer)].join('\n') + '\n',
    'p/b.jsonl': line(1, answer) + '\n',
  })
  equal(total.answers, 2)
  deepEqual(four(total), [2, 4, 6, 8, 10])
  equal(total.all, 30)
})

test('takes sub-agents along and tells the models apart', () => {
  const total = count('agents', {
    'p/s.jsonl': line(1, usage(1e6, 0, 0, 0, 0)),
    'p/s/subagents/agent-1.jsonl': line(2, usage(0, 0, 0, 0, 1e6), { model: 'claude-haiku-4-5-20251001', isSidechain: true }),
    'p/s/subagents/agent-1.meta.json': '{}',
  })
  equal(total.files, 2)
  near(total.models['claude-opus-5-6'].dollars, 4)
  near(total.models['claude-haiku-4-5-20251001'].dollars, 5)
  near(total.dollars, 9)
})

test('has a price for each kind', () => {
  near(count('kinds', { 'a.jsonl': line(1, usage(1e6, 1e6, 1e6, 1e6, 1e6)) }).dollars, 4 + 5 + 8 + 0.2 + 20)
})

test('takes cache without its time as written for 5 minutes', () => {
  deepEqual(four(count('old', { 'a.jsonl': line(1, { input_tokens: 1, cache_creation_input_tokens: 7, output_tokens: 2 }) })), [1, 7, 0, 0, 2])
})

test('counts the model calls inside an answer, each at its own price', () => {
  const inner = { ...usage(0, 0, 0, 0, 1e6), type: 'message' }
  const total = count('inside', { 'a.jsonl': line(1, { ...inner, iterations: [inner, { ...usage(1e6, 0, 0, 0, 0), type: 'advisor_message', model: 'claude-fable-5' }] }) })
  deepEqual(four(total), [1e6, 0, 0, 0, 1e6])
  near(total.dollars, 20 + 10)
})

test('knows the price of long prompts', () => {
  near(count('short', { 'a.jsonl': line(1, usage(100_000, 0, 0, 0, 0), { model: 'claude-haiku-5-5' }) }).dollars, 0.01)
  near(count('long', { 'a.jsonl': line(1, usage(100_000, 0, 0, 100_000, 0), { model: 'claude-haiku-5-5' }) }).dollars, 0.05 + 0.005)
})

test('says when it has no price, and skips what is no answer', () => {
  const total = count('odd', {
    'a.jsonl': [line(1, usage(1, 0, 0, 0, 1), { model: 'other' }), line(2, usage(9, 9, 9, 9, 9), { model: '<synthetic>' }), '{"type":"user","message":{}}', '{"type":"assist'].join('\n'),
  })
  deepEqual(total.unpriced, ['other'])
  equal(total.answers, 1)
  equal(count('none', {}).all, 0)
})
