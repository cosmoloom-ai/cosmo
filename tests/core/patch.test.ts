import fs from 'node:fs'
import path from 'node:path'
import { expect, it } from 'vitest'
import { commit, git, repo } from './util/repo'
import { splitPatch } from '../../src/core/patch'

it('splits a patch by file, whatever the names are', () => {
  const dir = repo()
  const names = ['a b/c d.txt', 'b.txt', 'gone.txt', 'ü.txt', 'run.sh', ...(process.platform === 'win32' ? [] : ['tab\tand "quote".txt', 'back\\slash.txt'])]
  commit(dir, 'before', Object.fromEntries(names.map((name) => [name, `${name}\n--- a/x\n`])))
  for (const name of names.filter((n) => !['gone.txt', 'run.sh', 'b.txt'].includes(n))) fs.writeFileSync(path.join(dir, name), `${name}\n--- a/x\n+++ b/other\ndiff --git a/fake b/fake\n`)
  fs.rmSync(path.join(dir, 'gone.txt'))
  git(dir, 'mv', 'b.txt', 'moved b.txt')
  git(dir, 'update-index', '--chmod=+x', 'run.sh')
  fs.writeFileSync(path.join(dir, 'empty new.txt'), '')
  git(dir, 'add', '-A')
  git(dir, 'update-index', '--chmod=+x', 'run.sh')
  for (const quotepath of ['true', 'false']) {
    const patch = `${git(dir, '-c', `core.quotepath=${quotepath}`, 'diff', '--cached', '-M', 'HEAD')}\n`
    const parts = splitPatch(patch)
    expect([...parts.keys()].sort()).toEqual([...names.filter((n) => n !== 'b.txt'), 'moved b.txt', 'empty new.txt'].sort())
    expect([...parts.values()].join('')).toBe(patch)
  }
  expect([splitPatch('').size, splitPatch('no patch\n').size]).toEqual([0, 0])
})
