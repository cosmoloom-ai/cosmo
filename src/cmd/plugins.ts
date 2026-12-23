import * as catalog from '../core/plugin_catalog'
import * as runtime from '../core/plugin_runtime'
import { display, PanePlacement, Platform, previewLines, setOn } from '../core/plugins'
import { Home, Source, type Prepared } from '../core/user_plugins'
import { call } from './app'
import { become } from './child'
import { Usage } from './command'
import { count, type Context, type Words } from './context'
import { pathOf } from './paths'
import { describe, origin, printPreview } from './plugin_preview'

const home = (): Home => Home.user()

export async function install(c: Context, a: Words & { ref: string | null; yes: boolean }): Promise<void> {
  needAnswer(c, a.yes, 'install')
  await settle(c, await home().prepareInstall(a.words[0]!, a.ref), a.yes)
}

export async function link(c: Context, { words: [folder] }: Words): Promise<void> {
  const prepared = await home().prepareLink(pathOf(folder!))
  printPreview(c, prepared)
  const plugin = await prepared.install()
  c.say(`Linked ${plugin.id} to ${plugin.root}.`)
  c.say(`Its settings folder: ${home().configDir(plugin.id)}`)
}

/** The named plugins, else every one from GitHub. Each is asked about on its own. */
export async function update(c: Context, a: Words & { yes: boolean }): Promise<void> {
  const targets = a.words.length ? a.words.map((id) => home().find(id)) : home().registry().filter((p) => p.source.kind === 'github')
  if (targets.length === 0) {
    c.say('No plugin was installed from GitHub, so there is nothing to update.')
    return
  }
  needAnswer(c, a.yes, 'update')
  let failed = 0
  for (const { id } of targets) {
    try {
      const next = await home().prepareUpdate(id)
      if (next) await settle(c, next, a.yes)
      else c.say(`${id} is up to date.`)
    } catch (e) {
      c.note(`${id} was not updated: ${(e as Error).message}`)
      failed++
    }
  }
  if (failed > 0) throw new Error(`${failed} of ${count(targets.length, 'plugin')} could not be updated`)
}

function needAnswer(c: Context, yes: boolean, what: string): void {
  if (!yes && !c.io.interactive) throw new Error(`plugin ${what} asks before it runs anything; add --yes when there is no terminal to answer in`)
}

/** Shows what `prepared` brings, asks, then installs it. */
async function settle(c: Context, prepared: Prepared, yes: boolean): Promise<void> {
  const [verb, past] = prepared.isUpdate() ? ['update', 'updated'] : ['install', 'installed']
  printPreview(c, prepared)
  if (!yes && !/^y(es)?$/i.test((await c.io.ask(`Go ahead and ${verb} it? [y/N] `)).trim())) {
    await prepared.cancel()
    c.note(`Nothing was ${past}.`)
    return
  }
  const from = Source.githubLabel(prepared.source) ?? ''
  const plugin = await prepared.install()
  c.say(`${past[0]!.toUpperCase()}${past.slice(1)} ${plugin.id} ${plugin.version} from ${from}.`)
  c.say(`Its settings folder: ${home().configDir(plugin.id)}`)
}

export async function remove(c: Context, { words: [id] }: Words): Promise<void> {
  const plugin = await home().remove(id!)
  c.say(`Removed ${plugin.id}. Its settings stay in ${home().configDir(plugin.id)}.`)
}

export function setEnabled(c: Context, { words: [id] }: Words, on: boolean): void {
  if (catalog.isBuiltInId(id!)) setOn(null, 'plugins', [id!], on)
  else home().setEnabled(id!, on)
  c.say(`${id} is ${on ? 'on' : 'off'}.`)
}

export async function configDir(c: Context, { words: [id] }: Words): Promise<void> {
  await home().ensureUserDirs(id!)
  c.say(home().configDir(id!))
}

export function log(c: Context, { words: [id] }: Words): void {
  const text = home().readLog(id!)
  if (text) c.io.out(text)
  else c.say(`${id} has logged nothing yet (its log: ${home().logFile(id!)}).`)
}

export function list(c: Context): void {
  const all = home().list()
  c.say(all.length === 0 ? 'No plugins are installed.' : `${count(all.length, 'plugin')}:`)
  for (const { entry, manifest, warnings } of all) {
    const notes = [entry.enabled ? 'on' : 'off', origin(entry), ...(warnings.length ? [count(warnings.length, 'warning')] : [])]
    c.say(`${entry.id} — ${entry.name} ${entry.version} (${notes.join(', ')})`)
    c.say(`    settings: ${home().configDir(entry.id)}`)
    for (const line of manifest ? previewLines(manifest) : []) if (line.kind !== 'build') c.say(`    ${describe(line)}`)
    for (const warning of warnings) c.say(`    warning: ${warning}`)
  }
}

export function catalogStatus(c: Context): void {
  const { version, plugins, origin: from } = catalog.current()
  c.say(`Cosmo plugins ${version} — ${from.kind === 'bundled' ? 'built into this Cosmo' : `fetched, commit ${from.commit.slice(0, 12)}`}`)
  for (const plugin of plugins) c.say(`  ${plugin.id.padEnd(16)} ${plugin.skills.join(', ')}`)
}

export async function catalogUpdate(c: Context): Promise<void> {
  const outcome = await catalog.update()
  if (outcome.kind === 'up_to_date') {
    c.say(`Cosmo plugins ${outcome.version} are the newest.`)
    return
  }
  c.say(`Cosmo plugins went from ${outcome.from} to ${outcome.to}.`)
  c.say("To refresh the copies in your agents' folders, run `cosmo skills update --global`.")
}

export async function catalogReset(c: Context): Promise<void> {
  await catalog.reset()
  catalogStatus(c)
}

export function actions(c: Context, a: { plugin: string | null }): void {
  const found = runtime.actions(home()).filter((action) => a.plugin === null || action.plugin_id === a.plugin)
  if (found.length === 0) c.say(`No plugin offers an action${a.plugin === null ? '' : ` (${a.plugin})`}.`)
  for (const it of found) {
    const { title, command, contexts } = it.action
    const notes = [
      ...(it.enabled ? [] : ['plugin off']),
      ...(it.supported ? [] : [`not on ${Platform.current()}`]),
      ...(contexts.length ? [`in ${contexts.join(', ')}`] : [])
    ]
    c.say(`${runtime.PluginAction.qualifiedId(it)}  ${title}${notes.length ? `  (${notes.join('; ')})` : ''}`)
    c.say(`    runs: ${display(command)}`)
  }
}

/** Runs an action here; what it did is printed and logged. */
export async function invoke(c: Context, a: Words & { plugin: string | null }): Promise<void> {
  const found = runtime.findAction(home(), a.plugin, a.words[0]!)
  const report = await runtime.invokeAndWait(found, runtime.Context.fromEnv())
  c.io.out(report)
  if (!report.includes(`${display(found.action.command)} → exit 0:`)) throw new Error(`${runtime.PluginAction.qualifiedId(found)} did not succeed`)
}

export async function openPane(c: Context, a: { plugin: string | null; entrypoint: string | null; placement: string | null }): Promise<void> {
  if (a.plugin === null || a.entrypoint === null) throw new Usage()
  if (a.placement !== null && !PanePlacement.parse(a.placement)) {
    throw new Error(`${a.placement} is not a placement: use overlay, popup, split, tab or zoomed`)
  }
  const params = { plugin_id: a.plugin, entrypoint: a.entrypoint, ...(a.placement === null ? {} : { placement: a.placement }) }
  const { placement = 'overlay' } = await call(c, 'plugin.pane.open', params, 10_000)
  c.say(`${a.plugin}'s pane ${a.entrypoint} is open (${placement}).`)
}

/** What the app's split pane runs: the plugin's command, in this terminal. */
export async function runPane(_: Context, { words: [plugin, entrypoint] }: Words): Promise<void> {
  const context = { ...runtime.Context.fromEnv(), source: 'pane' }
  const { program, args, cwd, env } = runtime.paneLaunch(home(), plugin!, entrypoint!, null, context)
  // `COSMO_PANE_ID` of this terminal stays.
  await become(program, args, { cwd, env })
}
