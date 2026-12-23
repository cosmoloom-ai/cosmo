import path from 'node:path'
import { app } from 'electron'

/**
 * Electron's own files (cache, cookies). Cosmo's settings are in core's config folder, shared with the `cosmo` command. Imported
 * before anything else: should the start fail, Electron would put them among the settings.
 */
app.setPath('userData', process.env.COSMO_ELECTRON_DATA_DIR || path.join(app.getPath('appData'), 'cosmo-electron'))
