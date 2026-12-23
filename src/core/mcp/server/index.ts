import type { Readable, Writable } from 'node:stream'
import { sleep } from '../../util/async'
import { reason } from '../../util/paths'
import { VERSION } from '../../version'
import { Access } from '../access'
import { OWN_NAME } from '../launch'
import { APP_TOOLS } from './app_tools'
import { BROWSER_TOOLS } from './browser_tools'
import { FILE_TOOLS } from './file_tools'
import { listResources, readResource } from './resources'
import { Session } from './session'
import { TALK_TOOLS } from './talk_tools'

export { Access } from '../access'

/**
 * Cosmo's own MCP server, `cosmo mcp serve`: agents use the app through it as tools, without learning the `cosmo` command line.
 *
 * Transport: stdio, one JSON-RPC 2.0 message per line each way. Requests are answered side by side, so a long `agent_wait` does not
 * hold up a `ping`. Cosmo hands this server to every agent it starts (`launch`), with the workspace, run and role on the command line:
 * some agents (Codex) start MCP servers with only a few of their own variables.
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

const TOOLS = [...APP_TOOLS, ...BROWSER_TOOLS, ...FILE_TOOLS, ...TALK_TOOLS]

const INSTRUCTIONS =
  "Cosmo is the desktop app this session runs in. Its tools ask the user, show and drive the app (workspaces, terminals, browser pages, other agents, files, notices) and read and change the workspace's own files: tasks, shared memory, requirements, manifest rules, diagrams and screens. A Cosmo task brief already holds the memory and the rules that matter; without one, look at memory_list and manifest_rules first. Tools that need the app say so when it is not running; the file tools always work."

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
  private access: Access = 'full'
  /** Requests under way, by id (as JSON text). */
  private readonly running = new Map<string, AbortController>()
  private closed = false

  constructor(root: string, run: string | null, role: string | null) {
    this.session = new Session(root, run?.trim() ? run : null, role?.trim() ? role : 'agent')
  }

  /** What the session may do (`--access`). */
  withAccess(access: Access): this {
    this.access = access
    return this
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
   * Serve until the client closes `input`; then a waiting `ask_user` stops at once, and calls under way get a moment to answer (a client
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
          instructions: INSTRUCTIONS,
        }
      case 'ping':
      case 'logging/setLevel':
        return {}
      case 'tools/list':
        return { tools: TOOLS.filter((tool) => this.access === 'full' || tool.in_plan).map((tool) => tool.json) }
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
    const tool = TOOLS.find((t) => t.name === name)
    if (!tool) throw new RpcError(INVALID_PARAMS, `unknown tool \`${name}\``)
    if (this.access === 'plan' && !tool.in_plan) {
      throw new RpcError(INVALID_PARAMS, `\`${name}\` is not available in Plan mode: this session may only read, ask and tell`)
    }
    const args = params.arguments ?? {}
    if (!isObject(args)) throw new RpcError(INVALID_PARAMS, '`arguments` is not an object')
    const result = (text: string, isError: boolean) => ({ content: [{ type: 'text', text }], isError })
    try {
      return result(textOf(await tool.call(args, this.session, signal)), false)
    } catch (e) {
      return result(reason(e), true)
    }
  }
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
