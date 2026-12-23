import { shownAddress } from '../../../core/browser/address'
import type { SessionKey } from '../../../shared/session'
import { IconButton } from '../../kit/button'
import { Icon, type IconName } from '../../kit/icon'
import { t } from '../../lib/i18n'
import { usePicture } from './attachments'
import styles from './cards.module.css'

/** Something that goes with a message and is more than a file: what the user marked in a page, errors of it. The agent gets `text`, people see the rest. */
export interface DraftCard {
  icon: IconName
  title: string
  detail: string
  /** A picture of it on the disk. */
  picture: string | null
  text: string
}

export function Cards({ session, cards, onChange }: { session: SessionKey; cards: readonly DraftCard[]; onChange: (cards: DraftCard[]) => void }) {
  return (
    <ul className={styles.cards}>
      {cards.map((card, i) => (
        <li key={i}>
          {card.picture ? <Thumbnail session={session} file={card.picture} /> : <span className={styles.lead}><Icon name={card.icon} size={15} /></span>}
          <span className={styles.words}><b className="cut">{card.title}</b><small className="cut">{card.detail}</small></span>
          <IconButton icon="x" size={22} iconSize={11} tip={t('chat.card_remove')} onClick={() => onChange(cards.filter((other) => other !== card))} />
        </li>
      ))}
    </ul>
  )
}

function Thumbnail({ session, file }: { session: SessionKey; file: string }) {
  const url = usePicture(session, file)
  return <span className={styles.lead}>{url ? <img src={url} alt="" /> : <Icon name={url === null ? 'image-off' : 'image'} size={15} />}</span>
}

/** Marks in a page that were sent, each note with its place; or errors of one. */
export interface SaidPage {
  url: string
  notes: { note: string; place: string }[]
  isErrors?: boolean
}

export function SentPages({ pages }: { pages: readonly SaidPage[] }) {
  return pages.map(({ url, notes, isErrors = false }, i) => (
    <div key={i} className={styles.page} data-errors={isErrors || undefined}>
      <small className="cut"><Icon name={isErrors ? 'circle-x' : 'mouse-pointer-click'} size={13} />{shownAddress(url)}</small>
      <ol>{notes.map(({ note, place }, n) => <li key={n}>{note}{place && <code className="cut">{place}</code>}</li>)}</ol>
    </div>
  ))
}
