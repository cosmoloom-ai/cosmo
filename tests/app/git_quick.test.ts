import fs from 'node:fs'
import path from 'node:path'
import { expect, it } from 'vitest'
import { call, git, write } from './git_tools'
import { launch } from './harness'
import { repository } from './repository'

// Several things asked of one repository before the first is done: each is done, in the order they came, and none only told as done.

const FILES = { 'a.txt': 'a\n', 'b.txt': 'b\n', 'c.txt': 'c\n' }

it('does every one of several quick requests, and one that was clicked twice once', async () => {
  let shop = ''
  await using t = await launch({
    trusted: true, projects: { shop: FILES },
    prepare(home) {
      shop = path.join(home, 'shop')
      repository(shop)
      git(shop, 'switch', '-c', 'extra')
      for (const name of ['one', 'two', 'three']) {
        write(shop, { [`${name}.txt`]: `${name}\n` })
        git(shop, 'add', '-A')
        git(shop, 'commit', '-m', `Add ${name}`)
      }
      git(shop, 'switch', 'main')
    }
  })
  const at = { root: shop, cwd: shop }
  const hashes = git(shop, 'log', '--reverse', '--format=%H', 'main..extra').trim().split('\n')
  const subjects = (): string[] => git(shop, 'log', '--format=%s').trim().split('\n')

  // Three commits taken over, the last of them clicked twice.
  const before = subjects().length
  expect(await Promise.all([...hashes, hashes[2]].map((hash) => call(t, 'git.cherryPick', at, hash)))).toEqual([true, true, true, true])
  expect(subjects().slice(0, 3)).toEqual(['Add three', 'Add two', 'Add one'])
  expect(subjects()).toHaveLength(before + 3)

  // Two tags and two branches.
  await Promise.all([call(t, 'git.newTag', at, 'v1', 'HEAD', ''), call(t, 'git.newTag', at, 'v2', 'HEAD~1', ''), call(t, 'git.newBranch', at, 'left', null, false), call(t, 'git.newBranch', at, 'right', null, false)])
  expect(git(shop, 'tag', '--list').trim().split('\n')).toEqual(['v1', 'v2'])
  expect(git(shop, 'branch', '--format=%(refname:short)').trim().split('\n').sort()).toEqual(['extra', 'left', 'main', 'right'])

  // Two stashes back at once: what is taken off the list first moves the other one up.
  for (const [file, word] of [['a.txt', 'first'], ['b.txt', 'second'], ['c.txt', 'third']] as const) {
    write(shop, { [file]: `${word}\n` })
    expect(await call(t, 'git.stash', at, word)).toBe(true)
  }
  const list = git(shop, 'stash', 'list', '--format=%gd|%H|%s').trim().split('\n').map((line) => line.split('|') as [string, string, string])
  const [third, , first] = list.map(([ref, hash, message]) => ({ ref, hash, time: 0, message }))
  await Promise.all([call(t, 'git.takeStash', at, third, 'pop'), call(t, 'git.takeStash', at, first, 'pop')])
  const text = (name: string): string => fs.readFileSync(path.join(shop, name), 'utf8')
  expect([text('a.txt'), text('b.txt'), text('c.txt')]).toEqual(['first\n', 'b\n', 'third\n'])
  expect(git(shop, 'stash', 'list').trim().split('\n')).toHaveLength(1)

  // To delete one and to take one back are not the same thing.
  await call(t, 'review.discard', at, ['a.txt', 'c.txt'])
  const [second] = git(shop, 'stash', 'list', '--format=%gd|%H').trim().split('\n').map((line) => line.split('|') as [string, string])
  const row = { ref: second![0], hash: second![1], time: 0, message: 'second' }
  const [, undo] = await Promise.all([call(t, 'git.takeStash', at, row, 'apply'), call<string>(t, 'git.dropStash', at, row)])
  expect(text('b.txt')).toBe('second\n')
  expect(git(shop, 'stash', 'list')).toBe('')
  await call(t, 'review.undo', undo)
  expect(git(shop, 'stash', 'list')).toContain('second')
  expect(t.errors).toEqual([])
})
