import { addAgent, eventually, open, settings } from './bench'
import fs from 'node:fs'
import path from 'node:path'
import { expect, it } from 'vitest'
import { folder } from '../util/sandbox'
import * as bus from '../../../src/core/bus'
import * as inbox from '../../../src/core/inbox'
import { Orchestrator } from '../../../src/core/orchestrator'
import { Workspace } from '../../../src/core/workspace'

const ask = (o: Orchestrator, from: string, body: string): void =>
  bus.post(o.workspace.store, { ...bus.Envelope.new_('ask', 'lead', body), from_run: from })

it('hears an agent by its file, without a clock', async () => {
  const workspace = Workspace.open(folder('ws'))
  const o = await Orchestrator.open(workspace, settings())
  const { id } = addAgent(o)
  // The system's watcher begins a moment after it is asked to; `tick()` is there for what comes before.
  await eventually(() => {
    ask(o, id, 'hello')
    return inbox.load(workspace.store).length
  }).toBeGreaterThan(0)
  await o.shutdown()
  await workspace.ready
})

it('is told what agents said while it was closed, once, and nothing from before it closed', async () => {
  const root = folder('ws')
  const first = await open(root)
  const { store } = first.workspace
  const { id } = addAgent(first)
  ask(first, id, 'before')
  await eventually(() => inbox.load(store)).toHaveLength(1)
  await first.shutdown()
  const next = await open(root)
  expect(inbox.load(store)).toHaveLength(1)
  // A broken line is one lost message, not the end of them.
  fs.appendFileSync(path.join(store.busDir(), 'outbox.jsonl'), '{"kind":\n')
  ask(next, id, 'after')
  await eventually(() => inbox.load(store).map((item) => item.body).sort()).toEqual(['after', 'before'])
})
