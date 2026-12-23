import fs from 'node:fs'
import { describe, expect, it } from 'vitest'
import { tempDir, write } from './util/repo'
import { Store } from '../../src/core/store'
import * as items from '../../src/core/work_items'
import { key } from '../../src/core/worktree_meta'

it('recognises the links of each service', () => {
  const known: [url: string, source: items.Source, group: items.Group, key: string][] = [
    ['https://github.com/acme/api/pull/5123', 'git_hub', 'review', 'acme/api#5123'],
    ['https://github.com/acme/api/issues/7?x=1', 'git_hub', 'issue', 'acme/api#7'],
    ['https://ghe.corp.example/acme/api/pull/3/files', 'git_hub', 'review', 'acme/api#3'],
    ['https://gitlab.com/g/sub/proj/-/merge_requests/9', 'git_lab', 'review', 'g/sub/proj!9'],
    ['https://gitlab.example/g/proj/-/work_items/4', 'git_lab', 'issue', 'g/proj#4'],
    ['https://linear.app/acme/issue/sta-1234/fix-login', 'linear', 'issue', 'STA-1234'],
    ['https://acme.atlassian.net/browse/PROJ-5', 'jira', 'issue', 'PROJ-5'],
    ['https://acme.atlassian.net/jira/software/projects/P/boards/1?selectedIssue=p-9&x=1', 'jira', 'issue', 'P-9'],
    ['https://bitbucket.org/acme/api/pull-requests/12/overview', 'other', 'review', 'acme/api#12'],
    ['https://codeberg.org/acme/api/pulls/8', 'other', 'review', 'acme/api#8'],
    ['https://dev.azure.com/acme/Shop/_git/api/pullrequest/31', 'other', 'review', 'api#31'],
    ['https://example.com/pulls/8', 'other', 'issue', ''],
    ['https://example.com/x', 'other', 'issue', '']
  ]
  for (const [url, source, group, itemKey] of known) expect(items.parse(` ${url} `)).toEqual({ url, source, group, key: itemKey })
  expect(['STA-1234', '123', 'https:///x', 'ftp://x/y', 'https://a b'].map(items.parse).slice(0, 4)).toEqual([null, null, null, null])
})

describe('the links of a workspace', () => {
  const [PR, ISSUE] = ['https://github.com/acme/api/pull/5', 'https://linear.app/acme/issue/STA-1/x']

  it('are added once, all or none, and removed by link or key', () => {
    const store = new Store(tempDir())
    expect([items.add(store, '/w', [PR, ISSUE, PR]), items.add(store, '/w', [PR])]).toEqual([2, 0])
    expect(() => items.add(store, '/w', ['https://example.com/ok', '#12'])).toThrow('#12 is not a full URL')
    expect(items.list(store, '/w').map((r) => r.key)).toEqual(['acme/api#5', 'STA-1'])
    expect(items.all(store).get(key('/w'))).toEqual(items.list(store, '/w'))
    expect([items.remove(store, '/w', 'STA-1'), items.remove(store, '/w', 'https://nope'), items.remove(store, '/w', ' '), items.remove(store, '/w', PR)]).toEqual([1, 0, 0, 1])
    expect(items.list(store, '/w')).toEqual([])
    items.add(store, '/w', ['https://example.com/a', 'https://example.com/b'])
    expect(items.remove(store, '/w', '')).toBe(0)
  })

  // F1
  it('are never written over a damaged file', () => {
    const store = new Store(tempDir())
    write(store.root(), { 'worktrees/references.json': '{ damaged' })
    expect(() => items.add(store, '/w', [PR])).toThrow('is not valid JSON')
    expect(fs.readdirSync(store.path('worktrees'))).toHaveLength(1)
  })
})

describe('the issue command', () => {
  it('comes from the nearest file that has one', () => {
    const root = tempDir()
    const expectIs = (command: string | null): void => expect(items.issueCommand(root)).toBe(command)
    expectIs(null)
    write(root, { 'cosmo.yaml': 'setup: make\nissueCommand: |\n  Fix {{artifact_url}}\n  Then test.\ndefaultTabs: []\n' })
    expectIs('Fix {{artifact_url}}\nThen test.')
    write(root, { 'cosmo.yaml': 'issueCommand: "a\\nb"\n' })
    expectIs('a\nb')
    write(root, { '.cosmo/worktree.json': '{"issueCommand":"Work on #{{issue}}"}' })
    expectIs('Work on #{{issue}}')
    write(root, { '.cosmo/issue-command': '  \n' })
    expectIs('Work on #{{issue}}')
    write(root, { '.cosmo/issue-command': 'Local {{issue}}\n', '.cosmo/worktree.json': '{ damaged' })
    expectIs('Local {{issue}}')
    fs.rmSync(`${root}/.cosmo/issue-command`)
    expectIs('a\nb')
  })

  it('is filled in once: a placeholder in the link stays as it is', () => {
    expect(items.renderIssueCommand('Fix {{artifact_url}} (#{{ issue }}) {{other}}', 'https://x/{{issue}}', 1)).toBe('Fix https://x/{{issue}} (#1) {{other}}')
  })
})
