import fs from 'node:fs'
import path from 'node:path'
import { expect, it } from 'vitest'
import { repository } from './git_tools'
import { launch } from './harness'
import { soon } from './menu_kit'
import { AGENT, useTools } from './tool_kit'

it('gives an agent the tools of Cosmo: other agents, what is known of the project, decisions and drawings', async () => {
  await using t = await launch({
    trusted: true, programs: { claude: AGENT },
    projects: { shop: { 'src/price.ts': 'export function listPrice(cents: number): number {\n  return cents\n}\n', 'src/cart.ts': "import { listPrice } from './price'\n\nexport const total = listPrice(3)\n" } },
    prepare: (home) => void repository(path.join(home, 'shop'))
  })
  const { page } = t
  const root = path.join(t.home, 'shop')
  const { ask, tool, end } = await useTools(t, 'shop')

  const { result: { tools } } = await ask('tools/list', {})
  const names = tools.map(({ name }: { name: string }) => name)
  for (const name of ['delegate_task', 'task_read', 'task_send', 'task_stop', 'project_context', 'decision_save', 'design_guide', 'diagram_save', 'screen_save', 'browser', 'app']) expect(names).toContain(name)

  // Another agent, followed from here.
  const first = await tool('delegate_task', { task: 'Write the rules', title: 'Rules' })
  const id = /"id":\s*"([^"]+)"|^([\w-]+)/m.exec(first)!.slice(1).find(Boolean)!
  await soon(() => tool('task_read', { id })).toContain('The rules are written.')
  await tool('task_send', { id, message: 'Say more' })
  await soon(() => tool('task_read', { id })).toContain('More words.')
  const second = await tool('delegate_task', { task: 'Wait for me', title: 'Slow one' })
  const slow = /"id":\s*"([^"]+)"|^([\w-]+)/m.exec(second)!.slice(1).find(Boolean)!
  expect(await tool('task_read')).toMatch(/Rules[\s\S]*Slow one|Slow one[\s\S]*Rules/)
  await tool('task_stop', { id: slow })
  await soon(() => tool('task_read', { id: slow })).toMatch(/stopped|ended|canceled/i)
  expect(await tool('task_read', { id: 'nobody' })).toMatch(/nobody|no task/i)

  // What Cosmo knows of the project, and what it is told to keep.
  await soon(() => tool('project_context', { find: 'listPrice' })).toMatch(/src\/price\.ts/)
  expect(await tool('project_context', { find: 'src/price.ts' })).toMatch(/src\/cart\.ts/)
  await tool('decision_save', { title: 'Prices are kept in cents', why: 'No rounding', files: ['src/price.ts'] })
  await soon(() => tool('project_context', { find: 'src/price.ts' })).toContain('Prices are kept in cents')

  // A drawing of it is in the app at once.
  expect((await tool('design_guide', { what: 'diagram' })).length).toBeGreaterThan(200)
  const saved = await tool('diagram_save', { diagram: JSON.stringify({ title: 'Prices', kind: 'flowchart', nodes: [{ id: 'a', label: 'Price' }, { id: 'b', label: 'Cart' }], edges: [{ from: 'a', to: 'b' }] }) })
  expect(saved).toContain('prices')
  expect(fs.existsSync(path.join(root, '.cosmo/diagrams/prices.json'))).toBe(true)
  end()
  await page.getByRole('navigation', { name: 'Tasks' }).getByRole('button', { name: /Lead/ }).first().click()
  await page.getByText('All tools were used.').waitFor()
  await t.shot('agent-tools')
  await page.getByRole('navigation').getByRole('button', { name: /^Diagrams/ }).first().click()
  await page.getByText('Prices').first().waitFor()
  expect(t.errors).toEqual([])
})

const HTML = (title: string, body: string): string => `<!doctype html><title>${title}</title><style>body { margin: 20px; height: 3000px }</style>${body}`

it('gives an agent the browser with its tabs, and screens', async () => {
  await using t = await launch({
    trusted: true, programs: { claude: AGENT },
    projects: {
      shop: {
        'cart.html': HTML('Cart', '<h1>Your cart</h1><input aria-label="Code"><button onclick="document.querySelector(\'p\').textContent = \'Bought \' + document.querySelector(\'input\').value; console.error(\'no price\')">Buy</button><p>Empty</p>'),
        'help.html': HTML('Help', '<h1>How it works</h1>'), 'login.html': HTML('Log in', '<h1>Welcome back</h1>')
      }
    }
  })
  const { page } = t
  const { ask, tool, end } = await useTools(t, 'shop')
  const inSteps = (steps: object[]): Promise<string> => tool('browser', { steps })
  const browser = (action: string, args: object = {}): Promise<string> => tool('browser', { action, ...args })
  expect(await browser('open', { url: 'cart.html' })).toContain('heading "Your cart"')
  const outline = await browser('snapshot')
  const ref = (what: string): string => new RegExp(`${what}.*\\[(e\\d+)\\]`).exec(outline)![1]!
  expect(await browser('type', { ref: ref('textbox "Code"'), text: 'SPRING' })).toContain('typed into: "Code"')
  expect(await browser('click', { ref: ref('button "Buy"') })).toContain('Bought SPRING')
  expect(await browser('wait', { text: 'Bought SPRING' })).not.toContain('failed:')
  expect(await browser('press', { key: 'Tab' })).toContain('page: ')
  expect(await browser('scroll', { to: 'bottom' })).toContain('page: ')
  expect(await browser('evaluate', { code: 'scrollY > 100 && document.title' })).toContain('Cart')
  expect(await browser('console')).toContain('no price')
  const picture = /(\/\S+\.(?:png|jpg))/.exec(await browser('screenshot'))![1]!
  expect(fs.statSync(picture).size).toBeGreaterThan(2000)

  // Several steps in one call, by what the page shows; what came of them is told once, and the picture is in the answer.
  const steps = [{ action: 'open', url: 'cart.html' }, { action: 'type', label: 'Code', text: 'MAY' }, { action: 'click', label: 'Buy' }, { action: 'wait', text: 'Bought MAY' }, { action: 'evaluate', code: '(async () => ({ sold: await Promise.resolve(3) }))()' }, { action: 'screenshot' }]
  const { result } = await ask('tools/call', { name: 'browser', arguments: { steps } })
  expect(result.content[0].text).toMatch(/^1 open\n2 type, typed into: "Code"\n3 click, clicked: "Buy"\n4 wait, waited ms: \d+\n5 evaluate\n\[.*\n\{\n "sold": 3\n\}\n\[.*\n6 screenshot, path: [\s\S]*new errors: 1[\s\S]*Bought MAY/)
  expect(result.content[1]).toMatchObject({ type: 'image', mimeType: 'image/png' })
  const stopped = await inSteps([{ action: 'type', label: 'Code', text: 'JUNE' }, { action: 'click', label: 'Sell' }, { action: 'click', label: 'Buy' }])
  expect(stopped).toMatch(/2 click did not go: nothing on the page shows "Sell" \(not_found\); 1 more step was not tried/)
  expect(await browser('evaluate', { code: 'document.querySelector("p").textContent' })).toContain('Bought MAY')

  // A second tab, back to the first, and closed again: the user sees both.
  const two = await browser('open', { url: 'help.html', options: { tab: 'new' } })
  expect(two).toContain('How it works')
  const ids = [...two.matchAll(/\b(\w+)\b[^\n]*(cart|help)\.html/g)]
  expect(ids.length, two).toBeGreaterThan(1)
  await page.getByRole('navigation', { name: 'Tasks' }).getByRole('button', { name: /Lead/ }).first().click()
  await page.getByRole('main').getByRole('button', { name: /Browser$/ }).click()
  const tabs = page.getByRole('region', { name: 'Browser' }).getByRole('tab')
  await soon(() => tabs.count()).toBe(2)
  await t.shot('agent-tabs')
  expect(await browser('open', { options: { go: 'close' } })).toContain('"Cart"')
  await soon(() => tabs.count()).toBe(1)
  expect(await browser('open', { options: { go: 'close', tab: 'nobody' } })).toMatch(/failed: .*nobody not found/)
  expect(await browser('open', { options: { tab: 'new' } })).toContain('a new tab needs an address')

  expect(await tool('screen_save', { file: path.join(t.home, 'shop/login.html'), device: 'mobile' })).toContain('log-in')
  expect(await tool('app', { command: 'screen list' })).toMatch(/^log-in\s+mobile\s+Log in/)
  expect(await tool('app', { command: 'app show screens log-in' })).toBe('On screen now: screens log-in')
  await page.getByRole('main').getByText('Log in').first().waitFor()
  await t.shot('agent-screen')
  end()
  expect(t.errors).toEqual([])
})

it('gives an agent everything else the app can do as commands', async () => {
  await using t = await launch({ trusted: true, programs: { claude: AGENT }, projects: { shop: { 'src/cart.ts': 'export const a = 1\nexport const b = 2\n' } }, prepare: (home) => void repository(path.join(home, 'shop')) })
  const { page } = t
  const root = path.join(t.home, 'shop')
  const { tool, end } = await useTools(t, 'shop')
  const app = (command: string): Promise<string> => tool('app', { command })
  const json = async (command: string): Promise<any> => {
    const text = await app(command)
    expect(text, command).not.toMatch(/^failed/)
    return JSON.parse(text)
  }
  expect(await app('help')).toContain('terminal: ')

  // Terminals the user sees.
  const { id } = await json('terminal create --focus --json')
  await app(`terminal send ${id} 'echo "ready on $((8000 + 80))"' --enter`)
  expect(await app(`pane wait-output ${id} --match 'ready on 8080' --timeout 20000`)).toContain('ready on 8080')
  expect(await app(`terminal read ${id} --limit 5`)).toContain('ready on 8080')
  await app(`terminal rename ${id} server`)
  await page.getByRole('main').getByText('server').first().waitFor()
  expect(await app('terminal list')).toContain('server')
  await app(`pane split ${id} --direction down`)
  expect((await json('pane list')).result.terminals).toHaveLength(2)
  expect(await app('ports')).not.toMatch(/^failed/)

  // Another session.
  expect(await app('agent start helper --kind claude --prompt "Say hello"')).not.toMatch(/^failed/)
  await page.getByRole('navigation').getByText('helper').first().waitFor()
  await soon(() => app('agent list')).toMatch(/helper/)
  const helper = /^(\S+).*helper/m.exec(await app('agent list'))![1]!
  await soon(() => app(`agent read ${helper} --limit 5`)).toContain('The rules are written.')
  expect(await app(`agent stop ${helper}`)).toBe('Done.')
  await soon(() => app(`agent show ${helper}`)).toMatch(/state: (stopped|done|idle)/)
  expect(await app(`agent wait ${helper} --for done`)).toBe('Done.')

  // Worktrees, automations and what the project has.
  await app('worktree create try-it')
  expect(await app('worktree list')).toContain('try-it')
  expect(await app('worktree rm try-it --force')).not.toMatch(/^failed/)
  expect(await app('worktree list')).not.toContain('try-it')
  await app('automation add --name Nightly --prompt "Check the links" --trigger daily --time 03:00 --disabled')
  expect(await app('automation list')).toContain('Nightly')
  expect(await app('repo list')).not.toMatch(/^failed/)

  // Pages before the user, notices, the window.
  for (const [name, heading] of [['board', 'Board'], ['changes', 'Changes'], ['browser', 'Browser']] as const) {
    expect(await app(`app show ${name}`)).toBe(`On screen now: ${name}`)
    await page.getByRole('main').getByText(heading).first().waitFor()
  }
  await app('app show code src/cart.ts')
  await page.getByRole('main').getByText('export const b = 2').first().waitFor()
  await app('file open src/cart.ts --line 2')
  expect(await app('app show nowhere')).toMatch(/^failed: .*home, board/)
  await app('notification show Deployed --body "Version 12 is live"')
  await page.getByText('Version 12 is live').waitFor()
  await app('window title Release')
  await soon(() => t.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.getTitle())).toBe('Release')
  const shot = path.join(t.home, 'window.png')
  expect(await app(`app shot ${shot}`)).toContain(shot)
  expect(fs.statSync(shot).size).toBeGreaterThan(3000)
  await t.shot('agent-app')

  expect(await json('app status')).toMatchObject({ result: { workspace: { root } } })
  for (const command of ['workspace list', 'tab list', 'api snapshot', 'session snapshot', 'machine list', 'mcp list', 'config check', 'integration status', 'doctor', 'usage', 'search hello', 'sparse list', 'workspace cleanup preview', 'computer permissions', 'emulator list', 'guide diagram', 'inbox', 'version', 'contract list', 'diagram list']) {
    expect(await app(command), command).not.toMatch(/^(failed|error)/)
  }
  // Another program on the screen is the user's to allow, for each session.
  expect(await app('computer list-apps')).toMatch(/^failed: /)
  end()
  expect(t.errors).toEqual([])
}, 120_000)
