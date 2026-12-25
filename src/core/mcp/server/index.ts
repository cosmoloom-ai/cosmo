import fs from 'node:fs/promises'
import type { Readable, Writable } from 'node:stream'
import { sleep } from '../../util/async'
import { reason } from '../../util/paths'
import { VERSION } from '../../version'
import { Access } from '../access'
import { OWN_NAME } from '../launch'
import { BROWSER_TOOL } from './browser_tool'
import { FILE_TOOLS } from './file_tools'
import { PROJECT_TOOLS } from './project_tools'
import { listResources, readResource } from './resources'
import { Session } from './session'
import { DELEGATE, TASK_TOOLS } from './task_tools'
import { Illustrated, type Tool } from './tool'

export { Access } from '../access'

/**
 * Cosmo's own MCP server, `cosmo mcp serve`: agents use the app through it as tools, without learning the `cosmo` command line.
 *
 * Transport: stdio, one JSON-RPC 2.0 message per line each way. Requests are answered side by side, so a long wait does not hold
 * up a `ping`. Cosmo hands this server to every agent it starts (`launch`), with the workspace and run on the command line: some agents
 * (Codex) start MCP servers with only a few of their own variables.
 *
 * Every conversation pays for the names and descriptions of its tools, so there are few, and they are short.
 */

/** MCP versions spoken, newest first; a client asking for another gets the newest. */
const PROTOCOL_VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05']

const PARSE_ERROR = -32700
const INVALID_REQUEST = -32600
const METHOD_NOT_FOUND = -32601
const INVALID_PARAMS = -32602
const INTERNAL_ERROR = -32603
/** MCP's code for a resource that is not there. */
const RESOURCE_NOT_FOUND = -32002

const ALWAYS = [...FILE_TOOLS, BROWSER_TOOL]

const INSTRUCTIONS =
  'Cosmo is the desktop app this session runs in. It shows diagrams, UI screens and API contracts: when the user asks for one, read design_guide first.'
/** An agent takes the helpers it has itself when it is not told: those have no page, no limit and no other agent to go on for them. */
const ABOUT_TASKS = ' When work is to be divided among agents, always use its delegate_task, never a subagent tool of your own.'
const ABOUT_PROJECT = ' project_context finds things in the code faster than a search.'

/** What a session has besides the tools that everybody gets. */
export interface Offers {
  /** It may hand work to others; `first`: it is to divide its work. */
  tasks: boolean | 'first'
  /** The project has an index. */
  project: boolean
}

/** Claude looks tools up when it needs them, which is a request of its own: not for one that is needed for sure. */
const AT_HAND = { 'anthropic/alwaysLoad': true }

type Json = Record<string, unknown>
const isObject = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v)

class RpcError extends Error {
  constructor(
    readonly code: number,
    message: string,
  ) {
    super(message)
  }
}

const failure = (id: unknown, code: number, message: string): Json => ({ jsonrpc: '2.0', id, error: { code, message } })

/** A result as the text an agent reads: strings as they are, the rest as JSON. */
const textOf = (value: unknown): string => (typeof value === 'string' ? value : JSON.stringify(value, null, 2))

/** How long calls under way may still take once the client closed its end. */
const GRACE_MS = 2000

export class Serve {
  private readonly session: Session
  private readonly tools: readonly Tool[]
  /** Requests under way, by id (as JSON text). */
  private readonly running = new Map<string, AbortController>()
  private closed = false

  constructor(root: string, run: string | null, access: Access = 'full', private readonly offers: Offers = { tasks: run !== null, project: run !== null }, more: readonly Tool[] = []) {
    this.session = new Session(root, run, access)
    this.tools = [...(offers.tasks ? TASK_TOOLS : []), ...(offers.project ? PROJECT_TOOLS : []), ...ALWAYS, ...more]
  }

  /** Answer one message (a request, a notification or a batch of them); `null` when nothing is sent back. */
  async handle(message: unknown): Promise<unknown> {
    if (Array.isArray(message)) {
      if (!message.length) return failure(null, INVALID_REQUEST, 'empty batch')
      const answers = (await Promise.all(message.map((m) => this.handle(m)))).filter((answer) => answer !== null)
      return answers.length ? answers : null
    }
    if (!isObject(message) || typeof message.method !== 'string') {
      // A response to a request of ours (we send none), or junk.
      if (isObject(message) && ('result' in message || 'error' in message)) return null
      return failure(isObject(message) ? (message.id ?? null) : null, INVALID_REQUEST, 'not a JSON-RPC request')
    }
    const params = isObject(message.params) ? message.params : {}
    if (message.id === undefined) {
      if (message.method === 'notifications/cancelled') this.running.get(JSON.stringify(params.requestId))?.abort(CANCELLED)
      return null
    }
    return this.answer(message.id, message.method, params)
  }

  /** Answer one line of the stream. */
  async handleLine(line: string): Promise<unknown> {
    if (!line.trim()) return null
    let message: unknown
    try {
      message = JSON.parse(line)
    } catch (e) {
      return failure(null, PARSE_ERROR, `parse error: ${reason(e)}`)
    }
    return this.handle(message)
  }

  /**
   * Serve until the client closes `input`; then calls under way get a moment to answer (a client
   * that pipes requests in and reads the answers). Long waits nobody would read are not waited for: end the process when this resolves.
   */
  async run(input: Readable = process.stdin, output: Writable = process.stdout): Promise<void> {
    const pending = new Set<Promise<void>>()
    const reply = async (line: string) => {
      const answer = await this.handleLine(line)
      if (answer !== null && output.writable) output.write(`${JSON.stringify(answer)}\n`)
    }
    // The client is gone: its end of the input closes too.
    output.on('error', () => {})
    try {
      for await (const line of linesOf(input)) {
        const answered = reply(line).finally(() => pending.delete(answered))
        pending.add(answered)
      }
    } finally {
      this.closed = true
      for (const call of this.running.values()) call.abort()
      await Promise.race([Promise.all(pending), sleep(GRACE_MS)])
    }
  }

  private async answer(id: unknown, method: string, params: Json): Promise<Json | null> {
    const key = JSON.stringify(id)
    const call = new AbortController()
    if (this.closed) call.abort()
    this.running.set(key, call)
    try {
      const result = await this.request(method, params, call.signal)
      // The protocol asks for no answer to a request the client cancelled.
      return call.signal.reason === CANCELLED ? null : { jsonrpc: '2.0', id, result }
    } catch (e) {
      return failure(id, e instanceof RpcError ? e.code : INTERNAL_ERROR, reason(e))
    } finally {
      this.running.delete(key)
    }
  }

  private async request(method: string, params: Json, signal: AbortSignal): Promise<unknown> {
    switch (method) {
      case 'initialize':
        return {
          protocolVersion: PROTOCOL_VERSIONS.find((v) => v === params.protocolVersion) ?? PROTOCOL_VERSIONS[0],
          capabilities: { tools: { listChanged: false }, resources: { listChanged: false, subscribe: false } },
          serverInfo: { name: OWN_NAME, title: 'Cosmo', version: VERSION },
          instructions: INSTRUCTIONS + (this.offers.tasks ? ABOUT_TASKS : '') + (this.offers.project ? ABOUT_PROJECT : ''),
        }
      case 'ping':
      case 'logging/setLevel':
        return {}
      case 'tools/list':
        return { tools: this.tools.filter((tool) => this.session.access === 'full' || tool.in_plan).map((tool) => (this.offers.tasks === 'first' && tool.name === DELEGATE ? { ...tool.json, _meta: AT_HAND } : tool.json)) }
      case 'tools/call':
        return this.callTool(params, signal)
      case 'resources/list':
        return { resources: await listResources(this.session.store) }
      case 'resources/read': {
        const contents = await readResource(this.session.store, String(params.uri ?? ''))
        if (!contents) throw new RpcError(RESOURCE_NOT_FOUND, `no resource ${String(params.uri ?? '')}`)
        return { contents: [contents] }
      }
      // Asked for although not offered: empty rather than an error.
      case 'resources/templates/list':
        return { resourceTemplates: [] }
      case 'prompts/list':
        return { prompts: [] }
      default:
        throw new RpcError(METHOD_NOT_FOUND, `unknown method \`${method}\``)
    }
  }

  private async callTool(params: Json, signal: AbortSignal): Promise<Json> {
    const name = String(params.name ?? '')
    const tool = this.tools.find((t) => t.name === name)
    if (!tool) throw new RpcError(INVALID_PARAMS, `unknown tool \`${name}\``)
    if (this.session.access === 'plan' && !tool.in_plan) {
      throw new RpcError(INVALID_PARAMS, `\`${name}\` is not available in Plan mode: this session may only read`)
    }
    const args = params.arguments ?? {}
    if (!isObject(args)) throw new RpcError(INVALID_PARAMS, '`arguments` is not an object')
    const result = (text: string, isError: boolean, pictures: object[] = []) => ({ content: [{ type: 'text', text }, ...pictures], isError })
    try {
      const value = await tool.call(args, this.session, signal)
      return value instanceof Illustrated ? result(value.text, false, await picturesOf(value.pictures)) : result(textOf(value), false)
    } catch (e) {
      return result(reason(e), true)
    }
  }
}

/** More than this in one answer is left to be read from the files. */
const MOST_PICTURE_BYTES = 3_000_000

async function picturesOf(files: readonly string[]): Promise<object[]> {
  const found: object[] = []
  let room = MOST_PICTURE_BYTES
  for (const file of files) {
    const bytes = await fs.readFile(file).catch(() => null)
    if (!bytes || bytes.length > room) continue
    room -= bytes.length
    found.push({ type: 'image', data: bytes.toString('base64'), mimeType: /\.png$/i.test(file) ? 'image/png' : 'image/jpeg' })
  }
  return found
}

/** Why a request stopped, when the client asked for it. */
const CANCELLED = new Error('cancelled')

/** The lines of a stream as they come. Only `\n` ends one: JSON text may hold the other line separators. */
async function* linesOf(input: Readable): AsyncGenerator<string> {
  let rest = ''
  for await (const chunk of input.setEncoding('utf8') as AsyncIterable<string>) {
    const lines = (rest + chunk).split('\n')
    rest = lines.pop()!
    yield* lines
  }
  if (rest) yield rest
}
