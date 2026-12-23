import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import * as at from '../../src/core/review/places'
import { commit, git, read, repo, write } from './util/repo'

const there = (dir: string, name: string): boolean => fs.existsSync(path.join(dir, name))

describe('changes put away', () => {
  for (const ignored of [false, true]) {
    it(`go and come back whole, ${ignored ? 'also where' : 'and'} Cosmo's own folder is ${ignored ? '' : 'not '}ignored`, async () => {
      const dir = repo()
      write(dir, { 'a.txt': 'changed\n', 'new.txt': 'n\n', '.cosmo/state.json': '1', ...(ignored && { '.git/info/exclude': '.cosmo/\n' }) })
      expect(await at.stashSave(dir, 'half done')).toBe(true)
      expect([read(dir, 'a.txt'), there(dir, 'new.txt'), read(dir, '.cosmo/state.json')]).toEqual(['a\n', false, '1'])
      const [stash] = (await at.places(dir, dir)).stashes
      expect(stash).toMatchObject({ message: 'half done' })

      const back = await at.stashDrop(dir, stash!)
      expect((await at.places(dir, dir)).stashes).toEqual([])
      await back()
      await at.stashTake(dir, (await at.places(dir, dir)).stashes[0]!, 'pop')
      expect([read(dir, 'a.txt'), read(dir, 'new.txt')]).toEqual(['changed\n', 'n\n'])
      expect((await at.places(dir, dir)).stashes).toEqual([])
    })
  }
  it('say so when there is nothing to put away', async () => {
    expect(await at.stashSave(repo(), '')).toBe(false)
  })
})

describe('branches and tags', () => {
  it('are made, renamed and deleted, and a deleted one comes back', async () => {
    const dir = repo()
    await at.newBranch(dir, 'feature', 'main', true)
    const tip = commit(dir, 'work', { 'b.txt': 'b\n' })
    await at.newBranch(dir, 'other', 'main', true)
    await at.renameBranch(dir, 'feature', 'feature/cart')
    await expect(at.deleteBranch(dir, 'feature/cart', false)).rejects.toThrow()
    const back = await at.deleteBranch(dir, 'feature/cart', true)
    expect(git(dir, 'branch', '--format=%(refname:short)').split('\n')).toEqual(['main', 'other'])
    await back()
    expect(git(dir, 'rev-parse', 'feature/cart')).toBe(tip)

    await at.newTag(dir, 'v1', tip, '')
    const tagBack = await at.deleteTag(dir, 'v1')
    expect(git(dir, 'tag')).toBe('')
    await tagBack()
    expect(git(dir, 'rev-parse', 'v1^{commit}')).toBe(tip)
    await expect(at.newBranch(dir, '--force', 'main', false)).rejects.toThrow()
  })
})

it('compares two branches from where they parted', async () => {
  const dir = repo()
  git(dir, 'switch', '-q', '-c', 'feature')
  commit(dir, 'work', { 'b.txt': 'b\n' })
  git(dir, 'switch', '-q', 'main')
  commit(dir, 'elsewhere', { 'c.txt': 'c\n' })
  const found = await at.compare(dir, 'main', 'feature')
  expect([found.commits.length, found.behind]).toEqual([1, 1])
  expect(found.files.map(({ path }) => path)).toEqual(['b.txt'])
})

it('resets a branch and goes back to where it was', async () => {
  const dir = repo()
  const first = git(dir, 'rev-parse', 'HEAD')
  const second = commit(dir, 'two', { 'a.txt': 'two\n' })
  const back = await at.reset(dir, first, 'mixed')
  expect([git(dir, 'rev-parse', 'HEAD'), read(dir, 'a.txt')]).toEqual([first, 'two\n'])
  await back?.()
  expect(git(dir, 'rev-parse', 'HEAD')).toBe(second)
})
