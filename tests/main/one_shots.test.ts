import { folder } from '../core/util/sandbox'
import fs from 'node:fs'
import path from 'node:path'
import { beforeEach, expect, it, vi } from 'vitest'
import { AppConfig } from '../../src/core/config'
import { ask } from '../../src/core/oneshot'
import type { RunSpec, RunState } from '../../src/core/orchestrator'
import { Store } from '../../src/core/store'
import type { App } from '../../src/main/app'
import { serveOneShots } from '../../src/main/one_shots'

vi.mock('electron', () => ({ app: { getPath: () => '' }, nativeTheme: {} }))

let root = ''
let store: Store
let spec: RunSpec | null
let state: RunState
let stopped: string[]
beforeEach(() => {
  root = folder('asks')
  store = new Store(root)
  store.ensure()
  spec = null
  state = 'working'
  stopped = []
  serveOneShots({
    workspaces: { all: () => [{ root, ws: { store } }] }, settings: { get: () => AppConfig.default() }, messages: { tell: () => {} },
    sessions: {
      of: () => ({ start: (one: RunSpec) => { spec = one; return 'run' }, stop: (id: string) => void stopped.push(id) }),
      run: () => ({ state })
    }
  } as unknown as App)
})
/** The two files the first message names. */
const files = (): string[] => fs.readdirSync(store.runsDir()).map((name) => path.join(store.runsDir(), name))
const answerFile = (): string => files().find((file) => file.endsWith('.request.md'))!.replace('.request.md', '.answer.md')

it('asks an agent without a headless mode in a session, and ends the session with its answer', async () => {
  const answer = ask('antigravity', '', 'Write the intent.', root)
  await vi.waitFor(() => expect(spec).not.toBeNull())
  expect(spec).toMatchObject({ placement: 'main', plain: true, cwd: root, seat: { agent: 'antigravity' } })
  expect(fs.readFileSync(files()[0]!, 'utf8')).toContain('Write the intent.')
  fs.writeFileSync(answerFile(), 'A booking app.')
  expect(await answer).toBe('A booking app.')
  await vi.waitFor(() => expect(stopped).toEqual(['run']))
  expect(files()).toEqual([])
})

it('says so when the session ends without an answer, or no project is open there', async () => {
  const answer = ask('antigravity', '', 'Write the intent.', root)
  await vi.waitFor(() => expect(spec).not.toBeNull())
  state = 'failed'
  await expect(answer).rejects.toThrow(/\S/)
  await vi.waitFor(() => expect(files()).toEqual([]))
  expect(stopped).toEqual([])
  await expect(ask('antigravity', '', 'Write it.', folder('elsewhere'))).rejects.toThrow(/\S/)
})
