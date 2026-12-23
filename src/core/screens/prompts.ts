/** What agents are told about screens: to design them, to change them, and to build the product by them. */

import { escapeRegex } from '../regex'
import type { Store } from '../store'
import { Device } from './device'
import { type Screen, chosen, list, validName } from './files'

/** A screen in a list for agents. */
const line = (s: Screen): string => `- \`.cosmo/ui/${s.name}.html\` — ${s.title} (${Device.text(s.device)})\n`

// ---- building by the screens -------------------------------------------------

/** Starts of words that say a task is about user interface, in English and Turkish. */
const ABOUT_UI = new RegExp(
  `(?<![\\p{L}\\p{N}-])(?:(?:ui|ux|views?|react|vue)(?![\\p{L}\\p{N}-])|form(?!at|ul|al)|${[
    'screen', 'page', 'button', 'frontend', 'front-end', 'layout', 'component', 'style', 'css', 'tailwind', 'design', 'dialog', 'modal', 'navigation', 'menu', 'dashboard',
    'html', 'svelte', 'angular', 'swiftui', 'jetpack', 'flutter', 'widget', 'ekran', 'sayfa', 'arayüz', 'tasarım', 'görünüm', 'buton', 'düğme', 'bileşen', 'menü', 'pencere',
  ].join('|')})`,
  'u'
)

/** Whether a text (in lower case) names a screen, by its file or its title. */
function names(text: string, { name, title }: Screen): boolean {
  if (text.includes(name) && new RegExp(`(?:(?<![\\w-])${name}\\.html|ui/${name})(?![\\w-])`).test(text)) return true
  const words = title.trim().toLowerCase()
  return words.length >= 4 && text.includes(words) && new RegExp(`(?<![\\p{L}\\p{N}/-])${escapeRegex(words)}(?!-)`, 'u').test(text)
}

const SPECIFICATION = `## UI screens: the approved design
The product's screens are designed as runnable HTML files in \`.cosmo/ui/\` (index: \`.cosmo/ui/screens.json\`; open a file to read it, or open it in a browser to see it). When this task builds or changes user interface, the screen is the specification: reproduce it 1:1 in the project's own stack — the same layout and structure, spacing and sizes, colours and design tokens (the Tailwind config at the top of the file), typography, icons, copy and labels, states, interactions and the links between screens. Do not restyle, simplify or "improve" it. Where it cannot be followed (a requirement or the platform says otherwise), ask with \`cosmo ask\` before deviating. Before \`cosmo done\`, compare the result with the screen side by side and fix every difference.
`

/** The screens as the specification of a task that builds user interface, those it names first; null when it is about something else. */
export function agentBrief(store: Store, task: string): string | null {
  const all = chosen(list(store))
  const text = task.toLowerCase()
  const named = new Set(all.filter((s) => names(text, s)))
  if (!all.length || (!named.size && !ABOUT_UI.test(text))) return null
  const others = all.filter((s) => !named.has(s)).slice(0, 30)
  let brief = SPECIFICATION
  if (named.size) brief += `\nScreens this task implements:\n${[...named].map(line).join('')}`
  if (others.length) brief += `\n${named.size ? 'Other screens (for shared components and links)' : 'Screens'}:\n${others.map(line).join('')}`
  return brief
}

/** What the planner of tasks is told, so that a task names the screens it builds; empty without screens. */
export function tasksNote(store: Store): string {
  const all = chosen(list(store)).slice(0, 40)
  if (!all.length) return ''
  return `\n## Designed screens\nThese HTML screens are the approved UI. Every task that builds user interface names, in its detail, the screen files it implements (for example "Implement \`.cosmo/ui/login.html\` 1:1: same layout, spacing, colours, copy and components"), so the agent reproduces them exactly.\n${all.map(line).join('')}`
}

// ---- designing ---------------------------------------------------------------

/** How a page shows its other states: Cosmo lists them beside the screen, and they work in any browser. */
const STATES =
  'The other states the screen needs (empty, loading, error, no results, not allowed…) are in the same document: name them in `<meta name="cosmo-states" content="empty, loading, error">`, and show the one the address asks for (`#state=empty`; without it the usual state) at the start and on `hashchange`.'

/** The prompt that designs a screen, or changes one (`existing` is its page). Links to the `others` make them a prototype one can click through. */
export function prompt(description: string, device: Device, context: string, existing: string | null, others: readonly Screen[]): string {
  const task = existing === null
    ? `Design this screen: ${description}`
    : `Revise this screen as requested. Keep everything else.\n\nRequest: ${description}\n\nCurrent HTML:\n${existing}`
  const known = others.filter((s) => validName(s.name)).slice(0, 40).map((s) => `  - \`${s.name}.html\` — ${s.title} (${s.device})\n`).join('')
  const links = known &&
    `- The other screens of this product are below. Where this screen leads to one of them (navigation, a button that opens it, a form that submits to it), link it: \`<a href="<name>.html">\` or \`data-screen="<name>"\` on the clickable element. Reuse their design system (the same Tailwind config, colours, type, components) so they look like one product:\n${known}`
  return `${task}

Return ONE complete, self-contained HTML document (<!DOCTYPE html> … </html>), nothing else.
- Target: ${Device.brief(device)} — viewport ${Device.size(device).join('×')} (${device}).
- \`<title>\` is the screen's short name (2–4 words, in the project's language).
- Use Tailwind from https://cdn.tailwindcss.com; no other external files. Inline SVG for icons.
- Realistic content from the project, working hover/focus states, simple interactions in plain JavaScript.
- Everything clickable is a real \`<a>\` or \`<button>\` (or has \`role="button"\`).
- Clean, modern, accessible: real labels, good contrast, consistent spacing.
- ${STATES}
${links}
## Project context
${context}
`
}

/** The request for another design of a screen: `wish` says what should be different, if anything was said. */
export const variantRequest = (screen: Screen, html: string, wish: string): string => `another design of the screen "${screen.title}" that exists already, to compare the two. It does the same job with the same content, texts and states, for the same users, but is laid out by another idea (other structure, other emphasis), not only other colours.${wish.trim() ? ` The user wants: ${wish.trim()}` : ''}

The screen as it is, for its content and its design system:
${html}`

/** What an agent's session is asked, to design a new screen for each device. */
export function agentRequestNew(request: string, devices: readonly Device[], others: readonly Screen[]): string {
  const targets = devices.map((d) => `- \`${d}\` (${Device.size(d).join('×')}): ${Device.brief(d)}\n`).join('')
  const known = others.filter((s) => validName(s.name)).slice(0, 40).map(line).join('')
  const existing = known && `\n\nExisting screens (reuse their design system; link to them where this screen leads):\n${known.trimEnd()}`
  return `Design a new UI screen for this project (follow the \`cosmo-ux\` skill when it is available): ${request}

Make one screen per device:
${targets}
Each screen is one complete, self-contained HTML document at \`.cosmo/ui/<name>.html\` (\`name\`: kebab-case ASCII, unique; add the device to it when there are several), with Tailwind from https://cdn.tailwindcss.com and inline SVG icons, realistic content from the project, everything clickable a real \`<a>\` or \`<button>\`, and links to other screens as \`<a href="<name>.html">\` or \`data-screen="<name>"\`. ${STATES} Add each to \`.cosmo/ui/screens.json\` (a JSON array; keep the other entries): \`{"name", "title", "prompt": the request, "device", "updated": Unix seconds}\`. Cosmo shows them on its Screens canvas.${existing}`
}

/** What an agent's session is asked, to change a screen. */
export const agentRequestRevise = (screen: Screen, request: string): string =>
  `Change the UI screen \`.cosmo/ui/${screen.name}.html\` ("${screen.title}", ${Device.text(screen.device).replace(',', '')}) as requested: ${request}

Edit that file in place and keep everything the request does not change (its design system, content and links). Then set its \`updated\` in \`.cosmo/ui/screens.json\` to the current Unix time (keep the other entries), so Cosmo shows the new version.`
