import { isLocal } from '../../../core/browser/address'
import { runCommand } from '../../lib/commands'

/** Opens a page of this computer in the browser of the task on screen; false: no task is, or the page is another one. */
export const openBeside = (url: string): boolean => isLocal(url) && runCommand('browser.show', url)
