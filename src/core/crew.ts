import { newId } from './model'
import { AgentKind, Effort, Permission } from './providers'
import type { Store } from './store'
import { type Fields, fields, list, listOf, num, oneOf, str } from './util/fields'

/**
 * Agent crews: a leader and members, each a seat with an agent, model, effort, permission and standing instructions.
 * Kept in `.cosmo/teams.json`.
 */

/** `shared`: everyone in one checkout. `worktree`: each member in its own worktree on `cosmo/<crew>/<role>`. */
export type Workplace = 'shared' | 'worktree'

export interface Seat {
  role: string
  agent: AgentKind
  model: string
  effort: Effort
  permission: Permission
  instructions: string
}

export interface Limits {
  /** Members running at the same time. */
  max_parallel: number
  /** Minutes before a run is stopped. */
  max_minutes: number
}

/** A crew's mark in lists: one of the app's crew icons on one of its tones, by number. */
export interface Badge {
  icon: number
  tone: number
}

export interface Crew {
  id: string
  name: string
  workplace: Workplace
  leader: Seat
  members: Seat[]
  limits: Limits
  /** Only a crew that was never saved has none. */
  badge: Badge | null
}

/** A ready-made crew the user can start from; its texts are `crewtpl.<id>`, `crewtpl.<id>.desc` and, for what a seat does, `crewtpl.<id>.<role>`. */
export interface Template {
  id: string
  crew: Crew
}

/** How many crew icons and tones the app draws badges from. */
export const BADGE_ICONS = 12
export const BADGE_TONES = 8

export const Workplace = {
  default: (): Workplace => 'shared',
  from: (raw: unknown): Workplace => oneOf(raw, ['shared', 'worktree'], 'shared')
}

export const Seat = {
  /** The agent's own settings unless the user picks something. */
  default: (): Seat => ({ role: 'lead', agent: 'claude_code', model: 'default', effort: 'default', permission: 'cli', instructions: '' }),

  /** An effort or permission from a newer Cosmo reads as the default: the agent's own settings, never more. */
  from(raw: unknown): Seat {
    const f = fields(raw)
    return {
      role: str(f.role, 'lead'),
      agent: AgentKind.from(f.agent),
      model: str(f.model, 'default'),
      effort: Effort.from(f.effort),
      permission: Permission.from(f.permission),
      instructions: str(f.instructions, '')
    }
  }
}

export const Limits = {
  default: (): Limits => ({ max_parallel: 3, max_minutes: 60 }),
  from(raw: unknown): Limits {
    const f = fields(raw)
    return { max_parallel: num(f.max_parallel, 3), max_minutes: num(f.max_minutes, 60) }
  }
}

export const Badge = {
  from(raw: unknown): Badge | null {
    if (!raw) return null
    const f = fields(raw)
    return { icon: num(f.icon, 0) % BADGE_ICONS, tone: num(f.tone, 0) % BADGE_TONES }
  },

  /** The badge an id alone gives: the same in every run. */
  derived(id: string): Badge {
    const hash = spreadHash(id)
    return { icon: Number(hash % BigInt(BADGE_ICONS)), tone: Number((hash >> 16n) % BigInt(BADGE_TONES)) }
  },

  /**
   * The badge for a new crew: led by its id, never the icon or the tone of the crew made just before it (the last of `others`),
   * and an icon and a tone no other crew has while one is left.
   */
  pick(id: string, others: Badge[]): Badge {
    const start = Badge.derived(id)
    const last = others.at(-1)
    let best = start
    let least = Infinity
    for (let i = 0; i < BADGE_ICONS; i++) {
      for (let t = 0; t < BADGE_TONES; t++) {
        const badge = { icon: (start.icon + i) % BADGE_ICONS, tone: (start.tone + t) % BADGE_TONES }
        if (last?.icon === badge.icon || last?.tone === badge.tone) continue
        const taken = others.reduce((sum, other) => {
          const [icon, tone] = [other.icon === badge.icon, other.tone === badge.tone]
          return sum + (icon ? 4 : 0) + (tone ? 1 : 0) + (icon && tone ? 64 : 0)
        }, 0)
        if (taken < least) [best, least] = [badge, taken]
      }
    }
    return best
  }
}

/** FNV-1a with a final mix, so ids that differ in one letter spread over every icon and tone. */
function spreadHash(text: string): bigint {
  const cut = (n: bigint): bigint => BigInt.asUintN(64, n)
  let hash = 0xcbf29ce484222325n
  for (const byte of Buffer.from(text)) hash = cut((hash ^ BigInt(byte)) * 0x100000001b3n)
  hash = cut((hash ^ (hash >> 33n)) * 0xff51afd7ed558ccdn)
  hash = cut((hash ^ (hash >> 33n)) * 0xc4ceb9fe1a85ec53n)
  return hash ^ (hash >> 33n)
}

export const Crew = {
  default: (): Crew => ({ id: newId('c'), name: '', workplace: 'shared', leader: Seat.default(), members: [], limits: Limits.default(), badge: null }),

  from(raw: unknown): Crew {
    const f = fields(raw)
    return {
      id: str(f.id, '') || newId('c'),
      name: str(f.name, ''),
      workplace: Workplace.from(f.workplace),
      leader: Seat.from(f.leader),
      members: list(f.members, Seat.from),
      limits: Limits.from(f.limits),
      badge: Badge.from(f.badge)
    }
  },

  badge: (crew: Crew): Badge => crew.badge ?? Badge.derived(crew.id),

  /** A seat by role name in any case, the leader's included. */
  seat(crew: Crew, role: string): Seat | null {
    const wanted = role.toLowerCase()
    return [crew.leader, ...crew.members].find((seat) => seat.role.toLowerCase() === wanted) ?? null
  },

  /** The seat with its permission kept within the leader's. */
  effective: (crew: Crew, seat: Seat): Seat => ({ ...seat, permission: Permission.clampTo(seat.permission, crew.leader.permission) })
}

const FILE = 'teams.json'

/** Crews saved before badges existed get one in file order, each unlike the crew before it. */
function fillBadges(all: { id?: unknown; badge?: unknown }[]): Badge[] {
  const badges: Badge[] = []
  for (const crew of all) {
    const badge = Badge.from(crew.badge) ?? Badge.pick(str(crew.id, ''), badges)
    crew.badge = badge
    badges.push(badge)
  }
  return badges
}

/** Changes the file's crews as they were read, so what a newer Cosmo wrote into the others stays. */
function change(store: Store, edit: (all: Fields[], badges: Badge[]) => void): void {
  store.updateJson(FILE, listOf(fields), (all) => edit(all, fillBadges(all)))
}

export function load(store: Store): Crew[] {
  const all = store.readJson(FILE, listOf(Crew.from))
  fillBadges(all)
  return all
}

/** Save a crew; a new one without a badge gets its own. */
export function upsert(store: Store, crew: Crew): void {
  change(store, (all, badges) => {
    const existing = all.find((other) => other.id === crew.id)
    if (existing) Object.assign(existing, crew, { badge: crew.badge ?? existing.badge })
    else all.push({ ...crew, badge: crew.badge ?? Badge.pick(crew.id, badges) })
  })
}

export function remove(store: Store, id: string): void {
  change(store, (all) => {
    const at = all.findIndex((crew) => crew.id === id)
    if (at >= 0) all.splice(at, 1)
  })
}

// ---- templates ----

const seat = (role: string, agent: AgentKind, effort: Effort, permission: Permission, instructions: string): Seat => ({
  role,
  agent,
  model: 'default',
  effort,
  permission,
  instructions
})
const lead = (instructions: string, effort: Effort = 'high'): Seat => seat('lead', 'claude_code', effort, 'cli', instructions)

type TemplateRow = [id: string, name: string, workplace: Workplace, maxParallel: number, leader: Seat, ...members: Seat[]]

const TEMPLATES: TemplateRow[] = [
  [
    'tdd-pair', 'TDD pair', 'shared', 2,
    lead('Drive test-first: have `tests` write failing tests for each requirement, then `coder` make them pass. Repeat until all acceptance criteria are covered.'),
    seat('tests', 'claude_code', 'medium', 'inherit', 'Write failing tests that describe the behaviour. Never change production code.'),
    seat('coder', 'codex', 'high', 'inherit', 'Make the failing tests pass with the simplest code. Never delete or weaken a test.')
  ],
  [
    'coder-reviewer', 'Coder + reviewer', 'shared', 1,
    lead('Have `coder` implement, then `reviewer` review the diff against the manifest and acceptance criteria. Loop until the reviewer approves.'),
    seat('coder', 'claude_code', 'high', 'inherit', 'Implement the task in small commits.'),
    seat(
      'reviewer', 'codex', 'high', 'plan',
      'Read-only. Review `git diff` against .cosmo/manifest.md and the acceptance criteria. Report [BLOCKER]/[WARN] items with file:line.'
    )
  ],
  [
    'docs-diagrams', 'Docs + diagrams', 'shared', 2,
    lead('Have `docs` update the documentation and `diagrams` keep .cosmo/diagrams in sync with the code.'),
    seat('docs', 'claude_code', 'medium', 'inherit', 'Write and update documentation from the code. No code changes.'),
    seat('diagrams', 'claude_code', 'medium', 'inherit', 'Follow the cosmo-uml skill; update the diagrams that the change affects.')
  ],
  [
    'security-fix', 'Security fix', 'shared', 1,
    lead('Have `fixer` fix the vulnerability, then `verifier` try to reproduce and confirm the fix with a test.'),
    seat('fixer', 'claude_code', 'high', 'inherit', 'Fix the root cause, add a regression test, keep the change minimal.'),
    seat('verifier', 'codex', 'high', 'plan', 'Read-only. Try to reproduce the issue on the fixed code and report whether it is closed.')
  ],
  [
    'full-team', 'Full software team', 'worktree', 3,
    lead('Run the whole flow: architect → planner → developers in parallel → reviewer, tester, security → refactorer. Integrate and report.', 'max'),
    seat('architect', 'claude_code', 'high', 'inherit', 'Design: update .cosmo/diagrams and docs/design. Read code, do not change it.'),
    seat('planner', 'claude_code', 'medium', 'inherit', 'Split the work into small tasks for the developers, with acceptance criteria.'),
    seat('dev-1', 'codex', 'high', 'inherit', 'Implement the tasks given to you.'),
    seat('dev-2', 'codex', 'high', 'inherit', 'Implement the tasks given to you.'),
    seat('dev-3', 'claude_code', 'high', 'inherit', 'Implement the tasks given to you.'),
    seat('reviewer', 'claude_code', 'high', 'plan', 'Read-only review against the manifest and acceptance criteria.'),
    seat('tester', 'antigravity', 'medium', 'inherit', 'Write and run tests; report failures with reproduction steps.'),
    seat('security', 'claude_code', 'high', 'plan', 'Read-only security review of the diff (injection, secrets, auth, deps).'),
    seat('refactorer', 'codex', 'medium', 'inherit', 'After review, remove duplication and simplify without changing behaviour.')
  ]
]

/** The built-in crew templates, each as a new crew to edit. */
export const templates = (): Template[] =>
  TEMPLATES.map(([id, name, workplace, max_parallel, leader, ...members]) => ({
    id,
    crew: { ...Crew.default(), name, workplace, leader: { ...leader }, members: members.map((member) => ({ ...member })), limits: { max_parallel, max_minutes: 60 } }
  }))
