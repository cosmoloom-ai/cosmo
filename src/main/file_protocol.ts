import fsp from 'node:fs/promises'
import { protocol } from 'electron'
import { SCHEME, typeOfPicture } from '../shared/file_url'
import type { App } from './app'
import { SCREEN_PRIVILEGES } from './screens/protocol'

/** `cosmo-file:` shows pictures of a project in the window (see `shared/file_url`). Before the app is ready every scheme has to be known, in one call. */
export const registerFileScheme = (): void => protocol.registerSchemesAsPrivileged([{ scheme: SCHEME, privileges: { standard: true, secure: true, stream: true } }, SCREEN_PRIVILEGES])

const refused = (status: number): Response => new Response(null, { status })

/** Pictures only, and only those of open workspaces. A page cannot read their bytes: without CORS it can but show them. */
export function serveFiles(app: App): void {
  protocol.handle(SCHEME, async ({ url }) => {
    try {
      const [root = '', ...parts] = new URL(url).pathname.slice(1).split('/').map(decodeURIComponent)
      const type = typeOfPicture(parts.at(-1) ?? '')
      if (!type) return refused(415)
      const bytes = await fsp.readFile(app.files.roots.content(root, parts.join('/')))
      return new Response(new Uint8Array(bytes), {
        headers: { 'content-type': type, 'cache-control': 'no-cache', 'x-content-type-options': 'nosniff', 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; img-src data:" }
      })
    } catch {
      return refused(404)
    }
  })
}
