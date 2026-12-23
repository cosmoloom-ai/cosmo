import { useDeferredValue, useState } from 'react'
import type { Told as ToldInfo } from '../../../../shared/manifest'
import { Button } from '../../../kit/button'
import { Field } from '../../../kit/field'
import { Icon, type IconName } from '../../../kit/icon'
import { Markdown } from '../../../kit/markdown'
import { attempt, toast } from '../../../kit/toasts'
import { compact } from '../../../lib/format'
import { t } from '../../../lib/i18n'
import { api, live, useLive } from '../../../lib/ipc'
import { goTo, openOverlay, type PlanView } from '../../../lib/nav'
import shared from '../plan.module.css'
import styles from './manifest.module.css'

type Part = ToldInfo['parts'][number]['part']
const PARTS: Record<Part, { icon: IconName; view: PlanView | null }> = {
  instructions: { icon: 'message-square', view: null }, memory: { icon: 'brain-circuit', view: 'memory' }, rules: { icon: 'scroll-text', view: 'manifest' }, screens: { icon: 'panels-top-left', view: 'screens' }, skills: { icon: 'puzzle', view: null }
}
/** A usual rate of characters to a token, to say how much room the text takes. */
const CHARS_PER_TOKEN = 4

/** Every word an agent gets before its task, and the files it reads by itself. */
export function Told({ root }: { root: string }) {
  const [task, setTask] = useState('')
  const told = useLive(live.manifest.told, { root, task: useDeferredValue(task) })
  if (!told) return null
  const tokens = told.parts.reduce((sum, { text }) => sum + text.length, 0) / CHARS_PER_TOKEN
  const link = async (): Promise<void> => {
    const done = await attempt(async () => {
      await api.manifest.link(root)
      return true
    })
    if (done) toast({ title: t('memory.linked'), tone: 'ok' })
  }
  const isLinked = told.files.every(({ linked }) => linked)
  return (
    <div className={shared.scroll}>
      <div className={shared.column}>
        <h1 className={styles.title}>{t('manifest.told')}</h1>
        <p className={styles.lead}>{t('manifest.told_hint', { n: compact(Math.round(tokens)) })}</p>
        <Field icon="search" value={task} onChange={setTask} placeholder={t('manifest.for_task')} aria-label={t('manifest.for_task')} />
        <div className={styles.parts}>
          {told.parts.map(({ part, text }) => {
            const { icon, view } = PARTS[part]
            return (
              <details key={part} className={styles.part}>
                <summary><Icon name={icon} /><b>{t(`manifest.part.${part}`)}</b><small>{t('manifest.tokens', { n: compact(Math.round(text.length / CHARS_PER_TOKEN)) })}</small><Icon name="chevron-right" size={13} /></summary>
                <div className={styles.text}><Markdown text={text.replace(/^\s*## .*\n/, '')} />{(view || part === 'skills') && <Button small kind="ghost" onClick={() => (view ? goTo({ place: 'plan', view }) : openOverlay('settings', { section: 'skills' }))}>{t('manifest.change')}</Button>}</div>
              </details>
            )
          })}
        </div>
        <section className={styles.group}>
          <h2>{t('manifest.files')}</h2>
          <p className={shared.hint}>{t('manifest.files_hint')}</p>
          {told.files.map(({ name, there, linked }) => (
            <div key={name} className={styles.file}>
              <Icon name={linked ? 'circle-check' : 'circle'} size={14} color={linked ? 'var(--done)' : 'var(--fg3)'} /><code>{name}</code><span className="dim grow">{t(linked ? 'manifest.linked' : there ? 'manifest.not_linked' : 'manifest.no_file')}</span>
              {there && <Button small kind="ghost" onClick={() => goTo({ place: 'code', file: name })}>{t('common.open')}</Button>}
            </div>
          ))}
          <Button className={styles.start} tip={t('memory.link_hint')} onClick={() => void link()}>{t(isLinked ? 'manifest.link_again' : 'memory.link_agents')}</Button>
        </section>
      </div>
    </div>
  )
}
