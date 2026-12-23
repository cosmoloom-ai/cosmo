import path from 'node:path'
import * as memory from '../core/memory'
import type { Context, Words } from './context'

export function add(c: Context, { words: [topic, ...text] }: Words): void {
  c.say(`Saved to .cosmo/memory/${memory.append(c.store, topic!, c.role, text.join(' '))}.md`)
}

export function list(c: Context): void {
  for (const { name } of memory.list(c.store)) c.say(path.join(c.store.memoryDir(), `${name}.md`))
}
