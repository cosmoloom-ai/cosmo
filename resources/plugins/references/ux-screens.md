# Cosmo UI screens

Designed screens live in `.cosmo/ui/`, one runnable HTML document per screen, listed in
`.cosmo/ui/screens.json`. Cosmo shows them on a canvas with thumbnails, opens them in the browser,
and can turn a screen into a task. UX flows are diagrams (kind `ux-flow`, see `diagram-format.md`)
in `ux/<journey>.cosmo.json` or `.cosmo/diagrams/`.

```
.cosmo/ui/screens.json       index of screens
.cosmo/ui/<name>.html        one complete HTML document per screen
```

## `screens.json`

A JSON array; add or replace your entries and keep the others:

```json
[{ "name": "checkout", "title": "Checkout", "prompt": "What the screen shows and does",
   "device": "desktop", "updated": 1765000000 }]
```

- `name`: kebab-case ASCII, the HTML file's stem (`checkout` → `checkout.html`).
- `device`: `web` (1440×900, a site or web app in a browser — Cosmo draws a browser frame around
  it; responsive down to 375 px), `desktop` (1280×800, a desktop application's window), `tablet`
  (834×1112) or `mobile` (390×844). Follow the product's platform (`.cosmo/manifest.json`
  presets: `web` → `web`, `mobile` → `mobile`); a screen needed on several devices is one entry per
  device (`checkout-web`, `checkout-mobile`).
- `prompt`: one or two sentences about the screen's purpose; Cosmo shows it with the screen.
- `variant_of`: only on another design of a screen that is still to be chosen: that screen's name.
  It is no part of the approved design; the user picks one in Cosmo.
- `updated`: Unix seconds; set it to now when you change the HTML (it refreshes the thumbnail).

## Screen HTML

- A complete document: `<!DOCTYPE html><html lang="…">…</html>`, self-contained; `<title>` is the
  screen's short name.
- Tailwind from `https://cdn.tailwindcss.com` is allowed; no other external files. Icons and
  illustrations as inline SVG; images as `data:` URIs or CSS shapes.
- Design for the device size; realistic content in the workspace's language (real labels,
  plausible names, numbers and dates), never lorem ipsum.
- Small interactions (tabs, menus, a modal) in plain JavaScript inside the page; no frameworks.
- A clickable prototype: everything clickable is a real `<a>` or `<button>` (or has
  `role="button"`), and a link to another screen is `<a href="<name>.html">` (or
  `data-screen="<name>"` on any clickable element; a form submits to one with
  `action="<name>.html"`). Cosmo's full-screen view follows these links between screens and can
  mark every clickable area.
- Accessible: semantic elements (`header`, `nav`, `main`, `button`, `label` + `input`), WCAG 2.2 AA
  contrast, visible focus styles, 44×44 px touch targets on mobile, text alternatives for
  meaningful images.
- Consistent across screens: the same colours, type scale, spacing and components. Put the shared
  values in the Tailwind config block at the top of each page (`tailwind.config = { theme: … }`)
  and keep it identical in every screen.
- The states that matter (empty, loading, error, no results) are in the same document: name them in
  `<meta name="cosmo-states" content="empty, loading, error">`, and show the one the address asks for
  (`checkout.html#state=empty`; without it the usual state) at the start and on `hashchange`. Cosmo
  lists them beside the screen.

## Implementing a screen

The screens are the approved design. An agent that builds the UI opens the screen's HTML (read it,
and open it in a browser to see it) and reproduces it 1:1 in the project's own stack: the same
layout and structure, spacing and sizes, colours and design tokens (the Tailwind config at the top
of the page), typography, icons, copy and labels, states and interactions, and the links between
screens as the app's navigation. Do not restyle, simplify or "improve" it; when it cannot be
followed (a requirement or the platform says otherwise), ask the user before deviating. Before
finishing, compare the result with the screen side by side and fix every difference.

## From existing code (cosmo-analyze)

Recreate the real screens faithfully: the same layout, sections, labels, fields, buttons, tables
and navigation the code renders, with the project's colours and fonts. Do not invent features the
code does not have. Link each screen node of the UX flow diagram to its component file in
`data.code`.
