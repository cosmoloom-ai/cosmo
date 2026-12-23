import { IconButton } from '../../kit/button'
import { attempt } from '../../kit/toasts'
import { t } from '../../lib/i18n'
import { api } from '../../lib/ipc'
import { currentPage, usePage, useRoot } from '../../lib/nav'
import { usePopOut } from './pop_outs'

/** In the head of a window of its own: it stays over the windows of other apps. */
export function PinButton() {
  const root = useRoot()!
  const isOnTop = usePopOut(root, usePage())?.on_top ?? false
  return <IconButton icon={isOnTop ? 'pin-off' : 'pin'} tip={t(isOnTop ? 'pop.not_on_top' : 'pop.on_top')} pressed={isOnTop} onClick={() => void attempt(() => api.popOuts.stayOnTop(root, currentPage(), !isOnTop))} />
}
