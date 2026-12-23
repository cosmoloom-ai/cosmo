import fsp from 'node:fs/promises'
import path from 'node:path'
import { existsSync } from 'node:fs'
import * as screens from '../../core/screens'
import { Device } from '../../core/screens'
import type { Store } from '../../core/store'
import type { ScreenInfo } from '../../shared/screens'

export const pageOf = (store: Store, name: string): Promise<string> => fsp.readFile(screens.htmlPath(store, name), 'utf8')

/** The states of pages, read again when a page changed. */
const known = new Map<string, { stamp: string; states: string[] }>()

async function statesOf(store: Store, name: string): Promise<string[]> {
  const file = screens.htmlPath(store, name)
  try {
    const { mtimeMs, size } = await fsp.stat(file)
    const stamp = `${mtimeMs} ${size}`
    const last = known.get(file)
    if (last?.stamp === stamp) return last.states
    const states = screens.statesOf(await pageOf(store, name))
    known.set(file, { stamp, states })
    return states
  } catch {
    return []
  }
}

/** The screens with what their pages say. Pictures that are missing are drawn meanwhile; `drawn` tells when one is there. */
export function screensOf(store: Store, drawn: () => void): Promise<ScreenInfo[]> {
  const root = path.dirname(store.root())
  return Promise.all(screens.list(store).map(async (screen) => {
    const file = screens.thumbPath(store, screen)
    const isThere = existsSync(file)
    if (!isThere) void screens.renderThumb(store, screen).then((made) => made && drawn())
    return { ...screen, states: await statesOf(store, screen.name), thumb: isThere ? path.relative(root, file).split(path.sep).join('/') : null }
  }))
}

export const devices = () => Device.all().map((id) => ({ id, w: Device.size(id)[0], h: Device.size(id)[1] }))
