import fsp from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import * as home from './home'
import { isId, isUrl, type Place, scan, type Span, withoutPlace } from './links/scan'

/**
 * Links in terminal text: URLs with a scheme, ids of tasks and sessions, and files with an optional place in them
 * (`src/main.rs:42:7`, `#L12-L20`). A path counts only when it exists.
 */

/** What a link opens. */
export type Target = { kind: 'url'; url: string } | ({ kind: 'file' } & Place) | { kind: 'id'; id: string }

export interface Link extends Span {
  target: Target
}

/** The links in a line of text, relative paths being in `cwd`. */
export async function linksIn(text: string, cwd: string | null): Promise<Link[]> {
  const found = await Promise.all(scan(text).map(async (span) => ({ ...span, target: await resolve(text.slice(span.start, span.end), cwd) })))
  return found.filter((link): link is Link => link.target !== null)
}

/** What `link` opens; null for a path that names nothing here. */
export async function resolve(link: string, cwd: string | null): Promise<Target | null> {
  if (isId(link)) return { kind: 'id', id: link }
  if (/^file:\/\//i.test(link)) return ifThere(fromFileUrl(link))
  if (isUrl(link)) return { kind: 'url', url: link }
  const place = withoutPlace(link)
  const file = expand(place.path, cwd)
  return ifThere(file === null ? null : { ...place, path: file })
}

async function ifThere(place: Place | null): Promise<Target | null> {
  const isThere = place !== null && (await fsp.stat(place.path).then(() => true, () => false))
  return isThere ? { kind: 'file', ...place } : null
}

function fromFileUrl(link: string): Place | null {
  try {
    const url = new URL(link)
    // `ls --hyperlink` names this computer. On Windows the host is the one of a share.
    if (process.platform !== 'win32') url.hostname = ''
    return { path: fileURLToPath(url), line: Number(/^#L?(\d+)/.exec(url.hash)?.[1]) || null, column: null }
  } catch {
    return null
  }
}

/** The full path; `~/`, `$PWD/`, `$HOME/` and other variables are read as a shell would. Null: relative to nothing known. */
function expand(file: string, cwd: string | null): string | null {
  const [, start, rest = ''] = /^(~|\$[^/]+)(?:\/(.*))?$/s.exec(file) ?? []
  if (!start) return path.isAbsolute(file) ? file : cwd && path.join(cwd, file)
  const base = start === '~' || start === '$HOME' ? home.dir() : start === '$PWD' ? cwd : process.env[start.slice(1)]
  return base ? path.join(base, rest) : null
}
