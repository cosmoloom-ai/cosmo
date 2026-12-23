import fs from 'node:fs'
import path from 'node:path'
import type { Page } from 'playwright'
import { expect, it } from 'vitest'
import { launch, MOD, type TestApp } from './harness'
import { AGENT, FILES, openView, planned, undo } from './plan_project'

interface Stored { id: string; title: string; status: string; detail: string; criteria: { text: string; met: boolean }[]; needs: string[]; requirements: string[]; source?: string }
const stored = (t: TestApp): Stored[] => JSON.parse(fs.readFileSync(path.join(t.home, 'klinik/.cosmo/tasks.json'), 'utf8')) as Stored[]
const named = (t: TestApp, title: string): Stored => stored(t).find((task) => task.title === title)!
const card = (page: Page, title: string) => page.getByRole('option', { name: new RegExp(title) })
const column = (page: Page, name: string) => page.getByRole('region', { name, exact: true })
const open = (prepare: (home: string) => void = (home) => planned(path.join(home, 'klinik'))) => launch({ trusted: true, projects: { klinik: FILES }, programs: { claude: AGENT }, prepare })

it('orders tasks by drag and by keys, and keeps the order in the file', async () => {
  await using t = await open()
  const { page } = t
  await openView(page, 'Tasks')
  await card(page, 'Book a time').waitFor()
  const from = (await card(page, 'Remind patients').boundingBox())!
  const to = (await card(page, 'Book a time').boundingBox())!
  await page.mouse.move(from.x + 40, from.y + 15)
  await page.mouse.down()
  await page.mouse.move(to.x + 60, to.y + 40, { steps: 8 })
  await page.mouse.move(to.x + 60, to.y + 8, { steps: 4 })
  await t.shot('plan-drag')
  await page.mouse.up()
  await expect.poll(() => stored(t).filter(({ status }) => status === 'todo').map(({ title }) => title)).toEqual(['Remind patients the day before', 'Book a time', 'Move or cancel a booking'])
  // Into another column.
  const doing = (await column(page, 'Doing').boundingBox())!
  await card(page, 'Book a time').hover()
  await page.mouse.down()
  await page.mouse.move(doing.x + 60, doing.y + 120, { steps: 8 })
  await page.mouse.up()
  await expect.poll(() => named(t, 'Book a time').status).toBe('doing')
  await column(page, 'Doing').getByRole('option', { name: /Book a time/ }).waitFor()
  // Escape puts a card back where it was.
  await card(page, 'Remind patients').hover()
  await page.mouse.down()
  await page.mouse.move(doing.x + 60, doing.y + 300, { steps: 6 })
  await page.keyboard.press('Escape')
  await page.mouse.up()
  expect(named(t, 'Remind patients the day before').status).toBe('todo')

  await card(page, 'Remind patients').focus()
  await page.keyboard.press('Alt+ArrowDown')
  await expect.poll(() => stored(t).filter(({ status }) => status === 'todo').map(({ title }) => title)).toEqual(['Move or cancel a booking', 'Remind patients the day before'])
  // The keyboard stays on a card that goes to another column.
  await page.keyboard.press('3')
  await column(page, 'Review').getByRole('option', { name: /Remind patients/ }).waitFor()
  await page.keyboard.press('Delete')
  await expect.poll(() => stored(t).length).toBe(4)
  await undo(page)
  await expect.poll(() => stored(t).length).toBe(5)
  expect(t.errors).toEqual([])
})

it('writes a task with everything it needs, beside the board', async () => {
  await using t = await open()
  const { page } = t
  await openView(page, 'Tasks')
  await card(page, 'Book a time').waitFor()
  await page.getByRole('button', { name: 'New task', exact: true }).last().click()
  await page.getByRole('textbox', { name: 'New task' }).fill('Show the day of the clinic')
  await page.keyboard.press('Enter')
  await expect.poll(() => named(t, 'Show the day of the clinic')?.status).toBe('todo')
  await page.keyboard.press('Escape')
  await expect.poll(() => card(page, 'Show the day').evaluate((node) => node === document.activeElement)).toBe(true)
  await page.keyboard.press('Enter')
  const panel = page.getByTestId('task-panel')
  await panel.getByRole('textbox', { name: 'What to do' }).fill('All bookings of a day, by doctor.')
  await panel.getByRole('textbox', { name: 'Add what must be true' }).fill('A day without bookings says so')
  await page.keyboard.press('Enter')
  await expect.poll(() => named(t, 'Show the day of the clinic').criteria).toEqual([{ text: 'A day without bookings says so', met: false }])
  await panel.getByRole('button', { name: 'Add a task that comes first' }).click()
  await page.getByRole('menuitem', { name: 'Set up the data model' }).click()
  await panel.getByRole('button', { name: 'Link a requirement' }).click()
  await page.getByRole('menuitem', { name: /R-005/ }).click()
  await panel.getByRole('checkbox', { name: 'A day without bookings says so' }).click()
  await expect.poll(() => { const { detail, needs, requirements, criteria } = named(t, 'Show the day of the clinic'); return { detail, needs: needs.length, requirements, met: criteria[0]?.met } })
    .toEqual({ detail: 'All bookings of a day, by doctor.', needs: 1, requirements: ['R-005'], met: true })
  await page.waitForTimeout(300)
  await t.shot('plan-task-detail')
  // The last column is whole beside it, and a message keeps off the button that starts the task.
  const [last, aside] = [await column(page, 'Done').boundingBox(), await panel.boundingBox()]
  expect(last!.x + last!.width).toBeLessThanOrEqual(aside!.x)
  expect(await page.evaluate(() => document.documentElement.style.getPropertyValue('--toast-lift'))).toMatch(/^[1-9]\d+px$/)
  // What would make a circle is refused, and says why.
  await card(page, 'List free times').click()
  await panel.getByRole('button', { name: 'Add a task that comes first' }).click()
  await page.getByRole('menuitem', { name: 'Book a time' }).click()
  await page.getByText(/wait for itself/).waitFor()
  await page.keyboard.press('Escape')
  // A key that is held does its work once: it deletes one task, not all below it.
  const before = stored(t).length
  await card(page, 'Move or cancel').focus()
  await page.keyboard.down('Delete')
  await expect.poll(() => stored(t).length).toBe(before - 1)
  for (let n = 0; n < 5; n++) {
    await page.keyboard.down('Delete')
    await page.waitForTimeout(60)
  }
  await page.keyboard.up('Delete')
  await page.waitForTimeout(300)
  expect(stored(t).length).toBe(before - 1)
  expect(t.errors).toEqual([])
})

it('starts tasks: one with a key, several together, and not those that wait', async () => {
  await using t = await open()
  const { page } = t
  await openView(page, 'Tasks')
  await card(page, 'Book a time').click({ modifiers: [MOD] })
  await card(page, 'Move or cancel').click({ modifiers: ['Shift'] })
  await page.getByRole('toolbar').getByText('2 selected').waitFor()
  await t.shot('plan-tasks-picked')
  await page.keyboard.press('s')
  await page.getByText('All 2 wait for other tasks').waitFor()
  await page.keyboard.press('Escape')
  await card(page, 'List free times').focus()
  await page.keyboard.press('4')
  await expect.poll(() => named(t, 'List free times').status).toBe('done')
  await card(page, 'Book a time').focus()
  await page.keyboard.press('s')
  await expect.poll(() => named(t, 'Book a time').status, { timeout: 15_000 }).toBe('doing')
  await column(page, 'Doing').getByText('Working').waitFor({ timeout: 15_000 })
  await card(page, 'Book a time').click()
  await page.waitForTimeout(400)
  await t.shot('plan-task-running')
  await page.getByRole('radio', { name: 'List', exact: true }).click()
  await t.shot('plan-tasks-list')
  const brief = fs.readdirSync(path.join(t.home, 'klinik/.cosmo/runs'), { recursive: true }).map(String).find((file) => /brief|prompt|\.md$/.test(file))
  if (brief) expect(fs.readFileSync(path.join(t.home, 'klinik/.cosmo/runs', brief), 'utf8')).toContain('The second of two bookings at the same moment fails')
  expect(t.errors).toEqual([])
})

it('takes tasks from a Markdown list, and filters them', async () => {
  await using t = await open()
  const { page } = t
  await openView(page, 'Tasks')
  await page.getByRole('main').getByRole('button', { name: 'More', exact: true }).click()
  await page.getByRole('menuitem', { name: 'Import tasks…' }).click()
  await page.getByRole('textbox', { name: 'Markdown' }).fill('# Later\n- [ ] Waiting list\n  For cancelled times.\n  - [ ] The first in line is asked first\n- [x] Logo\n- Way to the clinic')
  await page.getByRole('button', { name: 'Import 3 tasks' }).waitFor()
  await page.getByRole('checkbox', { name: 'Logo' }).click()
  await t.shot('plan-import')
  await page.getByRole('button', { name: 'Import 2 tasks' }).click()
  await expect.poll(() => stored(t).length).toBe(7)
  expect(named(t, 'Waiting list')).toMatchObject({ detail: 'For cancelled times.', criteria: [{ text: 'The first in line is asked first', met: false }] })
  await page.keyboard.press(`${MOD}+f`)
  await page.keyboard.type('waiting')
  await expect.poll(() => page.getByRole('option').count()).toBe(1)
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: 'Filter by' }).click()
  await page.getByRole('menuitem', { name: 'R-002' }).or(page.getByRole('menuitemcheckbox', { name: 'R-002' })).or(page.getByRole('menuitemradio', { name: 'R-002' })).click()
  await expect.poll(() => page.getByRole('option').count()).toBe(2)
  await page.keyboard.press('Escape')
  await t.shot('plan-filter')
})

it('says where a damaged list of tasks is kept', async () => {
  await using t = await open((home) => {
    fs.mkdirSync(path.join(home, 'klinik/.cosmo'), { recursive: true })
    fs.writeFileSync(path.join(home, 'klinik/.cosmo/tasks.json'), '[{ "title": "Half a fi')
  })
  await openView(t.page, 'Tasks')
  await t.page.getByText('tasks.json was damaged').waitFor()
  await t.page.getByText(/tasks\.json\.corrupt-/).first().waitFor()
  await t.page.getByText('No task has been started').last().waitFor()
  await t.page.waitForTimeout(1500)
  await t.shot('plan-tasks-broken')
})
