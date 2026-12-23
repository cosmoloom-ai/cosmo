import { flat, whoWaits, type Work } from '../../../shared/work'
import { useTopDialog } from '../../kit/dialog'
import { Icon, type IconName } from '../../kit/icon'
import { AgentGlyph } from '../../kit/status'
import { t } from '../../lib/i18n'
import { openOverlay, usePage } from '../../lib/nav'
import { useFloatingShown } from '../terminals/floating'
import { openWork, useWork } from '../work/work'
import styles from './pet.module.css'

type Mood = 'waiting' | 'running' | 'review' | 'idle'

/** The drawings, one colour each and all on the same grid of 80 × 80, by name. */
const LAYERS = Object.fromEntries(Object.entries(import.meta.glob<string>('../../../../resources/assets/pet/*.svg', { query: '?raw', import: 'default', eager: true })).map(([path, svg]) => [
  path.slice(path.lastIndexOf('/') + 1, -'.svg'.length), svg.replace(/^<svg[^>]*>|<\/svg>\s*$/g, '').replaceAll('#000', 'currentColor')
]))
const FACES: Record<Mood, [face: string, shine: string | null]> = { idle: ['face-open', 'shine-open'], running: ['face-look', 'shine-look'], waiting: ['face-worry', 'shine-open'], review: ['face-happy', null] }

/** Who needs the user: one that asks, else one that failed or got stuck and was not looked at yet. */
const whoNeeds = (work: readonly Work[]): Work | undefined => whoWaits(work)[0] ?? flat(work).find(({ status, group }) => status === 'error' && group !== 'earlier')

const moodOf = (work: readonly Work[]): Mood =>
  whoNeeds(work) ? 'waiting' : work.some(({ status }) => status === 'working') ? 'running' : work.some(({ status }) => status === 'unseen') ? 'review' : 'idle'

/** What it says over its shoulder. */
const SIGNS: Record<Mood, IconName | null> = { idle: null, running: 'ellipsis', waiting: 'message-circle-question-mark', review: 'check' }

/** What it wears: the logo of the agent whose task is open, or a terminal while one is in front. */
function useHat(work: readonly Work[]): { agent: string } | 'terminal' | null {
  const page = usePage()
  const floats = useFloatingShown()
  if (floats || page.place === 'terminals') return 'terminal'
  const agent = page.place === 'task' ? flat(work).find(({ id }) => id === page.run)?.agent : undefined
  return agent ? { agent } : null
}

/**
 * A small planet that feels what the agents do: it worries when one waits for the user, hops while they work, is glad when one is done
 * and falls asleep after a while without anything to do. A press goes to the one that waits, else to the search.
 */
export function Pet() {
  const work = useWork() ?? []
  const covered = useTopDialog() !== undefined
  const mood = moodOf(work)
  const [face, shine] = FACES[mood]
  const hat = useHat(work)
  const sign = SIGNS[mood]
  const go = (): void => {
    const needy = whoNeeds(work)
    if (needy) openWork(needy)
    else openOverlay('palette', {})
  }
  return (
    <button type="button" className={styles.pet} data-mood={mood} data-covered={covered || undefined} data-testid="pet" data-tip={t(`pet.${mood}`)} aria-label={t(`pet.${mood}`)} onClick={go}>
      {/* Each mood begins its movements anew. */}
      <svg key={mood} width="60" height="60" viewBox="0 4 80 74" aria-hidden>
        <ellipse className={styles.shadow} cx="40" cy="72" rx="15" ry="2.4" />
        <g className={styles.body}>
          <Layer name="ring-back" className={styles.ring} />
          <circle r="3.2" className={styles.moonBack} />
          <Layer name="body" className={styles.planet} />
          <Layer name="shade" className={styles.shade} />
          <Layer name="ring-front" className={styles.ring} />
          <circle r="3.2" className={styles.moon} />
          <Layer name="cheeks" className={styles.cheeks} />
          <g className={styles.eyes}><Layer name={face} className={styles.ink} />{shine && <Layer name={shine} className={styles.shine} />}</g>
          {mood === 'idle' && <Layer name="face-rest" className={styles.asleep} />}
          <Layer name="face-happy" className={styles.happy} />
          {mood === 'running' && <Layer name="speed" className={styles.speed} />}
          {mood === 'waiting' && <Layer name="sweat" className={styles.sweat} />}
          {mood === 'review' && <><Layer name="sparkles-a" className={styles.sparkle} /><Layer name="sparkles-b" className={styles.sparkleLate} /></>}
        </g>
        {mood === 'idle' && <g className={styles.dream}><path d="M62 22h6l-6 7h6" /><path d="M71 11h4.5l-4.5 5.4h4.5" /></g>}
      </svg>
      {hat && <span className={styles.hat} data-testid="pet-hat">{hat === 'terminal' ? <Icon name="square-terminal" size={12} /> : <AgentGlyph agent={hat.agent} size={13} />}</span>}
      {sign && <span className={styles.sign}><Icon name={sign} size={11} /></span>}
    </button>
  )
}

const Layer = ({ name, className }: { name: string; className?: string }) => <g className={className} fill="currentColor" dangerouslySetInnerHTML={{ __html: LAYERS[name]! }} />
