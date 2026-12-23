import { mentionPath, replyQuote } from '../../../core/session/composer_text'

/** The longest quote of a message that is answered. */
const REPLY = 400

/** What goes to the agent: the answered message quoted, the words, what was marked in a page, and the files by their path. `saidOf` takes it apart again. */
export const messageOf = (text: string, files: readonly string[], reply: string | null, cards: readonly { text: string }[] = []): string =>
  [reply && replyQuote(reply, REPLY), text.trim(), ...cards.map((card) => card.text), files.map(mentionPath).join('\n')].filter(Boolean).join('\n\n')
