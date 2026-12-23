import { memo, use, useMemo, useState } from 'react'
import type { ChatItem, DiffHunk } from '../../../core/session/types'
import { Fold } from '../../kit/fold'
import { Icon, type IconName } from '../../kit/icon'
import { Markdown, MarkdownHostContext } from '../../kit/markdown'
import { WorkingDots } from '../../kit/status'
import { t, useLocale } from '../../lib/i18n'
import { type Block, countLines, type Edited, shownSteps, type Step } from './blocks'
import styles from './chat.module.css'

/** What a tool does, by the names agents give their tools. */
const TOOLS: [names: RegExp, icon: IconName, verb: string][] = [
  [/^(bash|shell|exec|execute|local_shell|terminal|powershell|run_|command)/, 'terminal', 'run'],
  [/^(read|view|cat|open|notebookread)/, 'file-text', 'read'],
  [/^(grep|glob|search|find|ls|list|codebase)/, 'search', 'search'],
  [/^(edit|multiedit|write|apply_patch|patch|replace|create|notebookedit|str_replace)/, 'file-pen', 'edit'],
  [/^(web|fetch|browser)/, 'globe', 'web'],
  [/^(task|agent|subagent)$/, 'users', 'agent'],
  [/^skill/, 'sparkles', 'skill']
]
const toolOf = (name: string): [icon: IconName, verb: string] => {
  const found = TOOLS.find(([names]) => names.test(name.toLowerCase()))
  return found ? [found[1], found[2]] : ['wrench', 'tool']
}

/** A path in the session's own folder is told from there. */
const short = (text: string, cwd: string): string => (cwd ? text.replaceAll(`${cwd}/`, '').replaceAll(`${cwd}\\`, '') : text)

/** What a step did, or does, in one line: `Ran` + `npm test`. */
function lineOf(item: ChatItem, cwd: string): { icon: IconName; text: string; detail: string; mono: boolean } {
  switch (item.type) {
    case 'tool_call': {
      const [icon, verb] = toolOf(item.name)
      const known = verb !== 'tool'
      return { icon, text: known ? t(`step.${verb}${item.status === 'running' ? '.now' : ''}`) : item.name, detail: short(item.input, cwd), mono: known && verb !== 'agent' && verb !== 'skill' }
    }
    case 'diff': return { icon: 'file-pen', text: t('step.edit'), detail: short(item.file, cwd), mono: true }
    case 'thinking': return { icon: 'lightbulb', text: t('step.thought'), detail: firstLine(item.text), mono: false }
    case 'plan': return { icon: 'list-checks', text: t('step.plan'), detail: t('chat.plan_progress', { done: item.steps.filter(({ status }) => status === 'completed').length, n: item.steps.length }), mono: false }
    case 'permission_request': return { icon: item.state === 'denied' ? 'ban' : 'shield-check', text: t(`step.${item.state}`), detail: short(firstLine(item.detail), cwd) || item.tool, mono: true }
    case 'agent_text': return { icon: 'message-square', text: '', detail: firstLine(item.text), mono: false }
    default: return { icon: 'info', text: '', detail: 'text' in item ? firstLine(item.text) : '', mono: false }
  }
}
const firstLine = (text: string): string => text.trim().split('\n', 1)[0]!.replace(/^#+ /, '').replaceAll('**', '')

/** `3 min`, `12 s`: how long a turn took. */
export function duration(ms: number): string {
  const seconds = Math.round(ms / 1000)
  if (seconds < 60) return t('time.seconds', { n: Math.max(1, seconds) })
  const minutes = Math.round(seconds / 60)
  return minutes < 60 ? t('time.minutes', { n: minutes }) : t('time.hours', { h: Math.floor(minutes / 60), m: minutes % 60 })
}

interface StepsProps {
  /** The folder the session works in. */
  cwd: string
  block: Extract<Block, { kind: 'steps' }>
  /** The keys of what is unfolded. */
  opened: ReadonlySet<string>
  toggle: (key: string) => void
  onSubagent?: (tool: string, name: string) => void
}

/** The work between two things worth reading, in one line; opened, every step of it. */
export function Steps({ cwd, block: { steps, ms, failed, key }, opened, toggle, onSubagent }: StepsProps) {
  useLocale()
  const open = opened.has(key)
  const shown = useMemo(() => shownSteps(steps), [steps])
  const last = shown.at(-1)!
  const running = ms === null && last.item.type === 'tool_call' && last.item.status === 'running'
  const now = lineOf(last.item, cwd)
  const tools = steps.filter(({ item }) => item.type === 'tool_call').length
  const label = ms === null
    ? <><span className={styles.now}>{now.text}</span> <span className={now.mono ? 'mono' : undefined}>{now.detail}</span></>
    : t((tools || shown.length) === 1 ? 'chat.worked_one' : 'chat.worked', { time: duration(ms), n: tools || shown.length })
  return (
    <div className={styles.steps}>
      <button type="button" className={styles.fold} aria-expanded={open} onClick={() => toggle(key)}>
        {running ? <WorkingDots /> : <Icon name={ms === null ? now.icon : 'check'} size={14} />}
        <span className="cut">{label}</span>
        {failed > 0 && <span className={styles.failed}>{t('chat.failed_steps', { n: failed })}</span>}
        <Icon name="chevron-right" size={13} />
      </button>
      <Fold open={open} className={styles.stepList}>{shown.map((step) => <StepRow key={step.seq} step={step} id={`${key} ${step.seq}`} cwd={cwd} open={opened.has(`${key} ${step.seq}`)} toggle={toggle} onSubagent={onSubagent} />)}</Fold>
    </div>
  )
}

const hasMore = (item: ChatItem): boolean =>
  item.type === 'tool_call' ? Boolean(item.output?.trim()) || item.input.length > 80 : item.type === 'status' ? false : true

interface StepRowProps extends Pick<StepsProps, 'cwd' | 'toggle' | 'onSubagent'> {
  step: Step
  id: string
  open: boolean
}

const StepRow = memo(function StepRow({ step: { item }, id, cwd, open, toggle, onSubagent }: StepRowProps) {
  useLocale()
  const host = use(MarkdownHostContext)
  const { icon, text, detail, mono } = lineOf(item, cwd)
  const more = hasMore(item)
  const failed = item.type === 'tool_call' && item.status === 'error'
  const isAgent = item.type === 'tool_call' && toolOf(item.name)[1] === 'agent'
  return (
    <div className={styles.step} data-failed={failed || undefined}>
      <button type="button" disabled={!more} aria-expanded={more ? open : undefined} onClick={() => toggle(id)}>
        <Icon name={failed ? 'x' : icon} size={13} />
        {text && <span className={styles.verb}>{text}</span>}
        <span className={mono ? `mono ${styles.detail}` : styles.detail}>{detail}</span>
        {item.type === 'diff' && <Counts {...countLines(item.hunks)} />}
      </button>
      {isAgent && onSubagent && <button type="button" className={styles.look} onClick={() => onSubagent(item.id, detail)}>{t('chat.open_subagent')}</button>}
      {item.type === 'diff' && <button type="button" className={styles.look} data-tip={t('step.open_file')} onClick={() => host.open(encodeURI(item.file))}>{t('common.open')}</button>}
      <Fold open={open && more}><StepBody item={item} /></Fold>
    </div>
  )
})

function StepBody({ item }: { item: ChatItem }) {
  switch (item.type) {
    case 'tool_call': return <pre className={styles.output}>{item.input.length > 80 && <b>{item.input}{'\n'}</b>}{item.output}</pre>
    case 'diff': return <DiffCard hunks={item.hunks} />
    case 'plan': return <ul className={styles.plan}>{item.steps.map((step, i) => <PlanLine key={i} step={step} />)}</ul>
    case 'permission_request': return <pre className={styles.output}>{item.detail}</pre>
    case 'thinking': case 'agent_text': return <div className={styles.said}><Markdown text={item.text} /></div>
    default: return null
  }
}

/** A diff in the talk shows this many lines at first: it is there to be glanced at. */
const DIFF_LINES = 60

function DiffCard({ hunks }: { hunks: readonly DiffHunk[] }) {
  const [all, setAll] = useState(false)
  const rows = useMemo(() => hunks.flatMap(({ header, lines }) => [...(header ? [{ kind: 'hunk' as const, text: header }] : []), ...lines]), [hunks])
  return (
    <div className={styles.diff}>
      {(all ? rows : rows.slice(0, DIFF_LINES)).map(({ kind, text }, i) => (kind === 'hunk'
        ? <div key={i} className={styles.hunk}>{text}</div>
        : <div key={i} data-kind={kind}><s>{kind === 'added' ? '+' : kind === 'removed' ? '−' : ''}</s><code>{text}</code></div>))}
      {!all && rows.length > DIFF_LINES && <button type="button" onClick={() => setAll(true)}>{t('chat.more_lines', { n: rows.length - DIFF_LINES })}</button>}
    </div>
  )
}

export const PlanLine = ({ step: { text, status } }: { step: { text: string; status: string } }) => (
  <li data-status={status}><Icon name={status === 'completed' ? 'circle-check' : status === 'in_progress' ? 'circle-dot' : 'circle'} size={14} />{text}</li>
)

export const Counts = ({ added, removed }: { added: number; removed: number }) => <span className={styles.counts}><ins>+{added}</ins> <del>−{removed}</del></span>

/** What a turn changed: opens the changes beside the chat. */
export function EditedFiles({ files, onOpen }: { files: readonly Edited[]; onOpen?: () => void }) {
  const sum = files.reduce((all, { added, removed }) => ({ added: all.added + added, removed: all.removed + removed }), { added: 0, removed: 0 })
  return <button type="button" className={styles.edited} disabled={!onOpen} onClick={onOpen}><Icon name="file-diff" size={14} />{t(files.length === 1 ? 'chat.changed_one' : 'chat.changed', { n: files.length })}<Counts {...sum} /></button>
}
