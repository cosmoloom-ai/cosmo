// Before packaging: is the native code there for the target? node-pty ships macOS and Windows binaries only; on Linux `npm install`
// compiles it, for that machine. Speech to text comes built for each system, and npm installs only the one of this machine.
import { existsSync } from 'node:fs'
import { join } from 'node:path'

const ARCH = ['ia32', 'x64', 'armv7l', 'arm64', 'universal']
export default function check({ electronPlatformName: platform, arch, packager }) {
  const pty = join(packager.projectDir, 'node_modules/node-pty')
  const own = platform === process.platform && ARCH[arch] === process.arch && existsSync(join(pty, 'build/Release/pty.node'))
  const speech = `@fugood/node-whisper-${platform}-${ARCH[arch]}`
  if (!existsSync(join(packager.projectDir, 'node_modules', speech))) throw new Error(`${speech} is not installed: dictation would not work. Package on such a machine, or install it with npm install --no-save --force ${speech}`)
  if (!own && !existsSync(join(pty, 'prebuilds', `${platform}-${ARCH[arch]}`))) {
    throw new Error(`node-pty has no binary for ${platform}-${ARCH[arch]}: terminals would not start. Run npm install and package on such a machine.`)
  }
}
