import { STORAGE_LIMIT_BYTES } from '../../inline_images'
import { kittyChunks } from './command'
import type { FrameEdit, KittyImage, KittyPlacement, Pixels } from './image'

/** Images and what shows them, within a limit of memory. */
export class ImageStore {
  private readonly images = new Map<number, KittyImage>()
  private readonly shown = new Set<KittyPlacement>()
  private bytes = 0
  private versions = 0
  /** Ids for images that came without one; programs use small ones. */
  private nextId = 0x8000_0001

  constructor(private readonly changed: () => void) {}

  placements(): Iterable<KittyPlacement> {
    return this.shown
  }

  ids(): number[] {
    return [...this.images.keys()]
  }

  /** An image by its id, or the newest with a program's `number`. */
  find(id: number, no: number): KittyImage | null {
    if (id) return this.images.get(id) ?? null
    return (no && [...this.images.values()].findLast((image) => image.number === no)) || null
  }

  /** Keep an image; one with the same id goes, and what shows it. */
  add(id: number, no: number, pixels: Pixels): KittyImage {
    const image: KittyImage = {
      ...pixels,
      id: id || this.nextId++,
      number: no,
      gaps: [0],
      edits: [],
      animation: { state: 'stopped', loops: 0, frame: 1 },
      version: ++this.versions
    }
    this.drop([image.id])
    this.images.set(image.id, image)
    this.grow(image, image.data.length)
    return image
  }

  /** The pixels of `image` are about to change, by `size` more bytes. */
  touch(image: KittyImage, size: number): void {
    image.version = ++this.versions
    this.grow(image, size)
    this.changed()
  }

  /** Take the frames of an animation away; the image itself stays. */
  dropFrames(image: KittyImage): void {
    this.bytes -= size(image) - image.data.length
    image.gaps.length = 1
    image.edits.length = 0
  }

  show(placement: KittyPlacement): void {
    this.shown.add(placement)
    if (placement.at && 'marker' in placement.at) {
      // Its row left the history, or was deleted.
      placement.at.marker.onDispose(() => this.hide((p) => p === placement))
    }
    this.changed()
  }

  /** Take placements away, with those placed beside them. Returns the ids of their images. */
  hide(match: (p: KittyPlacement) => boolean): Set<number> {
    const images = new Set<number>()
    for (let gone = [...this.shown].filter(match); gone.length; ) {
      for (const p of gone) {
        this.shown.delete(p)
        images.add(p.image.id)
        if (p.at && 'marker' in p.at) p.at.marker.dispose()
      }
      const last = gone
      gone = [...this.shown].filter((p) => p.at && 'parent' in p.at && last.includes(p.at.parent))
    }
    if (images.size) this.changed()
    return images
  }

  /** Forget images, and what shows them. */
  drop(ids: Iterable<number>): void {
    for (const id of ids) {
      const image = this.images.get(id)
      if (!image) continue
      this.hide((p) => p.image === image)
      this.images.delete(id)
      this.bytes -= size(image)
    }
  }

  /** Forget those of the images nothing shows any more. */
  dropUnused(ids: Iterable<number>): void {
    const used = this.used()
    this.drop([...ids].filter((id) => !used.has(id)))
  }

  private used(): Set<number> {
    return new Set([...this.shown].map((p) => p.image.id))
  }

  /** Count `more` bytes for `image` and make room: images nobody sees go first, then the oldest, `image` last. */
  private grow(image: KittyImage, more: number): void {
    this.bytes += more
    if (this.bytes <= STORAGE_LIMIT_BYTES) return
    const used = this.used()
    const others = this.ids().filter((id) => id !== image.id)
    for (const id of [...others.filter((i) => !used.has(i)), ...others.filter((i) => used.has(i)), image.id]) {
      if (this.bytes <= STORAGE_LIMIT_BYTES) return
      this.drop([id])
    }
  }

  /** The commands that bring the images to a fresh terminal without showing them; the newest, within `budget` bytes. */
  restore(budget: number): string {
    const parts: string[] = []
    for (const image of [...this.images.values()].reverse()) {
      budget -= size(image)
      if (budget < 0) break
      parts.push(restoreImage(image))
    }
    return parts.reverse().join('')
  }
}

const size = (image: KittyImage): number => image.edits.reduce((sum, edit) => sum + (edit.kind === 'pixels' ? edit.pixels.data.length : 0), image.data.length)

const pixelKeys = (p: Pixels): string => `f=${p.format},s=${p.width},v=${p.height}${p.compressed ? ',o=z' : ''}`

function restoreImage(image: KittyImage): string {
  const { id, gaps, animation } = image
  const parts = [kittyChunks(`a=t,q=2,i=${id}${image.number ? `,I=${image.number}` : ''},${pixelKeys(image)}`, image.data)]
  for (const edit of image.edits) parts.push(restoreEdit(`q=2,i=${id}`, edit))
  if (gaps.length > 1) {
    gaps.forEach((gap, i) => parts.push(`\x1b_Ga=a,q=2,i=${id},r=${i + 1},z=${gap || -1}\x1b\\`))
    const state = ['stopped', 'loading', 'running'].indexOf(animation.state) + 1
    parts.push(`\x1b_Ga=a,q=2,i=${id},s=${state},v=${animation.loops + 1},c=${animation.frame}\x1b\\`)
  }
  return parts.join('')
}

function restoreEdit(name: string, edit: FrameEdit): string {
  const { frame, made, x, y, replace } = edit
  if (edit.kind === 'copy') {
    const area = `x=${x},y=${y},X=${edit.from_x},Y=${edit.from_y},w=${edit.width},h=${edit.height}`
    return `\x1b_Ga=c,${name},r=${edit.from},c=${frame},${area},C=${replace ? 1 : 0}\x1b\\`
  }
  const target = made ? `c=${made.base},Y=${made.background}` : `r=${frame}`
  return kittyChunks(`a=f,${name},${target},x=${x},y=${y},X=${replace ? 1 : 0},${pixelKeys(edit.pixels)}`, edit.pixels.data)
}
