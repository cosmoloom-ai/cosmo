import fs from 'node:fs'
import { indexFile, type Requests, Service } from './chat_search/service'
import type { Found, Places, Question } from './chat_search/types'
import { Thread } from './util/thread'

export type { ChatHit, Found, Places, Question } from './chat_search/types'

/** With what was read by then, an answer comes after this long at the latest. */
const PATIENCE_MS = 700
/** The first look at many gigabytes of conversations; the disk may be slow. */
const LONGEST_MS = 10 * 60_000
const thread = new Thread<Requests>('chats.js', () => new Service(), LONGEST_MS, 'Reading the conversations takes too long.')

/** What was said in the conversations with agents: those on record with the agents, and those that Cosmo keeps. */
export const chatSearch = {
  isBuilt: (): boolean => fs.existsSync(indexFile()),
  refresh: (places: Places): Promise<void> => thread.ask('refresh', places),
  search: (places: Places, question: Question): Promise<Found> => thread.ask('search', places, question, PATIENCE_MS)
}

/** The same for a program that ends with its answer: everything is read first. */
export async function searchChats(places: Places, question: Question): Promise<Found> {
  const service = new Service()
  try {
    return await service.search(places, question, null)
  } finally {
    service.close()
  }
}
