import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { expect, it } from 'vitest'
import { claude } from './agents'
import { launch, type TestApp } from './harness'

const PLAN = {
  title: 'Discount codes',
  steps: [
    { id: 'rules', title: 'Discount rules', brief: 'Add `src/discount.ts` with percentage and fixed codes.\n\nDone when the check passes.', owns: ['src/discount.ts'], checks: ['test -f src/discount.ts'] },
    { id: 'texts', title: 'Texts at checkout', brief: 'Say what a code did, in `src/texts.ts`.', owns: ['src/texts.ts'], checks: [] },
    { id: 'cart', title: 'Use codes in the cart', brief: 'Apply the discount in `src/cart.ts`.', needs: ['rules', 'texts'], owns: ['src/cart.ts'], checks: ['test -f src/discount.ts', 'grep -q discount src/cart.ts'] }
  ]
}

/** Plans when it is asked for a plan, does its step otherwise. The rules ask for a permission, and the cart gets it wrong until the user helps. */
const AGENT = claude(`heard(async (text) => {
  const put = (name, body) => fs.writeFileSync(path.join(process.cwd(), name), body)
  const plan = /cosmo mission plan (\\S+) --file/.exec(text)
  if (plan) {
    await wait(700)
    say('The checkout has one entry point, so two steps can run at the same time.')
    const file = path.join(process.env.COSMO_HOME_DIR, 'plan.json')
    fs.writeFileSync(file, ${JSON.stringify(JSON.stringify(PLAN))})
    say(await cosmo(['mission', 'plan', plan[1], '--file', file]))
    await cosmo(['done', 'Three steps; the first two are independent.'])
    return void await endTurn()
  }
  const step = /^# (?!Cosmo run)(.*)$/m.exec(text)?.[1] ?? ''
  if (step === 'Discount rules') {
    await permission('npm test -- discount')
    put('src/discount.ts', 'export const discount = 1\\n')
  } else if (step === 'Texts at checkout') put('src/texts.ts', 'export const saved = "You saved {amount}"\\n')
  else put('src/cart.ts', text.includes('Import it') ? 'import { discount } from "./discount"\\n' : 'export const total = 0 // later\\n')
  say('Done with ' + (step || 'it') + '.')
  await cosmo(['done', '**' + (step || 'The cart') + '** is ready.\\n\\n- One module, no new dependency.\\n- Tests cover the edge cases.'])
  await endTurn()
})`)

const git = (cwd: string, ...args: string[]): string => execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null' } })

const app = (): Promise<TestApp> => launch({
  trusted: true, projects: { shop: { 'src/cart.ts': 'export const total = 0\n', '.gitignore': '.cosmo/\n' } }, programs: { claude: AGENT },
  prepare(home) {
    const root = path.join(home, 'shop')
    git(root, 'init', '-q', '-b', 'main')
    git(root, 'add', '-A')
    git(root, '-c', 'user.name=Ada', '-c', 'user.email=ada@example.com', 'commit', '-qm', 'Start')
  }
})

it('brings a goal to its end with several agents: plan, yes, answers, results, a stuck step, and the merge', async () => {
  await using t = await app()
  const { page } = t
  const root = path.join(t.home, 'shop')
  await page.evaluate(async (root) => {
    const made = await window.cosmo.call('missions.create', [root, 'Customers can use a discount code at checkout.\nPercentage and fixed amounts.', { agent: 'claude', model: 'default', effort: 'default', permission: 'auto' }])
    if ('error' in made) throw new Error(made.error.message)
  }, root)
  const tasks = page.getByRole('navigation', { name: 'Tasks' })
  // A mission can be pinned like a session.
  for (const [item, pinned] of [['Pin', 1], ['Unpin', 0]] as const) {
    await tasks.getByRole('button', { name: /Customers can use/ }).click({ button: 'right' })
    await page.getByRole('menuitem', { name: item, exact: true }).click()
    await expect.poll(() => tasks.getByRole('region', { name: 'Pinned' }).count()).toBe(pinned)
  }
  await tasks.getByRole('button', { name: /Customers can use/ }).click()
  await page.getByText('Claude Code reads the project and writes the plan').waitFor()
  await t.shot('mission-planning')

  // The plan: what runs side by side stands together, and it can be changed before anything happens.
  await page.getByRole('region', { name: 'Stage 2' }).getByRole('button', { name: /Use codes in the cart/ }).waitFor({ timeout: 20_000 })
  const texts = page.getByRole('button', { name: /Texts at checkout/ })
  await texts.getByText('No checks: nobody tests its result.').waitFor()
  await texts.click()
  const panel = page.getByRole('region', { name: 'Texts at checkout' })
  await panel.getByLabel('Checks').fill('test -f src/texts.ts')
  await panel.getByLabel('Title').focus()
  await texts.getByText('test -f src/texts.ts').waitFor()
  await t.shot('mission-plan-step')
  await t.shotOther('mission-plan-step')
  await page.keyboard.press('Escape')
  await panel.waitFor({ state: 'detached' })
  await t.shot('mission-plan')
  await t.shotOther('mission-plan')

  await page.getByRole('button', { name: 'Start 2 agents' }).click()
  // Each result waits for the user; so does a permission one of the agents asks for.
  await page.getByText('Texts at checkout: take this result?').waitFor({ timeout: 30_000 })
  await page.getByRole('button', { name: /Discount rules.*run/i }).waitFor()
  await t.shot('mission-running')
  await t.shotOther('mission-running')
  await tasks.getByRole('button', { name: /Discount codes/ }).first().waitFor()
  await page.getByRole('article', { name: /Texts at checkout/ }).getByRole('button', { name: 'Take it' }).click()
  await page.getByRole('button', { name: /Texts at checkout.*Merged/ }).waitFor({ timeout: 20_000 })

  await page.getByRole('article', { name: 'Discount rules', exact: true }).getByRole('button', { name: 'Allow Y' }).click()
  await page.getByRole('article', { name: /Discount rules/ }).getByRole('button', { name: 'Take it' }).click({ timeout: 30_000 })

  // The last step fails its check over and over: Cosmo gives it back, begins anew, then asks.
  await page.getByText('Use codes in the cart got stuck').waitFor({ timeout: 90_000 })
  await t.shot('mission-stuck')
  await t.shotOther('mission-stuck')
  await page.getByLabel('What should the next attempt know?').fill('Import it from ./discount')
  await page.getByRole('button', { name: 'Try again', exact: true }).click()
  await page.getByRole('article', { name: /Use codes in the cart/ }).getByRole('button', { name: 'Take it' }).click({ timeout: 60_000 })

  await page.getByText('All 3 steps are done').waitFor({ timeout: 30_000 })
  await t.shot('mission-done')
  await t.shotOther('mission-done')
  expect(fs.existsSync(path.join(root, 'src/discount.ts'))).toBe(false)
  await page.getByRole('button', { name: 'Merge into main' }).click()
  await page.getByText('It is in main').waitFor()
  expect(fs.readFileSync(path.join(root, 'src/cart.ts'), 'utf8')).toContain('./discount')
  expect(t.errors).toEqual([])
}, 240_000)
