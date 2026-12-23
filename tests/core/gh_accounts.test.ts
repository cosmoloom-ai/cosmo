import path from 'node:path'
import { beforeEach, expect, it, vi } from 'vitest'
import { bin, program, read, root } from './util/sandbox'
import { userAsked } from '../../src/core/git'
import { accounts, parseStatus, signInWithToken, signOut } from '../../src/core/gh/accounts'

const calls = path.join(root, 'gh-calls')
/** Stands for `gh`, whose real one is never on this PATH. */
const standIn = (body: string): string =>
  program('gh', `const input = args.includes('--with-token') ? fs.readFileSync(0, 'utf8') : ''\nfs.appendFileSync(${JSON.stringify(calls)}, JSON.stringify({ args, input }) + '\\n')\n${body}`)
const lastCall = (): { args: string[]; input: string } => JSON.parse(read(calls).trim().split('\n').at(-1)!)

beforeEach(() => {
  vi.stubEnv('PATH', bin)
  return () => vi.unstubAllEnvs()
})

it('who is signed in, as each version of gh says it', () => {
  expect(parseStatus(`github.com
  ✓ Logged in to github.com account ada (keyring)
  - Active account: true
  - Token: gho_************
  ✓ Logged in to github.com account ada-work (keyring)
  - Active account: false
git.acme.dev
  X Failed to log in to git.acme.dev account ops (GH_ENTERPRISE_TOKEN)
  - Active account: true
  - The token in GH_ENTERPRISE_TOKEN is invalid.`)).toEqual([
    { host: 'github.com', name: 'ada', active: true, works: true, variable: null },
    { host: 'github.com', name: 'ada-work', active: false, works: true, variable: null },
    { host: 'git.acme.dev', name: 'ops', active: true, works: false, variable: 'GH_ENTERPRISE_TOKEN' }
  ])
  expect(parseStatus('github.com\n  ✓ Logged in to github.com as ada (/home/ada/.config/gh/hosts.yml)')).toEqual([{ host: 'github.com', name: 'ada', active: true, works: true, variable: null }])
  expect(parseStatus('  X github.com: authentication failed')).toMatchObject([{ host: 'github.com', name: '', works: false }])
  expect(parseStatus('You are not logged into any GitHub hosts. To log in, run: gh auth login')).toEqual([])
})

it('one that does not work hides none of the others', async () => {
  standIn(`console.log('  ✓ Logged in to github.com account ada (keyring)'); console.error('  X Failed to log in to git.acme.dev account ops (keyring)'); process.exit(1)`)
  expect((await userAsked(accounts)).map(({ name, works }) => [name, works])).toEqual([['ada', true], ['ops', false]])
})

it('a token goes to gh through its input, never as an argument', async () => {
  standIn('')
  await userAsked(() => signInWithToken('git.acme.dev', '  ghp_secret\n'))
  expect(lastCall()).toEqual({ args: ['auth', 'login', '--hostname', 'git.acme.dev', '--with-token'], input: 'ghp_secret\n' })
  standIn(`console.error('error validating token: HTTP 401: Bad credentials'); process.exit(1)`)
  await expect(userAsked(() => signInWithToken('github.com', 'ghp_bad'))).rejects.toThrow('Bad credentials')
})

it('signing out names the account', async () => {
  standIn('')
  await userAsked(() => signOut({ host: 'github.com', name: 'ada' }))
  expect(lastCall().args).toEqual(['auth', 'logout', '--hostname', 'github.com', '--user', 'ada'])
  await userAsked(() => signOut({ host: 'github.com', name: '' }))
  expect(lastCall().args).toEqual(['auth', 'logout', '--hostname', 'github.com'])
})

it('nothing of it runs unless the user asked for it', async () => {
  standIn('')
  await expect(accounts()).rejects.toMatchObject({ kind: 'not_trusted' })
  await expect(signOut({ host: 'github.com', name: 'ada' })).rejects.toMatchObject({ kind: 'not_trusted' })
})
