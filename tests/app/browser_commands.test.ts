import fs from 'node:fs'
import path from 'node:path'
import { expect, it } from 'vitest'
import { DRIVEN, driven, goTo, pageView, shop } from './browser_kit'
import { launch } from './harness'

// Every way an agent has to name, fill and look at something in the page of its task.

const FORM = `<!doctype html><title>Form</title><body style="margin:0;font:16px system-ui"><h1>Form</h1>
<label>Name <input id="name" value="Ada"></label> <input id="off" aria-label="Closed" disabled>
<label>Size <select id="size"><option value="s">Small</option><option value="l">Large</option></select></label>
<label>Note <textarea id="note">First</textarea></label> <div id="rich" contenteditable role="textbox" aria-label="Rich">old</div>
<label>Picture <input id="file" type="file"></label>
<button id="twice" ondblclick="say('double')" oncontextmenu="event.preventDefault(); say('right')" onmouseenter="say('over')">Try me</button>
<button id="late" onclick="this.disabled = true; setTimeout(() => { late.remove(); say('now') }, 400)">Later</button>
<div style="position:relative;width:120px"><button id="under">Under</button><div id="lid" style="position:absolute;inset:0;background:#ccc"></div></div>
<button id="hidden" style="display:none">Hidden</button> <button id="ask" onclick="say(String(prompt('Your town?', 'Izmir')))">Town</button>
<p id="said">nothing</p><form onsubmit="event.preventDefault(); say('sent ' + code.value)"><input id="code" aria-label="Code"></form>
<div style="height:1200px"></div><button id="low" onclick="say('low')">Low</button><div id="bar" style="position:fixed;inset:auto 0 0;height:60px;background:#ddd"></div>
<div style="height:1800px"></div><p id="end">The end</p>
<script>const say = (text) => { said.textContent = text }; addEventListener('keydown', (e) => { if (e.key.startsWith('F') || e.ctrlKey) say([e.ctrlKey && 'Ctrl', e.shiftKey && 'Shift', e.key].filter(Boolean).join('+')) }); console.log('only told'); console.warn('take care')</script>`

it('fills, presses and looks at whatever a page has, and says why something does not go', async () => {
  await using t = await launch({ ...shop(DRIVEN), projects: { shop: { 'form.html': FORM, 'logo.txt': 'logo', 'src/cart.tsx': 'export const total = 0\n' } } })
  const agent = await driven(t, 'Check')
  await goTo(t, 'Check')
  // Leaves the questions of the page to Cosmo.
  pageView(t)
  const value = async (code: string): Promise<string> => /instructions\]\n([\s\S]*)\n\[/.exec(await agent('evaluate', code))![1]!
  const said = (): Promise<string> => value('said.textContent')

  // Nothing serves the project: it is told what to do.
  expect(await agent('open')).toContain('no program of this task serves a page yet')
  expect(await agent('open', 'form.html')).toContain('heading "Form"')

  expect(await agent('type', '--selector', '#name', 'Grace')).toContain('typed into: "Name"')
  expect(await value('document.querySelector("#name").value')).toBe('Grace')
  await agent('type', '--selector', '#name', '--append', ' Hopper')
  expect(await value('document.querySelector("#name").value')).toBe('Grace Hopper')
  await agent('type', '--text', 'Size', 'Large')
  expect(await value('size.value')).toBe('l')
  expect(await agent('type', '--selector', '#size', 'Huge')).toContain('the field has no value "Huge"')
  await agent('type', '--selector', '#note', 'Second')
  expect(await value('note.value')).toBe('Second')
  await agent('type', '--selector', '#rich', 'new')
  await agent('type', '--selector', '#rich', '--append', ' words')
  expect(await value('rich.textContent')).toBe('new words')
  expect(await agent('type', '--selector', '#off', 'x')).toContain('takes no text')
  await agent('type', '--selector', '#file', 'logo.txt')
  expect(await value('file.files[0].name')).toBe('logo.txt')
  expect(await agent('type', '--selector', '#file', '/etc/hosts')).toContain('is not in the folder of the task')
  await agent('type', '--selector', '#code', '--enter', 'SPRING')
  expect(await said()).toBe('sent SPRING')

  expect(await agent('click', '--text', 'Try me', '--hover')).toContain('hovered: "Try me"')
  expect(await said()).toBe('over')
  await agent('click', '--text', 'Try me', '--double')
  expect(await said()).toBe('double')
  await agent('click', '--text', 'Try me', '--right')
  expect(await said()).toBe('right')
  expect(await agent('click', '--selector', '#under')).toContain('something lies over it')
  // What a bar at the edge covers is scrolled out from under it.
  await agent('click', '--selector', '#low')
  expect(await said()).toBe('low')
  await agent('scroll', 'top')
  expect(await agent('click', '--selector', '#hidden')).toContain('is not visible')
  expect(await agent('click', '--selector', '###')).toContain('is not a CSS selector')
  expect(await agent('click', '--selector', '#nowhere')).toMatch(/nothing|no element|not found/)

  await agent('press', 'F4')
  expect(await said()).toBe('F4')
  await agent('press', 'Ctrl+Shift+k')
  expect(await said()).toBe('Ctrl+Shift+K')
  expect(await agent('press', 'Nokey+x')).toContain('no key is called Nokey+x')
  await agent('press', 'Escape', '--selector', '#note')
  expect(await value('document.activeElement.id')).toBe('note')
  await agent('click', '--selector', '#ask')
  expect(await agent('type', 'Ankara')).toContain('answered')
  expect(await said()).toBe('Ankara')

  await agent('click', '--selector', '#late')
  expect(await agent('wait', '--gone', 'Later')).toMatch(/waited ms: \d+/)
  expect(await said()).toBe('now')
  expect(await agent('wait', '--selector', '#end', '--url', 'form.html')).toMatch(/waited ms: \d+/)
  expect(await agent('wait', 'Never there', '--timeout', '300')).toContain('it did not come within 300 ms')
  expect(await agent('evaluate', 'missing.thing')).toContain('the script failed')

  await agent('scroll', 'top')
  await agent('scroll', 'down')
  expect(Number(await value('scrollY'))).toBeGreaterThan(100)
  await agent('scroll', 'up')
  expect(await value('scrollY')).toBe('0')

  const size = async (...argv: string[]): Promise<[number, number]> => {
    const answer = await agent('screenshot', ...argv)
    return [Number(/width: (\d+)/.exec(answer)![1]), Number(/height: (\d+)/.exec(answer)![1])]
  }
  expect((await size('--full'))[1]).toBeGreaterThan(3000)
  expect((await size('--selector', '#said'))[1]).toBeLessThan(60)
  await agent('screenshot', '--path', 'shots/form.jpg')
  expect(fs.readFileSync(path.join(t.home, 'shop/shots/form.jpg')).subarray(0, 2).toString('hex')).toBe('ffd8')
  expect(await agent('screenshot', '--path', '../form.png')).toContain('only in the folder of the task')
  expect(await agent('screenshot', '--path', 'form.gif')).toContain('the picture is a .png or .jpg')

  expect(await agent('console')).toMatch(/take care/)
  expect(await agent('console')).not.toContain('only told')
  expect(await agent('console', '--all', '--clear')).toContain('only told')
  expect(await agent('console', '--all')).toContain('(nothing)')
  expect(await agent('console', '--requests')).toContain('sent no requests')

  // Tabs of its own.
  expect(await agent('open', 'logo.txt', '--tab', 'new')).toContain('logo.txt')
  expect(await agent('open', '--tab', 'none')).toContain('tab none not found')
  await agent()
  await t.page.getByText('That is all.').waitFor()
  expect(t.errors).toEqual([])
})
