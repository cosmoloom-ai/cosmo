import fs from 'node:fs'
import path from 'node:path'
import { expect, it } from 'vitest'
import { launch, type TestApp } from './harness'
import { AGENT, designed, FILES, OPENAPI, openView } from './design_project'
import { outside, soon } from './menu_kit'

// The small things on the pages of Diagrams & Screens: links between them, notes on a screen, what opens outside.

const open = (more: (root: string) => void): Promise<TestApp> => launch({
  trusted: true, projects: { klinik: { ...FILES, 'src/book.ts': 'export const a = 1\nexport const b = 2\nexport const book = 3\n' } }, programs: { claude: AGENT },
  prepare(home) {
    designed(path.join(home, 'klinik'))
    more(path.join(home, 'klinik'))
  }
})

it('leads from an operation to its diagram and its code, and tells which lines it had to repair', async () => {
  await using t = await open((root) => fs.writeFileSync(path.join(root, 'contracts/openapi.yaml'), OPENAPI
    .replace('      operationId: book\n', '      operationId: book\n      x-cosmo-diagram: [".cosmo/diagrams/klinik.json"]\n      x-cosmo-code: ["src/book.ts:3"]\n')
    .replace('description: Taken times are left out.', 'description: Taken times: they are left out.')))
  const { page } = t
  await openView(page, 'Contracts')
  await page.getByText(/Some lines are not valid YAML \(17\)/).waitFor()
  await t.shot('contract-repaired')
  await page.getByRole('main').getByText('Show source', { exact: true }).click()
  await page.locator('.cm-content').first().waitFor()

  const main = page.getByRole('main')
  const book = () => main.getByRole('button', { name: /Book a time/ }).first()
  await book().click()
  await main.getByRole('button', { name: 'src/book.ts:3' }).click()
  await soon(() => page.getByTestId('place-code').getAttribute('aria-current')).not.toBeNull()
  await page.locator('.cm-activeLine').filter({ hasText: 'export const book = 3' }).waitFor()
  await openView(page, 'Contracts')
  await book().click()
  await main.getByRole('button', { name: 'klinik', exact: true }).click()
  await page.getByTestId('diagram-canvas').waitFor()
  expect(await main.getByText('This diagram is not there any more').count()).toBe(0)
  await t.shot('contract-to-diagram')
  expect(t.errors).toEqual([])
})

it('opens a note by its pin, a link in the browser of the computer, and leaves a screen with Escape', async () => {
  await using t = await open((root) => {
    const file = path.join(root, '.cosmo/ui/free-times.html')
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('<p>Pick a time.', '<a id="out" href="https://example.com/help">Help</a><p>Pick a time.'))
  })
  const { page } = t
  const opened = await outside(t)
  const canvas = page.frameLocator('iframe[title="Screens"]')
  await openView(page, 'Screens')
  const title = canvas.getByText('Free times', { exact: true }).first()
  await title.waitFor()

  // Moved by its title, it stays where it was put.
  const places = (): string => fs.readFileSync(path.join(t.home, 'klinik/.cosmo/ui/screens.json'), 'utf8')
  const before = places()
  const box = (await title.boundingBox())!
  await page.mouse.move(box.x + 8, box.y + 6)
  await page.mouse.down()
  await page.mouse.move(box.x + 70, box.y + 60, { steps: 6 })
  await page.mouse.up()
  await soon(places).not.toBe(before)

  await title.click()
  await page.getByRole('button', { name: 'Open', exact: true }).click()
  await canvas.locator('#fdev iframe').waitFor()
  await page.getByRole('button', { name: 'Note for the agent' }).click()
  await canvas.locator('#fdev').click({ position: { x: 300, y: 240 } })
  await page.getByRole('textbox', { name: 'Note for the agent' }).fill('More air here')
  await page.keyboard.press('Enter')
  const pin = canvas.locator('#pins button')
  await pin.waitFor()
  await pin.click()
  await soon(() => pin.getAttribute('class')).toBe('pin on')
  await t.shot('screen-pin')

  // Its words are changed where they stand, and so is the title of the screen.
  const notes = (): string => fs.readdirSync(path.join(t.home, 'klinik/.cosmo'), { recursive: true, encoding: 'utf8' }).filter((name) => /notes?.*\.json$/.test(name)).map((name) => fs.readFileSync(path.join(t.home, 'klinik/.cosmo', name), 'utf8')).join('\n')
  const words = page.getByRole('complementary').getByRole('textbox', { name: 'Note', exact: true }).first()
  await words.fill('Much more air here')
  await words.blur()
  await soon(notes).toContain('Much more air here')
  const name = page.getByRole('complementary').getByRole('textbox', { name: 'Title' })
  await name.fill('Times to choose')
  await name.press('Enter')
  await soon(places).toContain('Times to choose')
  await t.shot('screen-renamed')

  await canvas.frameLocator('#fdev iframe').locator('#out').click()
  await soon(opened).toEqual(['link https://example.com/help'])
  await page.keyboard.press('Escape')
  await canvas.locator('#fdev iframe').waitFor({ state: 'detached' })
  expect(t.errors).toEqual([])
})

it('shows where the screens can be clicked, on the canvas and in one screen, until it is switched off', async () => {
  await using t = await open(() => {})
  const { page } = t
  const canvas = page.frameLocator('iframe[title="Screens"]')
  await openView(page, 'Screens')
  const first = canvas.frameLocator('.frame iframe').first()
  await first.getByText('Pick a time.').waitFor()
  const areas = page.getByRole('main').getByRole('button', { name: 'Show clickable areas' })
  expect(await areas.getAttribute('aria-pressed')).toBe('false')
  expect(await first.locator('[data-cosmo-hot]').count()).toBe(0)
  await areas.click()
  // A link leads to a screen, what only reacts is marked in another way, and the page says which is which.
  await soon(() => first.locator('a[data-cosmo-hot="nav"]').count()).toBeGreaterThan(1)
  const book = canvas.frameLocator('.frame iframe').nth(1)
  await soon(() => book.locator('button[data-cosmo-hot="act"]').count()).toBe(1)
  await canvas.getByText('Opens a screen').waitFor()
  await t.shot('screen-areas-all')
  await t.shotOther('screen-areas-all')

  await canvas.getByText('Free times', { exact: true }).first().click()
  await page.getByRole('button', { name: 'Open', exact: true }).click()
  const shown = canvas.frameLocator('#fdev iframe')
  await soon(() => shown.locator('a[data-cosmo-hot="nav"]').count()).toBeGreaterThan(1)
  await page.waitForTimeout(400)
  await t.shot('screen-areas')
  await t.shotOther('screen-areas')
  // What the page adds later is marked too.
  await shown.locator('main').evaluate((main) => main.append(Object.assign(document.createElement('button'), { textContent: 'Later' })))
  await soon(() => shown.getByRole('button', { name: 'Later' }).getAttribute('data-cosmo-hot')).toBe('act')
  await areas.click()
  await soon(() => shown.locator('[data-cosmo-hot]').count()).toBe(0)
  await t.shot('screen-no-areas')
  await t.shotOther('screen-no-areas')
  expect(t.errors).toEqual([])
})
