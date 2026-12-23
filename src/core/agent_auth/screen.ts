/** What a sign-in shows on its terminal: the link to open and the code to enter there. */
export interface Prompted {
  url: string | null
  code: string | null
}

/** Finds the sign-in link and a device code in the rows of a terminal that is `cols` wide. */
export function scan(rows: readonly string[], cols: number): Prompted {
  const lines = unwrapped(rows, cols)
  return { url: linkIn(lines), code: codeIn(lines) }
}

/** The rows as lines: one filled to the edge (all but two columns) goes on in the next. */
function unwrapped(rows: readonly string[], cols: number): string[] {
  const lines: string[] = []
  let goesOn = false
  for (const row of rows) {
    const text = row.trimEnd()
    if (goesOn) lines[lines.length - 1] += text.trimStart()
    else lines.push(text)
    goesOn = text !== '' && [...text].length + 2 >= cols
  }
  return lines
}

const LINK = /https?:\/\/[^\s"'<>`]+/g
/** Where the browser comes back to, not where to go. */
const LOCAL = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\]|0\.0\.0\.0)(?![\w.-])/
const SIGN_IN = /auth|login|device|sign-?in|activate|code/i

function linkIn(lines: string[]): string | null {
  const links = lines.flatMap((line) => line.match(LINK) ?? []).map((link) => link.replace(/[.,;:)\]}'">!]+$/, ''))
  const remote = links.filter((link) => !LOCAL.test(link))
  return remote.findLast((link) => SIGN_IN.test(link)) ?? remote.at(-1) ?? null
}

const CODE = /\b[A-Z0-9]{3,8}(?:-[A-Z0-9]{3,8}){1,3}\b/g

/** Groups of letters and digits joined by `-` (`ABCD-1234`), on a line that speaks of a code or in the two below it. The last one counts. */
function codeIn(lines: string[]): string | null {
  const words = lines.map((line) => line.replace(LINK, ' '))
  // Words in capitals are no code, unless they are as long as one.
  const pick = (line: string): string | undefined => line.match(CODE)?.find((code) => /\d/.test(code) || code.replaceAll('-', '').length >= 6)
  const near = lines.map((line, i) => (/code/i.test(line) ? words.slice(i, i + 3).map(pick).find(Boolean) : undefined))
  return near.findLast(Boolean) ?? null
}

const ASKS = new RegExp(
  [
    'run /login',
    'not (logged|signed) in',
    'not authenticated',
    'please (log ?in|sign in)',
    '(select|choose a) login method',
    'sign in with (chatgpt|your)',
    'log ?in with google',
    'invalid api key',
    'oauth token has expired',
    'login expired',
    'authentication required',
    'authentication_failed',
    'how would you like to authenticate',
    'to authenticate, visit'
  ].join('|'),
  'i'
)

/** Does a screen or an error say that the agent must sign in first? */
export const asksToSignIn = (text: string): boolean => ASKS.test(text)
