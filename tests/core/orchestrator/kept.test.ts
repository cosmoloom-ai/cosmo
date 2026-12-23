import { folder } from '../util/sandbox'
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { eventually, itemsOf, open, runOf, settings, stateOf } from './bench'
import { agent, useCli, useCore } from './programs'
import { workspace_trust } from '../../../src/core/config'
import { t } from '../../../src/core/i18n'
import * as inbox from '../../../src/core/inbox'
import { type Orchestrator, RunSpec, RunState } from '../../../src/core/orchestrator'
import * as ptyd from '../../../src/core/ptyd'
import * as term from '../../../src/core/term'

// The window closes and the agents go on, in the background core.
const core = folder('core')
useCli()
useCore(core)

const plain = (): RunSpec => ({ ...RunSpec.default(), title: 'kept', plain: true })
const screenOf = (o: Orchestrator, id: string): string => o.terminal(id)?.lines().join('\n') ?? ''
const kept = async (id: string): Promise<boolean> => (await term.keptSessions()).some((one) => one.key === id)

async function started(script: string): Promise<{ o: Orchestrator; id: string; root: string; config: ReturnType<typeof settings> }> {
  const config = settings(agent('claude', script))
  const o = await open(folder('ws'), config)
  const id = o.start(plain())
  await eventually(() => screenOf(o, id)).toContain('agent is up')
  expect(o.terminal(id)!.isKept()).toBe(true)
  return { o, id, root: o.workspace.root, config }
}

afterEach(async () => {
  for (const one of await term.keptSessions()) await (await term.attachKept(one.key))?.kill()
})

describe('an agent in the background core', () => {
  it('goes on when the window closes, and is there again with the next one', async () => {
    const { o, id, root, config } = await started(`console.log('agent is up'); typed((line) => { console.log('got ' + line); process.exit(0) })`)
    const pid = o.terminal(id)!.pid()
    await o.detach()
    expect(await kept(id)).toBe(true)

    const next = await open(root, config)
    expect(RunState.isLive(stateOf(next, id))).toBe(true)
    expect(next.resumeInterrupted()).toBe(0)
    expect(next.terminal(id)!.pid()).toBe(pid)
    await eventually(() => screenOf(next, id)).toContain('agent is up')
    next.terminal(id)!.input('hello\r')
    await eventually(() => stateOf(next, id)).toBe('done')
    expect((await next.log(id)).join('\n')).toContain('got hello')
    // What has ended leaves the core.
    await expect.poll(() => kept(id), { timeout: 15_000 }).toBe(false)
  })

  it('has said and asked meanwhile what the next window shows, once', async () => {
    const { o, id, root, config } = await started(`
      console.log('agent is up')
      cosmo(['send', 'user', 'before'])
      note('sent', '')
      hold('closed')
      cosmo(['done', 'built'])
      hook({ hook_event_name: 'PermissionRequest', session_id: 's-1', tool_name: 'Bash', tool_input: { command: 'ls' } })
      note('allowed', '')
      setInterval(() => {}, 1000)`)
    await eventually(() => fs.existsSync(path.join(root, 'sent'))).toBe(true)
    await eventually(() => inbox.load(o.workspace.store)).toHaveLength(1)
    await o.detach()
    fs.writeFileSync(path.join(root, 'closed'), '')
    const hooks = path.join(o.workspace.store.runsDir(), `${id}.hooks.jsonl`)
    await eventually(() => fs.existsSync(hooks) && fs.readFileSync(hooks, 'utf8').includes('PermissionRequest')).toBe(true)

    const next = await open(root, config)
    expect(next.reportOf(id)).toEqual({ ok: true, text: 'built' })
    const items = (): string[] => inbox.load(next.workspace.store).map((item) => item.kind)
    await eventually(() => items().sort()).toHaveLength(3)
    expect(items().filter((kind) => kind === 'approval')).toHaveLength(1)
    expect(itemsOf(next, id).filter((item) => item.type === 'done')).toHaveLength(1)
    // Its question is still held.
    next.answer(inbox.load(next.workspace.store).find((item) => item.kind === 'approval')!.id, 'yes')
    await eventually(() => fs.existsSync(path.join(root, 'allowed'))).toBe(true)
  })

  it('that ended meanwhile is done, not interrupted', async () => {
    const { o, id, root, config } = await started(`console.log('agent is up'); hold('closed')`)
    await o.detach()
    fs.writeFileSync(path.join(root, 'closed'), '')
    await expect.poll(async () => (await term.keptSessions()).find((one) => one.key === id)?.exited, { timeout: 15_000 }).toBe(true)
    const next = await open(root, config)
    await eventually(() => stateOf(next, id)).toBe('done')
    expect(next.resumeInterrupted()).toBe(0)
  })

  it('is interrupted, not failed, when the core dies: it says why and can come back', async () => {
    const { o, id, root } = await started(`console.log('agent is up'); setInterval(() => {}, 1000)`)
    process.kill(ptyd.readInfo(core)!.pid, 'SIGKILL')
    await expect.poll(() => stateOf(o, id), { timeout: 25_000 }).toBe('stopped')
    expect(itemsOf(o, id)).toContainEqual({ type: 'status', text: t('chat.core_lost') })
    expect(itemsOf(o, id).some((item) => item.type === 'error')).toBe(false)
    expect(runOf(o, id).interrupted).toBe(true)
    workspace_trust.setTrusted(root, true)
    expect(o.resumeInterrupted()).toBe(1)
    await eventually(() => screenOf(o, id)).toContain('agent is up')
  })

  it('ends with Cosmo when the user quits', async () => {
    const { o, id, root, config } = await started(`console.log('agent is up'); setInterval(() => {}, 1000)`)
    await o.shutdown()
    expect(await kept(id)).toBe(false)
    // It did not fail while Cosmo was away: the next one brings it back.
    const next = await open(root, config)
    expect(stateOf(next, id)).toBe('stopped')
    expect(runOf(next, id).interrupted).toBe(true)
  })
})
