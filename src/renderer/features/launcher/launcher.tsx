import { type KeyboardEvent, useEffect, useLayoutEffect, useMemo, type RefObject, useRef, useState } from 'react'
import type { Permission } from '../../../core/providers'
import type { AgentChoice, AgentInfo } from '../../../shared/agents'
import { type LaunchFacts, type LaunchOrder, type LaunchPlace, leaderMay, type PlannedTask, type Recipient } from '../../../shared/launch'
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
import { goTo, type LaunchSource as Source, type Page, useRoot } from '../../lib/nav'
import { currentPrefs } from '../../lib/prefs'
import { agentOf, offered, permissionHint, PERMISSION_ICONS, permissionsFor, permissionText, signedOut, startChoice, useAgents } from '../agents/agents'
import { SignIn } from '../agents/run_dialog'
import { Attachments, useAttach } from '../chat/attachments'
import { messageOf } from '../chat/message'
import { addFiles, type Draft, putBack, setDraft, takeDraft, useDraft } from '../chat/drafts'
import { useSuggestions } from '../chat/suggest'
import { useCrews } from '../crews/crews'
import { VoiceButton } from '../voice/voice_button'
import styles from './launcher.module.css'
import { firstPlace, firstWho, titleOf, type Who } from './order'
import { FromIssue, FromPlan } from './sources'
import { Where } from './where'
import { WhoWorks } from './who'

/** What was known of a project when the window was last open: it is there in the first frame. */
const lastFacts = new Map<string, LaunchFacts>()
/** What the unsent brief of a project was made from. */
const sources = new Map<string, Source | null>()

/** Writes a task and gives it to an agent, several, or a crew. The brief stays until it is started, whatever happens meanwhile. */
export default function Launcher(props: OverlayProps<'launcher'>) {
  const here = useRoot()
  const root = props.root ?? here
  return root && <Window key={root} {...props} root={root} />
}

function Window({ root, onClose, ...options }: OverlayProps<'launcher'> & { root: string }) {
  const { stay } = options
  const prefill = options.source?.text ?? options.prefill
  const list = useAgents()
  const crews = useCrews(root)
  const agents = useMemo(() => (list ? offered(list) : []), [list])
  const [chosen, setWho] = useState<Who | null>(null)
  const [choices, setChoices] = useState<Readonly<Record<string, Pick<AgentChoice, 'model' | 'effort'>>>>({})
  const [access, setAccess] = useState<Permission>(() => (currentPrefs().access === 'inherit' ? 'auto' : currentPrefs().access))
  const [plain, setPlain] = useState(options.session ?? false)
  const [place, setPlace] = useState<LaunchPlace>(() => firstPlace(options, root, currentPrefs()))
  const [facts, setFacts] = useState(() => lastFacts.get(root))
  const [planned, setPlanned] = useState<PlannedTask[]>([])
  const [signing, setSigning] = useState<AgentInfo | null>(null)
  /** What was sent and is being started: it is out of the draft, so nothing can start it twice. */
  const [sent, setSent] = useState<Draft & { plans: boolean } | null>(null)
  const open = useRef(true)
  const brief = useRef<HTMLTextAreaElement>(null)

  const who = chosen ?? firstWho(options, currentPrefs().launch_with, { agents: agents.map(({ id }) => id), crews: (crews ?? []).map(({ id }) => id), usual: list?.default_agent ?? '' })
  const crew = who.crew === null ? undefined : crews?.find(({ id }) => id === who.crew)
  const first = agentOf(list, crew ? crew.leader.agent : (who.agents[0] ?? ''))
  const several = who.agents.length > 1

  // A text that was brought along is a draft of its own: what the user was writing stays.
  const id = prefill === undefined ? 'new' : 'new-from'
  const key: Recipient = { root, id, agent: first?.id ?? 'claude_code', cwd: place.kind === 'tree' ? place.path : undefined }
  const draft = useDraft(key)
  const { text, files } = sent ?? draft
  const [source, setSource] = useState(() => options.source ?? (prefill === undefined ? (sources.get(root) ?? null) : null))
  const from = (next: Source | null): void => {
    setSource(next)
    if (prefill === undefined) sources.set(root, next)
  }

  useLayoutEffect(() => {
    if (prefill !== undefined) setDraft(key, { text: prefill, files: [], reply: null })
    // Only as it opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  useEffect(() => {
    open.current = true
    void api.launch.facts(root).then((now) => {
      lastFacts.set(root, now)
      if (open.current) setFacts(now)
    }, () => {})
    void api.launch.planned(root).then((tasks) => open.current && setPlanned(tasks), () => {})
    return () => {
      open.current = false
    }
  }, [root])

  const where: LaunchPlace = facts && !facts.git && place.kind !== 'machine' ? { kind: 'here' } : several ? (place.kind === 'new' ? place : { kind: 'new', base: null }) : place
  const choiceOf = (agent: AgentInfo): AgentChoice => ({ ...startChoice(agent), ...choices[agent.id], permission: access })
  const onChoice = (of: string, { agent, model, effort, permission }: AgentChoice): void => {
    setChoices({ ...choices, [agent]: { model, effort } })
    if (agent !== of) setWho({ agents: who.agents.map((one) => (one === of ? agent : one)), crew: null })
    else setAccess(permission)
  }
  const canStart = sent === null && first !== undefined && (plain || text.trim() !== '' || files.length > 0) && (where.kind !== 'machine' || where.folder.trim() !== '')

  /** Whoever works on it plans it first; every agent of the plan then gets a worktree of its own. */
  const canPlan = facts?.git === true && !plain && (where.kind === 'here' || where.kind === 'new')

  /** Takes the brief and hands it on. It comes back when that fails; the page it leads to opens unless the user is elsewhere by then, or stays (`next`) to write another one. */
  const send = async (plans: boolean, next: boolean, hand: (order: LaunchOrder) => Promise<{ root: string; page: Page }>): Promise<void> => {
    if (!canStart) return
    const taken = takeDraft(key)
    setSent({ ...taken, plans })
    const prompt = messageOf(taken.text, taken.files, null)
    const order: LaunchOrder = {
      title: source?.title || titleOf(taken.text) || (plain ? t('session.title', { agent: first.name }) : titleOf(prompt)), prompt, plain: plain && !crew,
      agents: who.agents.flatMap((one) => agentOf(list, one) ?? []).map(choiceOf), crew: who.crew, access, place: where,
      task: source?.kind === 'task' ? source.id : null, link: source?.url ?? null
    }
    try {
      const { root: at, page } = await hand(order)
      if (prefill === undefined) sources.delete(root)
      // Whoever closed the window meanwhile looks at something else now.
      if (!open.current) return
      if (next) {
        setSent(null)
        from(null)
        if (place.kind === 'pull') setPlace({ kind: 'new', base: null })
      } else onClose()
      if (stay || next) toast({ title: t(plans ? 'launch.planning' : 'launch.started', { title: order.title }), tone: 'ok', actions: [{ label: t('launch.show'), run: () => goTo(page, at) }] })
      else goTo(page, at)
    } catch (error) {
      putBack(key, taken)
      if (open.current) setSent(null)
      toast({ title: t('launch.failed'), detail: (error as Error).message, tone: 'err' })
    }
  }
  const start = (next = false): Promise<void> => send(false, next, async (order) => {
    const { root: at, runs } = await api.launch.start(root, order)
    if (where.kind === 'machine') localStorage.setItem(`folder on ${where.id}`, where.folder)
    return { root: at, page: { place: 'task', run: runs[0]! } }
  })
  const plan = (): Promise<void> => send(true, false, async (order) => {
    const { leader } = crew ?? {}
    const by = leader ? { agent: leader.agent, model: leader.model, effort: leader.effort, permission: leaderMay(leader.permission, access) } : order.agents[0]!
    const id = await api.missions.create(root, order.prompt, by, where.kind === 'new' ? where.base : null)
    void api.launch.handedOver(root, order)
    return { root, page: { place: 'mission', id } }
  })

  const take = (next: Source, task?: PlannedTask): void => {
    // Only what the last choice wrote gives way; the user's own words stay above.
    const own = source && text.startsWith(source.text) ? text.slice(source.text.length).trim() : text.trim()
    setDraft(key, { text: [next.text, own].filter(Boolean).join('\n\n') })
    from(next)
    if (task?.crew && crews?.some(({ id: one }) => one === task.crew)) setWho({ agents: [], crew: task.crew })
    else if (task?.agent && agents.some(({ id: one }) => one === task.agent!.agent)) onChoiceOnly(task.agent)
    if (next.place) setPlace(next.place)
    else if (place.kind === 'pull') setPlace({ kind: 'new', base: null })
  }
  const onChoiceOnly = ({ agent, model, effort }: AgentChoice): void => {
    setChoices({ ...choices, [agent]: { model, effort } })
    setWho({ agents: [agent], crew: null })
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
  const out = who.agents.flatMap((one) => agentOf(list, one) ?? []).find(signedOut) ?? (crew && first && signedOut(first) ? first : undefined)
  const note = crew ? null : several ? t('launch.side_by_side', { n: who.agents.length }) : first && !first.permissions.includes(access) && access !== 'cli' ? permissionHint(first, access) : null

  return (
    <Dialog name={t(plain ? 'session.new' : 'task.new')} width={680} top={128} onClose={onClose} className={styles.dialog} keep={sent !== null}>
      <div className={styles.window} data-testid="launcher" onKeyDown={onKeyDown}>
        <Brief box={brief} to={key} plain={plain} text={text} files={files} busy={sent !== null} />
        <div className={styles.tools}>
          <Attach to={key} />
          <VoiceButton field={brief} />
          {source ? (
            <Chip icon={source.kind === 'task' ? 'list-checks' : source.kind === 'pull' ? 'git-pull-request' : 'circle-dot'} className={styles.source} tip={t('launch.let_go')} aria-label={`${source.label} ${source.title}. ${t('launch.let_go')}`} onClick={letGo}>
              <span className="cut">{[source.label, source.title].filter(Boolean).join(' ')}</span><Icon name="x" size={12} />
            </Chip>
          ) : (
            <>
              {planned.length > 0 && <FromPlan tasks={planned} onPick={take} />}
              <FromIssue root={root} onPick={take} />
            </>
          )}
          <span className="grow" />
          {!crew && <button type="button" className={styles.option} aria-pressed={plain} data-tip={t('launch.plain_hint')} onClick={() => setPlain(!plain)}><Icon name="square-terminal" size={14} />{t('launch.plain')}</button>}
        </div>
        {list && <WhoWorks agents={agents} crews={plain ? [] : (crews ?? [])} value={who} onChange={setWho} choiceOf={choiceOf} onChoice={onChoice} />}
        <div className={styles.note} role="status">
          {out ? <><span>{t('picker.signed_out', { agent: out.name })}</span><Button small onClick={() => setSigning(out)}>{t('login.sign_in')}</Button></> : note && <span>{note}</span>}
        </div>
        <footer className={styles.foot}>
          <Where root={root} facts={facts} value={where} onChange={setPlace} several={several} />
          <Select<Permission>
            bare name={t('launch.may')} value={access} onChange={setAccess} className={styles.may}
            options={permissionsFor(false).map((one) => ({ value: one, label: permissionText(one), hint: permissionHint(first, one), icon: PERMISSION_ICONS[one] }))}
          />
          <span className="grow" />
          {canPlan && <Button disabled={!canStart} aria-busy={sent?.plans} tip={t('launch.plan_hint')} data-testid="plan-first" onClick={() => void plan()}>{t('launch.plan_first')}</Button>}
          <Button kind="primary" disabled={!canStart} aria-busy={sent !== null && !sent.plans} tip={t('launch.and_next', { keys: MAC ? '⌘ ⇧ ↵' : 'Ctrl ⇧ ↵' })} data-testid="start" onClick={() => void start()}>
            {t(sent && !sent.plans ? (where.kind === 'pull' ? 'launch.fetching' : 'launch.starting') : several ? 'launch.start_n' : plain && !crew ? 'session.start' : 'task.start', { n: who.agents.length })}
            {!sent && <Kbd>{MAC ? '⌘ ↵' : 'Ctrl ↵'}</Kbd>}
          </Button>
        </footer>
      </div>
      {signing && <SignIn agent={signing.id} onClose={() => setSigning(null)} />}
    </Dialog>
  )
}

/** The text and what goes with it. `@` finds files of the folder it will run in, `/` the commands and skills of the agent. */
function Brief({ box, to, plain, text, files, busy }: { box: RefObject<HTMLTextAreaElement | null>; to: Recipient; plain: boolean; text: string; files: readonly string[]; busy: boolean }) {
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
        ref={box} autoFocus className={styles.text} value={text} readOnly={busy} data-testid="brief" aria-label={t(plain ? 'session.placeholder' : 'launch.placeholder')} placeholder={t(plain ? 'session.placeholder' : 'launch.placeholder')}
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
