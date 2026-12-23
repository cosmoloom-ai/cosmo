import * as git from '../core/git'
import * as sparse from '../core/sparse'
import * as meta from '../core/worktree_meta'
import type { Context, Words } from './context'
import { folderOf } from './paths'

interface Where {
  worktree: string | null
}

async function target({ worktree }: Where): Promise<{ checkout: string; repo: string }> {
  const start = folderOf(worktree ?? '.')
  const checkout = await meta.worktreeOf(start)
  if (checkout === null) throw new Error(`${start} is not in a git worktree`)
  return { checkout, repo: (await meta.mainCheckout(checkout)) ?? checkout }
}

function preset(repo: string, key: string): sparse.Preset {
  const found = sparse.find(repo, key)
  if (!found) throw new Error(`no preset ${key}`)
  return found
}

export async function list(c: Context, a: Where): Promise<void> {
  const presets = sparse.list((await target(a)).repo)
  if (presets.length === 0) c.say('No sparse-checkout presets. Save one with `cosmo sparse save NAME DIR...`.')
  for (const p of presets) c.say(`${p.id}  ${p.name}  ${p.directories.join(', ')}`)
}

export async function save(c: Context, a: Words & Where & { id: string | null }): Promise<void> {
  const [name, ...folders] = a.words
  const p = sparse.save((await target(a)).repo, a.id, name!, folders.join('\n'))
  c.say(`Saved ${p.name} (${p.id}): ${p.directories.join(', ')}`)
}

export async function remove(c: Context, a: Words & Where): Promise<void> {
  const { repo } = await target(a)
  const p = preset(repo, a.words[0]!)
  sparse.delete_(repo, p.id)
  c.say(`Deleted ${p.name}.`)
}

// Changing a checkout was asked for: git runs even in a workspace that is not trusted.

export const apply = (c: Context, a: Words & Where): Promise<void> =>
  git.userAsked(async () => {
    const { checkout, repo } = await target(a)
    const { directories } = preset(repo, a.words[0]!)
    await sparse.apply(checkout, directories)
    c.say(`${checkout} now checks out ${directories.join(', ')}.`)
  })

export const off = (c: Context, a: Where): Promise<void> =>
  git.userAsked(async () => {
    const { checkout } = await target(a)
    await sparse.disable(checkout)
    c.say(`${checkout} checks out everything again.`)
  })

export async function show(c: Context, a: Where): Promise<void> {
  const { checkout } = await target(a)
  // Without this, a checkout git may not look at would be said to have everything.
  if (!git.mayRun(checkout)) throw new git.NotTrusted(checkout)
  const folders = await sparse.current(checkout)
  c.say(folders ? folders.join('\n') : `${checkout} checks out everything.`)
}
