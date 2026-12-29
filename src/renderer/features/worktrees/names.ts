import type { Tree } from '../../../shared/worktrees'
import { t } from '../../lib/i18n'

/** The project's own folder without a name of its own is called what it is. */
export const treeName = ({ is_main, name, branch }: Pick<Tree, 'is_main' | 'name' | 'branch'>): string => (is_main && name === branch ? t('worktrees.main') : name)

/** `#12`, `SHOP-7`, or the address of a service Cosmo does not know. */
export const linkName = (url: string, key: string): string => key.replace(/^.*(?=[#!]\d+$)/, '') || new URL(url).host

/** What git says of a checkout, in short. When git could not tell, that is what is said: never "no changes". */
export const factsOf = ({ status, reading, gone, locked, members }: Tree): string => (gone ? t('worktrees.gone') : [
  members && t('worktrees.repositories', { n: members.length }),
  status === null && !members && (reading ? '…' : t('worktrees.unknown')),
  status && status.dirty > 0 && t(status.dirty === 1 ? 'worktrees.changed_one' : 'worktrees.changed', { n: status.dirty }),
  status && status.ahead > 0 && t('worktrees.ahead', { n: status.ahead }),
  status && status.behind > 0 && t('worktrees.behind_of', { n: status.behind, base: status.base }),
  status && status.dirty === 0 && status.ahead === 0 && t('worktrees.clean'),
  locked && t('worktrees.locked')
].filter(Boolean).join(' · '))
