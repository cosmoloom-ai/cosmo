import fs from 'node:fs'
import path from 'node:path'
import { expect, test } from 'vitest'
import { FakeService } from '../core/integrations/server'
import { git, repository } from './git_tools'
import { launch, MOD, type TestApp } from './harness'

/** Keeps who is signed in in `gh.json`; signs in once Enter was pressed and `approved` is there. */
const GH = `
const file = path.join(process.env.COSMO_HOME_DIR, 'gh.json')
const all = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : []
const keep = (list) => fs.writeFileSync(file, JSON.stringify(list))
const flag = (name) => args[args.indexOf(name) + 1]
const add = (name, more) => keep([...all.map((one) => (one.host === flag('--hostname') ? { ...one, active: false } : one)), { host: flag('--hostname'), name, active: true, ...more }])
fs.appendFileSync(path.join(process.env.COSMO_HOME_DIR, 'gh.log'), JSON.stringify(args) + '\\n')
if (args[0] !== 'auth') process.exit(1)
if (args[1] === 'status') {
  if (!all.length) { console.error('You are not logged into any GitHub hosts. To log in, run: gh auth login'); process.exit(1) }
  for (const { host, name, active, broken } of all) console.log(host + '\\n  ' + (broken ? 'X Failed to log in to ' : '✓ Logged in to ') + host + ' account ' + name + ' (keyring)\\n  - Active account: ' + active)
  process.exit(all.some(({ broken }) => broken) ? 1 : 0)
} else if (args[1] === 'logout') keep(all.filter(({ host, name }) => host !== flag('--hostname') || name !== flag('--user')))
else if (args.includes('--with-token')) {
  const token = fs.readFileSync(0, 'utf8').trim()
  if (token !== 'ghp_good') { console.error('error validating token: HTTP 401: Bad credentials'); process.exit(1) }
  add('ada-by-token')
} else {
  console.log('! First copy your one-time code: WXYZ-1234')
  process.stdout.write('Press Enter to open https://github.com/login/device in your browser... ')
  process.stdin.once('data', () => setInterval(() => {
    if (!fs.existsSync(path.join(process.env.COSMO_HOME_DIR, 'approved'))) return
    add('ada')
    console.log('\\n✓ Logged in as ada')
    process.exit(0)
  }, 50))
}`

async function openIntegrations({ page }: TestApp): Promise<void> {
  await page.getByTestId('project').waitFor()
  await page.keyboard.press(`${MOD}+Comma`)
  await page.getByTestId('settings-integrations').click()
}
const github = (t: TestApp) => JSON.parse(fs.readFileSync(path.join(t.home, 'gh.json'), 'utf8')) as { name: string }[]

test('signs in to GitHub in the browser or with a token, and out again', async () => {
  await using t = await launch({
    trusted: true, projects: { shop: {} }, programs: { gh: GH },
    prepare(home) {
      repository(path.join(home, 'shop'))
      git(path.join(home, 'shop'), 'remote', 'add', 'origin', 'git@github.com:acme/shop.git')
    }
  })
  const { page } = t
  await openIntegrations(t)
  await page.getByText('acme/shop on GitHub').waitFor()
  await page.getByText('Nobody is signed in to github.com').waitFor()
  await t.shot('integrations-empty')
  await t.shotOther('integrations-empty')

  await page.getByRole('button', { name: 'Sign in…', exact: true }).first().click()
  await page.getByText('GitHub\'s own tool').waitFor()
  await t.shot('integrations-github')
  await page.getByTestId('sign-in').click()
  await page.getByText('WXYZ-1234').first().waitFor()
  await t.shot('integrations-github-code')
  await page.keyboard.press('Enter')
  fs.writeFileSync(path.join(t.home, 'approved'), '')
  await page.getByText('Signed in to GitHub as ada').waitFor()
  await page.getByText('Read as ada').waitFor()

  await page.getByRole('button', { name: 'Add another…' }).click()
  await page.getByRole('radio', { name: 'With a token' }).click()
  await page.getByTestId('sign-secret').fill('ghp_wrong')
  await page.keyboard.press('Enter')
  await page.getByText('Bad credentials').waitFor()
  await t.shot('integrations-github-refused')
  await page.getByTestId('sign-secret').fill('ghp_good')
  await page.keyboard.press('Enter')
  await page.getByText('Signed in to GitHub as ada-by-token').waitFor()
  // The token went through the standard input, not the command line.
  expect(fs.readFileSync(path.join(t.home, 'gh.log'), 'utf8')).not.toContain('ghp_')
  expect(await page.content()).not.toContain('ghp_good')

  await page.getByRole('button', { name: 'Sign out: ada github.com' }).click()
  await page.getByText('on this whole computer').waitFor()
  await t.shot('integrations-sign-out')
  await page.getByRole('button', { name: 'Sign out', exact: true }).click()
  await page.getByText('Signed out of GitHub').waitFor()
  expect(github(t).map(({ name }) => name)).toEqual(['ada-by-token'])
  expect(t.errors).toEqual([])
})

test('signs in to the other services with a token, which never comes back', async () => {
  const forge = await FakeService.start()
  forge.on('GET /api/v1/user', { login: 'ada', full_name: 'Ada' })
  forge.reply('GET /api/v4/user', (req, res) => {
    const works = req.headers['private-token'] === 'glpat-good' || req.headers.authorization === 'Bearer glpat-good'
    res.writeHead(works ? 200 : 401).end(JSON.stringify(works ? { username: 'ada.l' } : { message: '401 Unauthorized' }))
  })
  forge.on('GET /rest/api/2/myself', { displayName: 'Ada Lovelace', name: 'ada' })
  const host = forge.url.replace('http://', '')
  try {
    await using t = await launch({ trusted: true, projects: { shop: {} } })
    const { page } = t
    await openIntegrations(t)
    // Without gh there is nothing to sign in to GitHub with.
    await page.getByRole('button', { name: 'Get gh' }).waitFor()

    await page.getByRole('button', { name: 'Sign in to Gitea' }).click()
    await expect.poll(() => page.getByTestId('sign-in').isEnabled()).toBe(false)
    await page.getByTestId('sign-site').fill('not a host')
    await page.getByTestId('sign-secret').fill('gitea-secret')
    await page.keyboard.press('Enter')
    await page.getByText('Type the address of the server').waitFor()
    await page.getByTestId('sign-site').fill(forge.url)
    await page.getByRole('button', { name: 'Test' }).click()
    await page.getByText('It works: ada').waitFor()
    await t.shot('integrations-gitea')
    await page.getByTestId('sign-in').click()
    await page.getByText('Signed in to Gitea as Ada').waitFor()

    await page.getByRole('button', { name: 'Sign in to GitLab' }).click()
    await page.getByTestId('sign-site').fill(forge.url)
    await page.getByTestId('sign-secret').fill('glpat-bad')
    await page.keyboard.press('Enter')
    await page.getByRole('dialog', { name: 'Sign in to GitLab' }).getByText(/401|no longer|refused|not accept/i).waitFor()
    await t.shot('integrations-gitlab-refused')
    await page.getByTestId('sign-secret').fill('glpat-good')
    await page.keyboard.press('Enter')
    await page.getByText('Signed in to GitLab as ada.l').waitFor()

    await page.getByRole('button', { name: 'Sign in to Jira' }).click()
    await t.shot('integrations-jira')
    await page.getByRole('radio', { name: 'Server or Data Center' }).click()
    await page.getByTestId('sign-site').fill(forge.url)
    await page.getByTestId('sign-secret').fill('jira-secret')
    await t.shotOther('integrations-jira-server')
    await page.keyboard.press('Enter')
    await page.getByText('Signed in to Jira as').waitFor()
    await t.shot('integrations-full')
    await t.shotOther('integrations-full')

    const settings = fs.readFileSync(path.join(t.home, 'config/integrations.json'), 'utf8')
    for (const secret of ['gitea-secret', 'glpat-good', 'jira-secret']) {
      expect(settings).not.toContain(secret)
      expect(await page.content()).not.toContain(secret)
    }
    await page.getByRole('button', { name: `Sign out: Ada ${host}`, exact: true }).click()
    await page.getByRole('button', { name: 'Sign out', exact: true }).click()
    await page.getByText('Signed out of Gitea').waitFor()
    await page.getByRole('button', { name: 'Sign in to Gitea' }).waitFor()
    expect(t.errors).toEqual([])
  } finally {
    forge.stop()
  }
})
