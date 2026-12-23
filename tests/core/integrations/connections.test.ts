import { beforeEach, describe, expect, it, vi } from 'vitest'
import '../util/sandbox'
import { keychain } from '../../../src/core/integrations/connections'
import * as system from '../../../src/core/util/keychain'

vi.mock('../../../src/core/util/keychain', () => ({ get: vi.fn(), set: vi.fn(), delete_: vi.fn() }))
const read = vi.mocked(system.get)
beforeEach(() => void read.mockReset())

describe('the keychain', () => {
  it('that is locked is asked again: a failure is not "no token"', async () => {
    read.mockRejectedValueOnce(new Error('locked')).mockResolvedValue('tok')
    await expect(keychain.get('linear')).rejects.toThrow('locked')
    expect(await keychain.get('linear')).toBe('tok')
  })

  it('is asked once for each token, also when there is none', async () => {
    read.mockImplementation(async (account) => (account === 'integration.jira:x' ? 'tok' : null))
    expect(await Promise.all([keychain.get('jira:x'), keychain.get('jira:x'), keychain.get('gitea')])).toEqual(['tok', 'tok', null])
    expect([await keychain.get('jira:x'), await keychain.get('gitea')]).toEqual(['tok', null])
    expect(read.mock.calls).toEqual([['integration.jira:x'], ['integration.gitea']])
  })

  it('knows at once what was saved or deleted', async () => {
    read.mockResolvedValue(null)
    expect(await keychain.get('gitlab')).toBeNull()
    await keychain.set('gitlab', 'new')
    expect(await keychain.get('gitlab')).toBe('new')
    await keychain.delete('gitlab')
    expect(await keychain.get('gitlab')).toBeNull()
  })
})
