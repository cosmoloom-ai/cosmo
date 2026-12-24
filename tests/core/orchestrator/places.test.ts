import { git, repo } from '../util/repo'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { eventually, open, runOf, stateOf } from './bench'
import { setTrusted } from '../../../src/core/config/workspace_trust'
import { RunSpec } from '../../../src/core/orchestrator'

describe('a run from a branch', () => {
  const from = (base: string) => ({ ...RunSpec.default(), title: 'Cart totals', prompt: 'Add them.', placement: 'worktree' as const, base })

  it('gets a worktree of its own that starts there', async () => {
    const root = repo()
    git(root, 'checkout', '-q', '-b', 'feature')
    git(root, 'commit', '-q', '--allow-empty', '-m', 'step one')
    git(root, 'checkout', '-q', 'main')
    const o = await open(root)
    const id = o.start(from('feature'))
    await eventually(() => o.run(id)!.branch).toMatch(/^cosmo\/cart-totals/)
    const { cwd } = o.run(id)!
    expect(cwd).not.toBe(root)
    expect(git(cwd, 'log', '-1', '--format=%s')).toBe('step one')
    o.stop(id)
  })

  it('works in the project\'s own folder there when the project is a folder of the repository', async () => {
    const root = repo()
    const web = path.join(root, 'packages/web')
    fs.mkdirSync(web, { recursive: true })
    fs.writeFileSync(path.join(web, 'page.ts'), 'export {}\n')
    git(root, 'add', '.')
    git(root, 'commit', '-qm', 'web')
    fs.mkdirSync(path.join(web, '.cosmo'), { recursive: true })
    fs.writeFileSync(path.join(web, '.cosmo/worktree.json'), JSON.stringify({ setup: ['pwd > setup.txt'] }))
    setTrusted(web, true)
    const o = await open(web)
    const id = o.start(from('main'))
    await eventually(() => o.run(id)!.branch).toMatch(/^cosmo\/cart-totals/)
    const { cwd } = o.run(id)!
    expect(cwd).toMatch(/[\\/]packages[\\/]web$/)
    expect(cwd.startsWith(root)).toBe(false)
    await eventually(() => fs.existsSync(path.join(cwd, 'setup.txt')) && fs.readFileSync(path.join(cwd, 'setup.txt'), 'utf8')).toMatch(/packages[\\/]web\s*$/)
    o.stop(id)
  })

  it('has none for a folder the repository around it does not know', async () => {
    const root = repo()
    const other = path.join(root, 'notes')
    fs.mkdirSync(other)
    const o = await open(other)
    const [asked, plain] = [o.start(from('main')), o.start({ ...from('main'), base: null })]
    await eventually(() => stateOf(o, asked)).toBe('failed')
    await eventually(() => o.run(plain)!.cwd).toBe(fs.realpathSync(other))
    expect(o.run(plain)!.branch).toBeNull()
    o.stop(plain)
  })

  it('fails where it cannot have one, and never works in the main folder', async () => {
    const root = repo()
    const [inRepository, elsewhere] = [await open(root), await open()]
    const runs = [[inRepository, inRepository.start(from('no-such-branch'))], [elsewhere, elsewhere.start(from('main'))]] as const
    for (const [o, id] of runs) {
      await eventually(() => stateOf(o, id)).toBe('failed')
      expect(runOf(o, id).command).toEqual([])
    }
  })
})

describe('two sessions of one name', () => {
  it('get a worktree and a branch each', async () => {
    const root = repo()
    const o = await open(root)
    const ids = [0, 1].map(() => o.start({ ...RunSpec.default(), title: 'Cart totals', prompt: 'Add them.', placement: 'worktree' }))
    await eventually(() => ids.every((id) => o.run(id)!.branch !== null)).toBe(true)
    const [a, b] = ids.map((id) => o.run(id)!)
    expect(a!.branch).toMatch(/^cosmo\/cart-totals/)
    expect(a!.branch).not.toBe(b!.branch)
    expect([a!.cwd, b!.cwd, root].length).toBe(new Set([a!.cwd, b!.cwd, root]).size)
    ids.forEach((id) => o.stop(id))
  })
})
