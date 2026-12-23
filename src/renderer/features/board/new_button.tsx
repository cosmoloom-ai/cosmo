import { cloneElement, type ComponentProps, type ReactElement } from 'react'
import { Menu, MenuItem, MenuTitle } from '../../kit/menu'
import { t } from '../../lib/i18n'
import { openOverlay } from '../../lib/nav'
import type { Project } from './model'

interface NewProps {
  projects: readonly Project[]
  /** The lane it starts in. */
  status?: string
  trigger: ComponentProps<typeof Menu>['trigger']
}

/** Starts a new worktree; with several projects open it asks in which one. */
export function NewButton({ projects, status, trigger }: NewProps) {
  const make = (root: string): void => openOverlay('worktree', { root, create: { status } })
  if (projects.length === 1) return cloneElement(trigger as ReactElement<{ onClick?: () => void }>, { onClick: () => make(projects[0]!.root) })
  return (
    <Menu align="end" trigger={trigger}>
      <MenuTitle>{t('board.new_where')}</MenuTitle>
      {projects.map(({ root, name }) => <MenuItem key={root} icon="folder-git-2" onClick={() => make(root)}>{name}</MenuItem>)}
    </Menu>
  )
}
