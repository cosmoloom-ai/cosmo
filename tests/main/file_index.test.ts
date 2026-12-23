import { expect, it, vi } from 'vitest'
import { Workspace } from '../../src/core/workspace'
import { FileIndex } from '../../src/main/files/file_index'
import { repo } from '../core/util/repo'

it('lists the files at once when somebody asks right after the start', async () => {
  // The clock begins with the process: this is a tenth of a second after it.
  const clock = vi.spyOn(performance, 'now').mockReturnValue(100)
  const index = new FileIndex()
  const ws = Workspace.open(repo())
  expect(index.find(ws, 'a.txt', [])).toEqual({ files: [], ignored: [], reading: true })
  clock.mockRestore()
  // Nobody asks again: what comes is told.
  await new Promise<void>((found) => index.on('change', () => found()))
  await expect.poll(() => index.find(ws, 'a.txt', []).files).toEqual(['a.txt'])
  index.drop(ws.root)
})
