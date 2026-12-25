import { folder } from '../util/sandbox'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { eventually, itemsOf, open, runOf, stateOf } from './bench'
import { AGENTS, configured, heard, resting, says, spec, texts } from './connected_bench'
import { useCore } from './programs'
import * as inbox from '../../../src/core/inbox'

useCore(folder('core'))

describe.each(AGENTS)('%s, connected through the background core', (agent) => {
  it('works on while the window is closed, and the next one shows it once', async () => {
    const config = configured()
    const o = await open(folder('ws'), config)
    const id = o.start(spec(agent, 'until there'))
    await eventually(() => runOf(o, id).proc.link?.inTurn).toBe(true)
    await eventually(() => heard(o).some((one) => JSON.stringify(one).includes('until there'))).toBe(true)
    expect(runOf(o, id).proc.link!.isKept()).toBe(true)
    await o.detach()
    fs.writeFileSync(path.join(o.workspace.root, 'there'), '')

    const next = await open(o.workspace.root, config)
    await eventually(() => says(next, id)).toEqual(['it is there'])
    await resting(next, id)
    expect(texts(next, id, 'user_message')).toEqual(['until there'])
    next.sendFromChat(id, 'and now', false)
    await eventually(() => says(next, id)).toEqual(['it is there', 'heard and now'])
    // Still the same process.
    expect(heard(next).filter((one) => one.started)).toHaveLength(1)
  })

  it.runIf(agent === 'claude_code')('still waits for a helper of its own, and hears of its end while the window is closed', async () => {
    const config = configured()
    const o = await open(folder('ws'), config)
    const id = o.start(spec(agent, 'share found'))
    await eventually(() => stateOf(o, id)).toBe('waiting_on_agent')
    await o.detach()
    const next = await open(o.workspace.root, config)
    expect(next.run(id)).toMatchObject({ state: 'waiting_on_agent', waiting_for: ['Look around'] })
    await next.detach()
    fs.writeFileSync(path.join(o.workspace.root, 'found'), '')
    const last = await open(o.workspace.root, config)
    await eventually(() => says(last, id)).toEqual(['shared it', 'heard from its helper'])
    await resting(last, id)
  })

  it('still waits for the answer to what it asked', async () => {
    const config = configured()
    const o = await open(folder('ws'), config)
    const id = o.start(spec(agent, 'run rm x'))
    await eventually(() => stateOf(o, id)).toBe('waiting')
    await o.detach()
    const next = await open(o.workspace.root, config)
    expect(stateOf(next, id)).toBe('waiting')
    next.answerPermission(id, inbox.load(next.workspace.store).find((item) => item.state === 'open')!.permission!, true)
    await eventually(() => says(next, id)).toEqual(['ran it'])
    expect(itemsOf(next, id).filter((item) => item.type === 'permission_request')).toMatchObject([{ state: 'allowed' }])
  })
})
