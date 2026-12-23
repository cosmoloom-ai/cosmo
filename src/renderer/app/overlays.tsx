import type { ComponentType } from 'react'
import { CodeCommands } from '../features/code/code_commands'
import { ComputerCommands } from '../features/computer/computer_commands'
import { VoiceLayer } from '../features/voice/voice_layer'
import { newDiagram } from '../features/diagrams/gallery/ask_new'
import { AppCommands } from '../features/settings/app_commands'
import { Boundary } from '../kit/boundary'
import { toast } from '../kit/toasts'
import { CommandLayer, useCommand } from '../lib/commands'
import { t } from '../lib/i18n'
import { later } from '../lib/later'
import { closeOverlay, openOverlay, type OverlayKind, type Overlays, toggleOverlay, useNav, useRoot } from '../lib/nav'

/** What every dialog gets: what it opens with, and how to close itself. */
export type OverlayProps<Kind extends OverlayKind> = Overlays[Kind] & { onClose: () => void }

const Launcher = later(() => import('../features/launcher/launcher'))
const Palette = later(() => import('../features/palette/palette'))
const Settings = later(() => import('../features/settings/settings'))
const QuickOpen = later(() => import('../features/code/search/quick_open'))
const Worktrees = later(() => import('../features/worktrees/worktrees'))
// Opened by a key at any time: they are ready once the window has nothing else to do.
for (const { preload } of [Launcher, Palette, Settings, QuickOpen, Worktrees]) requestIdleCallback(preload)

/** The dialogs, each loaded when it is first opened. */
const OVERLAYS: { [Kind in OverlayKind]?: ComponentType<OverlayProps<Kind>> } = {
  crew: later(() => import('../features/crews/dialog')),
  recipes: later(() => import('../features/review/recipes')),
  emulator: later(() => import('../features/emulator/emulator')),
  inbox: later(() => import('../features/inbox/inbox')),
  keymap: later(() => import('../features/keymap/keymap')),
  launcher: Launcher,
  palette: Palette,
  ports: later(() => import('../features/ports/ports')),
  resources: later(() => import('../features/resources/resources')),
  settings: Settings,
  worktree: Worktrees,
  quickOpen: QuickOpen
}

/** The dialog over the window, if one is open, and the commands that open one from anywhere. */
export const OverlayLayer = () => (
  <CommandLayer value="window">
    <Boundary part="commands" instead={null}><AppCommands /><CodeCommands /></Boundary>
    <Boundary part="computer use" instead={null}><ComputerCommands /></Boundary>
    <Boundary part="voice" instead={null}><VoiceLayer /></Boundary>
    <Overlay />
  </CommandLayer>
)

const failed = (): void => {
  closeOverlay()
  toast({ title: t('failed.title'), detail: t('failed.hint'), tone: 'err' })
}

function Overlay() {
  const overlay = useNav((nav) => nav.overlay)
  useCommand('app.keymap', () => toggleOverlay('keymap'))
  useCommand('app.settings', () => toggleOverlay('settings'))
  useCommand('inbox.toggle', () => toggleOverlay('inbox'))
  useCommand('app.palette', () => toggleOverlay('palette'))
  useCommand('app.emulator', () => toggleOverlay('emulator'))
  useCommand('app.ports', () => toggleOverlay('ports'))
  useCommand('app.resources', () => toggleOverlay('resources'))
  const project = useRoot() !== null
  useCommand('worktree.new', () => openOverlay('worktree', {}), project)
  useCommand('worktree.jump', () => openOverlay('palette', { query: '#' }), project)
  useCommand('task.new', () => openOverlay('launcher', {}), project)
  useCommand('crew.new', () => openOverlay('crew', { id: null }), project)
  useCommand('diagram.new', newDiagram, project)
  useCommand('session.new', () => openOverlay('launcher', { session: true }), project)
  const View = overlay && (OVERLAYS[overlay.kind] as ComponentType<object & { onClose: () => void }> | undefined)
  return View ? <Boundary key={overlay.kind} part={overlay.kind} instead={null} onFailed={failed}><View {...overlay.options} onClose={closeOverlay} /></Boundary> : null
}
