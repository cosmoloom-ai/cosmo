import { logWarn } from '../store'
import { loadLibrary } from '../term/pty'
import { reason } from '../util/paths'
import { run } from './server'

/**
 * The background core's program: `main <folder>`. It says `ready` when apps can connect. (No `import()` in anything it uses: the app
 * may be replaced by a newer one while it runs.)
 */
process.stdout.on('error', () => {})
// Every agent and shell would go with it.
process.on('uncaughtException', (e) => logWarn(`background core: ${e.stack ?? e.message}`))
process.on('unhandledRejection', (e) => logWarn(`background core: ${reason(e)}`))

try {
  loadLibrary()
  const core = await run(process.argv[2]!)
  // It outlives the window and the terminal it was started from; the computer shutting down ends it.
  process.on('SIGHUP', () => {})
  for (const signal of ['SIGTERM', 'SIGINT'] as const) process.on(signal, () => void core.stop())
  process.stdout.write('ready\n')
  await core.ended
  process.exit(0)
} catch (e) {
  process.stderr.write(reason(e), () => process.exit(1))
}
