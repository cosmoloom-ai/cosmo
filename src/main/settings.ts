import { AppConfig } from '../core/config'
import { Emitter } from '../core/util/emitter'

/** The user's settings (`config.json`), held once for the whole app. */
export class Settings extends Emitter<{ change: void }> {
  private config = AppConfig.load()

  get(): Readonly<AppConfig> {
    return this.config
  }

  /** Changes settings, tells who follows them and saves them. They hold for this app even when saving fails, which throws. */
  update(change: (config: AppConfig) => void): void {
    change(this.config)
    this.emit('change')
    AppConfig.save(this.config)
  }

  /** Reads the file again, after it was changed by hand. */
  reload(): void {
    this.config = AppConfig.load()
    this.emit('change')
  }
}
