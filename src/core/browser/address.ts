/** Addresses of the task's browser: what the user typed, and which ones lead where. No Node here: the window uses it too. */

const SEARCH = 'https://duckduckgo.com/?q='
const IPV4 = /^\d{1,3}(\.\d{1,3}){3}$/

const parse = (url: string): URL | null => URL.parse(url)

/** Whether a host is this computer. */
const isLocalHost = (host: string): boolean => host === 'localhost' || host.endsWith('.localhost') || host === '[::1]' || host === '0.0.0.0' || /^127\.\d+\.\d+\.\d+$/.test(host)

export function isLocal(url: string): boolean {
  // What a page made itself (`blob:`) is from where the page is.
  const { protocol, hostname } = parse(url.replace(/^blob:/i, '')) ?? {}
  return (protocol === 'http:' || protocol === 'https:') && isLocalHost(hostname!)
}

const escaped = (path: string): string => path.split('/').map(encodeURIComponent).join('/')

/** The address behind what somebody typed: an address as it is, a host with its usual scheme, a port of this computer, a path in the worktree; other words are searched for. */
export function readAddress(typed: string): string | null {
  const text = typed.trim()
  if (!text) return null
  if (/^(https?|file):\/\//i.test(text) || text === 'about:blank') return parse(text)?.href ?? null
  if (/^:?\d{2,5}$/.test(text)) return `http://localhost:${text.replace(':', '')}/`
  if (text.startsWith('/')) return `file://${escaped(text)}`
  // `C:\shop\index.html`: searched for, the folders of this computer would be told to the web.
  if (/^[a-z]:[\\/]/i.test(text)) return `file:///${text.slice(0, 2)}${escaped(text.slice(2).replaceAll('\\', '/'))}`
  if (!/\s/.test(text)) {
    const url = parse(`http://${text}`)
    // `localhost:3000/a`, `my-app.localhost`, `10.0.0.2`, `example.com/a`; a word alone is a word.
    if (url && !url.username) {
      if (isLocalHost(url.hostname) || (IPV4.test(url.hostname) && text.startsWith(url.hostname))) return url.href
      if (/[^.]\.[a-z][a-z0-9-]*[a-z]$/i.test(url.hostname)) return `https://${url.href.slice('http://'.length)}`
    }
  }
  return SEARCH + encodeURIComponent(text)
}

/** Short, for the address field and lists: without the scheme people do not need. */
export function shownAddress(url: string): string {
  const at = parse(url)
  if (!at || (at.protocol !== 'http:' && at.protocol !== 'https:')) return url === 'about:blank' ? '' : url
  const rest = `${at.host}${at.pathname === '/' ? '' : at.pathname}${at.search}${at.hash}`
  // A site that is not of this computer and not encrypted is worth seeing.
  return at.protocol === 'http:' && !isLocalHost(at.hostname) ? `http://${rest}` : rest
}

/** Who a page is from: its origin, or the scheme of one without. */
export function siteOf(url: string): string {
  const at = parse(url)
  if (!at) return ''
  return at.origin === 'null' ? at.protocol : at.origin
}

export const isWeb = (url: string): boolean => /^https?:\/\//i.test(url)
/** Schemes that never leave a page: they would run or read something with the rights of who opens them. */
const NEVER = new Set(['file:', 'data:', 'javascript:', 'vbscript:', 'blob:', 'about:', 'chrome:', 'devtools:', 'view-source:', 'filesystem:', 'cosmo-file:', 'cosmo-screen:'])
/** The scheme of another program a page wants to open (`mailto:`, `vscode:`); null for one that may not. */
export function otherApp(url: string): string | null {
  const { protocol } = parse(url) ?? {}
  return !protocol || isWeb(url) || NEVER.has(protocol) ? null : protocol.slice(0, -1)
}
