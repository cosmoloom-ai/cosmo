/** What agents are told about screens: to design them and to change them. */

import type { Store } from '../store'
import { Device } from './device'
import { type Screen, chosen, htmlPath, list, validName } from './files'

/** A screen in a list for agents. */
const line = (s: Screen): string => `- \`.cosmo/ui/${s.name}.html\` — ${s.title} (${Device.text(s.device)})\n`

/** How a page shows its other states: Cosmo lists them beside the screen, and they work in any browser. */
const STATES =
  'The other states the screen needs (empty, loading, error, no results, not allowed…) are in the same document: name them in `<meta name="cosmo-states" content="empty, loading, error">`, and show the one the address asks for (`#state=empty`; without it the usual state) at the start and on `hashchange`.'

/** How a new screen is made, with the screens there are. */
export function guide(store: Store): string {
  const devices = Device.all().map((d) => `- \`${d}\` (${Device.size(d).join('×')}): ${Device.brief(d)}
`).join('')
  const known = chosen(list(store)).filter((s) => validName(s.name)).slice(0, 40).map(line).join('')
  return `A screen is one complete, self-contained HTML document (<!DOCTYPE html> … </html>), designed for one device:
${devices}
- \`<title>\` is its short name (2–4 words, in the project's language).
- Tailwind from https://cdn.tailwindcss.com, inline SVG icons; no other files from outside.
- Realistic content from the project, real labels, good contrast, working hover and focus states, simple interactions in plain JavaScript.
- Everything clickable is a real \`<a>\` or \`<button>\`. Where it leads to another screen: \`<a href="<name>.html">\`, or \`data-screen="<name>"\`.
- ${STATES}

Write the document to a file and hand it in with the tool \`screen_save\`.${known && `

The screens there are (reuse their design system, so that they look like one product):
${known.trimEnd()}`}`
}

/** What an agent is asked, to change a screen. */
export const agentRequestRevise = (store: Store, screen: Screen, request: string): string =>
  `Change the screen "${screen.title}" (${Device.text(screen.device)}) in \`${htmlPath(store, screen.name)}\`: ${request}

Edit that file in place and keep everything this does not ask to change.`

/** What an agent is asked, to make another design of a screen: `wish` says what should be different, if anything was said. */
export const agentRequestVariant = (store: Store, screen: Screen, wish: string): string =>
  `Make another design of the screen "${screen.title}" (${Device.text(screen.device)}) in \`${htmlPath(store, screen.name)}\`, to compare the two: the same job, content and states for the same users, but laid out by another idea, not only other colours.${wish.trim() ? ` ${wish.trim()}` : ''}

Leave that file as it is and hand the new one in with \`screen_save\` and \`variant_of: "${screen.name}"\`.`
