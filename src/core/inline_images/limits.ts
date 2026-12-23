/** The longest Sixel or iTerm2 sequence taken in, in bytes. */
export const MAX_SEQUENCE_BYTES = 8 << 20
/** The longest Kitty command, in bytes. */
export const MAX_COMMAND_BYTES = 16 << 20
export const MAX_PIXELS = 8_000_000
/** Most pixels an image is wide or high. */
export const MAX_DIMENSION = 10_000
/** Most image data a terminal's screen keeps, and most a file read for a program may have. */
export const STORAGE_LIMIT_BYTES = 64 << 20
