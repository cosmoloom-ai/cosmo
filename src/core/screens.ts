/** Screens (optional): designs as self-contained HTML pages in `.cosmo/ui/` that run in any browser. */

export { canvasData, canvasFile, canvasHtml, writeCanvas } from './screens/canvas'
export { Device } from './screens/device'
export { Screen, choose, chosen, delete_, fileUrl, htmlPath, list, nameFor, save, setPositions, thumbPath, uniqueName, validName } from './screens/files'
export { extractHtml, htmlTitle, statesOf } from './screens/html'
export { agentRequestRevise, agentRequestVariant, guide } from './screens/prompts'
export { type ThumbRenderer, headlessBrowser, renderThumb, setThumbRenderer } from './screens/thumbs'
