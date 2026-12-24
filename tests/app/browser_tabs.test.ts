import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { expect, it } from 'vitest'
import { pageView, shotBoth } from './browser_kit'
import { launch, MOD } from './harness'
import { soon } from './menu_kit'

type Given = typeof globalThis & { given?: number[] }
const KEY = process.platform === 'darwin' ? 'meta' : 'control'

it('opens several pages in tabs, by button and by key, and goes from one to the other', async () => {
  const server = http.createServer(({ url }, answer) => {
    const name = url!.slice(1)
    answer.setHeader('content-type', 'text/html').end(`<title>Page ${name}</title><h1>${name}</h1>`)
  })
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  const at = (name: string): string => `http://127.0.0.1:${(server.address() as AddressInfo).port}/${name}`
  try {
    await using t = await launch({ trusted: true, projects: { shop: { 'a.txt': 'a\n' } } })
    const { page } = t
    await page.getByTestId('place-browser').click()
    const panel = page.getByRole('region', { name: 'Browser' })
    const tabs = panel.getByRole('tab')
    const names = (): Promise<string[]> => tabs.allTextContents()
    const chosen = (): Promise<string | null> => panel.getByRole('tab', { selected: true }).textContent()
    const plus = panel.getByRole('button', { name: /^New tab/ })
    const address = panel.getByRole('textbox', { name: 'Address' })
    const heading = (): Promise<unknown> => pageView(t).evaluate('document.querySelector("h1")?.textContent').catch(() => null)

    // The window of a test is behind others and has no keyboard to give: each time a page is given it is written down.
    await t.app.evaluate(({ app }) => {
      const given: number[] = (globalThis as Given).given = []
      app.on('web-contents-created', (_, contents) => {
        contents.focus = () => void given.push(contents.id)
      })
    })

    // The tabs are there before the first page, with the way to another one.
    await soon(names).toEqual(['New tab'])
    await plus.waitFor()
    await t.shot('browser-tabs-start')
    await address.fill(at('one'))
    await address.press('Enter')
    await soon(names).toEqual(['Page one'])
    await shotBoth(t, 'browser-tabs-one')

    // One writes at once where a new tab is to go. The first page has the keyboard as soon as it is there.
    await soon(() => t.app.evaluate(() => (globalThis as Given).given?.length)).toBe(1)
    await plus.click()
    await soon(names).toEqual(['Page one', 'New tab'])
    await soon(() => address.evaluate((field) => field === document.activeElement)).toBe(true)
    await page.keyboard.type(at('two'))
    await page.keyboard.press('Enter')
    await soon(names).toEqual(['Page one', 'Page two'])
    await soon(heading).toBe('two')

    // From within a page, too: its keys come from there.
    await pageView(t).key('t', [KEY])
    await soon(names).toEqual(['Page one', 'Page two', 'New tab'])
    await soon(() => address.evaluate((field) => field === document.activeElement)).toBe(true)
    await page.keyboard.type(at('three'))
    await page.keyboard.press('Enter')
    await soon(names).toEqual(['Page one', 'Page two', 'Page three'])
    await shotBoth(t, 'browser-tabs-three')

    await tabs.first().click()
    await soon(heading).toBe('one')
    await pageView(t).key('Tab', ['control', 'shift'])
    await soon(chosen).toBe('Page three')
    await soon(heading).toBe('three')
    // Wherever the keyboard is in the window: there is nothing here but the browser.
    await page.getByTestId('place-browser').focus()
    await page.keyboard.press('Control+Tab')
    await soon(chosen).toBe('Page one')
    await soon(heading).toBe('one')

    // An empty tab goes as it came, with what was written there.
    await page.getByTestId('place-browser').focus()
    await page.keyboard.press(`${MOD}+t`)
    await soon(() => tabs.count()).toBe(4)
    await soon(() => address.evaluate((field) => field === document.activeElement)).toBe(true)
    await page.keyboard.type('some')
    await tabs.first().click()
    await soon(() => address.inputValue()).toMatch(/^127.*one$/)
    await tabs.last().click()
    await soon(() => address.inputValue()).toBe('')
    await page.keyboard.press(`${MOD}+w`)
    await soon(names).toEqual(['Page one', 'Page two', 'Page three'])

    // Many keep a name each, the one on screen is in sight, and the button says when it is enough.
    for (let n = 4; n <= 12; n++) {
      await plus.click()
      await soon(() => tabs.count()).toBe(n)
    }
    expect(await panel.getByRole('button', { name: 'At most 12 tabs' }).isDisabled()).toBe(true)
    await t.shot('browser-tabs-full')
    expect((await tabs.last().boundingBox())!.width).toBeGreaterThan(50)
    await page.keyboard.press(`${MOD}+t`)
    await page.waitForTimeout(200)
    expect(await tabs.count()).toBe(12)
    expect(t.errors).toEqual([])
  } finally {
    server.closeAllConnections()
    server.close()
  }
}, 60_000)
