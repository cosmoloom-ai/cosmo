import { useEffect, useState } from 'react'
import type { CommandId } from '../../../shared/shortcuts'
import { Button } from '../../kit/button'
import { useLeave } from '../../kit/leave'
import { Kbd } from '../../kit/text'
import { attempt, useAnyToast } from '../../kit/toasts'
import { isOffered, useKeys } from '../../lib/commands'
import { t } from '../../lib/i18n'
import { api } from '../../lib/ipc'
import { goTo, openOverlay, useNav } from '../../lib/nav'
import { currentPrefs, setPrefs, usePrefs } from '../../lib/prefs'
import styles from './tip.module.css'

interface TipInfo {
  id: string
  /** What it is about; its keys are shown. */
  command: CommandId | null
  /** Is there anything to tell? */
  fits: (root: string) => boolean | Promise<boolean>
  /** Where it is, for one that no key opens. */
  open?: () => void
}

/** Features that are easy to miss, in the order they are told. */
const TIPS: readonly TipInfo[] = [
  { id: 'palette', command: 'app.palette', fits: () => isOffered('app.palette') },
  { id: 'jump', command: 'worktree.jump', fits: () => isOffered('worktree.jump') },
  { id: 'history', command: null, fits: () => true, open: () => goTo({ place: 'home', view: 'history' }) },
  { id: 'cli', command: null, fits: async (root) => !(await api.settings.guide(root)).cli, open: () => openOverlay('settings', { section: 'general', row: 'settings.cli_path' }) }
]
/** The window has settled by then, and offers what it can. */
const AFTER_MS = 2000

let told = false

/** One tip each time Cosmo runs, at the foot of the start page, while nothing is over it. */
export function Tip({ root }: { root: string }) {
  const welcomed = usePrefs((prefs) => prefs.onboarding === 'done')
  const over = useNav(({ overlay, notices }) => overlay !== null || notices)
  const busy = useAnyToast()
  const [tip, setTip] = useState<TipInfo | null>(null)
  useEffect(() => {
    if (told || !welcomed) return
    let current = true
    const timer = setTimeout(async () => {
      for (const next of TIPS) {
        if (currentPrefs().tips_seen.includes(next.id) || !(await next.fits(root))) continue
        if (current) setTip(next)
        return
      }
    }, AFTER_MS)
    return () => {
      current = false
      clearTimeout(timer)
    }
  }, [root, welcomed])
  if (!tip || over || busy) return null
  return <Card {...tip} onOk={() => {
    told = true
    setTip(null)
    void attempt(() => setPrefs({ tips_seen: [...currentPrefs().tips_seen, tip.id] }))
  }} />
}

const Card = ({ id, command, open, onOk }: TipInfo & { onOk: () => void }) => (
  <aside ref={useLeave<HTMLElement>()} className={styles.tip} data-testid="tip" aria-label={t(`tips.${id}_title`)}>
    <div><b>{t(`tips.${id}_title`)}</b><p>{t(`tips.${id}_body`)}</p></div>
    {command && <TipKeys command={command} />}
    {open && <Button small kind="ghost" onClick={() => { onOk(); open() }}>{t('work.open')}</Button>}
    <Button small onClick={onOk}>{t('tips.got_it')}</Button>
  </aside>
)

function TipKeys({ command }: { command: CommandId }) {
  const keys = useKeys(command)
  return keys && <Kbd>{keys}</Kbd>
}
