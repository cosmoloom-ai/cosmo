/**
 * The rule library and the presets that switch rules on. General groups are offered in every manifest; the groups of a domain only where
 * a preset that uses them is chosen, so a web manifest is never cluttered with firmware rules.
 */

import { RULES } from './rules'

const GROUPS = ['architecture', 'solid', 'simplicity', 'quality', 'mobile', 'embedded', 'fpga', 'hls', 'ml', 'standards'] as const
export type Group = (typeof GROUPS)[number]

/** The preset a domain group belongs to. */
const DOMAINS: Partial<Record<Group, Preset>> = { mobile: 'mobile', embedded: 'embedded', fpga: 'fpga', hls: 'fpga', ml: 'ml' }

export const Group = {
  /** In the order they are shown. */
  all: (): readonly Group[] => GROUPS,
  key: (g: Group): string => `rules.cat.${g}`,
  /** Whether these presets have the group's rules. */
  offered: (g: Group, presets: readonly Preset[]): boolean => !DOMAINS[g] || presets.includes(DOMAINS[g]),
}

const LEVELS = ['required', 'recommended'] as const

/** How firm a rule is, strictest first. Nothing is enforced: `required` tells agents to ask before they deviate, `recommended` to have a reason. */
export type Level = (typeof LEVELS)[number]
export const Level = { all: (): readonly Level[] => LEVELS }

export interface Rule {
  code: string
  group: Group
  title: string
  summary: string
  /** What agents are told. */
  instructions: string
  /** Unless the preset that switches it on says otherwise. */
  level: Level
}

const byCode = new Map(RULES.map((r) => [r.code, r]))
/** The rule of a code; null for one of another version. */
export const rule = (code: string): Rule | null => byCode.get(code) ?? null

/** The rules offered for these presets, in library order. */
export const libraryFor = (presets: readonly Preset[]): Rule[] => RULES.filter((r) => Group.offered(r.group, presets))

/** Codes of older files and what they are called now. */
export const RENAMED = { 'P-STATIC-MEM': 'P-EMB-MEM', 'P-CDC': 'P-FPGA-CDC', 'P-REPRO': 'P-ML-REPRO' }

const SOLID = ['P-SRP', 'P-OCP', 'P-LSP', 'P-ISP', 'P-DIP']
const SIMPLE = ['P-DRY', 'P-KISS', 'P-YAGNI']
const group = (g: Group): string[] => RULES.filter((r) => r.group === g).map((r) => r.code)

/** The rules a preset switches on, and the levels that differ from the rules' own. */
const PRESETS = {
  web: { rules: ['P-HEX', 'P-ACYCLIC', 'P-API-VER', 'P-DDD', ...SOLID, ...SIMPLE, 'P-TDD', 'P-CLEAN-CODE'] },
  mobile: { rules: ['P-HEX', 'P-ACYCLIC', 'P-API-VER', ...SOLID, ...SIMPLE, 'P-TDD', 'P-CLEAN-CODE', ...group('mobile')], levels: { 'P-HEX': 'recommended' } },
  desktop: { rules: ['P-HEX', 'P-ACYCLIC', ...SOLID, ...SIMPLE, 'P-CLEAN-CODE'], levels: { 'P-HEX': 'recommended' } },
  library: { rules: ['P-ACYCLIC', 'P-API-VER', ...SOLID, ...SIMPLE, 'P-TDD', 'P-CLEAN-CODE'], levels: { 'P-TDD': 'required', 'P-YAGNI': 'required' } },
  cli: { rules: ['P-ACYCLIC', 'P-SRP', 'P-DIP', ...SIMPLE, 'P-TDD', 'P-CLEAN-CODE'], levels: { 'P-KISS': 'required' } },
  embedded: { rules: ['P-ACYCLIC', 'P-SRP', 'P-DIP', ...SIMPLE, 'P-TDD', 'P-CLEAN-CODE', ...group('embedded')], levels: { 'P-KISS': 'required' } },
  fpga: { rules: ['P-SRP', ...SIMPLE, 'P-TDD', 'P-CLEAN-CODE', ...group('fpga'), ...group('hls')] },
  ml: { rules: ['P-ACYCLIC', 'P-SRP', ...SIMPLE, 'P-TDD', 'P-CLEAN-CODE', ...group('ml')] },
} satisfies Record<string, { rules: string[]; levels?: Record<string, Level> }>

/** The kind of project a manifest's rules are chosen for. */
export type Preset = keyof typeof PRESETS

export const Preset = {
  all: (): Preset[] => Object.keys(PRESETS) as Preset[],
  key: (p: Preset): string => `preset.${p}`,
  /** A preset by its name in a file (`web_saas` in old ones); null for one of a newer version. */
  fromId: (id: unknown): Preset | null => (id === 'web_saas' ? 'web' : (Preset.all().find((p) => p === id) ?? null)),
  /** The rules it switches on, with their levels. */
  levels: (p: Preset): Map<string, Level> => {
    const { rules, levels = {} }: { rules: string[]; levels?: Record<string, Level> } = PRESETS[p]
    return new Map(rules.map((code) => [code, levels[code] ?? byCode.get(code)!.level]))
  },
}
