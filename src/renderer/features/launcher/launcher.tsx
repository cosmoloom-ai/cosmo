import { type KeyboardEvent, useEffect, useLayoutEffect, useMemo, type RefObject, useRef, useState } from 'react'
import type { Permission } from '../../../core/providers'
import type { AgentChoice, AgentInfo } from '../../../shared/agents'
import type { LaunchFacts, LaunchOrder, LaunchPlace, Recipient } from '../../../shared/launch'
import type { OverlayProps } from '../../app/overlays'
import { Button, IconButton } from '../../kit/button'
import { Dialog } from '../../kit/dialog'
import { Icon } from '../../kit/icon'
import { Select } from '../../kit/menu'
import { Chip, Kbd } from '../../kit/text'
import { toast } from '../../kit/toasts'
import { MAC } from '../../lib/commands'
import { t } from '../../lib/i18n'
import { api } from '../../lib/ipc'
import { goTo, type LaunchSource as Source, useRoot } from '../../lib/nav'
import { currentPrefs } from '../../lib/prefs'
import { agentOf, offered, permissionHint, PERMISSION_ICONS, PERMISSIONS, permissionText, signedOut, startChoice, useAgents } from '../agents/agents'
import { SignIn } from '../agents/run_dialog'
import { Attachments, useAttach } from '../chat/attachments'
import { Cards } from '../chat/cards'
import { messageOf } from '../chat/message'
import { addFiles, type Draft, putBack, setDraft, takeDraft, useDraft } from '../chat/drafts'
import { useSuggestions } from '../chat/suggest'
import { TeamPicker } from '../teams/team_picker'
import { VoiceButton } from '../voice/voice_button'
import styles from './launcher.module.css'
import { firstPlace, firstWho, titleOf } from './order'
import { FromIssue } from './sources'
import { Where } from './where'
import { WhoWorks } from './who'

/** What was known of a project when the window was last open: it is there in the first frame. */
const lastFacts = new Map<string, LaunchFacts>()
/** What the unsent brief of a project was made from. */
const sources = new Map<string, Source | null>()

/** Writes a task and gives it to an agent, or to several. The brief stays until it is started, whatever happens meanwhile. */
export default function Launcher(props: OverlayProps<'launcher'>) {
  const here = useRoot()
  const root = props.root ?? here
  return root && <Window key={root} {...props} root={root} />
}

/** What these agents may do as the settings say; where those leave it to the agent, or differ, what the last task began with. */
function usualAccess(agents: readonly AgentInfo[], last: Permission): Permission {
  const [set = 'cli', ...others] = new Set(agents.map(({ defaults }) => defaults.permission))
  if (set !== 'cli' && set !== 'inherit' && others.length === 0) return set
  return last === 'inherit' ? 'auto' : last
}

function Window({ root, onClose, ...options }: OverlayProps<'launcher'> & { root: string }) {
  const { stay } = options
  const prefill = options.source?.text ?? options.prefill ?? (options.card && '')
  const list = useAgents()
  const agents = useMemo(() => (list ? offered(list) : []), [list])
  const [chosen, setWho] = useState<readonly string[] | null>(null)
  const [choices, setChoices] = useState<Readonly<Record<string, Pick<AgentChoice, 'model' | 'effort'>>>>({})
  const [may, setMay] = useState<Permission | null>(null)
  /** Not kept for the next task: dividing costs more, so it is chosen each time. */
  const [team, setTeam] = useState<string | null>(null)
  const [place, setPlace] = useState<LaunchPlace>(() => firstPlace(options, root, currentPrefs()))
  const [facts, setFacts] = useState(() => lastFacts.get(root))
  const [signing, setSigning] = useState<AgentInfo | null>(null)
  /** What was sent and is being started: it is out of the draft, so nothing can start it twice. */
  const [sent, setSent] = useState<Draft | null>(null)
  const open = useRef(true)
  const brief = useRef<HTMLTextAreaElement>(null)

  const who = chosen ?? firstWho(options, currentPrefs().launch_with, { agents: agents.map(({ id }) => id), usual: list?.default_agent ?? '' })
  const first = agentOf(list, who[0] ?? '')
  const several = who.length > 1
  const access = may ?? usualAccess(who.flatMap((one) => agentOf(list, one) ?? []), currentPrefs().access)

  // A text that was brought along is a draft of its own: what the user was writing stays.
  const id = prefill === undefined ? 'new' : 'new-from'
  const key: Recipient = { root, id, agent: first?.id ?? 'claude_code', cwd: place.kind === 'tree' ? place.path : undefined }
  const draft = useDraft(key)
  const { text, files, cards } = sent ?? draft
  const [source, setSource] = useState(() => options.source ?? (prefill === undefined ? (sources.get(root) ?? null) : null))
  const from = (next: Source | null): void => {
    setSource(next)
    if (prefill === undefined) sources.set(root, next)
  }

  useLayoutEffect(() => {
    if (prefill !== undefined) setDraft(key, { text: prefill, files: [], reply: null, cards: options.card ? [options.card] : [] })
    // Only as it opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  useEffect(() => {
    open.current = true
    void api.launch.facts(root).then((now) => {
      lastFacts.set(root, now)
      if (open.current) setFacts(now)
    }, () => {})
    return () => {
      open.current = false
    }
  }, [root])

  const where: LaunchPlace = facts && !facts.git && place.kind !== 'machine' ? { kind: 'here' } : several ? (place.kind === 'new' ? place : { kind: 'new', base: null }) : place
  const choiceOf = (agent: AgentInfo): AgentChoice => ({ ...startChoice(agent), ...choices[agent.id], permission: access })
  const onChoice = (of: string, { agent, model, effort, permission }: AgentChoice): void => {
    setChoices({ ...choices, [agent]: { model, effort } })
    if (agent !== of) setWho(who.map((one) => (one === of ? agent : one)))
    else if (permission !== access) setMay(permission)
  }
  const canStart = sent === null && first !== undefined && (text.trim() !== '' || files.length + cards.length > 0) && (where.kind !== 'machine' || where.folder.trim() !== '')

  /** Takes the brief and starts it. It comes back when that fails; its page opens unless the user is elsewhere by then, or stays (`next`) to write another one. */
  const start = async (next = false): Promise<void> => {
    if (!canStart) return
    const taken = takeDraft(key)
    setSent(taken)
    const prompt = messageOf(taken.text, taken.files, null, taken.cards)
    const order: LaunchOrder = {
      title: source?.title || titleOf(taken.text) || taken.cards[0]?.title || titleOf(prompt), prompt, agents: who.flatMap((one) => agentOf(list, one) ?? []).map(choiceOf), access, team: several ? null : team, place: where,
      link: source?.url ?? null
    }
    try {
      const { root: at, runs } = await api.launch.start(root, order)
      const page = { place: 'task', run: runs[0]! } as const
      if (where.kind === 'machine') localStorage.setItem(`folder on ${where.id}`, where.folder)
      if (prefill === undefined) sources.delete(root)
      // Whoever closed the window meanwhile looks at something else now.
      if (!open.current) return
      if (next) {
        setSent(null)
        from(null)
        if (place.kind === 'pull') setPlace({ kind: 'new', base: null })
      } else onClose()
      if (stay || next) toast({ title: t('launch.started', { title: order.title }), tone: 'ok', actions: [{ label: t('launch.show'), run: () => goTo(page, at) }] })
      else goTo(page, at)
    } catch (error) {
      putBack(key, taken)
      if (open.current) setSent(null)
      toast({ title: t('launch.failed'), detail: (error as Error).message, tone: 'err' })
    }
  }
  const take = (next: Source): void => {
    // Only what the last choice wrote gives way; the user's own words stay above.
    const own = source && text.startsWith(source.text) ? text.slice(source.text.length).trim() : text.trim()
    setDraft(key, { text: [next.text, own].filter(Boolean).join('\n\n') })
    from(next)
    if (next.place) setPlace(next.place)
    else if (place.kind === 'pull') setPlace({ kind: 'new', base: null })
  }
  const letGo = (): void => {
    if (source && text.trim() === source.text.trim()) setDraft(key, { text: '' })
    if (place.kind === 'pull') setPlace({ kind: 'new', base: null })
    from(null)
  }

  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key !== 'Enter' || !(MAC ? event.metaKey : event.ctrlKey) || event.nativeEvent.isComposing || event.repeat || (event.target as Element).closest('[popover]')) return
    event.preventDefault()
    void start(event.shiftKey)
  }
  const out = who.flatMap((one) => agentOf(list, one) ?? []).find(signedOut)
  const note = several ? t('launch.side_by_side', { n: who.length }) : first && !first.permissions.includes(access) && access !== 'cli' ? permissionHint(first, access) : null

  return (
    <Dialog name={t('task.new')} width={680} top={128} onClose={onClose} className={styles.dialog} keep={sent !== null}>
      <div className={styles.window} data-testid="launcher" onKeyDown={onKeyDown}>
        <Brief box={brief} to={key} text={text} files={files} busy={sent !== null} />
        {cards.length > 0 && <div className={styles.cards}><Cards session={key} cards={cards} onChange={(next) => setDraft(key, { cards: next })} /></div>}
        <div className={styles.tools}>
          <Attach to={key} />
          <VoiceButton field={brief} />
          {source ? (
            <Chip icon={source.kind === 'pull' ? 'git-pull-request' : 'circle-dot'} className={styles.source} tip={t('launch.let_go')} aria-label={`${source.label} ${source.title}. ${t('launch.let_go')}`} onClick={letGo}>
              <span className="cut">{[source.label, source.title].filter(Boolean).join(' ')}</span><Icon name="x" size={12} />
            </Chip>
          ) : (
            <FromIssue root={root} onPick={take} />
          )}
        </div>
        {list && <WhoWorks agents={agents} value={who} onChange={setWho} choiceOf={choiceOf} onChoice={onChoice} />}
        <div className={styles.note} role="status">
          {out ? <><span>{t('picker.signed_out', { agent: out.name })}</span><Button small onClick={() => setSigning(out)}>{t('login.sign_in')}</Button></> : note && <span>{note}</span>}
        </div>
        <footer className={styles.foot}>
          <Where root={root} facts={facts} value={where} onChange={setPlace} several={several} />
          <Select<Permission>
            bare name={t('launch.may')} value={access} onChange={setMay} className={styles.may}
            options={PERMISSIONS.map((one) => ({ value: one, label: permissionText(one), hint: permissionHint(first, one), icon: PERMISSION_ICONS[one] }))}
          />
          {!several && <TeamPicker className={styles.option} value={team} onChange={setTeam} />}
          <span className="grow" />
          <Button kind="primary" disabled={!canStart} aria-busy={sent !== null} tip={t('launch.and_next', { keys: MAC ? '⌘ ⇧ ↵' : 'Ctrl ⇧ ↵' })} data-testid="start" onClick={() => void start()}>
            {t(sent ? (where.kind === 'pull' ? 'launch.fetching' : 'launch.starting') : several ? 'launch.start_n' : 'task.start', { n: who.length })}
            {!sent && <Kbd>{MAC ? '⌘ ↵' : 'Ctrl ↵'}</Kbd>}
          </Button>
        </footer>
      </div>
      {signing && <SignIn agent={signing.id} onClose={() => setSigning(null)} />}
    </Dialog>
  )
}

/** The text and what goes with it. `@` finds files of the folder it will run in, `/` the commands and skills of the agent. */
function Brief({ box, to, text, files, busy }: { box: RefObject<HTMLTextAreaElement | null>; to: Recipient; text: string; files: readonly string[]; busy: boolean }) {
  const [cursor, setCursor] = useState(0)
  const place = useRef<number | null>(null)
  const { onPaste, drop } = useAttach(to, (paths) => addFiles(to, paths))
  const suggestions = useSuggestions({ ...to, id: `${to.agent} ${to.cwd ?? ''}` }, text, cursor, (next, at) => {
    setDraft(to, { text: next })
    place.current = at
    setCursor(at)
  })
  // The cursor goes where a taken suggestion ends, once the box holds the new text.
  useLayoutEffect(() => {
    if (place.current === null) return
    box.current?.setSelectionRange(place.current, place.current)
    place.current = null
  })
  // Writing goes on where it stopped.
  useEffect(() => box.current?.setSelectionRange(box.current.value.length, box.current.value.length), [])
  return (
    <div className={styles.brief} {...drop}>
      <textarea
        ref={box} autoFocus className={styles.text} value={text} readOnly={busy} data-testid="brief" aria-label={t('launch.placeholder')} placeholder={t('launch.placeholder')}
        onChange={(event) => setDraft(to, { text: event.target.value })} onSelect={(event) => setCursor(event.currentTarget.selectionEnd)} onKeyDown={(event) => void suggestions.onKey(event)} onPaste={onPaste}
      />
      {suggestions.list}
      {files.length > 0 && <Attachments session={to} files={files} onChange={(next) => setDraft(to, { files: next })} />}
    </div>
  )
}

const Attach = ({ to }: { to: Recipient }) => {
  const { choose } = useAttach(to, (paths) => addFiles(to, paths))
  return <IconButton icon="plus" tip={t('chat.attach')} onClick={choose} />
}
