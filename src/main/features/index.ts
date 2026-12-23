import type { Features } from '../../shared/ipc'
import type { App } from '../app'
import { activityFeature } from './activity'
import { agentsFeature } from './agents'
import { appFeature } from './app'
import { automationsFeature } from './automations'
import { boardFeature } from './board'
import { browserFeature } from './browser'
import { chatFeature } from './chat'
import { contractsFeature } from './contracts'
import { crashFeature } from './crash'
import { crewsFeature } from './crews'
import { computerFeature } from './computer'
import { diagramsFeature } from './diagrams'
import { emulatorFeature } from './emulator'
import { editorSettingsFeature } from './editor_settings'
import { filesFeature } from './files'
import { fileSearchFeature } from './file_search'
import { forgeFeature } from './forge'
import { gitFeature } from './git'
import { historyFeature } from './history'
import { hostingFeature } from './hosting'
import { inboxFeature } from './inbox'
import { integrationsFeature } from './integrations'
import { keysFeature } from './keys'
import { launchFeature } from './launch'
import { machinesFeature } from './machines'
import { manifestFeature } from './manifest'
import { mcpFeature } from './mcp'
import { missionsFeature } from './missions'
import { notebooksFeature } from './notebooks'
import { notesFeature } from './notes'
import { noticesFeature } from './notices'
import { paletteFeature } from './palette'
import { planFeature } from './plan'
import { pluginsFeature } from './plugins'
import { popOutsFeature } from './pop_outs'
import { portsFeature } from './ports'
import { projectSettingsFeature } from './project_settings'
import { recipesFeature } from './recipes'
import { resourcesFeature } from './resources'
import { reviewFeature } from './review'
import { screensFeature } from './screens'
import { sessionsFeature } from './sessions'
import { settingsFeature } from './settings'
import { tasksFeature } from './tasks'
import { terminalsFeature } from './terminals'
import { terminalSettingsFeature } from './terminal_settings'
import { treesFeature } from './trees'
import { updatesFeature } from './updates'
import { usageFeature } from './usage'
import { voiceFeature } from './voice'
import { workspacesFeature } from './workspaces'
import { worktreesFeature } from './worktrees'

/** Everything a window can ask for or follow, one entry per feature: `api.app.setPrefs(…)`, `live.app.prefs`. `ready`: the saved workspaces are open. */
export const createFeatures = (app: App, ready: Promise<void>) => ({
  activity: activityFeature(app),
  agents: agentsFeature(app),
  app: appFeature(app),
  automations: automationsFeature(app),
  board: boardFeature(app),
  browser: browserFeature(app),
  chat: chatFeature(app),
  contracts: contractsFeature(app),
  crash: crashFeature(),
  crews: crewsFeature(app),
  computer: computerFeature(app),
  diagrams: diagramsFeature(app),
  emulator: emulatorFeature(app),
  editorSettings: editorSettingsFeature(),
  files: filesFeature(app),
  fileSearch: fileSearchFeature(app),
  forge: forgeFeature(app),
  git: gitFeature(app),
  history: historyFeature(app),
  hosting: hostingFeature(app),
  inbox: inboxFeature(app),
  integrations: integrationsFeature(app),
  keys: keysFeature(app),
  launch: launchFeature(app),
  machines: machinesFeature(app),
  manifest: manifestFeature(app),
  mcp: mcpFeature(app),
  missions: missionsFeature(app),
  notebooks: notebooksFeature(app),
  notes: notesFeature(app),
  notices: noticesFeature(app),
  palette: paletteFeature(app),
  plan: planFeature(app),
  plugins: pluginsFeature(app),
  popOuts: popOutsFeature(app),
  ports: portsFeature(app),
  projectSettings: projectSettingsFeature(app),
  recipes: recipesFeature(),
  resources: resourcesFeature(app),
  review: reviewFeature(app),
  screens: screensFeature(app),
  sessions: sessionsFeature(app),
  settings: settingsFeature(app),
  tasks: tasksFeature(app),
  terminals: terminalsFeature(app),
  terminalSettings: terminalSettingsFeature(app),
  trees: treesFeature(app),
  updates: updatesFeature(app),
  usage: usageFeature(app),
  voice: voiceFeature(app),
  workspaces: workspacesFeature(app, ready),
  worktrees: worktreesFeature(app)
}) satisfies Features

export type AppFeatures = ReturnType<typeof createFeatures>
