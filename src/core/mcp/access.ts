import type { Permission } from '../providers'

/** What a session may do through Cosmo's own server. `plan`: only the tools that read, ask or tell. */
export type Access = 'full' | 'plan'

export const Access = {
  /** `--access` as typed; an unknown one is `null`, never full access. */
  parse(value: string): Access | null {
    const name = value.trim().toLowerCase()
    if (name === 'full') return 'full'
    return ['plan', 'read-only', 'readonly'].includes(name) ? 'plan' : null
  },

  of: (permission: Permission): Access => (permission === 'plan' ? 'plan' : 'full'),
}
