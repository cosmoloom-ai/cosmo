import type { ChildProcess } from 'node:child_process'
import { createInterface } from 'node:readline'
import * as home from '../core/home'
import { type McpServer, vault } from '../core/mcp'
import { childEnded, ProcessTree, spawn } from '../core/process'
import { VERSION } from '../core/version'
import type { McpCheck } from '../shared/mcp'
import { why } from './text'

/** The first thing an agent says to a server. */
const HELLO = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'cosmo', version: VERSION } } })
const HTTP_MS = 15_000
/** `npx` may fetch the server first. */
const COMMAND_MS = 60_000

/** Greets a server as an agent would, with its saved values, and says how it answers. */
export async function checkServer(server: McpServer): Promise<McpCheck> {
  try {
    const saved = await vault.get(server.id)
    return server.transport === 'http' ? await checkUrl(server.url, saved.headers) : await checkCommand(server.command, server.args, saved.env)
  } catch (e) {
    return { state: 'failed', why: why(e) }
  }
}

async function checkUrl(url: string, headers: Record<string, string>): Promise<McpCheck> {
  const answer = await fetch(url, {
    method: 'POST', body: HELLO, signal: AbortSignal.timeout(HTTP_MS),
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers }
  })
  await answer.body?.cancel()
  if (answer.ok) return { state: 'works', says: null }
  if (answer.status === 401 || answer.status === 403) return { state: Object.keys(headers).length > 0 ? 'refused' : 'sign_in' }
  return { state: 'failed', why: `HTTP ${answer.status} ${answer.statusText}`.trim() }
}

async function checkCommand(command: string, args: string[], env: Record<string, string>): Promise<McpCheck> {
  const child = spawn(command, args, { cwd: home.dir(), env })
  const tree = child.pid === undefined ? null : ProcessTree.contain(child.pid, childEnded(child))
  try {
    return await greet(child)
  } finally {
    tree?.kill()
  }
}

function greet(child: ChildProcess): Promise<McpCheck> {
  let errors = ''
  child.stderr!.setEncoding('utf8').on('data', (text: string) => {
    errors = (errors + text).slice(-2000)
  })
  const lastLine = (): string => errors.trim().split('\n').at(-1) ?? ''
  return new Promise((done) => {
    const fail = (why: string): void => done({ state: 'failed', why })
    const timer = setTimeout(() => fail(lastLine() || 'no answer'), COMMAND_MS)
    child.on('error', (e) => fail(why(e)))
    child.on('exit', (code) => fail(lastLine() || `exit ${code}`))
    child.on('close', () => clearTimeout(timer))
    createInterface({ input: child.stdout! }).on('line', (line) => {
      const says = answerOf(line)
      if (says) done(says)
    })
    // It can be gone already; then its exit tells.
    child.stdin!.on('error', () => {})
    child.stdin!.write(`${HELLO}\n`)
  })
}

/** null: something else the program printed. */
function answerOf(line: string): McpCheck | null {
  try {
    const { id, result, error } = JSON.parse(line) as { id?: unknown; result?: { serverInfo?: { name?: string; version?: string } }; error?: { message?: string } }
    if (id !== 1) return null
    if (error) return { state: 'failed', why: error.message ?? 'error' }
    const { name, version } = result?.serverInfo ?? {}
    return { state: 'works', says: name ? [name, version].filter(Boolean).join(' ') : null }
  } catch {
    return null
  }
}
