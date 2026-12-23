import fs from 'node:fs/promises'
import * as diagrams from '../../diagrams'
import { toMermaid } from '../../diagrams/mermaid'
import * as manifest from '../../manifest'
import * as memory from '../../memory'
import * as missions from '../../missions'
import * as pipeline from '../../pipeline'
import * as screens from '../../screens'
import * as tasks from '../../tasks'
import { reason } from '../../util/paths'
import { choice, flag, rawText, required, text, texts, tool, ToolError } from './tool'

/**
 * Tools about the workspace's own files: they read and write `.cosmo/` with the same locked functions the app and the CLI use, so they
 * work whether the app runs or not.
 */

const STATUSES = tasks.TaskStatus.ALL

export const FILE_TOOLS = [
  tool({
    name: 'task_list',
    description: "The workspace's tasks (.cosmo/tasks.json): id, title, status, detail, requirement ids.",
    params: { status: choice(STATUSES, 'only tasks with this status') },
    read_only: true,
    run(args, session) {
      const listed = tasks.load(session.store).filter((t) => args.status === null || t.status === args.status)
      return { tasks: listed.map(({ id, title, status, detail, requirements, placement, source }) => ({ id, title, status, detail, requirements, placement, source })) }
    },
  }),
  tool({
    name: 'task_add',
    description: "Add a task to the workspace's board (.cosmo/tasks.json, under its lock). Answers with the stored task and its id.",
    params: {
      title: required(text('short imperative title')),
      detail: text('what to do and what done means (Markdown)'),
      requirements: texts('requirement ids it implements, e.g. R-001'),
      main: flag('run it in the main checkout instead of its own git worktree'),
    },
    read_only: false,
    run(args, session) {
      const task = tasks.Task.new_(args.title.trim(), args.detail ?? '')
      task.requirements = args.requirements
      if (args.main) task.placement = 'main'
      return tasks.add(session.writable(), task)
    },
  }),
  tool({
    name: 'task_update',
    description: 'Change a task: title, detail, status, or add requirement ids.',
    params: {
      id: required(text('task id')),
      title: text('new title'),
      detail: rawText('new detail'),
      status: choice(STATUSES, 'new status'),
      requirements: texts('requirement ids to add'),
    },
    read_only: false,
    run({ id, title, detail, status, requirements }, session) {
      if (title === null && detail === null && status === null && !requirements.length) {
        throw new ToolError('nothing to change: give title, detail, status or requirements')
      }
      return tasks.edit(session.writable(), id, (task) => {
        if (title !== null) task.title = title.trim()
        if (detail !== null) task.detail = detail
        if (status !== null) task.status = status
        task.requirements = [...new Set([...task.requirements, ...requirements])]
      })
    },
  }),
  tool({
    name: 'mission_show',
    description: 'A mission: a goal that several agents reach step by step. Its goal, plan, and where each step is. Without `id`: every mission, in short.',
    params: { id: text('mission id') },
    read_only: true,
    run({ id }, { store }) {
      const all = missions.load(store)
      const states = (mission: missions.Mission) => mission.steps.map((step) => ({ id: step.id, title: step.title, state: missions.progress.stateOf(mission, step) }))
      if (id === null) return { missions: all.map((mission) => ({ id: mission.id, title: mission.title, state: mission.state, steps: states(mission) })) }
      const mission = all.find((one) => one.id === id)
      if (!mission) throw new ToolError(`no mission \`${id}\``)
      const { title, goal, state, branch, base, steps } = mission
      return { id, title, goal, state, branch, base, steps: steps.map((step, i) => ({ ...states(mission)[i], brief: step.brief, owns: step.owns, needs: step.needs, checks: step.checks, reports: step.attempts.map(({ report }) => report).filter(Boolean) })) }
    },
  }),
  tool({
    name: 'mission_plan',
    description:
      'Hand in the plan of a mission that has not begun: `{"steps":[{"id","title","brief","owns":[],"needs":[],"checks":[]}]}` as JSON text. One step without a `brief` when one agent does all of it: it gets the goal as it is. Answers with what is wrong with it. The user starts it, not you.',
    params: { id: required(text('mission id')), plan: required(text('the plan as JSON')) },
    read_only: false,
    // Planning is what it is for.
    in_plan: true,
    run({ id, plan }, session) {
      const store = session.writable()
      const mission = missions.get(store, id)
      if (!mission) throw new ToolError(`no mission \`${id}\``)
      const file = missions.readPlan(plan, mission)
      const wrong = missions.edit(store, id, (now) => missions.setPlan(now, file))
      return { steps: file.steps.length, can_start: !wrong.some(({ blocks }) => blocks), problems: wrong.map((problem) => ({ must_be_fixed: problem.blocks, what: missions.inWords(problem) })) }
    },
  }),
  tool({
    name: 'requirements_read',
    description: 'What the user wants: the intent (.cosmo/intent.md) and the requirements (.cosmo/requirements.json: id, kind, priority, text, acceptance).',
    params: {},
    read_only: true,
    run: (_, { store }) => ({ intent: pipeline.intent(store), requirements: pipeline.requirements(store) }),
  }),
  tool({
    name: 'memory_list',
    description: "The workspace's shared memory notes (.cosmo/memory/*.md): name and first line of each. Read them before working.",
    params: {},
    read_only: true,
    run: (_, { store }) => ({ notes: memory.list(store).map(({ name, body, modified }) => ({ name, summary: memory.summary(body), modified })) }),
  }),
  tool({
    name: 'memory_read',
    description: 'One shared memory note in full.',
    params: { name: required(text('note name, as memory_list gives it')) },
    read_only: true,
    run(args, { store }) {
      const name = args.name.replace(/\.md$/, '')
      // Only a note that is in the folder: the name never becomes a path.
      const note = memory.list(store).find((n) => n.name === name)
      if (!note) throw new ToolError(`no memory note \`${name}\`; memory_list names them`)
      return note.body
    },
  }),
  tool({
    name: 'memory_add',
    description: 'Add a dated entry to a shared memory topic (made when missing): decisions, conventions, gotchas, progress. Never secrets.',
    params: { topic: required(text('topic, e.g. decisions')), text: required(text('what to remember')) },
    read_only: false,
    run(args, session) {
      const name = memory.append(session.writable(), args.topic, session.role, args.text)
      return { note: name, file: `.cosmo/memory/${name}.md` }
    },
  }),
  tool({
    name: 'manifest_rules',
    description:
      "The engineering rules this workspace's manifest asks agents to follow (.cosmo/manifest.md). With `task` or `paths`, only the rules of the projects they touch.",
    params: { task: text('what you are doing'), paths: texts('files you change') },
    read_only: true,
    run({ task, paths }, { store }) {
      const { Manifest } = manifest
      const rules = manifest.load(store)
      if (!Manifest.inUse(rules)) return "This workspace has no manifest: no rules beyond the project's own conventions."
      if (!task && !paths.length) return Manifest.toMarkdown(rules)
      return Manifest.promptFor(rules, task ?? '', paths) ?? 'No manifest rules apply to this.'
    },
  }),
  tool({
    name: 'diagram_list',
    description: "The workspace's diagrams (.cosmo/diagrams, diagrams/, ux/): key, title, kind, node and edge counts.",
    params: {},
    read_only: true,
    async run(_, { store }) {
      const all = await diagrams.list(store)
      return { diagrams: all.map(([key, d]) => ({ key, title: d.title, kind: d.kind, nodes: d.nodes.length, edges: d.edges.length })) }
    },
  }),
  tool({
    name: 'diagram_read',
    description: "One diagram, as Mermaid text (default) or as Cosmo's JSON.",
    params: { key: required(text('the key diagram_list gives, e.g. .cosmo/diagrams/domain.json')), format: choice(['mermaid', 'json'], 'default mermaid') },
    read_only: true,
    async run({ key, format }, { store }) {
      const file = diagrams.pathOf(store, key)
      try {
        const diagram = await diagrams.read(file)
        return format === 'json' ? diagram : `${diagram.title} (${diagram.kind})\n\n${toMermaid(diagram)}`
      } catch (e) {
        throw new ToolError(`cannot read diagram ${key}: ${reason(e)}`)
      }
    },
  }),
  tool({
    name: 'screen_list',
    description: "The workspace's UI screens (.cosmo/ui): name, title, device, the prompt it was made from.",
    params: {},
    read_only: true,
    run: (_, { store }) => ({ screens: screens.list(store).map(({ name, title, device, prompt, updated }) => ({ name, title, device, prompt, updated })) }),
  }),
  tool({
    name: 'screen_read',
    description: "One UI screen's HTML.",
    params: { name: required(text('screen name, as screen_list gives it')) },
    read_only: true,
    async run({ name }, { store }) {
      if (!screens.validName(name)) throw new ToolError(`not a screen name: ${name}`)
      return fs.readFile(screens.htmlPath(store, name), 'utf8').catch((e: unknown) => {
        throw new ToolError(`no screen \`${name}\`: ${reason(e)}`)
      })
    },
  }),
]
