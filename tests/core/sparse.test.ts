import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { commit, repo, tempDir } from './util/repo'
import { workspace_trust } from '../../src/core/config'
import * as sparse from '../../src/core/sparse'

const { apply, current, delete_, disable, find, list, NAME_LIMIT, readDirectories, save } = sparse

it('cleans and checks the folders of a preset', () => {
  expect(readDirectories(' src/app/ \r\n\nsrc\\lib\nsrc/app\ndocs//guide/\n./web/./x\n')).toEqual(['src/app', 'src/lib', 'docs/guide', 'web/x'])
  for (const bad of ['/abs', '\\abs', 'C:\\x', 'a/../b', '.', '..', '\n  \n']) expect(() => readDirectories(bad), bad).toThrow()
})

describe('presets', () => {
  it('are saved, renamed, found and deleted', () => {
    const [root, other] = [tempDir(), tempDir()]
    const web = save(root, null, ' Web ', 'web')
    expect(list(`${root}${path.sep}`)).toEqual([web])
    expect(web.name).toBe('Web')
    expect(() => save(root, null, 'WEB', 'api')).toThrow()
    expect(() => save(root, null, ' ', 'api')).toThrow()
    expect(() => save(root, null, 'ü'.repeat(NAME_LIMIT + 1), 'api')).toThrow()
    expect(save(root, web.id, 'web', 'web\napi')).toMatchObject({ id: web.id, name: 'web', directories: ['web', 'api'], created_at: web.created_at })
    save(other, null, 'ü'.repeat(NAME_LIMIT), 'api')
    // An id wins over a preset with that name.
    const odd = save(root, null, web.id.toUpperCase(), 'x')
    expect([find(root, 'WEB')?.id, find(root, web.id)?.id, find(root, odd.id)?.name, find(root, 'nope')]).toEqual([web.id, web.id, odd.name, null])
    for (const { id } of list(root)) delete_(root, id)
    expect([list(root), list(other).length]).toEqual([[], 1])
    const onDisk = JSON.parse(fs.readFileSync(path.join(process.env.COSMO_CONFIG_DIR!, 'sparse-presets.json'), 'utf8'))
    expect(Object.keys(onDisk)).toHaveLength(1)
  })

  // F1
  it('are never written over a file that cannot be read', () => {
    const file = path.join(process.env.COSMO_CONFIG_DIR!, 'sparse-presets.json')
    fs.writeFileSync(file, '{ damaged')
    expect(() => save(tempDir(), null, 'x', 'src')).toThrow('is not valid JSON')
    expect(fs.readdirSync(path.dirname(file)).filter((name) => name.startsWith('sparse-presets.json.corrupt-'))).toHaveLength(1)
  })
})

describe('a worktree', () => {
  it('checks out only some folders, and everything again', async () => {
    const dir = repo()
    commit(dir, 'files', { 'web/src/a.txt': 'a', 'api/b.txt': 'b', 'docs/c.txt': 'c' })
    expect(await current(dir)).toBeNull()
    await apply(dir, ['web', 'docs'])
    expect(['web/src/a.txt', 'docs/c.txt', 'api/b.txt'].map((name) => fs.existsSync(path.join(dir, name)))).toEqual([true, true, false])
    expect(await current(dir)).toEqual(['docs', 'web'])
    await disable(dir)
    expect([fs.existsSync(path.join(dir, 'api/b.txt')), await current(dir)]).toEqual([true, null])
    await expect(apply(dir, [])).rejects.toThrow()
    workspace_trust.setTrusted(dir, false)
    expect(await current(dir)).toBeNull()
  })
})
