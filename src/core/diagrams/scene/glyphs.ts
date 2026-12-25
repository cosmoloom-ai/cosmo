/** Which icon a node shows. */

import * as tech from '../../tech'
import { matchTech } from '../icon_names'
import type { Node } from '../model'
import { lookOf } from '../shapes'
import type { Opts } from './options'
import { lucide } from './painter'
import type { Icon } from './types'

const ROLE_ICONS: Record<string, string> = {
  dataset: 'table-2',
  'feature-store': 'boxes',
  training: 'dumbbell',
  'model-registry': 'library',
  model: 'box',
  inference: 'rocket',
  monitoring: 'activity',
  'vector-db': 'database-zap',
  llm: 'sparkles',
  prompt: 'message-square-text',
  embedding: 'binary',
  pipeline: 'workflow',
  notebook: 'notebook-pen',
  'experiment-tracking': 'flask-conical',
  labeling: 'tags',
  agent: 'bot',
}

const CATEGORY_ICONS: Record<string, string> = {
  compute: 'cpu',
  containers: 'container',
  serverless: 'zap',
  storage: 'hard-drive',
  data: 'database',
  integration: 'workflow',
  network: 'network',
  edge: 'globe',
  security: 'shield',
  identity: 'key-round',
  observability: 'activity',
  analytics: 'chart-column',
  'ai-ml': 'brain',
  management: 'settings-2',
}

/** The words for `data.mlRole` and `data.category`. */
export const ROLES: readonly string[] = Object.keys(ROLE_ICONS)
export const CATEGORIES: readonly string[] = Object.keys(CATEGORY_ICONS)

export const roleIcon = (role: string): string => ROLE_ICONS[role] ?? 'box'
export const categoryIcon = (category: string): string => CATEGORY_ICONS[category] ?? 'cloud'

/** A bundled technology logo for a name ("PyTorch", "torch", "postgres"). */
export function techLogo(name: string): Icon | null {
  const slug = tech.find(name) ?? matchTech(name)
  return slug === null ? null : { kind: 'tech', slug, color: `#${tech.get(slug)![1].toLowerCase()}` }
}

/** The node's icon: a vendor pack's, a technology logo, or a neutral one. */
export function nodeGlyph(n: Node, opts: Opts): Icon | null {
  const path = opts.packIcon?.(n)
  if (path) return { kind: 'file', path }
  const { tech: technology, mlRole, category, provider } = n.data
  const logo = technology ? techLogo(technology) : null
  if (logo) return logo
  if (mlRole != null) return lucide(roleIcon(mlRole))
  if (category != null) return lucide(categoryIcon(category))
  if (provider != null) return lucide(provider === 'on-prem' ? 'building-2' : 'cloud')
  const look = lookOf(n.type)
  return look?.glyph ? lucide(look.icon) : technology != null ? lucide('box') : null
}
