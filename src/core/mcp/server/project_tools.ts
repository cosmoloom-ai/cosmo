import { required, text, texts, tool } from './tool'

/** What Cosmo knows of the project without a model: the app keeps the index, these are calls of its control API. */
export const PROJECT_TOOLS = [
  tool({
    name: 'project_context',
    description:
      'Where things are in this project, from an index that follows the files: a path gives what is in the file with its lines, who uses it and its tests; a name gives where it is declared; words give the files about them. The key of a diagram gives what it shows. Also what was decided and done here before, and how its tests went. Cheaper than listing and searching the folders.',
    params: { find: required(text('a path, a name in the code, or words')) },
    read_only: true,
    run: (args, session) => session.app('project.look_up', { ...args, from: session.run })
  }),
  tool({
    name: 'decision_save',
    description: 'Keep a decision about this project for later sessions, when the user made or confirmed one that the code does not show. One with the same title takes its place.',
    params: {
      title: required(text('what was decided, in one sentence')),
      why: text('the reason, and what it rules out'),
      files: texts('paths it is about: when they change, it is shown as perhaps out of date')
    },
    read_only: false,
    run: (args, session) => session.app('project.decide', { ...args, from: session.run })
  })
]
