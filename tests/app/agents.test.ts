import fs from 'node:fs'
import path from 'node:path'
import { expect, test } from 'vitest'
import { launch, MOD, type TestApp } from './harness'
import { CLAUDE, CODEX, CURSOR, opencode } from './stand_ins'

const programs = { claude: CLAUDE, codex: CODEX, opencode: opencode(400), 'cursor-agent': CURSOR }
const config = (t: TestApp) => JSON.parse(fs.readFileSync(path.join(t.home, 'config/config.json'), 'utf8'))
const saved = (t: TestApp, kind: string) => config(t).providers.find((agent: { kind: string }) => agent.kind === kind)

async function openAgents({ page }: TestApp): Promise<void> {
  await page.getByTestId('project').waitFor()
  await page.keyboard.press(`${MOD}+Comma`)
  await page.getByTestId('settings-agents').click()
  await page.getByText('On this computer', { exact: true }).waitFor()
}

test('the page of agents shows who is here, and the picker chooses the default one', async () => {
  await using t = await launch({ projects: { shop: {} }, config: { trust_workspaces: false }, programs })
  const { page } = t
  await openAgents(t)
  await page.getByText('Signed in as ada@example.com').first().waitFor()
  await page.getByText('Not signed in').first().waitFor()
  await t.shot('agents-list')

  const picker = page.getByTestId('agent-picker')
  await picker.click()
  await page.getByRole('radio', { name: 'Opus 5.6' }).waitFor()
  await t.shot('agents-picker')
  await page.getByRole('radio', { name: 'Opus 5.6' }).click()
  await page.getByRole('radio', { name: 'Extra high' }).click()
  await page.getByRole('radio', { name: 'Never asks' }).click()
  await expect.poll(() => saved(t, 'claude_code')).toMatchObject({ default_model: 'claude-opus-5-6', default_effort: 'xhigh', default_permission: 'full' })
  // Another model keeps the effort only where it takes it.
  await page.getByRole('radio', { name: 'Sonnet 5.6' }).click()
  await expect.poll(() => saved(t, 'claude_code').default_effort).toBe('high')

  await page.keyboard.press('g')
  await page.keyboard.type('pt-6 mini')
  await page.getByRole('button', { name: /GPT-6 Astra Mini/ }).waitFor()
  await t.shot('agents-picker-search')
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('Enter')
  await expect.poll(() => config(t).default_agent).toBe('codex')
  // The model that was chosen comes along; what the other one may do without asking does not.
  expect(saved(t, 'codex')).toMatchObject({ default_model: 'gpt-6-astra-mini', default_permission: 'cli' })
  await t.shot('agents-picker-codex')
  await page.keyboard.press('Escape')
  // The keyboard is back where it was before the press on the picker.
  await expect.poll(() => page.getByTestId('settings-search').evaluate((field) => field === document.activeElement)).toBe(true)
  expect(t.errors).toEqual([])
})

test('signing in shows the code and the link, and says when it is done', async () => {
  await using t = await launch({ projects: { shop: {} }, config: { trust_workspaces: false }, programs })
  const { page } = t
  await openAgents(t)
  await page.getByRole('button', { name: /^Codex/ }).click()
  await page.getByRole('button', { name: 'Sign in…' }).waitFor()
  await t.shot('agent-page')
  await page.getByRole('button', { name: 'Sign in…' }).click()
  await page.getByText('WXYZ-12345', { exact: true }).first().waitFor()
  await page.locator('.xterm-rows').getByText('one-time code').waitFor()
  await t.shot('agent-sign-in')
  await t.shotOther('agent-sign-in')
  fs.writeFileSync(path.join(t.home, 'signed-in-in-the-browser'), '')
  await page.getByText('Signed in (ChatGPT)').first().waitFor()
  await page.getByRole('dialog').getByRole('button', { name: 'Check again' }).last().click()
  await t.shot('agent-signed-in')
  await page.getByRole('dialog').getByRole('button', { name: 'Done' }).focus()
  await page.keyboard.press('Enter')
  await page.getByRole('button', { name: 'Sign out…' }).waitFor()
  await page.getByRole('button', { name: 'New task with it' }).click()
  await page.getByRole('dialog').getByText('Codex').first().waitFor()
  await t.shot('agent-new-task')
  expect(t.errors).toEqual([])
})

test('models and efforts are what the CLI says, in a small window and in Turkish', async () => {
  await using t = await launch({ projects: { shop: {} }, config: { trust_workspaces: false, default_agent: 'codex', theme: 'light', locale: 'tr' }, programs, size: [1000, 680] })
  const { page } = t
  await page.getByTestId('project').waitFor()
  await page.keyboard.press(`${MOD}+Comma`)
  await page.getByTestId('settings-agents').click()
  const picker = page.getByTestId('agent-picker')
  await picker.getByText('Varsayılan · GPT-6 Astra').waitFor()
  await t.shot('agents-small')
  await picker.click()
  // The level that is used when none is chosen has its name, and one Cosmo has no word for is called what its CLI calls it.
  const efforts = page.getByRole('radiogroup', { name: 'Efor' }).getByRole('radio')
  await expect.poll(() => efforts.allTextContents()).toEqual(['Varsayılan · Orta', 'Düşük', 'Orta', 'Yüksek', 'Çok yüksek', 'Very deep'])
  await t.shot('agents-picker-small')
  await efforts.last().click()
  await expect.poll(() => saved(t, 'codex')?.default_effort).toBe('very-deep')
  const box = await page.getByRole('radiogroup', { name: 'Efor' }).evaluate((group) => group.scrollWidth <= group.clientWidth)
  expect(box).toBe(true)
  expect(t.errors).toEqual([])
})

test('without any agent the page says how to get one', async () => {
  await using t = await launch({ projects: { shop: {} }, config: { trust_workspaces: false } })
  const { page } = t
  await openAgents(t)
  await page.getByRole('button', { name: 'Install…' }).first().waitFor()
  await t.shot('agents-none')
  await page.getByRole('button', { name: 'Install…' }).first().click()
  await page.getByRole('dialog').last().waitFor()
  await t.shot('agent-install')
  expect(t.errors).toEqual([])
})

test('the picker stays quick with very many models', async () => {
  await using t = await launch({ projects: { shop: {} }, config: { trust_workspaces: false, default_agent: 'opencode' }, programs: { ...programs, opencode: opencode(1500) } })
  const { page } = t
  await openAgents(t)
  await page.getByTestId('agent-picker').click()
  await page.getByRole('radio', { name: 'Anthropic Claude Sonnet 1', exact: true }).waitFor()
  await page.keyboard.press('Escape')
  /** From the press or the letter until the row is drawn. */
  const took = (query: string | null, row: string): Promise<number> => page.evaluate(async ([what, wanted]) => {
    const drawn = (): boolean => [...document.querySelectorAll<HTMLElement>('[role=dialog][popover]:popover-open [data-row]')].some((each) => each.textContent!.includes(wanted!) && each.checkVisibility())
    const from = performance.now()
    if (what === null) document.querySelector<HTMLElement>('[data-testid=agent-picker]')!.click()
    else {
      const field = document.querySelector<HTMLInputElement>('[role=dialog][popover] input')!
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, what)
      field.dispatchEvent(new Event('input', { bubbles: true }))
    }
    do await new Promise((done) => requestAnimationFrame(() => setTimeout(done)))
    while (!drawn() && performance.now() - from < 4000)
    return performance.now() - from
  }, [query, row] as const)
  const open = await took(null, 'Openai GPT 2')
  // Far down in the list, so it was not drawn before.
  const search = await took('gemini 1499', 'Google Gemini 1499')
  if (process.env.COSMO_SHOTS) console.log(`1500 models: opens in ${open.toFixed(0)} ms, searches in ${search.toFixed(0)} ms`)
  expect(open).toBeLessThan(150)
  expect(search).toBeLessThan(150)
  expect(t.errors).toEqual([])
})
