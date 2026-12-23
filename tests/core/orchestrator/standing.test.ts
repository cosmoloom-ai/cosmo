import { folder } from '../util/sandbox'
import fs from 'node:fs'
import path from 'node:path'
import { expect, it } from 'vitest'
import * as manifest from '../../../src/core/manifest'
import { standing } from '../../../src/core/orchestrator'
import * as screens from '../../../src/core/screens'
import { saveWorkspaceSkill } from '../../../src/core/skills'
import { Workspace } from '../../../src/core/workspace'

const parts = (ws: Workspace, task: string, instructions = ''): string[] => standing(ws, { instructions, task }).map(({ part }) => part)

it('tells an agent only what is there and matters for its task', () => {
  const ws = Workspace.open(folder('ws'))
  expect(parts(ws, 'Fix the login')).toEqual(['memory', 'skills'].filter((part) => parts(ws, '').includes(part)))
  fs.mkdirSync(ws.store.path('memory'), { recursive: true })
  fs.writeFileSync(path.join(ws.store.path('memory'), 'decisions.md'), '# Decisions\n\nTimes are in UTC.\n')
  manifest.save(ws.store, manifest.Manifest.fromPresets(['web']))
  screens.save(ws.store, { ...screens.Screen.default(), title: 'Sign in', name: 'sign-in', prompt: 'Sign in with an e-mail address' }, '<!DOCTYPE html><title>Sign in</title>')
  const told = standing(ws, { instructions: 'Answer in Turkish.', task: 'Build the sign in screen' })
  expect(told.map(({ part }) => part).filter((part) => part !== 'skills')).toEqual(['instructions', 'memory', 'rules', 'screens'])
  expect(told.find(({ part }) => part === 'screens')!.text).toContain('sign-in')
})

it('tells an agent of a mission only of skills that are not Cosmo’s own', () => {
  const ws = Workspace.open(folder('ws'))
  const skillsOf = (inMission: boolean): string | undefined => standing(ws, { instructions: '', task: 'Fix the login', inMission }).find(({ part }) => part === 'skills')?.text
  expect(skillsOf(false)).toContain('- cosmo-uml: ')
  expect(skillsOf(true)).toBeUndefined()
  saveWorkspaceSkill(ws.store, 'deploy', 'How we deploy. Use before a release.', 'Run it.')
  expect(skillsOf(true)).toContain('- deploy: How we deploy\n')
  expect(skillsOf(true)).not.toContain('cosmo-uml')
})
