import { useState } from 'react'
import type { ForgeKey } from '../../../shared/forge'
import type { FollowState, FollowWord } from '../../../shared/pull_follow'
import { Button } from '../../kit/button'
import { Switch } from '../../kit/choice'
import { Busy } from '../../kit/status'
import { t } from '../../lib/i18n'
import { api, live, useLive } from '../../lib/ipc'
import { goTo, type Overlays } from '../../lib/nav'
import { offerTree } from './forge_parts'
import styles from './git.module.css'

/** What is said while it is on, or since it stopped. */
const WORDS: Record<FollowWord, string> = {
  looking: 'follow.looking', quiet: 'follow.quiet', checks: 'follow.checks', settling: 'follow.settling', working: 'follow.working', stuck: 'follow.stuck', wait_agent: 'follow.wait_agent',
  wait_changes: 'follow.wait_changes', wait_push: 'follow.wait_push', wait_checkout: 'follow.wait_checkout', unread: 'follow.unread', tries: 'follow.tries_used', failed: 'follow.failed'
}

const says = ({ word, detail, tries }: FollowState): string => (word === null ? t('follow.hint') : [t(WORDS[word], { n: tries }), detail].filter(Boolean).join(': '))

/** Over a pull request: whether an agent repairs by itself what its checks and its reviewers find, and what came of that. */
export function Follow({ of, worktree }: { of: ForgeKey; worktree: Overlays['worktree']['create'] }) {
  const state = useLive(live.forge.follow, of)
  const [asking, setAsking] = useState(false)
  if (!state) return null
  const { on, word, tries, most, run } = state
  const isBusy = asking || (on && (word === 'looking' || word === 'working'))
  const turn = async (next: boolean): Promise<void> => {
    setAsking(true)
    await api.forge.follow(of, next).catch((reason: unknown) => offerTree(reason, worktree))
    setAsking(false)
  }
  return (
    <div className={styles.follow}>
      <Switch name={t('follow.name')} on={on} disabled={asking} onChange={(next) => void turn(next)} />
      <div>
        <h3>{t('follow.name')}{on && tries > 0 && <span>{t('follow.tries', { n: tries, most })}</span>}</h3>
        {isBusy ? <p><Busy>{asking ? t('follow.looking') : says(state)}</Busy></p> : <p role="status" data-bad={(!on && word !== null) || undefined}>{says(state)}</p>}
      </div>
      {run && <Button small kind="ghost" icon="bot" onClick={() => goTo({ place: 'task', run }, of.root)}>{t('follow.show')}</Button>}
    </div>
  )
}
