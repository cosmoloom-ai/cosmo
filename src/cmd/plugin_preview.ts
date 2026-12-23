import { Platform, type PreviewLine } from '../core/plugins'
import { GithubSource, Source, type Installed, type Prepared } from '../core/user_plugins'
import { count, type Context } from './context'

/** One thing a plugin runs: `event task.created: node notify.js`. */
export function describe({ kind, name, command, supported }: PreviewLine): string {
  const what = kind === 'startup' ? 'at startup' : `${kind.replace('_', ' ')} ${name}`
  return `${what}${supported ? '' : ` [not on ${Platform.current()}]`}: ${command}`
}

/** Where an installed plugin came from. */
export const origin = ({ source, root }: Installed): string => (source.kind === 'github' ? `GitHub ${Source.githubLabel(source) ?? ''}` : `linked ${root}`)

/** Everything the plugin would bring and run, on standard error. */
export function printPreview(c: Context, prepared: Prepared): void {
  const { manifest, source, skills, replaces } = prepared
  const doing = prepared.isUpdate() ? 'Updating' : prepared.isLink() ? 'Linking' : 'Installing'
  c.note(`${doing} plugin ${manifest.id} (${manifest.name}) ${manifest.version}`)
  const say = (line: string): void => c.note(`  ${line}`)
  if (manifest.description) say(manifest.description)
  const github = Source.github(source)
  if (github) {
    say(`from: ${GithubSource.display(github)}`)
    if (source.requested_ref) say(`ref: ${source.requested_ref}`)
    if (source.resolved_commit) say(`commit: ${source.resolved_commit}`)
  } else {
    say(`folder: ${prepared.root}`)
  }
  if (replaces) say(`replaces: ${replaces.id} ${replaces.version} (${origin(replaces)})`)
  const counts = [
    [skills, 'skill'],
    [manifest.actions, 'action'],
    [manifest.startup, 'startup command'],
    [manifest.hooks, 'event hook'],
    [manifest.panes, 'pane'],
    [manifest.link_handlers, 'link handler'],
    [manifest.build, 'build step']
  ] as const
  say(`brings: ${counts.map(([items, what]) => count(items.length, what)).join(', ')}`)
  for (const skill of skills) say(`  skill ${skill.name}: ${skill.description}`)
  if (prepared.isLink() && manifest.build.length) say('(a linked folder is not built: its build steps do not run)')
  say('what it runs:')
  for (const line of prepared.preview()) say(`  ${describe(line)}`)
  for (const warning of prepared.warnings) say(`warning: ${warning}`)
  c.note('A plugin runs as you, with your environment and the whole cosmo CLI. Install plugins only from people and repositories you trust.')
}
