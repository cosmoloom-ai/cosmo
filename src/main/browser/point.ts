import { placeOf, framesOf } from '../../core/browser/source'
import { isLocal } from '../../core/browser/address'
import type { MarkedElement, Rect } from '../../shared/browser'
import type { Cdp } from './cdp'
import { describe } from './describe'
import type { Tab } from './tab'

const INK = { r: 58, g: 98, b: 224 }
/** How an element is shown that the mouse is on, or that an agent uses. */
const HIGHLIGHT = {
  contentColor: { ...INK, a: 0.16 }, paddingColor: { ...INK, a: 0.1 }, borderColor: { ...INK, a: 0.9 }, showInfo: true, showStyles: false, showAccessibilityInfo: false, showExtensionLines: false,
  contrastAlgorithm: 'aa'
}
const LARGEST_SCRIPT = 20_000_000

/** From now on a click in the page picks the element under it instead of using it. */
export async function startPointing(cdp: Cdp, picked: (node: number) => void): Promise<() => void> {
  await cdp.use('DOM', 'Overlay')
  const off = cdp.listen<{ backendNodeId: number }>('Overlay.inspectNodeRequested', ({ backendNodeId }) => picked(backendNodeId))
  await cdp.send('Overlay.setInspectMode', { mode: 'searchForNode', highlightConfig: HIGHLIGHT })
  return () => {
    off()
    cdp.try('Overlay.setInspectMode', { mode: 'none', highlightConfig: {} })
    cdp.try('Overlay.hideHighlight')
  }
}

/** Shows which element is meant, for a moment or until `hideHighlight`. */
export async function highlight(cdp: Cdp, at: { node: number } | { selector: string }): Promise<void> {
  await cdp.use('DOM', 'Overlay')
  const config = { ...HIGHLIGHT, showInfo: false }
  if ('node' in at) return void (await cdp.send('Overlay.highlightNode', { highlightConfig: config, backendNodeId: at.node }))
  const { root } = await cdp.send<{ root: { nodeId: number } }>('DOM.getDocument', { depth: 0 })
  const { nodeId } = await cdp.send<{ nodeId: number }>('DOM.querySelector', { nodeId: root.nodeId, selector: at.selector })
  if (nodeId) await cdp.send('Overlay.highlightNode', { highlightConfig: config, nodeId })
}
export const hideHighlight = (cdp: Cdp): void => cdp.attached ? cdp.try('Overlay.hideHighlight') : undefined

/** What an agent needs to find the element in the source. */
export async function elementOf(tab: Tab, node: number, folder: string): Promise<MarkedElement> {
  const { places, stack, ...element } = await tab.cdp!.call(node, describe)
  // Only a server of this computer is asked for its scripts: they are the task's own.
  const load = async (url: string): Promise<string | null> => {
    if (!isLocal(url)) return null
    const answer = await tab.contents!.session.fetch(url).catch(() => null)
    if (!answer?.ok || Number(answer.headers.get('content-length') ?? 0) > LARGEST_SCRIPT) return null
    return answer.text().catch(() => null)
  }
  return { ...element, source: await placeOf([...places, ...framesOf(stack)], folder, load).catch(() => null) }
}

/** Room around an element in its picture, so that one sees where it is. */
const AROUND = 24
/** A picture larger than this is of a whole part of the page: its points are enough. */
const LARGE = 900

/** The picture of a part of the page. */
export async function pictureOf(tab: Tab, { x, y, width, height }: Rect): Promise<Buffer> {
  const { cdp } = tab
  const { cssVisualViewport: seen } = await cdp!.send<{ cssVisualViewport: { pageX: number; pageY: number; clientWidth: number; clientHeight: number } }>('Page.getLayoutMetrics')
  const left = Math.max(0, x - AROUND)
  const top = Math.max(0, y - AROUND)
  const clip = { x: left + seen.pageX, y: top + seen.pageY, width: Math.max(1, Math.min(seen.clientWidth, x + width + AROUND) - left), height: Math.max(1, Math.min(seen.clientHeight, y + height + AROUND) - top) }
  const { data } = await cdp!.send<{ data: string }>('Page.captureScreenshot', { format: 'png', clip: { ...clip, scale: Math.max(clip.width, clip.height) > LARGE ? 1 : 2 } })
  return Buffer.from(data, 'base64')
}
