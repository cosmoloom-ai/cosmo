// node-pty's npm package ships its macOS `spawn-helper` without the executable
// bit; without it every terminal fails with "posix_spawnp failed".
import { chmodSync, existsSync } from 'node:fs'

for (const arch of ['darwin-arm64', 'darwin-x64']) {
  const helper = new URL(`../node_modules/node-pty/prebuilds/${arch}/spawn-helper`, import.meta.url)
  if (existsSync(helper)) chmodSync(helper, 0o755)
}
