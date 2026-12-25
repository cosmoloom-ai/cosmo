import fs from 'node:fs/promises'
import * as diagrams from '../../diagrams'
import { designGuide, GUIDES } from '../../design_guide'
import { Kind } from '../../diagrams/kinds'
import * as screens from '../../screens'
import { reason } from '../../util/paths'
import { choice, required, text, texts, tool, ToolError } from './tool'

/** Tools for what Diagrams & Screens shows. They write `.cosmo/` as the app does, and work without it, too. */

export const FILE_TOOLS = [
  tool({
    name: 'design_guide',
    // With their number: a chat that goes on after an update of Cosmo still has the old list in it.
    description: `How to make a diagram (${Kind.all().length} kinds: ER, sequence, cloud, RTL, …), a UI screen or an API contract.`,
    params: { what: required(choice(GUIDES, 'what to make')), kind: text('of a diagram, e.g. erd; without it: which there are') },
    read_only: true,
    run: ({ what, kind }, { store }) => designGuide(store, what, kind)
  }),
  tool({
    name: 'diagram_save',
    description: 'Save a diagram in the format design_guide gives: a new one, or with `key` a change of the one of that key. Answers with its key and what is wrong with it.',
    params: {
      diagram: required(text('the diagram as JSON; of a change only the nodes and edges that are new or different, by their ids, each with only its new fields')),
      key: text('the key of the diagram to change'), remove: texts('of a change: ids to take out')
    },
    read_only: false,
    async run({ diagram, key, remove }, session) {
      const store = session.writable()
      if (key !== null && !(await diagrams.list(store)).some(([known]) => known === key)) throw new ToolError(`no diagram \`${key}\`; design_guide names them`)
      const raw = readJson(diagram)
      if (key === null && !Array.isArray((raw as { nodes?: unknown } | null)?.nodes)) throw new ToolError('the diagram has no list of `nodes`')
      const made = key === null ? diagrams.Diagram.from(raw) : diagrams.changed(await diagrams.read(diagrams.pathOf(store, key)), raw, remove)
      // The small mistakes that need no question.
      diagrams.normalize(made)
      if (key !== null) diagrams.keepBefore(store, key)
      const saved = diagrams.save(store, key ?? diagrams.newKey(store, made.title || made.kind), made)
      return { key: saved, problems: diagrams.problems(made) }
    }
  }),
  tool({
    name: 'screen_save',
    description: 'Hand in a new UI screen: an HTML document made as design_guide says, by the file it is in.',
    params: {
      file: required(text('the path of the HTML file')), device: required(choice(screens.Device.all(), 'what it is designed for')), title: text('its name; default: that of the page'),
      variant_of: text('the name of the screen it is another design of')
    },
    read_only: false,
    async run({ file, device, title, variant_of }, session) {
      const store = session.writable()
      const html = screens.extractHtml(await fs.readFile(file, 'utf8'))
      if (variant_of !== null && !screens.list(store).some(({ name }) => name === variant_of)) throw new ToolError(`no screen \`${variant_of}\``)
      const { name } = screens.save(store, { ...screens.Screen.default(), title: title ?? screens.htmlTitle(html) ?? 'Screen', device, ...(variant_of !== null && { variant_of }) }, html)
      return { name, file: screens.htmlPath(store, name) }
    }
  }),
]

function readJson(json: string): unknown {
  try {
    return JSON.parse(json)
  } catch (e) {
    throw new ToolError(`the diagram is not valid JSON: ${reason(e)}`)
  }
}
