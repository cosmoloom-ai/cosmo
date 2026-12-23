import type { Notice, NoticeUpdate } from '../../shared/notices'
import type { App } from '../app'
import { snapshot, stream } from '../ipc/live'

/** What Cosmo tells the user: the history, and what is told now. */
export const noticesFeature = ({ notices }: App) => ({
  call: {
    mark: (id: string, unread: boolean): void => notices.mark(id, unread),
    markAllRead: (): void => notices.markAllRead(),
    clear: (): void => notices.clear(),
    /** The newest one that leads somewhere and was not looked at. */
    target: (): Notice | null => notices.target()
  },
  live: {
    unread: snapshot<'all', number>(() => notices.unread(), (_key, changed) => notices.on('change', changed)),
    history: snapshot<'all', readonly Notice[]>(() => notices.all(), (_key, changed) => notices.on('change', changed)),
    /** Cards and sounds, as they come. */
    told: stream<'all', null, NoticeUpdate>((_key, send) => notices.on('update', (update) => send({ patch: update })))
  }
})
