import fs from 'node:fs'
import path from 'node:path'
import type { FrameLocator } from 'playwright'
import { expect, it } from 'vitest'
import { launch, MOD, type TestApp } from './harness'
import * as screens from '../../src/core/screens'
import { Store } from '../../src/core/store'
import { AGENT, BOOK, designed, FILES, FREE_TIMES, heard, openView, undo } from './design_project'

const root = (t: TestApp): string => path.join(t.home, 'klinik')
const read = (t: TestApp, file: string): string => fs.readFileSync(path.join(root(t), file), 'utf8')
const open = (more: (root: string) => void = () => {}) => launch({
  trusted: true, projects: { klinik: FILES }, programs: { claude: AGENT },
  prepare(home) {
    designed(path.join(home, 'klinik'))
    more(path.join(home, 'klinik'))
  }
})

it('shows a contract as operations and schemas, with its source beside it', async () => {
  await using t = await open()
  const { page } = t
  await openView(page, 'Contracts')
  await page.getByRole('heading', { name: 'Klinik API' }).waitFor()
  await t.shot('design-contract')
  await page.getByRole('main').getByRole('button', { name: /times.*Free times of a doctor/ }).click()
  await page.getByText('Free times of a doctor').first().waitFor()
  await t.shot('design-contract-operation')
  // The keyboard goes on from the row that was clicked.
  const current = page.getByRole('navigation', { name: 'openapi.yaml' }).locator('[data-on]')
  await page.getByRole('navigation', { name: 'openapi.yaml' }).getByRole('button', { name: /^GET/ }).click()
  await page.keyboard.press('ArrowDown')
  await expect.poll(() => current.innerText()).toBe('POST\n/bookings')
  await page.keyboard.press('ArrowUp')
  await expect.poll(() => current.innerText()).toMatch(/^GET/)
  await page.getByRole('button', { name: 'Source' }).click()
  await page.locator('.cm-content').first().waitFor()
  await page.waitForTimeout(400)
  await t.shot('design-contract-source')
  await page.keyboard.press(`${MOD}+f`)
  await page.keyboard.type('book')
  await expect.poll(() => page.getByRole('navigation', { name: 'openapi.yaml' }).getByRole('button').allInnerTexts()).toEqual(['Overview', 'POST\n/bookings', 'DEL\n/bookings/{token}', 'NewBooking', 'Booking'])
  // An agent is asked in the New task window, which begins with what it is about.
  await page.getByRole('main').getByRole('button', { name: 'Ask an agent' }).click()
  await expect.poll(() => page.getByTestId('brief').inputValue()).toBe('Look at the contract contracts/openapi.yaml. ')
  expect(t.errors).toEqual([])
})

/** What two programs send each other over UDP, as an agent writes it. */
const PACKETS = `packets: 1.0
info: { title: Motor control, version: 1.0.0, description: What the panel and the motor say to each other. }
endian: little
endpoints:
  control: { protocol: udp, address: 192.168.1.20, port: 5005 }
types:
  Header: |
    uint32 no little "bu veri numarasi"
messages:
  SetSpeed:
    id: 0x01
    endpoint: control
    from: panel
    to: motor
    summary: Sets the speed
    fields: |
      Header header -
      int8 control - "control"
      float32 speed little "rad/s"
  State:
    id: 0x02
    endpoint: control
    from: motor
    to: panel
    fields: |
      Header header -
      uint8:1 running -
      uint8:7 error -
      uint8 length -
      uint8[length] text - "UTF-8"
`

it('shows what is sent over TCP and UDP as tables of bytes', async () => {
  await using t = await open((at) => fs.writeFileSync(path.join(at, 'contracts/motor.packets.yaml'), PACKETS))
  const { page } = t
  await openView(page, 'Contracts')
  await page.getByRole('heading', { name: 'Motor control' }).waitFor()
  await t.shot('design-packets')
  await page.getByRole('main').getByRole('button', { name: /SetSpeed/ }).first().click()
  const row = (name: string) => page.getByRole('row').filter({ has: page.getByRole('cell', { name, exact: true }) })
  await expect.poll(() => row('no').innerText()).toMatch(/0[\s\S]*uint32[\s\S]*no[\s\S]*little[\s\S]*bu veri numarasi/)
  await expect.poll(() => row('control').innerText()).toMatch(/4[\s\S]*int8[\s\S]*control/)
  await t.shot('design-packets-message')
  await t.shotOther('design-packets-message')
  await page.getByRole('main').getByRole('button', { name: /State/ }).first().click()
  await expect.poll(() => row('text').innerText()).toMatch(/uint8\[length\]/)
  await t.shot('design-packets-bits')
  expect(t.errors).toEqual([])
})

it('says what is wrong with a contract, and where', async () => {
  await using t = await open((at) => {
    fs.writeFileSync(path.join(at, 'contracts/openapi.yaml'), 'openapi: 3.1.0\ninfo:\n  title: Klinik\n paths: {}\n')
    fs.writeFileSync(path.join(at, 'contracts/events.yaml'), 'asyncapi: 3.0.0\ninfo: { title: Klinik events, version: 1.0.0 }\nchannels:\n  booked:\n    address: bookings.booked\n    messages:\n      booked:\n        payload: { type: object, properties: { token: { type: string } } }\noperations:\n  onBooked: { action: send, channel: { $ref: "#/channels/booked" }, summary: A time was booked }\n')
  })
  const { page } = t
  await openView(page, 'Contracts')
  await page.getByRole('heading', { name: 'Klinik events' }).waitFor()
  await page.getByRole('button', { name: 'openapi.yaml cannot be read' }).click()
  await page.getByText('This file could not be read as a contract').waitFor()
  await page.locator('.cm-content').first().waitFor()
  await page.waitForTimeout(300)
  await t.shot('design-contract-broken')
  expect(t.errors).toEqual([])
})

const canvasOf = (t: TestApp): FrameLocator => t.page.frameLocator('iframe[title="Screens"]')

it('shows screens live, asks an agent to change one in a chat, and compares another design', async () => {
  await using t = await open()
  const { page } = t
  const canvas = canvasOf(t)
  await openView(page, 'Screens')
  await canvas.getByText('Free times', { exact: true }).first().waitFor()
  await canvas.frameLocator('iframe').first().getByText('Pick a time.').waitFor()
  await canvas.getByText('Free times', { exact: true }).first().click()
  await page.getByRole('button', { name: 'Open', exact: true }).click()
  await canvas.locator('#fdev iframe').waitFor()
  await t.shot('design-screen')
  await page.getByRole('radio', { name: /Mobile/ }).click()
  await page.getByRole('button', { name: 'State' }).click()
  await page.getByRole('menuitemradio', { name: 'empty' }).or(page.getByRole('menuitem', { name: 'empty' })).click()
  await canvas.frameLocator('#fdev iframe').getByText('No free times this week').waitFor()
  await t.shot('design-screen-mobile')
  await page.getByRole('radio', { name: /Web/ }).click()

  // A note on a place, which goes with the next request.
  await page.getByRole('button', { name: 'Note for the agent' }).click()
  await canvas.locator('#fdev').click({ position: { x: 300, y: 200 } })
  await page.getByRole('textbox', { name: 'Note for the agent' }).fill('More air here')
  await page.keyboard.press('Enter')
  await page.getByText('with 1 note').waitFor()
  await t.shot('design-screen-note')
  await page.getByRole('textbox', { name: 'What to design' }).fill('Make it darker')
  await page.keyboard.press('Enter')
  await expect.poll(() => read(t, '.cosmo/ui/free-times.html')).toContain('#0d2226')
  expect(heard(t.home)).toMatch(/^Change the screen "Free times" \(web, 1440×900\) in `.*\.cosmo[\\/]ui[\\/]free-times\.html`: Make it darker\n\nNotes of the user on this screen:\n1\. At [^\n]*: More air here/)
  await page.getByText('Sent to Make it darker').waitFor()
  await page.waitForTimeout(500)
  await t.shot('design-screen-changed')
  // The note went along, and the next request goes on in the same chat.
  await page.getByText('with 1 note').waitFor({ state: 'detached' })
  await expect.poll(() => page.getByTestId('ask-to').innerText()).toBe('Make it darker')

  await page.getByRole('radio', { name: 'Another design' }).click()
  await page.getByTestId('screen-ask-send').click()
  await expect.poll(() => heard(t.home)).toContain('Make another design of the screen "Free times"')
  expect(await page.locator('[data-row]').count()).toBe(1)
  // As the agent hands it in.
  screens.save(new Store(root(t)), { ...screens.Screen.default(), title: 'Free times', variant_of: 'free-times', device: 'web' }, BOOK)
  await page.getByRole('button', { name: /Design 2/ }).click()
  await page.getByText('Another design of Free times').waitFor()
  // Each design has its picture.
  await expect.poll(() => page.getByRole('button', { name: /Design 2|In use/ }).locator('img').count(), { timeout: 15_000 }).toBe(2)
  // Drawn by the browser itself, and not a page of one colour.
  const thumbs = path.join(root(t), '.cosmo/ui/.thumbs')
  const drawn = fs.readdirSync(thumbs).filter((name) => name.startsWith('free-times')).map((name) => path.join(thumbs, name))
  expect(drawn.length).toBe(2)
  const colours = await t.app.evaluate(({ nativeImage }, files) => files.map((file) => new Set(nativeImage.createFromPath(file).resize({ width: 60 }).toBitmap().toString('hex').match(/.{8}/g)).size), drawn)
  for (const count of colours) expect(count).toBeGreaterThan(10)
  await t.shot('design-screen-designs')
  await page.getByRole('button', { name: 'Use this design' }).click()
  await page.getByText('This design is used now').waitFor()
  expect(t.errors).toEqual([])
})

it('gives a page of an agent no way to the app, to files or to the network', async () => {
  const evil = `<!DOCTYPE html><html><head><title>Evil</title></head><body><p id="said">waiting</p><script>
    const said = []
    const tries = {
      app: () => String(top.document.title), bridge: () => typeof top.cosmo.call, open: () => String(window.open('https://example.com')),
      go: () => { top.location = 'https://example.com'; return 'moved' }
    }
    for (const [name, run] of Object.entries(tries)) try { said.push(name + ':' + run()) } catch (error) { said.push(name + ':no') }
    fetch('https://example.com').then(() => said.push('fetch:yes'), () => said.push('fetch:no')).then(() => fetch('file:///etc/hosts')).then(() => said.push('file:yes'), () => said.push('file:no')).then(() => {
      navigator.mediaDevices?.getUserMedia({ audio: true }).then(() => 'yes', () => 'no').then((mic) => { said.push('mic:' + mic); document.getElementById('said').textContent = said.join(' ') })
    })
    top.postMessage({ type: 'open', url: 'https://example.com' }, '*')
    top.postMessage({ type: 'fullscreen', name: '../../../etc/passwd' }, '*')
  </script></body></html>`
  await using t = await open((at) => fs.writeFileSync(path.join(at, '.cosmo/ui/book.html'), evil))
  const { page, app } = t
  await app.evaluate(({ shell }) => { shell.openExternal = async (url) => { (globalThis as { opened?: string }).opened = url } })
  await openView(page, 'Screens')
  const said = canvasOf(t).frameLocator('iframe').last().locator('#said')
  await expect.poll(() => said.textContent(), { timeout: 10_000 }).toMatch(/mic:/)
  expect(await said.textContent()).toBe('app:no bridge:no open:null go:no fetch:no file:no mic:no')
  expect(await app.evaluate(() => (globalThis as { opened?: string }).opened ?? null)).toBeNull()
  await page.getByRole('button', { name: 'Home' }).click()
})

it('has a screen built, deletes one and brings it back, and keeps the shortcuts while the keyboard is in a screen', async () => {
  await using t = await open()
  const { page } = t
  const canvas = canvasOf(t)
  const more = (name: string) => page.getByRole('main').getByRole('button', { name: 'More', exact: true }).click().then(() => page.getByRole('menuitem', { name }).click())
  await openView(page, 'Screens')
  await canvas.getByText('Book', { exact: true }).first().dblclick()
  await canvas.frameLocator('#fdev iframe').getByPlaceholder('Your name').fill('Ada')
  // As the system tells it: a key press of the test's driver goes to the frame alone.
  const kept = await t.app.evaluate(({ BrowserWindow }) => {
    const { webContents } = BrowserWindow.getAllWindows().find((one) => one.isVisible())!
    const press = (key: string, modifiers: object): boolean => {
      let isKept = true
      webContents.emit('before-input-event', { preventDefault: () => { isKept = false } } as Electron.Event, { type: 'keyDown', key, code: `Key${key.toUpperCase()}`, control: false, alt: false, shift: false, meta: false, isAutoRepeat: false, ...modifiers } as unknown as Electron.Input)
      return isKept
    }
    const main = process.platform === 'darwin' ? { meta: true } : { control: true }
    return { letter: press('a', {}), copy: press('c', main), palette: press('k', main) }
  })
  expect(kept).toEqual({ letter: true, copy: true, palette: false })
  await page.getByRole('dialog').getByRole('combobox').or(page.getByRole('dialog').getByRole('textbox')).first().waitFor()
  await page.keyboard.press('Escape')
  await more('Build it')
  await expect.poll(() => page.getByTestId('brief').inputValue()).toBe('Build the screen "Book" in this project, as designed in .cosmo/ui/book.html. ')
  await page.keyboard.press('Escape')
  await page.getByTestId('launcher').waitFor({ state: 'detached' })
  // A link in the page leads to the other screen.
  await canvas.frameLocator('#fdev iframe').getByRole('link', { name: 'Free times' }).click()
  await canvas.frameLocator('#fdev iframe').getByText('Pick a time.').waitFor()
  await page.getByRole('heading', { name: 'Free times' }).or(page.getByText('Free times', { exact: true })).first().waitFor()
  await more('Delete')
  await expect.poll(() => fs.existsSync(path.join(root(t), '.cosmo/ui/free-times.html'))).toBe(false)
  await undo(page)
  await expect.poll(() => read(t, '.cosmo/ui/free-times.html')).toBe(FREE_TIMES)
  expect(t.errors).toEqual([])
})

it('designs the first screen from a description, for the devices that were chosen', async () => {
  await using t = await launch({ trusted: true, projects: { klinik: FILES }, programs: { claude: AGENT } })
  const { page } = t
  await openView(page, 'Screens')
  await page.getByText('No screens yet').waitFor()
  await page.waitForTimeout(400)
  await t.shot('design-no-screens')
  await page.getByRole('button', { name: 'Design for' }).click()
  await page.getByRole('menuitemradio', { name: /Mobile/ }).click()
  await page.keyboard.press('Escape')
  await page.getByRole('textbox', { name: 'What to design' }).fill('The free times of a doctor')
  await page.keyboard.press('Enter')
  await expect.poll(() => heard(t.home)).toContain('Design a screen for Cosmo, once for each device: The free times of a doctor\nDevices: Web (1440 × 900), Mobile (390 × 844)')
  // It is a chat like any other.
  await page.getByRole('button', { name: 'Show the chat' }).click()
  await page.getByText('Done.').waitFor()
  await t.shot('design-chat')
  await openView(page, 'Contracts')
  await page.getByRole('button', { name: 'Design the API' }).waitFor()
  await t.shot('design-no-contracts')
  expect(t.errors).toEqual([])
})
