/*
 * Updates from Cosmo's own releases. A release carries `latest.json` (its version, notes and downloads) and an Ed25519
 * signature of it; a download must be the one it names. The new version is unpacked beside the install and takes its place
 * when the app quits.
 */
export { waitForPrevious } from './apply'
export { currentNotes, notesSeen, unseenNotes } from './notes'
export { releasePage } from './releases'
export { Updater, type Notice, type Phase, type UpdaterHost } from './updater'
