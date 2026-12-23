import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { RunInfo } from '../../src/core/orchestrator'
import { inUse } from '../../src/main/git/in_use'
import { git, repo, tempDir } from '../core/util/repo'

const run = (id: string, over: Partial<RunInfo>): RunInfo => ({ ...RunInfo.bare(id, 'idle', false), started: 1, ...over })

describe('what cleanup is told about a project', () => {
  it('has the folders of agents that run, of every session of a mission, and of the one on screen', () => {
    const root = repo()
    const tree = path.join(tempDir(), 'tree')
    git(root, 'worktree', 'add', '-q', '-b', 'tree', tree)
    const mission = { id: 'm-1', attempt: 'a-1', reviews: false }
    const runs = [
      run('works', { cwd: '/wt/a', state: 'working' }), run('ended', { cwd: '/wt/b', state: 'done', ended: 9 }), run('step', { cwd: '/wt/c', state: 'done', mission }),
      run('main', { cwd: '', state: 'working' }), run('shown', { cwd: tree, state: 'stopped' })
    ]
    const told = inUse(root, runs, (id) => id === 'shown', new Map([['a', { number: 4 } as never]]), [])
    expect(told.agents).toEqual(['/wt/a', root])
    expect(told.missions).toEqual(['/wt/c'])
    expect(told.active).toBe(tree)
    expect(told.activity).toContainEqual(['/wt/b', 9])
    expect([...told.open_prs]).toEqual([['a', 4]])
  })
})
