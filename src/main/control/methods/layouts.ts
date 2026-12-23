import { commandLine, Plan } from '../../../core/pane_api'
import { invalid } from '../../../core/pane_api/errors'
import { Pane } from '../../../core/panes'
import type { Desk, Methods } from '../method'
import { missing } from '../rooms'

/** `cosmo layout …`: how the terminals of a tab are split, as a tree. */
export function layoutMethods({ app, rooms, records }: Desk): Methods {
  return {
    'layout.get'(params, { workspace }) {
      const tab = params.text('tab')
      return records.tree(tab === null ? rooms.tabOf(rooms.pane(params.text('terminal'), params.text('caller'), workspace)) : rooms.tab(tab))
    },
    'layout.apply'(params, { workspace }) {
      const plan = Plan.parse(params.get('tree'))
      const named = params.text('tab')
      const replaced = named === null ? null : rooms.tab(named)
      const root = replaced?.root ?? rooms.workspace(params.text('workspace'), workspace)
      const shells = app.terminals.of(root)
      const old = replaced ? Pane.terminals(replaced.layout) : []
      const wanted = Plan.terminals(plan)
      const ids: string[] = []
      try {
        for (const { cwd } of wanted) ids.push(app.terminals.create(root, { folder: cwd ?? root, beside: ids.length ? { beside: ids[0]!, axis: 'row', before: false } : null }))
      } catch (e) {
        // All of it or nothing.
        for (const id of ids) shells.close(id)
        throw e
      }
      shells.editLayout(ids[0]!, (layout) => {
        layout.node = Plan.build(plan, ids).node
        return true
      })
      wanted.forEach(({ name, command }, i) => {
        if (name) shells.rename(ids[i]!, name)
        if (command) shells.runLine(ids[i]!, commandLine(command))
      })
      for (const id of old) shells.close(id)
      if (params.is('focus')) rooms.showTerminal({ root, id: ids[0]! })
      return records.tree(rooms.tabOf({ root, id: ids[0]! }))
    },
    'layout.ratio'(params) {
      const tab = rooms.tab(params.need('tab'))
      const [ratio, split] = [params.number('ratio'), params.get('split') ?? []]
      if (ratio === null) throw invalid('`ratio` is required')
      if (!Array.isArray(split) || !split.every((index) => Number.isInteger(index))) throw invalid('`split` is a list of part numbers')
      const divider = params.number('divider') ?? 0
      const target = Pane.at(tab.layout, split as number[])
      if (!target || 'terminal' in target.node || !target.node.split.children[divider + 1]) throw missing('divider')
      app.terminals.of(tab.root).editLayout(Pane.terminals(tab.layout)[0]!, (layout) => Pane.setRatio(layout, split as number[], divider, ratio))
      return records.tree(tab)
    }
  }
}
