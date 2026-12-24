import { contextBridge } from 'electron'

/**
 * In the pages of the built-in browser. Electron takes `prompt` away from pages, whose scripts then stop at it; the one of an empty frame
 * still asks, and Cosmo shows the question as it does for `alert` and `confirm`.
 */
contextBridge.executeInMainWorld({
  func: () => {
    window.prompt = (...words) => {
      const frame = document.createElement('iframe')
      frame.hidden = true
      document.documentElement.append(frame)
      try {
        return frame.contentWindow!.prompt(...words)
      } finally {
        frame.remove()
      }
    }
  }
})
