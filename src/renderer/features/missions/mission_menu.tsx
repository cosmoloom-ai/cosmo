import type { MissionKey, MissionState } from '../../../shared/missions'
import { confirm } from '../../kit/confirm'
import { MenuItem, MenuLine } from '../../kit/menu'
import { attempt } from '../../kit/toasts'
import { t } from '../../lib/i18n'
import { api } from '../../lib/ipc'
import { currentPage, goTo } from '../../lib/nav'
import { PinItem, setPinned } from '../work/pin_item'

interface Target extends MissionKey {
  title: string
  state: MissionState
  branch: string | null
}

/** What can be done with a mission besides what it waits for; in the menus of its row and of its page. */
export function MissionMenu({ mission: { root, id, title, state, branch }, open }: { mission: Target; open?: boolean }) {
  const key = { root, id }
  const remove = async (): Promise<void> => {
    await attempt(() => api.missions.remove(key).then(() => setPinned(id, false)))
    const page = currentPage()
    if (page.place === 'mission' && page.id === id) goTo({ place: 'home', view: 'now' }, root)
  }
  const askRemove = (): void => confirm({ title: t('work.remove_title', { name: title }), text: t('missions.remove_text', { branch: branch ?? '' }), action: t('common.remove'), danger: true, run: remove })
  const askStop = (): void => confirm({ title: t('missions.stop_title', { name: title }), text: t('missions.stop_text'), action: t('missions.stop'), danger: true, run: async () => void (await attempt(() => api.missions.stop(key))) })
  const replan = (): void => confirm({ title: t('missions.plan_again'), text: t('missions.plan_again_text'), action: t('missions.plan_again'), run: async () => void (await attempt(() => api.missions.replan(key))) })
  return (
    <>
      {open && <MenuItem icon="arrow-right" onClick={() => goTo({ place: 'mission', id }, root)}>{t('work.open')}</MenuItem>}
      <PinItem id={id} />
      {state === 'plan' && <MenuItem icon="rotate-ccw" onClick={replan}>{t('missions.plan_again')}</MenuItem>}
      {state === 'running' && <MenuItem icon="circle-pause" onClick={() => void attempt(() => api.missions.pause(key))}>{t('missions.pause')}</MenuItem>}
      {state === 'paused' && <MenuItem icon="circle-play" onClick={() => void attempt(() => api.missions.resume(key))}>{t('missions.go_on')}</MenuItem>}
      {branch && state !== 'plan' && <MenuItem icon="git-branch" onClick={() => void navigator.clipboard.writeText(branch)}>{t('work.copy_branch')}</MenuItem>}
      <MenuLine />
      {(state === 'running' || state === 'paused') && <MenuItem icon="square" onClick={askStop}>{t('missions.stop')}</MenuItem>}
      <MenuItem icon="trash" danger onClick={askRemove}>{t('work.remove')}</MenuItem>
    </>
  )
}
