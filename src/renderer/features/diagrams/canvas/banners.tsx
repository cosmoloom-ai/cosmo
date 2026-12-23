import type { ReactNode } from 'react'
import { Button, IconButton } from '../../../kit/button'
import { Icon, type IconName } from '../../../kit/icon'
import { useLeave } from '../../../kit/leave'
import { attempt } from '../../../kit/toasts'
import { t } from '../../../lib/i18n'
import { namesOf } from '../editor/actions'
import type { EditorState } from '../editor/editor'
import type { Tools } from './canvas'
import styles from './canvas.module.css'

/** What the user has to know about the file behind the drawing, and what can be done about it. */
export function Banners({ tools: { board }, state }: { tools: Tools; state: EditorState }) {
  const { editor } = board
  const { status, error, arranged, news, tool } = state
  const show = (): void => {
    if (!news) return
    const nodes = news.ids.filter((id) => board.rectOf(id))
    board.reveal(nodes, news.ids.filter((id) => !nodes.includes(id)))
  }
  return (
    <div className={styles.banners}>
      {status === 'gone' && (
        <Banner icon="file-x" tone="err" text={t('diagrams.file_gone')}><Button kind="ghost" small onClick={() => void attempt(() => editor.putBack())}>{t('diagrams.put_back')}</Button></Banner>
      )}
      {status === 'broken' && state.doc && (
        <Banner icon="circle-alert" tone="err" text={t('diagrams.file_broken')} tip={error}><Button kind="ghost" small onClick={() => void attempt(() => editor.putBack())}>{t('diagrams.write_mine')}</Button></Banner>
      )}
      {status === 'ready' && error && (
        <Banner icon="circle-alert" tone="err" text={t('diagrams.not_saved')} tip={error}><Button kind="ghost" small onClick={() => editor.saveAgain()}>{t('diagrams.try_again')}</Button></Banner>
      )}
      {arranged !== 'none' && (
        <Banner icon="wand-sparkles" text={t(`diagrams.auto_${arranged}`)}>
          <Button kind="ghost" small data-testid="diagram-original" onClick={() => void attempt(async () => { await editor.showOriginal(); board.fitWhenDrawn() })}>{t('diagrams.original')}</Button>
          <Button kind="secondary" small data-testid="diagram-keep" onClick={() => editor.keepArranged()}>{t('diagrams.keep')}</Button>
        </Banner>
      )}
      {news && (
        <Banner icon="file-pen" text={news.ids.length > 1 ? t('diagrams.changed_outside', { n: news.ids.length }) : news.ids.length && state.doc ? t('diagrams.changed_name', { name: namesOf(state.doc, news.ids) }) : t('diagrams.removed_outside')}>
          {news.ids.length > 0 && <Button kind="ghost" small onClick={show}>{t('diagrams.show')}</Button>}
          <Button kind="ghost" small data-testid="diagram-undo-news" onClick={() => editor.undoNews()}>{t('diagrams.undo')}</Button>
          <IconButton icon="x" size={26} tip={t('common.close')} onClick={() => editor.dropNews()} />
        </Banner>
      )}
      {tool === 'connect' && <Banner icon="spline" text={t('diagrams.connect_hint')} />}
      {tool === 'note' && <Banner icon="message-square-plus" text={t('diagrams.note_hint')} />}
    </div>
  )
}

const Banner = ({ icon, text, tip, tone, children }: { icon: IconName; text: string; tip?: string | null; tone?: 'err'; children?: ReactNode }) => (
  <div ref={useLeave<HTMLDivElement>()} role={tone ? 'alert' : 'status'} className={styles.banner} data-tone={tone} data-tip={tip ?? undefined}>
    <Icon name={icon} size={14} />
    <span>{text}</span>
    {children}
  </div>
)
