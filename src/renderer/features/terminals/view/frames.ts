import type { FrameEdit, KittyImage, Pixels } from '../../../../core/vt/kitty'

type Canvas = OffscreenCanvas
const blank = (width: number, height: number): Canvas => new OffscreenCanvas(width, height)

async function unpack(data: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([data as BlobPart]).stream().pipeThrough(new DecompressionStream('deflate'))
  return new Uint8Array(await new Response(stream).arrayBuffer())
}

/** What the browser can draw, from the pixels a program sent. */
async function decode({ width, height, format, compressed, data }: Pixels): Promise<ImageBitmap> {
  const bytes = compressed ? await unpack(data) : data
  if (format === 100) return createImageBitmap(new Blob([bytes as BlobPart], { type: 'image/png' }))
  const rgba = new Uint8ClampedArray(width * height * 4)
  if (format === 32) rgba.set(bytes.subarray(0, rgba.length))
  else {
    for (let from = 0, to = 0; to < rgba.length; from += 3, to += 4) {
      rgba[to] = bytes[from]!
      rgba[to + 1] = bytes[from + 1]!
      rgba[to + 2] = bytes[from + 2]!
      rgba[to + 3] = 255
    }
  }
  return createImageBitmap(new ImageData(rgba, width, height))
}

/** The frames of an image: the image itself, and those a program made of it. */
export class Frames {
  private frames: Canvas[] = []
  private data: Uint8Array | null = null
  private done: FrameEdit[] = []
  private version = -1
  private busy = false

  /** `ready`: there is something else to draw. */
  constructor(private readonly image: KittyImage, private readonly ready: () => void) {}

  /** Frame `n`, from 1. Null while it is being made. */
  get(n: number): Canvas | null {
    if (this.version !== this.image.version && !this.busy) void this.make()
    return this.frames[n - 1] ?? this.frames[0] ?? null
  }

  private async make(): Promise<void> {
    const { image } = this
    this.busy = true
    this.version = image.version
    try {
      const goesOn = this.data === image.data && this.done.every((edit, i) => image.edits[i] === edit)
      const frames = goesOn ? this.frames : [blank(image.width, image.height)]
      if (!goesOn) {
        frames[0]!.getContext('2d')!.drawImage(await decode(image), 0, 0)
        this.done = []
      }
      for (const edit of image.edits.slice(this.done.length)) {
        await apply(frames, edit, image)
        this.done.push(edit)
      }
      this.data = image.data
      this.frames = frames
    } catch {
      // Data that is no image shows nothing, as in other terminals.
    }
    this.busy = false
    this.ready()
  }
}

async function apply(frames: Canvas[], edit: FrameEdit, { width, height }: KittyImage): Promise<void> {
  const at = edit.frame - 1
  if (edit.made) {
    const canvas = blank(width, height)
    const context = canvas.getContext('2d')!
    const base = frames[edit.made.base - 1]
    if (base) context.drawImage(base, 0, 0)
    else {
      const [r, g, b, a] = [24, 16, 8, 0].map((shift) => (edit.made!.background >>> shift) & 0xff)
      context.fillStyle = `rgba(${r}, ${g}, ${b}, ${a! / 255})`
      context.fillRect(0, 0, width, height)
    }
    frames[at] = canvas
  }
  const context = frames[at]?.getContext('2d')
  if (!context) return
  if (edit.kind === 'pixels') {
    const part = await decode(edit.pixels)
    if (edit.replace) context.clearRect(edit.x, edit.y, part.width, part.height)
    context.drawImage(part, edit.x, edit.y)
    part.close()
    return
  }
  const from = frames[edit.from - 1]
  if (!from) return
  if (edit.replace) context.clearRect(edit.x, edit.y, edit.width, edit.height)
  context.drawImage(from, edit.from_x, edit.from_y, edit.width, edit.height, edit.x, edit.y, edit.width, edit.height)
}

/** The frame an animation shows after `ms`, and how long it stays (null: it does not move on). */
export function frameAt({ gaps, animation }: KittyImage, ms: number): { frame: number; next: number | null } {
  const total = gaps.reduce((sum, gap) => sum + gap, 0)
  if (animation.state === 'stopped' || gaps.length < 2 || total <= 0) return { frame: animation.frame, next: null }
  const last = gaps.findLastIndex((gap) => gap > 0) + 1
  const rounds = animation.state === 'loading' ? 1 : animation.loops || Infinity
  if (ms >= total * rounds) return { frame: last, next: null }
  let left = ms % total
  for (let i = 0; i < gaps.length; i++) {
    if (left < gaps[i]!) return { frame: i + 1, next: gaps[i]! - left }
    left -= gaps[i]!
  }
  return { frame: last, next: null }
}
