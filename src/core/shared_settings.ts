import path from 'node:path'
import { configDir } from './config/dir'
import { lenient, noteWarnings, type Readers } from './config/settings_file'
import { setJsonFields } from './store'
import { Emitter } from './util/emitter'
import { num } from './util/fields'

/** Settings that every view reads from one copy in memory: read from their file once, saved with every change. */
export class SharedSettings<T extends object> {
  private value: Readonly<T> | null = null
  /** Changes that are not in the file yet, because saving them failed. */
  private unsaved: Partial<T> = {}
  private readonly events = new Emitter<{ change: void }>()

  /** `file` is a name in Cosmo's settings folder. The readers also bring values into their range. */
  constructor(
    private readonly file: string,
    private readonly defaults: () => T,
    private readonly readers: Readers<T>
  ) {}

  private path = (): string => path.join(configDir(), this.file)

  /** The settings: another object after each change, never changed in place. */
  get(): Readonly<T> {
    if (!this.value) {
      const { value, warnings } = lenient(this.path(), this.defaults(), this.readers)
      noteWarnings(warnings)
      this.value = value
    }
    return this.value
  }

  /** Call `listener` after every change; returns how to stop. */
  onChange = (listener: (settings: Readonly<T>) => void): (() => void) => this.events.on('change', () => listener(this.get()))

  /** Change the settings. They hold at once, even when this throws because they could not be saved; the next change saves them too. */
  update(change: (settings: T) => void): void {
    const before = this.get()
    const draft = structuredClone(before) as T
    change(draft)
    const changed: Partial<T> = {}
    for (const key of Object.keys(this.readers) as (keyof T)[]) {
      const value = this.readers[key](draft[key])
      if (JSON.stringify(value) !== JSON.stringify(before[key])) changed[key] = value
    }
    if (!Object.keys(changed).length) return
    this.value = { ...before, ...changed }
    this.events.emit('change')
    // Only what changed: another Cosmo may have changed the rest meanwhile.
    Object.assign(this.unsaved, changed)
    setJsonFields(this.path(), this.unsaved)
    this.unsaved = {}
  }
}

/** Reads a number, brought between `low` and `high`. */
export const between =
  (low: number, high: number) =>
  (raw: unknown): number => {
    const n = num(raw)
    if (!Number.isFinite(n)) throw new Error('expected a number')
    return Math.min(Math.max(n, low), high)
  }
