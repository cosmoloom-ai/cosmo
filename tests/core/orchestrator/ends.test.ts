import fs from 'node:fs'
import { describe, expect, it } from 'vitest'
import { addAgent, eventually, itemsOf, open, settle, withTranscript } from './bench'

describe('the end of a session', () => {
  it('is told once, and not when it sleeps or goes on by itself', async () => {
    const o = await open()
    const all: { id: string; state: string }[] = []
    o.on('ended', (end) => all.push(end))
    const [ends, fails, stopped, sleeps, goesOn] = Array.from({ length: 5 }, () => addAgent(o, { state: 'working' }))
    withTranscript(sleeps!.run)
    ends!.screen.exit(true)
    fails!.screen.exit(false)
    o.stop(stopped!.id)
    o.stop(stopped!.id)
    o['lifecycle'].hibernate(sleeps!.run)
    o.sendFromChat(goesOn!.id, 'and this', false)
    goesOn!.screen.exit(true)
    await eventually(() => all).toHaveLength(3)
    await eventually(() => o.chat(goesOn!.id)!.queued).toEqual([])
    await settle()
    const told = [{ id: ends!.id, state: 'done' }, { id: fails!.id, state: 'failed' }, { id: stopped!.id, state: 'stopped' }]
    expect(all).toHaveLength(3)
    expect(all).toEqual(expect.arrayContaining(told))
    expect(itemsOf(o, ends!.id)).toEqual([{ type: 'status', text: 'The agent ended' }])
    o.stop(goesOn!.id)
  })
})

describe('the tokens of a session', () => {
  it('are all its requests, each once, with those of its subagents', async () => {
    const o = await open()
    const { id, run } = addAgent(o)
    expect(await o.tokens(id)).toBeNull()
    const request = (id: string, input: number, output: number): object => {
      const usage = { input_tokens: input, output_tokens: output, cache_read_input_tokens: 100 }
      return { type: 'assistant', requestId: `r-${id}`, timestamp: new Date().toISOString(), message: { id, model: 'claude-opus-5-5', usage } }
    }
    // One reply is written as several records with the counts so far.
    const file = withTranscript(run, [request('m1', 10, 1), request('m1', 10, 5), request('m2', 20, 7)])
    expect(await o.tokens(id)).toEqual({ input: 30, output: 12, cache_read: 200, cache_write: 0 })
    const subagents = `${file.replace(/\.jsonl$/, '')}/subagents`
    fs.mkdirSync(subagents, { recursive: true })
    fs.writeFileSync(`${subagents}/agent-1.jsonl`, `${JSON.stringify(request('m9', 1000, 1))}\n`)
    fs.appendFileSync(file, `${JSON.stringify(request('m3', 1, 1))}\n`)
    expect(await o.tokens(id)).toEqual({ input: 1031, output: 14, cache_read: 400, cache_write: 0 })
    expect(await o.tokens('nobody')).toBeNull()
  })
})
