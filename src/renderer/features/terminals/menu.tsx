import { type ReactNode, useEffect, useState } from 'react'
import type { QuickCommand } from '../../../core/term_settings'
import { FLOATING, type TerminalKey } from '../../../shared/terminals'
import { MenuItem, MenuLine, SubMenu } from '../../kit/menu'
import { attempt, toast } from '../../kit/toasts'
import { MAC, useKeys } from '../../lib/commands'
import { t } from '../../lib/i18n'
import { api } from '../../lib/ipc'
import { SendMenus } from '../work/send_menus'
import { openLink, quote } from './go'
import type { Screen } from './view/screen'

/** "Copy context" takes this many lines from the end. */
const CONTEXT_LINES = 400
const MOST_COMMANDS = 12
const key = (letter: string): string => (MAC ? `⌘${letter}` : `Ctrl ⇧ ${letter}`)
export const copyText = (text: string): void => void navigator.clipboard.writeText(text).then(() => toast({ title: t('term.copied'), tone: 'ok', stay: 1500 }))

/** What a link is, by how it looks. */
export function LinkItems({ at, link }: { at: TerminalKey; link: string }) {
  const kind = /^[a-z][\w+.-]*:\/\//i.test(link) && !link.startsWith('file:') ? 'link' : /^[\da-f]{8}-[\da-f-]{27}$/i.test(link) ? 'session' : 'file'
  return (
    <>
      <MenuItem icon={kind === 'link' ? 'external-link' : kind === 'file' ? 'file-code' : 'bot'} hint={link.length > 60 ? `${link.slice(0, 60)}…` : link} onClick={() => void openLink(at, link)}>{t(`term.open_${kind}`)}</MenuItem>
      <MenuItem icon="link" onClick={() => copyText(link)}>{t(kind === 'link' ? 'term.copy_link' : kind === 'file' ? 'term.copy_path' : 'term.copy_id')}</MenuItem>
    </>
  )
}

interface MenuProps {
  at: TerminalKey
  screen: Screen
  /** Right-clicks go to its program. */
  toProgram: boolean
  onToProgram: (on: boolean) => void
  onPaste: () => void
  onFind: () => void
  /** What the page adds: splits, names, closing. */
  children?: ReactNode
}

/** Everything that can be done with a terminal, at the pointer. */
export function TerminalMenu({ at, screen, toProgram, onToProgram, onPaste, onFind, children }: MenuProps) {
  const [selection] = useState(() => screen.terminal.getSelection())
  const [link] = useState(() => screen.link)
  const copyKeys = useKeys('terminal.copyMode')
  const clear = async (): Promise<void> => void (await api.terminals.clear(at))
  const edit = async (): Promise<void> => {
    if (!(await api.terminals.editScrollback(at))) toast({ title: t('term.opened_outside') })
  }
  return (
    <>
      {link && <><LinkItems at={at} link={link} /><MenuLine /></>}
      <MenuItem icon="copy" trail={key('C')} disabled={!selection} onClick={() => screen.copy(true)}>{t('term.copy')}</MenuItem>
      <MenuItem icon="clipboard-paste" trail={key('V')} onClick={onPaste}>{t('term.paste')}</MenuItem>
      <MenuItem icon="text-cursor" trail={key('A')} onClick={() => screen.terminal.selectAll()}>{t('term.select_all')}</MenuItem>
      <MenuItem icon="search" trail={key('F')} onClick={onFind}>{t('term.find')}</MenuItem>
      {selection && at.root !== FLOATING && <><MenuLine /><SendMenus root={at.root} text={quote(selection)} /></>}
      <MenuLine />
      <QuickMenu at={at} />
      <PluginMenu at={at} selection={selection} />
      <MenuItem icon="eraser" onClick={() => void attempt(clear)}>{t('term.clear')}</MenuItem>
      <SubMenu icon="ellipsis" label={t('term.more')}>
        <MenuItem icon="keyboard" trail={copyKeys} onClick={() => screen.toggleCopyMode()}>{t('term.copy_mode')}</MenuItem>
        <MenuItem icon="scroll-text" onClick={() => void attempt(async () => copyText((await api.terminals.lines(at, CONTEXT_LINES)).join('\n').trimEnd()))}>{t('term.copy_context')}</MenuItem>
        <MenuItem icon="file-pen" onClick={() => void attempt(edit)}>{t('term.edit_scrollback')}</MenuItem>
        <MenuLine />
        <MenuItem icon="mouse-pointer-click" checked={toProgram} onClick={() => onToProgram(!toProgram)}>{t('term.send_right_clicks')}</MenuItem>
        <MenuItem icon="rotate-ccw" onClick={() => void attempt(() => api.terminals.reset(at))}>{t('term.reset')}</MenuItem>
      </SubMenu>
      {children && <><MenuLine />{children}</>}
    </>
  )
}

/** The user's saved commands and those of the project. */
export function useQuickCommands(root: string): readonly QuickCommand[] | null {
  const [commands, setCommands] = useState<readonly QuickCommand[] | null>(null)
  useEffect(() => void api.terminals.quickCommands(root).then(({ own, project }) => setCommands([...project, ...own].slice(0, MOST_COMMANDS)), () => setCommands([])), [root])
  return commands
}

function QuickMenu({ at }: { at: TerminalKey }) {
  const commands = useQuickCommands(at.root)
  if (!commands?.length) return null
  return <SubMenu icon="zap" label={t('term.quick_commands')}><QuickItems commands={commands} onPick={(command) => void attempt(() => api.terminals.quick(at.root, command, at.id))} /></SubMenu>
}

export const QuickItems = ({ commands, onPick }: { commands: readonly QuickCommand[]; onPick: (command: QuickCommand) => void }) => commands.map((command, i) => (
  <MenuItem key={i} icon="zap" hint={command.label.trim() ? command.command : undefined} onClick={() => onPick(command)}>{command.label.trim() || command.command}</MenuItem>
))

function PluginMenu({ at, selection }: { at: TerminalKey; selection: string }) {
  const [actions, setActions] = useState<readonly { id: string; title: string }[]>([])
  useEffect(() => void api.terminals.pluginActions(selection !== '').then(setActions, () => {}), [selection])
  if (!actions.length) return null
  return (
    <SubMenu icon="puzzle" label={t('term.plugins')}>
      {actions.slice(0, MOST_COMMANDS).map(({ id, title }) => <MenuItem key={id} onClick={() => void attempt(() => api.terminals.runPlugin(at, id, selection))}>{title}</MenuItem>)}
    </SubMenu>
  )
}
