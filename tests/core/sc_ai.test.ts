import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { readJson } from './util/sandbox'
import { configDir } from '../../src/core/config/dir'
import * as ai from '../../src/core/sc_ai'
import { keepEnds, plainOutput } from '../../src/core/sc_ai/briefs'

const { Action, Recipe, Recipes, recipePrompt } = ai

describe('the brief', () => {
  it('for a refused commit says why, as data', () => {
    const why = ['\u001b[31mhusky - pre-commit hook exited with code 1\u001b[0m', 'npm notice x\n> eslint .\n  3:1 error', 'npm warn config x\nfatal: unable to auto-detect email address', '  \n ']
    expect(why.map(ai.summarizeCommitFailure)).toEqual(['Pre-commit hook failed.', 'Lint failed during commit.', 'fatal: unable to auto-detect email address', 'Commit failed.'])
    expect(plainOutput('a\r\nb\rc\u0007\td\u001b]8;;https://x\u0007link\u001b]8;;\u0007')).toBe('a\nb\nc\tdlink')
    const text = ai.fixCommitFailurePrompt('/w/t', 'Fix it\n', 'hook said no\r\nline2', [{ path: 'src/a.rs', status: 'M', area: 'staged' }])
    expect(text).toMatch(/^A git commit in this worktree was refused\./)
    for (const part of ['- Commit message tried: "Fix it"', '  - "src/a.rs" (M, staged)', 'Never use --no-verify.', '"hook said no\\nline2"']) expect(text).toContain(part)
  })

  it('for conflicts follows the operation', () => {
    const rebase = ai.resolveConflictsPrompt('rebase', '/w', [['a.rs', 'Both modified']])
    expect(rebase).toMatch(/^A rebase in this worktree stopped on conflicts\./)
    for (const part of ['- Skip with: git rebase --skip', '  - "a.rs" (Both modified)', 'REBASE_HEAD', 'index.lock']) expect(rebase).toContain(part)
    const merge = ai.resolveConflictsPrompt('merge', '/w', [['a.rs', 'Both added']])
    expect(merge).toContain('A merge cannot skip a change')
    expect(merge).not.toContain('Skip with')
    const paused = ai.resolveConflictsPrompt('cherry_pick', '/w', [])
    expect(paused).toMatch(/^A cherry-pick is paused in this worktree/)
    expect(paused).toContain('git cherry-pick --continue')
    expect(paused).not.toContain('Files in conflict')
    expect(ai.resolveConflictsPrompt('rebase', '/w', [])).toContain('git commit --amend --no-edit')
  })

  it('for failed checks has the end of the log', () => {
    const text = ai.fixChecksPrompt(3, 'T', 'u', '/w', [['CI / test', 'https://x'], ['lint', '']], `${'setup\n'.repeat(5000)}boom at the end`)
    expect(text).toMatch(/^Checks of pull request #3 failed\./)
    for (const part of ['  - "CI / test" "https://x"', '  - "lint"\n', 'characters omitted', 'boom at the end"']) expect(text).toContain(part)
    expect(ai.fixChecksPrompt(3, 'T', 'u', '/w', [], ' ')).not.toContain('failing log')
    const kept = keepEnds('x'.repeat(20_000), 1000)
    expect(kept).toContain('[...19000 characters omitted...]')
    expect(kept.startsWith('x'.repeat(350))).toBe(true)
    for (const room of [100, 101, 102, 103]) expect(keepEnds('😀'.repeat(500), room).isWellFormed()).toBe(true)
  })
})

describe('recipes', () => {
  it('fall through from the repository to the global one to the built-in prompt', () => {
    const recipes = new Recipes()
    const root = path.resolve('/w/repo')
    recipes.setGlobal('commitMessage', { ...Recipe.default(), model: 'm-global', template: 'G {basePrompt}' })
    recipes.setRepo(root, 'commitMessage', { ...Recipe.default(), model: 'm-repo', template: '  ' })
    const got = recipes.resolve(root, 'commitMessage')
    expect([got.model, recipePrompt(got, 'BASE', [])]).toEqual(['m-repo', 'G BASE'])
    expect(recipes.resolve(null, 'commitMessage').model).toBe('m-global')
    expect(recipes.overrides()).toEqual([[expect.any(String), ['commitMessage']]])
    recipes.setRepo(root, 'commitMessage', Recipe.default())
    expect(recipes.overrides()).toEqual([])
    expect(recipePrompt(Recipe.default(), 'BASE', [])).toBe('BASE')
    const template = { ...Recipe.default(), template: 'A {basePrompt} on {branch} {unknown} {not a var} {' }
    expect(recipePrompt(template, 'B {branch}', [['branch', 'main']])).toBe('A B {branch} on main {unknown} {not a var} {')
    expect(Action.ALL.filter(Action.isText)).toEqual(['commitMessage', 'pullRequest', 'updateDesigns'])
    expect(Action.variables('fixChecks')).toEqual(['basePrompt'])
  })

  // F3
  it('of a newer version still read, value by value', () => {
    const recipes = Recipes.from({
      global: { commitMessage: { model: 'm1', effort: 'beyond', agent: 'agent-of-tomorrow' }, squashCommits: { model: 'm2' }, pullRequest: { effort: 'high', template: 'T' } },
      repos: { '/w': { rebaseOnto: {}, fixChecks: { effort: 'turbo', model: 'm3' } } }
    })
    expect(recipes.global.get('commitMessage')).toEqual({ agent: null, model: 'm1', effort: 'beyond', template: null })
    expect([...recipes.global.keys()]).toEqual(['commitMessage', 'pullRequest'])
    expect(recipes.global.get('pullRequest')?.effort).toBe('high')
    expect(recipes.repos.get('/w')).toEqual(new Map([['fixChecks', { agent: null, model: 'm3', effort: 'turbo', template: null }]]))
  })

  // F1
  it('are changed as they are on disk, and not written over a damaged file', () => {
    const recipe = (model: string): ai.Recipe => ({ ...Recipe.default(), model })
    Recipes.update((r) => r.setGlobal('commitMessage', recipe('a')))
    // Another window saved one meanwhile.
    Recipes.update((r) => r.setGlobal('fixChecks', recipe('b')))
    const file = path.join(configDir(), 'source-control-ai.json')
    expect(readJson(file)).toEqual({ global: { commitMessage: { model: 'a' }, fixChecks: { model: 'b' } }, repos: {} })
    expect(Recipes.load().resolve(null, 'fixChecks').model).toBe('b')
    fs.writeFileSync(file, '{ damaged')
    expect(() => Recipes.update((r) => r.setGlobal('fixChecks', recipe('c')))).toThrow('is not valid JSON')
  })
})
