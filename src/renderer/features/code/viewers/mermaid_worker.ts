/** Lays out and draws Mermaid texts away from the window's thread. */
import { arrangeForView } from '../../../../core/diagrams/layout'
import { build } from '../../../../core/diagrams/scene'
import { type Palette, toSvg } from '../../../../core/diagrams/svg'
import { parse } from '../../../../core/mermaid_parse'

export interface MermaidQuestion {
  id: number
  text: string
  palette: Palette
  texts: Record<string, string>
}
export interface Drawing {
  svg: string
  w: number
  h: number
}
export interface MermaidReply {
  id: number
  /** Null: another kind of Mermaid diagram than those that can be drawn here. */
  drawing: Drawing | null
}

const scope = self as unknown as { postMessage(reply: MermaidReply): void; onmessage: ((event: MessageEvent<MermaidQuestion>) => void) | null }

function draw({ text, palette, texts }: MermaidQuestion): Drawing | null {
  const diagram = parse(text)
  if (!diagram) return null
  const [placed] = arrangeForView(diagram)
  return toSvg(build(placed, { t: (key) => texts[key] ?? key }), palette, '', null, () => null)
}

scope.onmessage = ({ data }) => {
  let drawing: Drawing | null = null
  try {
    drawing = draw(data)
  } catch {
    // Half a text, while it is being written.
  }
  scope.postMessage({ id: data.id, drawing })
}
