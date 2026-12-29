import { expect, it } from 'vitest'
import { launch, MOD } from './harness'

/** The rules K1 to K5 of docs/lessons.md. */
it('opens, closes and gives back the keyboard', async () => {
  await using t = await launch()
  const { page } = t
  const dialog = page.locator('dialog')

  // K1: one press, however long it is held; a second press at once closes it.
  await page.keyboard.down(MOD)
  await page.keyboard.down('/')
  for (let n = 0; n < 5; n++) await page.keyboard.down('/')
  await expect.poll(() => dialog.count()).toBe(1)
  await page.keyboard.up('/')
  await page.keyboard.press('/')
  await expect.poll(() => dialog.count()).toBe(0)
  await page.keyboard.up(MOD)

  // K2: the one who had the keyboard has it again.
  const button = page.getByTestId('open-folder')
  await button.focus()
  await page.keyboard.press(`${MOD}+/`)
  const field = dialog.locator('input')
  await expect.poll(() => field.evaluate((input) => input === document.activeElement)).toBe(true)

  // K3: Escape empties the field, then closes.
  await field.fill('palette')
  await page.keyboard.press('Escape')
  expect(await field.inputValue()).toBe('')
  await page.keyboard.press('Escape')
  await expect.poll(() => dialog.count()).toBe(0)
  expect(await button.evaluate((element) => element === document.activeElement)).toBe(true)

  // K4: nothing opens over a question.
  await page.evaluate(() => {
    const question = document.body.appendChild(document.createElement('dialog'))
    question.dataset.question = ''
    question.showModal()
  })
  await page.keyboard.press(`${MOD}+/`)
  await page.waitForTimeout(150)
  expect(await dialog.count()).toBe(1)
  await page.evaluate(() => document.querySelector<HTMLDialogElement>('dialog[data-question]')!.remove())
  expect(t.errors).toEqual([])
})

it('shows a hover label, and none after a press or under a dialog', async () => {
  await using t = await launch()
  const { page } = t
  const shown = (): Promise<boolean> => page.evaluate(() => document.querySelector('[role=tooltip]:popover-open') !== null)
  await page.evaluate(() => {
    const button = document.body.appendChild(document.createElement('button'))
    button.id = 'probe'
    button.dataset.tip = 'Says what it does'
    button.innerHTML = '<span>one</span><span>two</span>'
    button.style.cssText = 'position: fixed; top: 100px; left: 100px; padding: 20px'
  })
  await page.hover('#probe span:first-child')
  await expect.poll(shown).toBe(true)
  await page.mouse.down()
  await page.mouse.up()
  expect(await shown()).toBe(false)
  await page.hover('#probe span:last-child')
  await page.waitForTimeout(700)
  expect(await shown()).toBe(false)

  // A dialog that comes while the label is on its way.
  await page.mouse.move(600, 600)
  await page.hover('#probe')
  await page.evaluate(() => document.body.appendChild(document.createElement('dialog')).showModal())
  await page.waitForTimeout(700)
  expect(await shown()).toBe(false)
  expect(t.errors).toEqual([])
})

it('stays whole when a dialog closes in the moment it opens (L13)', async () => {
  await using t = await launch()
  const { page } = t
  await page.getByTestId('open-folder').waitFor()
  await page.addInitScript((mac) => {
    const press = (): void => void (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent('keydown', { key: '/', code: 'Slash', metaKey: mac, ctrlKey: !mac, bubbles: true, cancelable: true }))
    const early = setInterval(() => document.body && press())
    const watch = new MutationObserver(() => {
      if (!document.querySelector('dialog')) return
      clearInterval(early)
      watch.disconnect()
      press()
    })
    watch.observe(document, { childList: true, subtree: true })
  }, MOD === 'Meta')
  for (let n = 0; n < 8; n++) {
    await page.reload()
    await page.getByTestId('open-folder').waitFor()
  }
  expect(t.errors).toEqual([])
})
