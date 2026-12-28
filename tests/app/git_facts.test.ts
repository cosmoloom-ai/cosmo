import fs from 'node:fs'
import path from 'node:path'
import { expect, it } from 'vitest'
import { claude } from './agents'
import { GH, hub, readHub } from './gh'
import { call, git, repository } from './git_tools'
import { launch, type TestApp } from './harness'

const view = async ({ page }: TestApp, name: string): Promise<void> => {
  await page.getByTestId('place-git').click()
  await page.getByRole('radiogroup', { name: 'Git' }).getByText(name, { exact: true }).click()
}
const soon = <T>(ask: () => T | Promise<T>) => expect.poll(ask, { timeout: 15_000 })

// Windows comes without git.
it('says on every page that git is missing, instead of waiting for it', async () => {
  await using t = await launch({ trusted: true, projects: { shop: { 'a.txt': 'a\n' } }, prepare: (home) => repository(path.join(home, 'shop')) })
  await t.app.evaluate((_, only) => void (process.env.PATH = only), path.join(t.home, 'bin'))
  for (const name of ['Pull requests', 'CI', 'History', 'Changes']) {
    await view(t, name)
    await t.page.getByText('Git could not be started').waitFor()
  }
  await t.shotOther('git-not-started')
  await view(t, 'Issues')
  await t.page.getByText('Git could not be started').waitFor()
  // Trackers need no git.
  await t.page.getByRole('button', { name: /^Where the issues come from/ }).waitFor()
})

it('says beside a branch what the agent on it does, and a press opens its task', async () => {
  await using t = await launch({
    trusted: true, projects: { shop: { 'a.txt': 'a\n' } }, size: [1440, 900],
    programs: { claude: claude(`heard(async (text) => { if (text.includes('lanterns')) await permission('npm run light'); else { say('All of it is counted.'); await endTurn() } })`) },
    prepare(home) {
      const dir = path.join(home, 'shop')
      repository(dir)
      for (const name of ['lanterns', 'counting']) git(dir, 'worktree', 'add', '-q', path.join(home, `shop-${name}`), '-b', name)
      git(dir, 'branch', 'quiet')
    }
  })
  const { page, home } = t
  const start = (title: string, name: string) => call(t, 'sessions.start', path.join(home, 'shop'), { title, prompt: `Go on with ${name}.`, placement: 'main', cwd: fs.realpathSync(path.join(home, `shop-${name}`)) })
  await start('Light the shop', 'lanterns')
  await start('Count the shop', 'counting')
  await view(t, 'History')
  const branch = (name: string) => page.getByRole('listbox', { name: 'Branches' }).getByRole('option', { name })
  const agent = (name: string) => branch(name).getByTestId('branch-agent')
  await agent('lanterns').getByRole('img', { name: 'Waits for you' }).waitFor({ timeout: 20_000 })
  await agent('counting').getByRole('img', { name: 'Finished, not looked at yet' }).waitFor({ timeout: 20_000 })
  // The sign and the words are those of the sidebar.
  const row = page.getByRole('navigation', { name: 'Tasks' }).getByRole('button', { name: /Light the shop/ })
  expect(await row.textContent()).toContain(await agent('lanterns').textContent())
  // Where nobody works there is nothing.
  for (const name of ['main', 'quiet']) expect(await agent(name).count()).toBe(0)
  await page.mouse.move(700, 700)
  await t.shot('branch-agents')
  await t.shotOther('branch-agents')
  await agent('lanterns').click()
  await page.getByRole('heading', { name: 'Light the shop' }).first().waitFor()
  expect(t.errors).toEqual([])
})

it('has the number of open pull requests and issues on the tabs, without asking GitHub for it', async () => {
  await using t = await launch({ trusted: true, projects: { shop: { 'a.txt': 'a\n' } }, programs: { gh: GH }, prepare: (home) => (repository(path.join(home, 'shop'), { remote: true }), hub(home)) })
  const { page, home } = t
  const tab = (name: string) => page.getByRole('radiogroup', { name: 'Git' }).getByRole('radio', { name: new RegExp(`^${name}`) })
  const lists = (area: string): number => fs.existsSync(path.join(home, 'gh.log')) ? fs.readFileSync(path.join(home, 'gh.log'), 'utf8').trim().split('\n').filter((line) => (JSON.parse(line) as { args: string[] }).args.join(' ').startsWith(`${area} list --state`)).length : 0
  await view(t, 'Changes')
  // The pull requests were read once for the cards of the worktrees; nobody has read the issues yet.
  await soon(() => tab('Pull requests').textContent()).toBe('Pull requests3')
  await page.waitForTimeout(1500)
  expect([lists('pr'), lists('issue')]).toEqual([1, 0])
  expect(await tab('Issues').textContent()).toBe('Issues')
  await view(t, 'Pull requests')
  await page.getByRole('listbox', { name: 'Pull requests' }).getByText('Pay with a gift card').waitFor()
  expect(await tab('Issues').textContent()).toBe('Issues')
  await view(t, 'Issues')
  await soon(() => tab('Issues').textContent()).toBe('Issues2')
  await t.shot('git-counts')
  const asked = [lists('pr'), lists('issue')]
  await view(t, 'Changes')
  await page.waitForTimeout(6000)
  expect(await tab('Pull requests').textContent()).toBe('Pull requests3')
  expect([lists('pr'), lists('issue')]).toEqual(asked)

  // Something was done while nobody looks at the lists: their numbers are not known any more, and still nothing is asked.
  await call(t, 'forge.setOpen', { root: path.join(home, 'shop'), cwd: path.join(home, 'shop'), id: 'github:43' }, 'issue', false)
  expect(readHub(home).issues.find(({ number }) => number === 43)!.state).toBe('CLOSED')
  await soon(() => tab('Issues').textContent()).toBe('Issues')
  expect([lists('pr'), lists('issue')]).toEqual(asked)
  await view(t, 'Issues')
  await soon(() => tab('Issues').textContent()).toBe('Issues1')
  expect(t.errors).toEqual([])
})
