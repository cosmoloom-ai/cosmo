import path from 'node:path'
import { entryFor } from './catalog'
import { cleanName } from './model'

/** Labels of a host name that say nothing about whose server it is. */
const GENERIC_LABELS = new Set(['mcp', 'api', 'www', 'ai', 'server', 'app'])

const orServer = (name: string): string => cleanName(name) || 'server'

/**
 * A name for the server at `url`: the catalogue's when it lists the URL, else the main part of the host
 * (`https://mcp.example.com/mcp` → `example`).
 */
export function nameFromUrl(url: string): string {
  const listed = entryFor(url)
  if (listed) return listed.id
  const authority = url.replace(/^[^/]*:\/\//, '').split(/[/?#]/)[0]!
  const host = authority.slice(authority.lastIndexOf('@') + 1).split(':')[0]!
  if (/^\d+(\.\d+){3}$/.test(host)) return 'server'
  const labels = host.split('.').filter(Boolean)
  if (labels.length > 1) labels.pop()
  return orServer(labels.findLast((label) => !GENERIC_LABELS.has(label.toLowerCase())) ?? labels.at(-1) ?? '')
}

/** Programs that start a package named in their arguments. */
const RUNNERS = new Set(['npx', 'bunx', 'pnpx', 'uvx', 'pipx', 'pnpm', 'yarn', 'bun', 'uv', 'docker', 'podman', 'node', 'deno', 'python', 'python3', 'py'])
/** Words of runners that come before the package. */
const RUNNER_WORDS = new Set(['dlx', 'exec', 'x', 'run', 'tool'])
/** Runner options whose value is the next word. */
const RUNNER_VALUE_OPTIONS = new Set([
  ...['-e', '--env', '--env-file', '-v', '--volume', '--mount', '--name', '--network', '-p', '--publish'],
  ...['-w', '--workdir', '--entrypoint', '--from', '--with', '--package'],
])

/** The package or script a runner starts. */
function packageOf(args: string[]): string | undefined {
  for (let i = 0; i < args.length; i++) {
    const word = args[i]!
    if (RUNNER_VALUE_OPTIONS.has(word)) i++
    else if (!word.startsWith('-') && !word.includes('=') && !RUNNER_WORDS.has(word)) return word
  }
  return undefined
}

/** `text` without the first of `affixes` it has, unless nothing else would be left. */
const stripFirst = (text: string, affixes: RegExp): string => text.replace(affixes, '') || text

/**
 * A name for the server `command args…` starts: `npx -y @modelcontextprotocol/server-postgres` → `postgres`,
 * `uvx mcp-server-fetch` → `fetch`, `docker run -i --rm -e K mcp/github` → `github`.
 */
export function nameFromCommand(command: string, args: string[]): string {
  const file = command.split(/[/\\]/).at(-1)!
  const isRunner = RUNNERS.has(path.parse(file).name.toLowerCase())
  const subject = (isRunner && packageOf(args)) || command
  // `pkg@1.2.3`, `image:tag`, `server.py`.
  const last = subject.split(/[/\\]/).at(-1)!
  const base = (last.split('@').find(Boolean) ?? last).split(':')[0]!.replace(/\.([cm]?js|ts|py|exe)$/i, '')
  return orServer(stripFirst(stripFirst(base.toLowerCase(), /^(mcp-server-|server-|mcp-)/), /(-mcp-server|-mcp|_mcp|-server)$/))
}
