import { create } from 'zustand'

/** The pictures the user gave to each terminal, the newest last. */
const usePictures = create<Readonly<Record<string, readonly string[]>>>(() => ({}))
const MOST = 16
const NONE: readonly string[] = []

export const isPicture = (file: string): boolean => /\.(png|jpe?g|gif|webp)$/i.test(file)
export const picturesOf = (name: string): readonly string[] => usePictures.getState()[name] ?? NONE
export const usePicturesOf = (name: string): readonly string[] => usePictures((all) => all[name] ?? NONE)

export function givePictures(name: string, files: readonly string[]): void {
  const pictures = files.filter(isPicture)
  if (pictures.length) usePictures.setState((all) => ({ [name]: [...(all[name] ?? NONE).filter((file) => !pictures.includes(file)), ...pictures].slice(-MOST) }))
}
