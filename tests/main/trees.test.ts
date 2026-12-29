import path from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { Store } from '../../src/core/store'
import { Emitter } from '../../src/core/util/emitter'
import { StatusReader } from '../../src/core/worktrees/status'
import { Trees } from '../../src/main/git/trees'
import { git, repo, tempDir } from '../core/util/repo'

it('shows which worktrees there are before git has looked into each, and their states after that (S6)', async () => {
  const root = repo()
  git(root, 'worktree', 'add', '-q', '-b', 'cart', path.join(tempDir(), 'cart'))
  const ws = { store: new Store(path.join(root, '.cosmo')), events: new Emitter() }
  const workspaces = Object.assign(new Emitter(), { get: () => ({ root, ws }), find: () => null })
  const sessions = Object.assign(new Emitter(), { inFront: false, of: () => ({ runs: () => [] }) })
  const trees = new Trees(workspaces as never, sessions as never)

  const looked = Promise.withResolvers<void>()
  const { read } = StatusReader.prototype
  const slow = vi.spyOn(StatusReader.prototype, 'read').mockImplementation(async function (this: StatusReader, ...asked) {
    await looked.promise
    return read.apply(this, asked)
  })
  onTestFinished(() => slow.mockRestore())
  const changed = vi.fn()
  onTestFinished(trees.follow(root, changed))

  const states = async () => (await trees.shown(root)).trees.map(({ branch, status, reading }) => [branch, status?.dirty ?? null, reading])
  expect(await states()).toEqual([['main', null, true], ['cart', null, true]])
  expect(changed).not.toHaveBeenCalled()
  looked.resolve()
  await vi.waitFor(() => expect(changed).toHaveBeenCalled())
  expect(await states()).toEqual([['main', 0, false], ['cart', 0, false]])
})
