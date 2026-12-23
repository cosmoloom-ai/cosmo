import fs from 'node:fs'
import path from 'node:path'
import { expect, it } from 'vitest'
import { launch, MOD } from './harness'
import { AGENT, FILES, openView, planned } from './plan_project'

const json = (file: string): unknown => JSON.parse(fs.readFileSync(file, 'utf8'))

it('goes from an idea to a running agent: questions, intent, requirements, tasks, and nothing is approved without the user', async () => {
  await using t = await launch({ trusted: true, projects: { klinik: {} }, programs: { claude: AGENT } })
  const { page, home } = t
  const at = (file: string): string => path.join(home, 'klinik/.cosmo', file)
  await openView(page, 'Overview')
  const idea = page.getByRole('textbox', { name: 'What do you want to build?' })
  await idea.waitFor()
  await t.shot('plan-start')
  await idea.fill('A booking app for small clinics.')
  // What was typed survives going somewhere else.
  await page.getByRole('radio', { name: 'Tasks', exact: true }).click()
  await page.getByText('Write one, or import issues.').waitFor()
  await t.shot('plan-tasks-empty')
  await page.getByRole('radio', { name: 'Overview', exact: true }).click()
  expect(await idea.inputValue()).toBe('A booking app for small clinics.')

  fs.writeFileSync(path.join(home, 'slow'), '1500')
  await page.getByRole('button', { name: 'Ask me questions' }).click()
  await page.getByText('Claude Code is thinking of questions').waitFor()
  await t.shot('plan-asking')
  fs.rmSync(path.join(home, 'slow'))
  await page.getByRole('heading', { name: '3 questions for you' }).waitFor()
  await t.shot('plan-questions-card')
  await page.getByRole('button', { name: 'Answer', exact: true }).click()
  await page.getByLabel('Who will use it day to day?').fill('The receptionist')
  await t.shot('plan-questions')
  await page.getByRole('button', { name: 'Write the intent' }).click()

  // The agent's text is in place, and waits for the user's yes.
  await page.getByText('Claude Code is done').waitFor()
  expect(await page.getByRole('textbox', { name: 'Intent' }).inputValue()).toContain('Patients book, move and cancel without an account')
  await t.shot('plan-intent-review')
  await page.getByRole('button', { name: 'Take back' }).click()
  await page.waitForFunction(() => document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Intent"]')?.value === 'A booking app for small clinics.')

  await page.getByRole('button', { name: 'Write requirements' }).click()
  await page.getByRole('button', { name: 'Back to the overview' }).click()
  await page.getByRole('heading', { name: 'Requirements' }).waitFor()
  await t.shot('plan-review-card')
  await page.getByRole('button', { name: 'Look at it' }).click()
  await page.getByRole('button', { name: /R-001/ }).click()
  await page.getByLabel('Acceptance criteria').waitFor()
  await t.shot('plan-requirements')
  await page.keyboard.press('Escape')
  await page.getByRole('heading', { name: 'Requirements' }).waitFor()
  await page.getByRole('button', { name: 'Approve' }).click()

  await page.getByRole('button', { name: 'Make tasks' }).click()
  await page.getByRole('button', { name: 'Look at it' }).waitFor()
  expect(json(at('tasks.json'))).toHaveLength(5)
  await page.getByRole('button', { name: 'Look at it' }).click()
  const first = page.getByRole('option', { name: /Set up the data model/ })
  await first.waitFor()
  await t.shot('plan-tasks-review')
  await openView(page, 'Overview')
  await page.getByRole('button', { name: 'Approve' }).click()
  await openView(page, 'Tasks')
  await first.focus()
  await page.keyboard.press('s')
  await page.getByRole('navigation', { name: 'Tasks' }).getByText('Set up the data model').waitFor()
  await openView(page, 'Overview')
  await page.getByText('At work').waitFor()
  await t.shot('plan-at-work')
  expect(t.errors).toEqual([])
})

it('says what went wrong, and tries again', async () => {
  await using t = await launch({ trusted: true, projects: { klinik: FILES }, programs: { claude: AGENT }, prepare: (home) => fs.writeFileSync(path.join(home, 'fail'), '') })
  const { page, home } = t
  await openView(page, 'Overview')
  await page.getByText('There is code here.').waitFor()
  await t.shot('plan-start-code')
  await page.getByRole('textbox', { name: 'What do you want to build?' }).fill('A booking app')
  await page.keyboard.press(`${MOD}+Enter`)
  await page.getByText(/usage limit/).first().waitFor()
  await t.shot('plan-failed')
  // The card says it; a notice for the same comes only to somebody who looks at something else.
  expect(await page.getByText('A step of the plan did not work').count()).toBe(0)
  await page.getByRole('button', { name: 'Try again' }).click()
  await page.getByTestId('place-code').click()
  await page.getByText('A step of the plan did not work').waitFor()
  await t.shot('plan-failed-elsewhere')
  // A notice takes no click in its first half second.
  await page.waitForTimeout(600)
  await page.getByRole('button', { name: 'Open', exact: true }).click()
  fs.rmSync(path.join(home, 'fail'))
  await page.getByRole('button', { name: 'Try again' }).click()
  await page.getByRole('button', { name: 'Look at it' }).waitFor()
})

it('reads the code of a project and writes its plan, with what was picked', async () => {
  await using t = await launch({ trusted: true, projects: { klinik: { ...FILES, 'public/index.html': '<!doctype html>' } }, programs: { claude: AGENT } })
  const { page, home } = t
  await openView(page, 'Overview')
  await page.getByRole('button', { name: 'Analyse…' }).click()
  await page.getByRole('dialog').waitFor()
  await page.waitForTimeout(300)
  await t.shot('plan-analyse')
  // The data model is one of the diagrams of the architecture.
  expect(await page.getByRole('checkbox', { name: /^ER diagram/ }).isChecked()).toBe(true)
  // Without the diagrams only the texts are written.
  await page.getByRole('checkbox', { name: 'Architecture' }).click()
  await t.shot('plan-analyse-less')
  await page.getByRole('dialog').getByRole('button', { name: 'Analyse', exact: true }).click()
  await expect.poll(() => fs.existsSync(path.join(home, 'klinik/.cosmo/requirements.json')), { timeout: 15_000 }).toBe(true)
  await page.getByRole('button', { name: 'Look at it' }).first().waitFor()
  await t.shot('plan-analysed')
  const asked = fs.readFileSync(path.join(home, 'prompts.txt'), 'utf8')
  expect(asked.match(/=====/g)).toHaveLength(1)
  expect(t.errors).toEqual([])
})

it('adds a design step, makes the API contract and shows it', async () => {
  await using t = await launch({ trusted: true, projects: { klinik: FILES }, programs: { claude: AGENT }, prepare: (home) => { planned(path.join(home, 'klinik')); fs.rmSync(path.join(home, 'klinik/contracts'), { recursive: true }) } })
  const { page, home } = t
  await openView(page, 'Overview')
  await page.getByRole('button', { name: 'Add a design step' }).click()
  await t.shot('plan-add-step')
  await page.getByRole('menuitem', { name: /API contracts/ }).click()
  await page.getByText('From the plan').waitFor()
  await t.shot('plan-step')
  await page.getByRole('button', { name: /^Make/ }).click()
  await page.getByText('Claude Code is done').waitFor()
  await t.shot('plan-step-made')
  expect(fs.existsSync(path.join(home, 'klinik/contracts/openapi.yaml'))).toBe(true)
  await page.getByRole('button', { name: 'Open', exact: true }).first().click()
  await page.getByRole('heading', { name: 'Klinik API' }).waitFor()
  expect(t.errors).toEqual([])
})
