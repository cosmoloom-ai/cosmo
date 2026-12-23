import type { FilePlace, KernelState, PythonChoice } from '../../shared/files'
import type { App } from '../app'
import type { KernelPatch } from '../files/kernels'
import { stream } from '../ipc/live'

/** Running the cells of notebooks. The window asks the user before the first cell of a notebook runs. */
export const notebooksFeature = (app: App) => {
  const { kernels } = app.files
  const checked = (place: FilePlace): FilePlace => (app.files.roots.content(place.root, place.path), place)
  return {
    call: {
      pythons: ({ root, path }: FilePlace): PythonChoice[] => kernels.choices(root, app.files.roots.content(root, path)),
      run: (place: FilePlace, code: string, python: string | null): void => kernels.run(checked(place), code, python),
      interrupt: (place: FilePlace): void => kernels.interrupt(checked(place)),
      /** Ends the kernel; the next cell starts a new one. */
      stop: (place: FilePlace): Promise<void> => kernels.stop(checked(place)),
      /** Installs `ipykernel` into the environment of an interpreter. */
      install: (place: FilePlace, python: string | null): Promise<void> => kernels.install(checked(place), python)
    },
    live: {
      /** The kernel of an open notebook; it ends when nobody follows it any more. */
      kernel: stream<FilePlace, KernelState, KernelPatch>((place, send) => {
        const { ws } = app.files.roots.workspace(place.root)
        return kernels.follow(ws.root, place, app.files.roots.content(place.root, place.path), send)
      })
    }
  }
}
