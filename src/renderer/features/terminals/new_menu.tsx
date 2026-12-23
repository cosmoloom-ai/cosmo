import { useEffect, useState } from 'react'
import type { ShellChoice } from '../../../core/term_settings'
import { FLOATING } from '../../../shared/terminals'
import { flat } from '../../../shared/work'
import { MenuItem, MenuLine, MenuTitle, SubMenu } from '../../kit/menu'
import { AgentGlyph } from '../../kit/status'
import { attempt } from '../../kit/toasts'
import { t } from '../../lib/i18n'
import { api, live, useLive } from '../../lib/ipc'
import { openOverlay } from '../../lib/nav'
import { useWork } from '../work/work'
import { openTerminal, showSession } from './actions'
import { POPPED } from './go'
import { QuickItems, useQuickCommands } from './menu'
import { activate } from './place'

/** What a new terminal can be besides a plain one: another shell, another folder, a command, an agent to watch. */
export function NewMenu({ root }: { root: string }) {
  const [shells, setShells] = useState<readonly ShellChoice[]>([])
  useEffect(() => void api.terminalSettings.choices().then((choices) => setShells(choices.shells.filter(({ available }) => available).map(({ shell }) => shell)), () => {}), [])
  const commands = useQuickCommands(root)
  const quick = async (command: Parameters<typeof api.terminals.quick>[1]): Promise<void> => {
    const id = await attempt(() => api.terminals.quick(root, command, null))
    if (id) activate(root, id)
  }
  const inFolder = async (): Promise<void> => {
    const folder = await attempt(() => api.terminals.chooseFolder(root))
    if (folder) await openTerminal(root, { folder })
  }
  return (
    <>
      <MenuItem icon="terminal" onClick={() => void openTerminal(root)}>{t('term.new')}</MenuItem>
      {shells.length > 1 && (
        <SubMenu icon="square-terminal" label={t('term.new_in_shell')}>
          {shells.map((shell) => <MenuItem key={shell} onClick={() => void openTerminal(root, { shell })}>{t(`term.shell_${shell}`)}</MenuItem>)}
        </SubMenu>
      )}
      {root !== FLOATING && <Worktrees root={root} />}
      <MenuItem icon="folder-open" onClick={() => void inFolder()}>{t('term.choose_folder')}</MenuItem>
      {root !== FLOATING && <Agents root={root} />}
      {commands?.length ? (
        <>
          <MenuLine />
          <MenuTitle>{t('term.quick_commands')}</MenuTitle>
          <QuickItems commands={commands} onPick={(command) => void quick(command)} />
        </>
      ) : POPPED === null && (
        <>
          <MenuLine />
          <MenuItem icon="zap" onClick={() => openOverlay('settings', { section: 'terminal' })}>{t('term.quick_commands_empty')}</MenuItem>
        </>
      )}
    </>
  )
}

function Worktrees({ root }: { root: string }) {
  const trees = (useLive(live.worktrees.list, root)?.trees ?? []).filter(({ is_main, gone }) => !is_main && !gone)
  if (!trees.length) return null
  return <SubMenu icon="folder-git-2" label={t('term.in_worktree')}>{trees.map(({ path, name }) => <MenuItem key={path} onClick={() => void openTerminal(root, { folder: path })}>{name}</MenuItem>)}</SubMenu>
}

function Agents({ root }: { root: string }) {
  const running = flat((useWork() ?? []).filter((work) => work.root === root)).filter(({ live: runs }) => runs)
  if (!running.length) return null
  return (
    <SubMenu icon="bot" label={t('term.show_agent')}>
      {running.map(({ id, agent, title }) => <MenuItem key={id} lead={<AgentGlyph agent={agent} size={16} />} onClick={() => void showSession(root, id)}>{title}</MenuItem>)}
    </SubMenu>
  )
}
