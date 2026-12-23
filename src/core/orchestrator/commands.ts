import fs from 'node:fs'

const COMMAND = /^\s*\/([\w.-]+(?::[\w.-]+)*)(?:\s|$)/

/**
 * Whether an agent reads `text` as one of its commands (`/compact`), not as words for the model. `known`: the names it is known to have.
 * No list has all of them, so any other name counts too, unless it is a file or folder: "/tmp is full" is text.
 */
export function isCommand(text: string, known: ReadonlySet<string>): boolean {
  const [, name] = COMMAND.exec(text) ?? []
  return name !== undefined && (known.has(name) || !fs.existsSync(`/${name}`))
}

/** How many of the messages that wait go together as one prompt: a command alone, others up to the next command. */
export function batchSize(texts: readonly string[], alone: (text: string) => boolean): number {
  const at = texts.findIndex(alone)
  return at < 0 ? texts.length : Math.max(at, 1)
}
