import { command, MANY, type Section } from '../command'
import { APP } from './app'
import { BASICS } from './basics'
import { CONTROL } from './control'
import { AUTOMATIONS, MORE } from './more'

const HELP: Section = {
  title: '',
  groups: [
    {
      name: '',
      commands: [
        command({ name: 'help|--help|-h', takes: [0, MANY], run: async (c, a) => (await import('../help')).help(c, a.words) }),
        command({ name: 'version|--version|-V', run: async (c) => c.say((await import('../../core/version')).VERSION) })
      ]
    }
  ]
}

/** Every command there is. */
export const SECTIONS: Section[] = [BASICS, APP, CONTROL, AUTOMATIONS, ...MORE, HELP]

/** What `cosmo` alone prints. */
export const MAIN: Section[] = [BASICS, APP, CONTROL, AUTOMATIONS]

export { MORE }
