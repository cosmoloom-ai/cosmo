import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { run } from './run'

/** This file is the program, not a part of another. */
function isProgram(): boolean {
  try {
    return !!process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)
  } catch {
    return false
  }
}

if (isProgram()) {
  // The reader left (`cosmo … | head -1`): nobody wants the rest.
  process.stdout.on('error', (e: NodeJS.ErrnoException) => process.exit(e.code === 'EPIPE' ? 0 : 1))
  const code = await run(process.argv.slice(2))
  // Leave as soon as everything is written, whatever still holds the event loop.
  await Promise.all([process.stdout, process.stderr].map((stream) => new Promise((done) => stream.write('', done))))
  process.exit(code)
}
