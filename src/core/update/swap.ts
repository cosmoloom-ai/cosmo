import { reason } from '../util/paths'
import { fs, move, remove } from './files'

/**
 * Put `staged` in the place of `root`, all or nothing: a file in one rename, a folder in two, and the old one comes back when
 * the second fails. The old folder stays as `<root>.old` until the new version has started.
 */
export async function swap(root: string, staged: string, patience = 0): Promise<void> {
  const kind = fs.statSync(staged, { throwIfNoEntry: false })
  if (!kind) throw new Error(`${staged} is gone`)
  if (kind.isFile()) return move(staged, root, patience)
  const old = `${root}.old`
  await remove(old)
  await move(root, old, patience).catch((e: unknown) => {
    // Windows moves no folder in which a program still runs, and only says "access denied".
    if (process.platform === 'win32') throw new Error(`${root} could not be moved aside: ${reason(e)} (a program in it may still run, an agent's cosmo command for example)`, { cause: e })
    throw new Error(`${root} could not be moved aside: ${reason(e)}`, { cause: e })
  })
  try {
    await move(staged, root, patience)
  } catch (e) {
    await move(old, root, patience).catch((why: unknown) => {
      throw new Error(`the new version could not take the place of ${root}: ${reason(e)} (the old version could not go back: ${reason(why)}; it is at ${old})`, { cause: e })
    })
    throw new Error(`the new version could not take the place of ${root}: ${reason(e)}`, { cause: e })
  }
}
