import { useState } from 'react'
import type { UpdateState } from '../../../shared/settings'
import type { UpdatePrefs } from '../../../shared/prefs'
import { Button } from '../../kit/button'
import { Segments } from '../../kit/choice'
import { Markdown } from '../../kit/markdown'
import { Select } from '../../kit/menu'
import { Setting, SettingGroup } from '../../kit/setting'
import { attempt } from '../../kit/toasts'
import { currentLocale, t } from '../../lib/i18n'
import { api, live, useLive } from '../../lib/ipc'
import { usePrefs } from '../../lib/prefs'
import styles from './updates.module.css'
import { setPref } from './values'

const DELAYS = [0, 1, 3, 7, 14]

function status({ phase, offered, ready }: UpdateState): string {
  switch (phase.kind) {
    case 'unavailable':
      return t('update.unavailable')
    case 'idle':
      return t('update.not_checked')
    case 'held':
      return t('update.held', { version: offered ?? '', date: new Intl.DateTimeFormat(currentLocale(), { dateStyle: 'medium' }).format(phase.until * 1000) })
    case 'downloading':
      return t('update.downloading', { version: offered ?? '' })
    case 'ready':
      return t('update.ready', { version: ready ?? '' })
    case 'failed':
      return t('update.failed', { error: phase.error })
    default:
      return t(`update.${phase.kind}`, { version: offered ?? '' })
  }
}

/** What moves the update on, when there is something to do. */
function Next({ phase: { kind } }: UpdateState) {
  const go = { available: ['update.download', api.updates.download], ready: ['update.pill_restart', api.updates.restart], held: ['update.skip_delay', api.updates.skipDelay], manual: ['update.open_page', api.updates.openPage] } as const
  if (!(kind in go)) return null
  const [label, run] = go[kind as keyof typeof go]
  return <Button small kind={kind === 'held' ? 'secondary' : 'primary'} onClick={() => attempt<void>(() => run())}>{t(label)}</Button>
}

/** This version of Cosmo, whether there is a newer one, and how new ones come. */
export function Updates() {
  const state = useLive(live.updates.state, 'all')
  const { mode, channel, delay_days } = usePrefs((prefs) => prefs.updates)
  const [notes, setNotes] = useState(false)
  if (!state) return null
  const { phase } = state
  const set = (updates: Partial<UpdatePrefs>): void => setPref({ updates })
  const busy = phase.kind === 'checking' || phase.kind === 'downloading'
  return (
    <SettingGroup title={t('update.title')}>
      <Setting
        name="update.title" label={t('update.version', { version: state.version })} hint={<span data-tone={phase.kind === 'failed' ? 'err' : undefined} className={styles.status}>{status(state)}</span>}
        below={(phase.kind === 'downloading' || notes) && (
          <>
            {phase.kind === 'downloading' && <progress className={styles.progress} value={phase.part} aria-label={status(state)} />}
            {notes && state.notes && <div className={styles.notes}><Markdown text={state.notes} /></div>}
          </>
        )}
      >
        <Button small kind="ghost" aria-expanded={state.notes ? notes : undefined} onClick={() => (state.notes ? setNotes(!notes) : void attempt(() => api.updates.openPage()))}>{t('whats_new.open')}</Button>
        {phase.kind !== 'unavailable' && <Button small disabled={busy} onClick={() => attempt(() => api.updates.check())}>{t('update.check_now')}</Button>}
        <Next {...state} />
      </Setting>
      <Setting name="update.mode">
        <Segments label={t('update.mode')} value={mode} onChange={(next) => set({ mode: next })} items={(['off', 'check', 'auto'] as const).map((value) => ({ value, label: t(`update.mode_${value}`) }))} />
      </Setting>
      <Setting name="update.channel" hint={channel === 'preview' ? t('update.channel_hint') : undefined}>
        <Segments label={t('update.channel')} value={channel} onChange={(next) => set({ channel: next })} items={(['stable', 'preview'] as const).map((value) => ({ value, label: t(`update.channel_${value}`) }))} />
      </Setting>
      <Setting name="update.delay" hint={t('update.delay_hint')}>
        <Select
          name={t('update.delay')} value={String(delay_days)} onChange={(days) => set({ delay_days: Number(days) })}
          options={[...new Set([...DELAYS, delay_days])].sort((a, b) => a - b).map((days) => ({ value: String(days), label: days ? t('update.delay_days', { n: days }) : t('update.delay_none') }))}
        />
      </Setting>
    </SettingGroup>
  )
}
