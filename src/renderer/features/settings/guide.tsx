import { useCallback, useEffect, useState } from 'react'
import { type Guide as Steps, GUIDE_STEPS, type GuideStep } from '../../../shared/settings'
import { Button } from '../../kit/button'
import { Icon } from '../../kit/icon'
import { Setting, SettingGroup } from '../../kit/setting'
import { attempt, toast } from '../../kit/toasts'
import { t } from '../../lib/i18n'
import { api } from '../../lib/ipc'
import { openOverlay, useRoot } from '../../lib/nav'
import { chooseFolder } from '../workspaces/workspaces'
import type { State } from '../../../core/cli_path'
import styles from './guide.module.css'
import { useSettings } from './page'

/** The first steps with Cosmo with what to do next, and the `cosmo` command for the user's own terminals. */
export function Guide() {
  const root = useRoot()
  const { open } = useSettings()
  const [steps, setSteps] = useState<Steps | null>(null)
  const [cli, setCli] = useState<State | null>(null)
  const read = useCallback(async () => {
    await attempt(async () => {
      const [guide, state] = await Promise.all([api.settings.guide(root), api.settings.cli()])
      setSteps(guide)
      setCli(state)
    })
  }, [root])
  useEffect(() => void read(), [read])
  const register = async (): Promise<void> => {
    const path = await attempt(() => api.settings.registerCli())
    if (path) toast({ title: t('cli.done', { path }), tone: 'ok' })
    await read()
  }
  const go: Record<GuideStep, (() => void) | null> = {
    agent: () => open('agents'), workspace: () => void chooseFolder().then(read), session: root ? () => openOverlay('launcher', {}) : null,
    worktree: root ? () => openOverlay('worktree', {}) : null, cli: cli?.kind === 'not_registered' ? () => void register() : null
  }
  // This build may have no command to offer: then it is no step.
  const wanted = GUIDE_STEPS.filter((step) => step !== 'cli' || cli?.kind !== 'no_cli')
  const done = steps ? wanted.filter((step) => steps[step]).length : 0
  return (
    <SettingGroup title={t('guide.group')}>
      <Setting
        name="guide.title" hint={steps && (done === wanted.length ? t('guide.complete') : t('guide.progress', { done, total: wanted.length }))}
        below={steps && done < wanted.length && (
          <ol className={styles.steps}>
            {wanted.map((step) => (
              <li key={step} data-done={steps[step] || undefined}>
                <Icon name={steps[step] ? 'circle-check' : 'circle'} />
                <span className="grow">{t(`guide.${step}`)}</span>
                {!steps[step] && go[step] && <Button small kind="ghost" onClick={go[step]}>{t(`guide.${step}_go`)}</Button>}
              </li>
            ))}
          </ol>
        )}
      />
      <Setting name="settings.cli_path" hint={cliHint(cli)}>
        {cli?.kind === 'not_registered' && <Button small onClick={register}>{t('cli.register')}</Button>}
        {cli?.kind === 'registered' && <Icon name="circle-check" className={styles.ok} />}
      </Setting>
    </SettingGroup>
  )
}

function cliHint(cli: State | null): string | undefined {
  if (!cli) return undefined
  switch (cli.kind) {
    case 'no_cli':
      return t('cli.none')
    case 'registered':
      return t('cli.registered_at', { path: cli.path })
    case 'blocked':
      return t('cli.blocked', { path: cli.path })
    case 'not_registered':
      return t('cli.hint')
  }
}
