/** What was picked in the palette, newest first, by the id of its row. */
const KEY = 'palette used'
const KEPT = 40

const read = (): string[] => JSON.parse(localStorage.getItem(KEY) ?? '[]') as string[]

export const recent = (): readonly string[] => read()
export const remember = (id: string): void => localStorage.setItem(KEY, JSON.stringify([id, ...read().filter((other) => other !== id)].slice(0, KEPT)))
