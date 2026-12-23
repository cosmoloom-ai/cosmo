import { expect, it } from 'vitest'
import { assignLanes } from '../../src/core/git/history'
import { graphLines } from '../../src/renderer/features/git/graph_lines'

/** `c: a b`: a commit and its parents, newest first. */
const laid = (...lines: string[]) => {
  const commits = lines.map((line) => {
    const [hash = '', parents = ''] = line.split(':')
    return { hash, parents: parents.split(' ').filter(Boolean), author: '', time: 0, refs: '', subject: '', lane: 0, through: [], parent_lanes: [] }
  })
  assignLanes(commits)
  return { commits, rows: graphLines(commits) }
}

it('joins a merged branch and leads it back to where it started', () => {
  // m merges b2 into main; b1 started at a.
  const { commits, rows } = laid('m: a2 b2', 'b2: b1', 'a2: a', 'b1: a', 'a:')
  expect(commits.map(({ lane }) => lane)).toEqual([0, 1, 0, 1, 0])
  expect(rows).toEqual([
    { into: [], past: [], fold: [] },
    { into: [1], past: [0], fold: [] },
    { into: [0], past: [1], fold: [] },
    { into: [1], past: [0], fold: [] },
    { into: [0], past: [], fold: [] }
  ])
})

it('lets every line of a row come from somewhere and go somewhere', () => {
  const { commits, rows } = laid('f: c', 'e: d b', 'd: b', 'c: b', 'b: a', 'a:')
  let below: number[] = []
  commits.forEach((commit, i) => {
    const { into, past, fold } = rows[i]!
    expect([...into, ...past, ...fold].sort()).toEqual(below)
    below = [...new Set([...past, ...commit.parent_lanes])].sort()
    expect(below).toEqual(commit.through)
  })
})
