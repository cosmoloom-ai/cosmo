import { replace, type Replace } from './apply'

/** Started by the version before, on Windows, with what to replace as its one argument. */
await replace(JSON.parse(process.argv[2]!) as Replace)
