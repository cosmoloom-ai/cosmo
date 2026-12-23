---
name: cosmo-ux
description: Design the product's UI as real, runnable HTML + Tailwind screens (web and mobile) with a small design system, plus UX flow diagrams. Use when the user asks for UI design, screens, mockups, wireframes, a prototype, a design system or user flows.
references: ux-screens, diagram-format
metadata:
  short-description: design screens as runnable pages, and user flows
---

# cosmo-ux

Two outputs, kept consistent with each other:

1. **Screens** — one runnable HTML document per screen in `.cosmo/ui/<name>.html`, listed in
   `.cosmo/ui/screens.json` (format: `references/ux-screens.md`). Cosmo shows them on its UI design
   canvas and opens them in the browser.
2. **UX flow diagrams** — `ux/<journey>-<platform>.cosmo.json` (kind `ux-flow`,
   `references/diagram-format.md`).

UI design is optional in Cosmo's flow: design what the user asked for.

## Steps

1. **Understand.** Read `.cosmo/intent.md`, `.cosmo/requirements.json` (roles, requirement ids),
   `docs/architecture.md` (which clients exist: web, mobile, admin), `docs/standards.md`
   (accessibility level, consent screens, payment page scope) and the existing screens. If the
   user names a platform, journey or screen, focus on it.
2. **Design system first.** One brand colour and its on-colour, text, muted text, surface, border,
   success / warning / danger — checked for WCAG 2.2 AA contrast; a type scale (12/14/16/20/24/32);
   spacing on a 4 px grid; radii; shared button, field, card and chip styles. Put them in the same
   Tailwind config block at the top of every screen. Follow the platform: Apple HIG / Material on
   mobile, responsive web conventions on desktop.
3. **Pick screens per flow.** One flow per user goal from the requirements; for each the key
   screens in order and the states that matter (empty, loading, error, success), those in the
   screen's own document (`cosmo-states`). Usually 3–8
   screens per flow.
4. **Write the HTML** for each screen: realistic copy in the workspace language (real names,
   prices, dates, error messages that say how to recover), accessible markup, one primary action
   per screen, consistent spacing and hierarchy, real data density for tables. Pick the device
   from the product's platform (`web` for a site or web app, `mobile` for a phone app; see
   `references/ux-screens.md`) and link the screens to each other (`<a href="<name>.html">`), so
   Cosmo's full screen runs them as a clickable prototype.
5. **Update `.cosmo/ui/screens.json`**: one entry per screen (`name`, `title`, `prompt`, `device`,
   `updated`), keeping the entries you did not touch.
6. **Flow diagrams.** Create or update `ux/<journey>-<platform>.cosmo.json` for the same journeys:
   `start` / `end`, `screen` nodes (label = the screen title, `data.requirements`), `action` and
   `decision` nodes, `navigate` edges with the trigger as label, including error and back paths.
7. Report with `cosmo done`: the design system in two lines, the flows and screens, the
   requirements each covers, and gaps found in the requirements.

## Updating one screen

Edit only that HTML (its states are in it), keep its name, set `updated` in screens.json, and
keep the flow diagram consistent. Re-use the design system; if a shared value must change, say so
— it changes every screen.

## The screens are the spec

Whoever implements the UI reproduces these screens 1:1 (`references/ux-screens.md`, "Implementing
a screen"), so design what should be built: real components the stack can render, every state that
matters, no decoration the product will not have.

## Quality checklist

- Every screen uses the same colours and components; no one-off styles.
- The primary action is obvious; destructive actions are confirmed; errors explain recovery.
- Mobile: thumb-reachable primary actions, safe areas, no hover-only affordances.
- No dead ends: every flow reaches its goal or an explained exit.
