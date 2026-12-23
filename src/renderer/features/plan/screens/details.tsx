import { useState } from 'react'
import type { ScreenInfo, ScreenNote, ScreensState } from '../../../../shared/screens'
import { pictureUrl } from '../../../../shared/file_url'
import { Button, IconButton } from '../../../kit/button'
import { TextArea } from '../../../kit/field'
import { Icon } from '../../../kit/icon'
import { useLeave } from '../../../kit/leave'
import { SavedArea, SavedField } from '../../../kit/setting'
import { attempt, toast } from '../../../kit/toasts'
import { t } from '../../../lib/i18n'
import { api } from '../../../lib/ipc'
import styles from './details.module.css'
import { makeTask, showScreen } from './screens'

interface DetailsProps {
  root: string
  state: ScreensState
  screen: ScreenInfo
  notes: readonly ScreenNote[]
  /** The one that is chosen, in the list and in the page. */
  note: string | null
  onNote: (id: string | null) => void
  spot: { x: number; y: number; on: string } | null
  onSpot: (spot: null) => void
  onClose: () => void
}

/** Beside a screen: the notes for the agent, the other designs of it, and what was asked for. */
export function Details({ root, state, screen, notes, note, onNote, spot, onSpot, onClose }: DetailsProps) {
  const main = state.screens.find(({ name }) => name === screen.variant_of) ?? screen
  const designs = [main, ...state.screens.filter(({ variant_of }) => variant_of === main.name)]
  const use = (): void => void attempt(async () => {
    showScreen(await api.screens.choose(root, screen.name))
    toast({ title: t('screens.chosen'), tone: 'ok' })
  })
  return (
    <aside ref={useLeave<HTMLElement>()} className={styles.details} aria-label={t('screens.details')}>
      <header><SavedField bare className={styles.title} value={screen.title} aria-label={t('jot.title')} onSave={(title) => title.trim() && void attempt(() => api.screens.edit(root, screen.name, { title: title.trim() }))} /><IconButton icon="x" size={24} tip={t('common.close')} onClick={onClose} /></header>
      {screen !== main && <div className={styles.use}><p>{t('screens.is_variant', { title: main.title })}</p><Button kind="primary" onClick={use}>{t('screens.use')}</Button></div>}

      <section>
        <h3>{t('screens.notes')}</h3>
        {notes.map(({ id, on, text, sent }, n) => (
          <div key={id} className={styles.note} data-on={id === note || undefined} data-sent={sent !== null || undefined} onClick={() => onNote(id)}>
            <span className={styles.number}>{n + 1}</span>
            <div>
              <SavedArea bare rows={1} maxRows={8} value={text} aria-label={t('screens.note')} onSave={(words) => void attempt(() => api.screens.editNote(root, screen.name, id, words))} />
              <small className="cut">{[sent !== null && t('screens.note_sent'), on].filter(Boolean).join(' · ')}</small>
            </div>
            <IconButton icon="x" size={22} tip={t('common.remove')} onClick={() => void attempt(() => api.screens.editNote(root, screen.name, id, ''))} />
          </div>
        ))}
        <NewNote key={spot ? `${spot.x} ${spot.y}` : ''} spot={spot} onSave={(text) => void attempt(() => api.screens.addNote(root, screen.name, spot && { x: spot.x, y: spot.y }, spot?.on ?? '', text)).then(() => onSpot(null))} onDrop={() => onSpot(null)} />
      </section>

      {designs.length > 1 && (
        <section>
          <h3>{t('screens.designs')}</h3>
          <div className={styles.designs}>
            {designs.map((one, at) => (
              <button type="button" key={one.name} aria-pressed={one === screen} onClick={() => showScreen(one.name)}>
                {one.thumb ? <img src={pictureUrl(root, one.thumb, one.updated)} alt="" /> : <span><Icon name="image" /></span>}
                <small>{at === 0 ? t('screens.in_use') : t('screens.design_n', { n: at + 1 })}</small>
              </button>
            ))}
          </div>
        </section>
      )}
      {screen.prompt && <section><h3>{t('screens.prompt')}</h3><p className="selectable">{screen.prompt}</p></section>}
      {screen === main && <footer><Button onClick={() => void makeTask(root, screen)}>{t('screens.to_task')}</Button></footer>}
    </aside>
  )
}

/** A note on the place that was clicked, or on the whole screen. */
function NewNote({ spot, onSave, onDrop }: { spot: DetailsProps['spot']; onSave: (text: string) => void; onDrop: () => void }) {
  const [text, setText] = useState('')
  const save = (): void => {
    if (text.trim()) onSave(text.trim())
    setText('')
  }
  return (
    <div className={styles.new}>
      {spot && <small className="cut">{spot.on || t('screens.this_place')}</small>}
      <TextArea rows={spot ? 2 : 1} maxRows={8} autoFocus={spot !== null} value={text} onChange={setText} onEnter={save} onEscape={spot ? onDrop : undefined} onBlur={save} placeholder={t(spot ? 'screens.note_here' : 'screens.note_whole')} aria-label={t('screens.add_note')} />
    </div>
  )
}
