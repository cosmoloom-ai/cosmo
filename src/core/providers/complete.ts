import https from 'node:https'
import { type ProviderSettings, secrets } from '../config'
import * as oneshot from '../oneshot'
import { run, RunError } from '../process'
import * as ollama from '../session/ollama'
import { specOf } from './specs'
import { askEnv, resolveCommand } from './command'
import { localPort, localTag } from './launch'
import { localDefault } from './models'
import type { AgentKind, Api } from './types'

/** Longest a one-shot answer may take, so a hung agent or connection never holds up its caller for good. */
const LIMIT_MS = 10 * 60_000
const CONNECT_MS = 30_000

export interface CompleteOptions {
  /** The answer needs files of the folder: only an agent can look at them, no bare model. */
  reads?: boolean
  /** Gives up. */
  signal?: AbortSignal
}

/**
 * One answer to one prompt, for the design flow. From the vendor's API when a key is set (fast, no tools), else from the agent's
 * CLI, read-only, where it has a headless mode, else from a session the user sees (`oneshot`).
 */
export async function complete(settings: ProviderSettings, model: string, prompt: string, cwd: string, { reads = false, signal }: CompleteOptions = {}): Promise<string> {
  const { kind } = settings
  const wanted = model && model !== 'default' ? model : settings.default_model
  if (reads && (kind === 'ollama' || localTag(kind, wanted))) throw new Error(`${specOf(kind).name} cannot look at files with a local model; choose another agent for this`)
  if (kind === 'ollama') return ollama.complete(localPort(settings), await localDefault(settings, wanted), prompt)
  const tag = localTag(kind, wanted)
  if (tag) return ollama.complete(localPort(settings), tag, prompt)

  const picked = wanted === 'default' ? null : wanted || null
  const { api } = specOf(kind)
  const key = api && !reads && settings.auth === 'api_key' ? await secrets.get(kind) : null
  if (api && key) return askApi(api, key, picked, prompt)
  const headless = HEADLESS[kind]
  return headless ? askCli(settings, headless(picked ? ['--model', picked] : [], settings.extra_args, prompt), cwd, signal) : oneshot.ask(kind, wanted, prompt, cwd)
}

/** The model for work that is only reading and copying exactly, where an agent has a cheaper one under a name that stays; else its usual one. */
export const smallModel = (kind: AgentKind): string => (kind === 'claude_code' ? 'sonnet' : '')

/** Whether an agent answers a one-shot prompt without a session the user sees. */
export const answersHeadless = (kind: AgentKind): boolean => kind === 'ollama' || kind in HEADLESS

// ---- the agents' CLIs ----

interface Ask {
  args: string[]
  /** What goes on stdin, where a long prompt never meets a command line's limit. */
  input: string
}

type Headless = (model: string[], extra: string[], prompt: string) => Ask

/** Longest prompt on a command line: Windows takes 32 767 characters in all. */
const ARGUMENT_LIMIT = process.platform === 'win32' ? 30_000 : 120_000

/** The agents' headless, read-only runs. */
const HEADLESS: Partial<Record<AgentKind, Headless>> = {
  // One answer to one question of Cosmo's: the user's skills and servers would only be read and paid for, and so would the tools it has no use for:
  // without them a request begins with 6,000 tokens in place of 23,000.
  claude_code: (model, extra, prompt) => ({
    args: ['-p', '--output-format', 'text', ...model, '--permission-mode', 'plan', '--tools', 'Read,Grep,Glob', '--disable-slash-commands', '--strict-mcp-config', ...extra], input: prompt
  }),
  codex: (model, extra, prompt) => ({ args: ['exec', ...model, '--sandbox', 'read-only', '--skip-git-repo-check', ...extra, '-'], input: prompt }),
  // Archived sessions stay out of OpenCode's list.
  opencode: (model, extra, prompt) => ({ args: ['run', '--agent', 'plan', '--archived', ...model, ...extra], input: prompt }),
  // agy takes the next argument as the prompt unless it is joined to the flag.
  antigravity(model, extra, prompt) {
    if (Buffer.byteLength(prompt) > ARGUMENT_LIMIT) {
      const size = Math.floor(Buffer.byteLength(prompt) / 1024)
      throw new Error(`The request is too long for ${specOf('antigravity').name} (${size} KB); choose Claude Code or Codex as the default agent for it.`)
    }
    return { args: ['--mode', 'plan', ...model, ...extra, `--print=${prompt}`], input: '' }
  }
}

async function askCli(settings: ProviderSettings, { args, input }: Ask, cwd: string, signal?: AbortSignal): Promise<string> {
  const { name } = specOf(settings.kind)
  try {
    const answer = await run(resolveCommand(settings), args, { cwd, env: await askEnv(settings), input, limit: LIMIT_MS, signal })
    if (answer.trim()) return answer
  } catch (error) {
    if (!(error instanceof RunError)) throw error
    if (error.kind === 'not_started') throw new Error(`${name} is not available. Install it or set an API key in Settings.`, { cause: error })
    throw new Error(`${name}: ${error.message || `ended with code ${error.code}`}`, { cause: error })
  }
  throw new Error(`${name} returned nothing`)
}

// ---- the vendors' APIs ----

interface ApiCall {
  url: string
  headers: Record<string, string>
  body: unknown
}

interface Answer {
  text: string
  /** The answer stops at the vendor's length limit. */
  cut: boolean
}

interface ApiSpec {
  /** The model when none is chosen. */
  model: string
  call: (key: string, model: string, prompt: string) => ApiCall
  read: (reply: any) => Answer // eslint-disable-line @typescript-eslint/no-explicit-any
}

const APIS: Record<Api, ApiSpec> = {
  anthropic: {
    model: 'claude-sonnet-5-5',
    call: (key, model, prompt) => ({
      url: 'https://api.anthropic.com/v1/messages',
      headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01' },
      body: { model, max_tokens: 16_000, messages: [{ role: 'user', content: prompt }] }
    }),
    read: (reply) => ({ text: joined(reply.content), cut: reply.stop_reason === 'max_tokens' })
  },
  open_ai: {
    model: 'gpt-5',
    call: (key, model, prompt) => ({
      url: 'https://api.openai.com/v1/chat/completions',
      headers: { Authorization: `Bearer ${key}` },
      body: { model, messages: [{ role: 'user', content: prompt }] }
    }),
    read: (reply) => ({ text: reply.choices?.[0]?.message?.content ?? '', cut: reply.choices?.[0]?.finish_reason === 'length' })
  },
  gemini: {
    model: 'gemini-2.5-pro',
    call: (key, model, prompt) => ({
      url: `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
      headers: { 'x-goog-api-key': key },
      body: { contents: [{ parts: [{ text: prompt }] }] }
    }),
    read: (reply) => ({ text: joined(reply.candidates?.[0]?.content?.parts), cut: reply.candidates?.[0]?.finishReason === 'MAX_TOKENS' })
  }
}

const joined = (parts: { text?: string }[] | undefined): string => (parts ?? []).map((part) => part.text ?? '').join('')

/** `reply` as the vendor sent it, turned into the answer or into why there is none. */
export function readAnswer(api: Api, status: number, reply: string): string {
  let parsed: any // eslint-disable-line @typescript-eslint/no-explicit-any
  try {
    parsed = JSON.parse(reply)
  } catch {
    throw new Error(`unexpected answer from the API (status ${status})`)
  }
  if (status >= 400) throw new Error(parsed?.error?.message ?? `the API answered with status ${status}`)
  const { text, cut } = APIS[api].read(parsed)
  if (cut) throw new Error('the answer was longer than the API allows; ask for less at once')
  if (!text.trim()) throw new Error('the API returned an empty answer')
  return text
}

async function askApi(api: Api, key: string, model: string | null, prompt: string): Promise<string> {
  const { url, headers, body } = APIS[api].call(key, model ?? APIS[api].model, prompt)
  const { status, reply } = await post(url, headers, JSON.stringify(body))
  return readAnswer(api, status, reply)
}

/** `fetch` gives up when the first byte takes five minutes, which a long answer can. */
function post(url: string, headers: Record<string, string>, body: string): Promise<{ status: number; reply: string }> {
  return new Promise((resolve, reject) => {
    const request = https.request(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, signal: AbortSignal.timeout(LIMIT_MS) })
    const connecting = setTimeout(() => request.destroy(new Error('could not connect to the API')), CONNECT_MS)
    request.on('socket', (socket) => {
      if (socket.connecting) socket.once('secureConnect', () => clearTimeout(connecting))
      else clearTimeout(connecting)
    })
    request.on('error', (error) => {
      clearTimeout(connecting)
      reject(error)
    })
    request.on('response', (response) => {
      let reply = ''
      response.setEncoding('utf8')
      response.on('data', (chunk: string) => (reply += chunk))
      response.on('end', () => resolve({ status: response.statusCode ?? 0, reply }))
      response.on('error', reject)
    })
    request.end(body)
  })
}
