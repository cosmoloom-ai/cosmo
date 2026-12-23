/** Reads long Markdown texts away from the window's thread. */
import { lexer, type Token } from 'marked'

export interface MarkdownReply {
  id: number
  tokens: Token[]
}
const scope = self as unknown as { postMessage(reply: MarkdownReply): void; onmessage: ((event: MessageEvent<{ id: number; text: string }>) => void) | null }
scope.onmessage = ({ data: { id, text } }) => {
  const tokens = lexer(text, { gfm: true })
  // The table of links is on the list itself and is used up by now.
  scope.postMessage({ id, tokens: [...tokens] })
}
