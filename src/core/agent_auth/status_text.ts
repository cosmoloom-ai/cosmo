import { stripVTControlCharacters } from 'node:util'
import { AuthStatus } from './answers'
import type { StatusFormat } from './specs'

/** Reads what an agent's status command printed. `code` is null when the command was stopped. */
export function parseStatus(format: StatusFormat, code: number | null, stdout: string, stderr: string): AuthStatus {
  const out = stripVTControlCharacters(stdout)
  const all = `${out}\n${stripVTControlCharacters(stderr)}`
  const read = { claude_json: () => claudeStatus(code, out), credential_list: () => credentials(all), text: () => null }[format]
  return read() ?? sentence(code, all)
}

/** null: a version that answers in words. */
function claudeStatus(code: number | null, text: string): AuthStatus | null {
  const parsed = json(text.slice(text.indexOf('{')))
  if (!parsed) return null
  const field = (name: string): string | null => {
    const value = parsed[name]
    return typeof value === 'string' && value !== 'none' ? value || null : null
  }
  if (!(parsed.loggedIn ?? code === 0)) return AuthStatus.of('signed_out')
  const how = field('authMethod')
  const source = field('apiKeySource')
  return AuthStatus.of('signed_in', {
    who: field('email'),
    method: field('subscriptionType') ?? (how === 'api_key' ? 'API key' : how),
    via_env: source?.includes('ANTHROPIC') ? source : null
  })
}

function json(text: string): Record<string, unknown> | null {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

/** `N credentials` closes the list, and its entries are the lines with a bullet. null: no such list. */
function credentials(text: string): AuthStatus | null {
  const count = /\b(\d+)\s+credentials?\b/i.exec(text)
  if (!count) return null
  if (Number(count[1]) === 0) return AuthStatus.of('signed_out')
  const names = [...text.matchAll(/^\s*(?:[●•]|\* )\s*(\S.*?)\s*$/gm)].map((entry) => entry[1])
  return AuthStatus.of('signed_in', { method: names.join(', ') || null })
}

/** These count whatever the exit code: some CLIs say it and end with 0. */
const SIGNED_OUT = new RegExp(
  [
    'not (currently )?(logged|signed) in',
    'not authenticated|unauthenticated',
    '(logged|signed) out',
    'no credentials',
    'please (log ?in|sign in)',
    'login required',
    'no active session'
  ].join('|'),
  'i'
)

/** The command failed for another reason: a version that does not know it, or no connection. */
const NO_ANSWER = new RegExp(
  [
    '(unknown|unrecognized|unexpected|invalid|no such) (sub)?(command|option|argument|flag|choice)',
    '\\b(ENOTFOUND|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN)\\b',
    '(network|connection) (error|refused|timed out)',
    'could not (connect|resolve)'
  ].join('|'),
  'i'
)

function sentence(code: number | null, text: string): AuthStatus {
  if (SIGNED_OUT.test(text)) return AuthStatus.of('signed_out')
  if (code === 0) return AuthStatus.of('signed_in', { who: accountIn(text), method: methodIn(text) })
  return AuthStatus.of(code === null || NO_ANSWER.test(text) ? 'unknown' : 'signed_out')
}

/** An email, else the name after "logged in as". */
function accountIn(text: string): string | null {
  const email = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/.exec(text)
  if (email) return email[0]
  return /(?:logged|signed) in as:?\s+@?([^\s,()]+)/i.exec(text)?.[1]?.replace(/[.!]+$/, '') || null
}

/** "Logged in using ChatGPT" gives `ChatGPT`. */
function methodIn(text: string): string | null {
  if (/api key/i.test(text)) return 'API key'
  return /(?:logged|signed) in (?:using|with)\s+(?:an?\s+)?([A-Za-z][\w .()-]*?)\s*(?:\s-|\.|$)/im.exec(text)?.[1] ?? null
}
