import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { describe, expect, it, vi } from 'vitest'
import { MethodError } from '../../src/core/control'
import { Asks } from '../../src/main/browser/asks'
import { isAllowedFile } from '../../src/main/browser/guard'
import { readKey } from '../../src/main/browser/hands'
import { lineOf, PageLog } from '../../src/main/browser/log'
import type { Tab } from '../../src/main/browser/tab'
import { type Desk, Params } from '../../src/main/control/method'
import { browserMethods } from '../../src/main/control/methods/browser'
import { fit } from '../../src/shared/browser'
import { folder } from '../core/util/sandbox'

vi.mock('electron', () => ({ app: {}, session: {}, nativeImage: {} }))

describe('who may do what in which browser', () => {
  const [shop, tree] = [folder('browser-shop'), folder('browser-tree')]
  const runs = [
    { id: 'lead', agent: 'claude_code', cwd: '', permission: 'auto', state: 'working' }, { id: 'planner', agent: 'codex', cwd: tree, permission: 'plan', state: 'working' }
  ]
  const asked: { key: object; caller: { session: string; mayAct: boolean; name: string }; command: string }[] = []
  const app = {
    workspaces: { all: () => [{ root: shop }] },
    sessions: { run: (_: string, id: string) => runs.find((run) => run.id === id) ?? null, of: () => ({ runs: () => runs }) },
    browsers: { useOf: (key: object) => ({ run: (caller: any, command: string) => asked.push({ key, caller, command }) }) }
  }
  const ask = (command: string, params: object, workspace: string | null = shop) => {
    browserMethods({ app } as unknown as Desk)[`browser.${command}`]!(new Params({ ...params }), { id: '1', method: `browser.${command}`, params, workspace }, new AbortController().signal)
    return asked.at(-1)!
  }

  it('a session has the browser of its own worktree, wherever it calls from', () => {
    expect(ask('open', { session: 'lead', folder: tree })).toMatchObject({ key: { root: shop, cwd: shop }, caller: { session: 'lead', name: 'Claude Code', mayAct: true }, command: 'open' })
    expect(ask('click', { session: 'planner', folder: shop })).toMatchObject({ key: { root: shop, cwd: tree }, caller: { mayAct: false } })
    expect(() => ask('open', { session: 'someone' })).toThrow(MethodError)
  })

  it('who does not say who they are gets no more than the agents that work there', () => {
    expect(ask('open', { folder: path.join(shop, 'src') })).toMatchObject({ key: { cwd: shop }, caller: { session: '', mayAct: true } })
    expect(ask('open', { folder: tree })).toMatchObject({ key: { root: shop, cwd: tree }, caller: { session: '', mayAct: false } })
    expect(() => ask('open', { folder: '/' })).toThrow('no open workspace has this folder')
  })
})

it('a page has only files that really are in the folder of its task', () => {
  const [task, other] = [folder('browser-task'), folder('browser-other')]
  fs.writeFileSync(path.join(task, 'index.html'), '')
  fs.writeFileSync(path.join(other, 'secret'), '')
  fs.symlinkSync(path.join(other, 'secret'), path.join(task, 'link'))
  const may = (file: string): boolean => isAllowedFile(pathToFileURL(file).href, task)
  expect([may(path.join(task, 'index.html')), may(path.join(task, 'not-there.css'))]).toEqual([true, true])
  expect([may(path.join(other, 'secret')), may(path.join(task, 'link')), may(`${task}-more/x`), isAllowedFile('file://server/share/x', task), isAllowedFile('nonsense', task)]).toEqual([false, false, false, false, false])
})

it('asks one thing after the other, the page that waits first, and a page that is gone gets a no', async () => {
  const asks = new Asks(() => {})
  const [one, two] = [{} as Tab, {} as Tab]
  const download = asks.put({ kind: 'download', name: 'a.csv', bytes: 1, site: 'x' }, one)
  const dialog = asks.put({ kind: 'dialog', dialog: 'prompt', text: 'Name?', value: '', site: 'x' }, two)
  expect(asks.current).toMatchObject({ kind: 'dialog', text: 'Name?' })
  expect([asks.dialogOf(one), asks.dialogOf(two)?.text]).toEqual([null, 'Name?'])
  asks.answer(asks.current!.id, '')
  expect(await dialog).toBe('')
  asks.drop(one)
  expect([await download, asks.current]).toEqual([null, null])
})

it('counts errors, says the same one once, and does not grow without end', () => {
  const log = new PageLog(() => {})
  for (let i = 0; i < 3; i++) log.console('error', 'No price', 'http://localhost/app.js?v=2', 4)
  log.console('error', 'Failed to load resource: 500', '', 0)
  log.request('http://localhost/api', 'GET 500')
  log.console('warning', 'Old', '', 0)
  expect([log.errors, log.warnings, log.entries.length]).toEqual([4, 1, 3])
  expect(log.entries[0]).toMatchObject({ text: 'No price', source: 'http://localhost/app.js:4', count: 3 })
  for (let i = 0; i < 1000; i++) log.console('info', `${i}`, '', 0)
  expect(log.entries).toHaveLength(400)
  // A page that goes takes its lines with it, but for the request that brings the next one.
  log.console('error', 'Old page', '', 0)
  log.leaves()
  log.request('http://localhost/next', 'GET 500')
  log.arrived()
  expect([log.errors, log.warnings, log.entries.map(({ source }) => source)]).toEqual([1, 0, ['http://localhost/next']])
  log.clear()
  expect([log.errors, log.entries.length]).toEqual([0, 0])
})

it('tells the newest errors, a failed request before what it brought about', () => {
  const log = new PageLog(() => {})
  log.console('error', 'Old', '', 0)
  for (let i = 0; i < 2; i++) log.console('error', 'Not saved', 'http://localhost/app.js', 4)
  log.console('warning', 'Slow', '', 0)
  log.request('http://localhost/api', 'POST 422')
  expect(log.latest(3, 3).map(lineOf)).toEqual(['failed request: POST 422 http://localhost/api', 'error: Not saved (http://localhost/app.js:4) ×2'])
  expect(log.latest(4, 2)).toHaveLength(2)
  expect(log.latest(0, 3)).toEqual([])
})

it('knows which change was refused, until one goes through or another page comes', () => {
  const log = new PageLog(() => {})
  const start = performance.now()
  log.asked(1)
  expect(log.isWaiting(start)).toBe(true)
  // A stream that was there before is not waited for.
  expect(log.isWaiting(performance.now() + 1)).toBe(false)
  log.answered(1, 'POST', 'http://localhost/api', 422)
  expect([log.isWaiting(start), log.refused]).toEqual([false, expect.objectContaining({ request: 'POST http://localhost/api', why: '422' })])
  // What only reads, and what the page gave up, says nothing about it.
  log.answered(2, 'GET', 'http://localhost/api', 200)
  log.answered(3, 'PUT', 'http://localhost/api', null)
  expect(log.refused).not.toBeNull()
  log.answered(4, 'POST', 'http://localhost/api', 201)
  expect(log.refused).toBeNull()
  log.answered(5, 'GET', 'http://localhost/api', 500)
  expect(log.refused).toBeNull()
  log.answered(6, 'DELETE', 'http://localhost/api', 'CONNECTION_REFUSED')
  expect(log.refused?.why).toBe('CONNECTION_REFUSED')
  log.leaves()
  expect(log.refused).toBeNull()
})

it('reads keys as people write them', () => {
  expect(readKey('enter')).toMatchObject({ key: 'Enter', text: '\r', modifiers: 0 })
  expect(readKey('Shift+Tab')).toMatchObject({ key: 'Tab', modifiers: 8 })
  expect(readKey('x')).toMatchObject({ key: 'x', code: 'KeyX', text: 'x' })
  expect(readKey('Mod+a')).not.toHaveProperty('text')
  expect(readKey('F5')).toMatchObject({ key: 'F5', number: 116 })
  expect(readKey('+')).toMatchObject({ key: '+', text: '+' })
  expect([readKey('Hyper+x'), readKey('Banana'), readKey('F13')]).toEqual([null, null, null])
})

it('a device keeps its size and is shown smaller where it does not fit', () => {
  const full = fit({ width: 600, height: 700 }, 'full', 100)
  expect(full.view).toEqual({ x: 0, y: 0, width: 600, height: 700 })
  expect(fit({ width: 600, height: 700 }, 'full', 200).width).toBe(300)
  const phone = fit({ width: 600, height: 600 }, 'phone', 100)
  expect(phone.scale).toBeLessThan(1)
  expect(phone.view.width / phone.scale).toBeCloseTo(phone.width, -1)
  expect(phone.view.x * 2 + phone.view.width).toBeCloseTo(600, -1)
})
