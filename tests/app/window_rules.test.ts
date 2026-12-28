import fs from 'node:fs'
import path from 'node:path'
import { expect, it } from 'vitest'
import { claude } from './agents'
import { git, repository, write } from './git_tools'
import { IN_TERMINAL, launch, MOD } from './harness'

const LONG = 'packages/checkout/src/components/payment/methods/credit-card/validation/expiry-date-in-the-past.test.ts'

it('hides its sidebar without making it anew, and cuts a path in its folders first (L2, L7)', async () => {
  await using t = await launch({ trusted: true, projects: { shop: { [LONG]: 'one\n' } }, size: [1000, 680], prepare(home) {
    repository(path.join(home, 'shop'))
    write(path.join(home, 'shop'), { [LONG]: 'two\n' })
  } })
  const { page, home } = t
  expect(git(path.join(home, 'shop'), 'status', '--short')).toContain('expiry')
  await page.getByTestId('place-git').click()
  const name = page.locator(`[data-tip="${LONG}"]`).first()
  await name.waitFor()
  const parts = await name.evaluate((element) => [...element.children].map((part) => [part.textContent, part.scrollWidth > part.clientWidth + 1]))
  expect(parts.at(-1)).toEqual([path.posix.basename(LONG), false])

  await page.locator('aside').first().evaluate((aside) => void Object.assign(aside, { kept: true }))
  const title = page.locator('main header').first()
  await page.getByRole('button', { name: 'Hide sidebar' }).or(page.locator('[data-tip^="Hide"]')).first().click()
  const show = page.locator('main header button').first()
  await expect.poll(async () => (await title.boundingBox())!.x).toBeLessThan(20)
  // Clear of the buttons macOS draws into the window.
  if (process.platform === 'darwin') expect((await show.boundingBox())!.x).toBeGreaterThanOrEqual(76)
  await show.click()
  await expect.poll(async () => (await title.boundingBox())!.x).toBeGreaterThan(200)
  expect(await page.locator('aside').first().evaluate((aside) => (aside as { kept?: boolean }).kept)).toBe(true)
  expect(t.errors).toEqual([])
})

it('scrolls to the row the keyboard goes to, and takes no press on a message that has just come (L3, L5)', async () => {
  await using t = await launch({
    trusted: true, projects: { shop: Object.fromEntries(Array.from({ length: 60 }, (_, i) => [`src/part-${i}.ts`, ''])) }, size: [1000, 680],
    programs: { claude: claude(`heard(async () => { await permission('npm test'); await endTurn() })`) }
  })
  const { page, home } = t
  await page.keyboard.press(`${MOD}+p`)
  await page.keyboard.type('part')
  await page.getByTestId('quick-open-row').filter({ hasText: 'part-' }).first().waitFor()
  // More rows than the list has room for.
  for (let n = 0; n < 30; n++) await page.keyboard.press('ArrowDown')
  await expect.poll(() => page.getByRole('listbox').evaluate((list) => list.scrollTop)).toBeGreaterThan(100)
  const isInView = (): Promise<boolean> => page.evaluate(() => {
    const row = document.querySelector('dialog [aria-selected="true"]')
    if (!row) return false
    const [a, b] = [row.getBoundingClientRect(), row.closest('[role="listbox"]')!.getBoundingClientRect()]
    return a.top >= b.top - 1 && a.bottom <= b.bottom + 1
  })
  await expect.poll(isInView).toBe(true)
  await page.keyboard.press('Escape')

  // On Home the question stands on the page, and no card comes.
  await page.getByTestId('place-code').click()
  // Whoever presses this soon meant what was there before.
  const early = page.evaluate(() => new Promise<void>((done) => {
    const watch = new MutationObserver(() => {
      const button = [...document.querySelectorAll<HTMLElement>('[role="status"] button')].find(({ innerText }) => innerText.startsWith('Allow'))
      if (!button) return
      watch.disconnect()
      button.click()
      done()
    })
    watch.observe(document.body, { childList: true, subtree: true })
  }))
  await page.evaluate((root) => window.cosmo.call('sessions.start', [root, { title: 'Tests', prompt: 'Run them.', placement: 'main' }]), path.join(home, 'shop'))
  await early
  await page.waitForTimeout(700)
  const allow = page.getByRole('status').getByRole('button', { name: /^Allow/ })
  expect(await allow.count()).toBe(1)
  await allow.click()
  // It goes when it is answered.
  await allow.waitFor({ state: 'detached' })
  expect(t.errors).toEqual([])
})

it('sends one message for Ctrl+Enter with text, and stays on the page that starts a task when it asks for that (A6, A19, F10)', async () => {
  const agent = `heard(async (text) => {
    fs.appendFileSync(path.join(process.env.COSMO_HOME_DIR, 'heard.txt'), JSON.stringify(text) + '\\n')
    if (text !== 'Slow') await endTurn()
  })`
  await using t = await launch({ trusted: true, projects: { shop: {} }, programs: { claude: claude(agent) } })
  const { page, home } = t
  const heard = (): string => (fs.existsSync(path.join(home, 'heard.txt')) ? fs.readFileSync(path.join(home, 'heard.txt'), 'utf8') : '')
  await page.getByTestId('place-design').click()
  await page.evaluate(() => window.cosmo.call('popOuts.openInMain', [{ kind: 'launcher', options: { prefill: 'Look at the plan', stay: true } }]))
  await page.getByTestId('brief').waitFor()
  await page.keyboard.press(`${MOD}+Enter`)
  await expect.poll(heard, { timeout: 15_000 }).toContain('Look at the plan')
  await page.getByTestId('launcher').waitFor({ state: 'detached' })
  expect(await page.getByTestId('place-design').getAttribute('aria-current')).toBe('page')

  await page.getByRole('navigation').getByText('Look at the plan').first().click()
  const box = page.getByRole('textbox', { name: 'Message to Claude Code' })
  await box.fill('Slow')
  await box.press('Enter')
  await expect.poll(heard, { timeout: 10_000 }).toContain('"Slow"')
  await box.fill('Waits')
  await box.press('Enter')
  await page.getByText('Waits', { exact: true }).waitFor()
  await box.fill('Goes in now')
  await box.press(`${MOD}+Enter`)
  await expect.poll(heard, { timeout: 10_000 }).toContain('Goes in now')
  await page.waitForTimeout(500)
  expect(heard()).not.toContain('Waits')

  // What was written to a session goes with it (F9, F10).
  await box.fill('Never sent')
  const drafts = (): Promise<number> => page.evaluate(() => Object.values(localStorage).filter((value) => String(value).includes('Never sent')).length)
  await expect.poll(drafts).toBe(1)
  await page.getByRole('navigation').getByText('Look at the plan').first().click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Remove…' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Remove' }).click()
  await expect.poll(drafts, { timeout: 10_000 }).toBe(0)
  expect(t.errors).toEqual([])
})

it('frames the terminal that has the keyboard, and keeps the search box inside a narrow one (T14, T15)', async () => {
  await using t = await launch({ trusted: true, projects: { shop: {} }, size: [1000, 680] })
  const { page } = t
  const mac = process.platform === 'darwin'
  await page.getByTestId('place-terminals').click()
  const panes = page.getByTestId('terminal')
  await panes.first().or(page.getByRole('button', { name: 'New terminal' })).first().click()
  await panes.first().waitFor()
  for (const count of [2, 3]) {
    await page.keyboard.press(mac ? 'Meta+d' : 'Control+Shift+O')
    await expect.poll(() => panes.count()).toBe(count)
  }
  await page.keyboard.press(IN_TERMINAL.find)
  const search = page.getByRole('search')
  await search.waitFor()
  const [box, pane] = [(await search.boundingBox())!, (await page.getByTestId('terminal').filter({ has: search }).boundingBox())!]
  expect(pane.width).toBeLessThan(320)
  expect(box.x).toBeGreaterThanOrEqual(pane.x)
  expect(box.x + box.width).toBeLessThanOrEqual(pane.x + pane.width)
  await page.keyboard.press('Escape')
  await search.waitFor({ state: 'detached' })
  /** Where the framed pane is and where the keyboard is. */
  const places = (): Promise<number[]> => page.evaluate(() =>
    [document.querySelector('header[data-active]'), document.activeElement!.closest('[data-testid=terminal]')]
      .map((element) => Math.round(element?.getBoundingClientRect().left ?? -1)))
  const seen = new Set<number>()
  for (let n = 0; n < 3; n++) {
    await expect.poll(async () => new Set(await places()).size).toBe(1)
    seen.add((await places())[0]!)
    await page.keyboard.press(mac ? 'Meta+Alt+ArrowLeft' : 'Alt+h')
    // At once: in the next frame, not when something is printed.
    await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))))
    const [framed, own] = await places()
    expect(framed).toBe(own)
  }
  expect(seen.size).toBeGreaterThan(1)
  expect(t.errors).toEqual([])
})

it('loads itself again, and goes nowhere else (A26)', async () => {
  await using t = await launch({ projects: { shop: {} } })
  const { page } = t
  await page.getByTestId('project').waitFor()
  const at = page.url()
  await page.evaluate(() => void (Object.assign(window, { old: true }), location.assign('https://example.com/')))
  await page.evaluate(() => new Promise((done) => setTimeout(done, 300)))
  expect([page.url(), await page.evaluate(() => 'old' in window)]).toEqual([at, true])
  await Promise.all([page.waitForEvent('load'), page.evaluate(() => void setTimeout(() => location.reload()))])
  await page.getByRole('button', { name: /^New task/ }).first().waitFor()
  expect([page.url(), await page.evaluate(() => 'old' in window)]).toEqual([at, false])
})
