import { existsSync } from 'node:fs'
import path from 'node:path'
import { configDir } from '../core/config/dir'
import { readJson, replaceJson, setJsonFields } from '../core/store'
import { Emitter } from '../core/util/emitter'
import { DEFAULT_PREFS, patchPrefs, type Prefs, type PrefsPatch } from '../shared/prefs'

/** The values a choice may have, by its path in the file; what is not listed is checked by its type alone. */
const CHOICES: Record<string, readonly string[]> = {
  access: ['inherit', 'cli', 'plan', 'auto', 'full'], keep_awake: ['on', 'agent', 'off'], onboarding: ['pending', 'done'],
  'notices.position': ['top-left', 'top-right', 'bottom-left', 'bottom-right'],
  'chat.width': ['narrow', 'normal', 'wide', 'full'], 'updates.mode': ['off', 'check', 'auto'], 'updates.channel': ['stable', 'preview']
}

/** On since `defaults: 1`. Files are written whole, so an older one says `false` though nobody chose it. */
const NOW_ON = ['animations', 'pet']

type Json = Record<string, unknown>
const isObject = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value)

/** `raw` in the shape of `defaults`: a value of another kind falls back to its default and is named in `warnings`. */
function read(defaults: Json, raw: Json, warnings: string[], at = ''): Json {
  const out: Json = { ...defaults }
  for (const [key, value] of Object.entries(raw)) {
    const name = at + key
    // A choice this version does not know (a newer Cosmo wrote it) is kept as it is.
    if (!(key in defaults)) {
      out[key] = value
      continue
    }
    const normal = defaults[key]
    const ok = CHOICES[name] ? CHOICES[name].includes(String(value))
      : value === null || normal === null ? true
      : Array.isArray(normal) ? Array.isArray(value)
      : typeof value === typeof normal && !Array.isArray(value)
    if (!ok) warnings.push(`app.json: ${name}`)
    // A map the user fills (`ws_names`) has no keys of its own to check.
    else out[key] = isObject(normal) && Object.keys(normal).length && isObject(value) ? read(normal, value, warnings, `${name}.`) : value
  }
  return out
}

/** The window's choices on disk (`app.json`). */
export class PrefsFile extends Emitter<{ change: Prefs }> {
  private prefs: Prefs
  /** Choices that could not be saved yet (another Cosmo held the file); the next save takes them along. */
  private readonly unsaved = new Set<string>()
  /** Values that were not valid and fell back to their defaults. */
  readonly warnings: string[] = []

  constructor(readonly file = path.join(configDir(), 'app.json')) {
    super()
    this.prefs = this.load()
  }

  private load(): Prefs {
    return readJson(this.file, (raw) => {
      // No file yet: a new installation, which starts with the onboarding. An older file without the field is set up.
      if (!isObject(raw)) return DEFAULT_PREFS
      const isOlder = !('defaults' in raw)
      // From the next save on, `false` is the user's word.
      if (isOlder) for (const key of ['defaults', ...NOW_ON]) this.unsaved.add(key)
      const said = isOlder ? Object.fromEntries(Object.entries(raw).filter(([key]) => !NOW_ON.includes(key))) : raw
      return read({ ...DEFAULT_PREFS, onboarding: 'done' } as unknown as Json, said, this.warnings) as unknown as Prefs
    })
  }

  /** Reads the file again, after it was changed by hand. */
  reload(): void {
    this.prefs = this.load()
    this.emit('change', this.prefs)
  }

  get(): Prefs {
    return this.prefs
  }

  /** Changes some choices, tells who follows them and saves them. They hold for this window even when saving fails, which throws. */
  set(patch: PrefsPatch): Prefs {
    this.prefs = patchPrefs(this.prefs, patch)
    for (const key of Object.keys(patch)) this.unsaved.add(key)
    this.emit('change', this.prefs)
    this.save()
    return this.prefs
  }

  /** Writes only what changed, so a choice another Cosmo made meanwhile stays; a new file is written whole. */
  save(): void {
    if (!this.unsaved.size) return
    if (existsSync(this.file)) setJsonFields(this.file, Object.fromEntries([...this.unsaved].map((key) => [key, this.prefs[key as keyof Prefs]])))
    else replaceJson(this.file, this.prefs)
    this.unsaved.clear()
  }
}
