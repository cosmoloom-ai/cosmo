/** Images in a terminal's text (Kitty graphics, Sixel, iTerm2 files): finding them, their limits and sizes. No Node here: the window uses it as well. */
export { MAX_COMMAND_BYTES, MAX_DIMENSION, MAX_PIXELS, MAX_SEQUENCE_BYTES, STORAGE_LIMIT_BYTES } from './limits'
export { decodeBase64, encodeBase64, imageSize, iterm2Size, latin1, type Size, sixelSize } from './sizes'
export { concat, type ImageProtocol, ImageStream, sequence } from './stream'
