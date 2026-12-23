import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import * as memory from '../../src/core/memory'
import { gitStarts } from '../../src/core/process'
import { RepoCode, Workspace, WorkspaceInUse } from '../../src/core/workspace'
import { useTemp } from './util/temp'

const temp = useTemp()
/** The workspace of this test, with everything written that opening it writes. */
async function open(): Promise<Workspace> {
  fs.mkdirSync(temp.at('shop'), { recursive: true })
  const ws = Workspace.open(temp.at('shop'))
  await ws.ready
  return ws
}

it('opens a folder, by its real path and without git, and never makes one that is not there', async () => {
  const starts = gitStarts()
  const ws = await open()
  expect([ws.root, ws.name(), ws.isGit()]).toEqual([temp.at('shop'), 'shop', false])
  expect(gitStarts()).toBe(starts)
  expect(fs.readdirSync(temp.at('shop', '.cosmo', 'skills')).length).toBeGreaterThan(0)
  const missing = temp.at('unmounted', 'shop')
  expect(() => Workspace.open(missing)).toThrow(`${missing} is not a folder`)
  expect(fs.existsSync(temp.at('unmounted'))).toBe(false)
  expect(() => Workspace.open(temp.write(temp.at('file'), ''))).toThrow(/is not a folder/)
})

it('changes nothing in the git of a project by opening it; what the user or an agent adds shows', async () => {
  const shop = temp.at('shop')
  fs.mkdirSync(shop, { recursive: true })
  const git = (...args: string[]): string[] => execFileSync('git', args, { cwd: shop, encoding: 'utf8' }).split('\n').filter(Boolean)
  const seen = (): string[] => git('status', '--porcelain', '-uall').map((line) => line.slice(3))
  git('init', '-q')
  const ws = await open()
  expect(fs.existsSync(path.join(shop, '.cosmo/skills/cosmo-protocol/SKILL.md'))).toBe(true)
  expect(seen()).toEqual([])
  temp.write(path.join(shop, '.cosmo/skills/our-release/SKILL.md'), '---\nname: our-release\ndescription: How we release\n---\nSlowly.\n')
  memory.append(ws.store, 'Prices', 'ada', 'They are in cents.')
  expect(seen()).toEqual(['.cosmo/memory/README.md', '.cosmo/memory/prices.md', '.cosmo/skills/our-release/SKILL.md'])
})

it('tells what trusting it would run', async () => {
  temp.write(temp.at('shop', '.cosmo', 'worktree.json'), JSON.stringify({ setup: ['npm ci'], archive: ['rm -rf x'] }))
  const code = (await open()).repoCode()
  expect(code).toMatchObject({ setup: ['npm ci'], archive: ['rm -rf x'], hooks: [] })
  expect([RepoCode.isEmpty(code), RepoCode.isEmpty({ setup: [], archive: [], hooks: [] })]).toEqual([false, true])
})

describe('the lock', () => {
  const file = (): string => temp.at('shop', '.cosmo', 'app.lock')
  const readable = process.platform !== 'win32'
  let other: ChildProcess | null = null
  afterEach(() => other?.kill('SIGKILL'))

  /** Another process that holds the workspace, as another Cosmo would. */
  async function openElsewhere(root: string): Promise<ChildProcess> {
    const script = `const fs = require('fs'), { O_RDWR, O_CREAT, O_NONBLOCK } = fs.constants
      const flags = { darwin: 0x20 | O_NONBLOCK, win32: 0x10000000 }[process.platform] ?? 0
      const fd = fs.openSync(${JSON.stringify(path.join(root, '.cosmo', 'app.lock'))}, O_RDWR | O_CREAT | flags)
      if (!flags) require('child_process').execFileSync('flock', ['-nx', '3'], { stdio: ['ignore', 'ignore', 'ignore', fd] })
      fs.writeSync(fd, process.pid + ' 0\\n')
      console.log('held')
      setInterval(() => {}, 1000)`
    other = spawn(process.execPath, ['-e', script], { stdio: ['ignore', 'pipe', 'inherit'] })
    await once(other.stdout!, 'data')
    return other
  }

  it('is shared in this program, and free after the last one lets go', async () => {
    const ws = await open()
    const [first, second] = [await ws.lock(), await (await open()).lock()]
    first.release()
    first.release()
    if (readable) expect(fs.readFileSync(file(), 'utf8')).toMatch(new RegExp(`^${process.pid} `))
    second.release()
    await expect.poll(() => fs.readFileSync(file(), 'utf8')).toBe('')
  })

  it('left by an app that crashed is no lock, even if its id is a running program again', async () => {
    const ws = await open()
    fs.writeFileSync(file(), `${process.ppid} 0\n`)
    ;(await ws.lock()).release()
  })

  it('of another Cosmo keeps it shut, until that ends', async () => {
    const ws = await open()
    const holder = await openElsewhere(ws.root)
    const refused = await ws.lock().catch((e: unknown) => e)
    expect(refused).toBeInstanceOf(WorkspaceInUse)
    expect(refused).toMatchObject({ kind: 'in_use', root: ws.root, ...(readable && { pid: holder.pid }) })
    holder.kill('SIGKILL')
    await once(holder, 'exit')
    ;(await ws.lock()).release()
  })
})
