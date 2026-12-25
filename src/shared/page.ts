export type HomeView = 'now' | 'board' | 'activity' | 'history' | 'automations' | 'usage' | 'database'
export type DesignView = 'diagrams' | 'screens' | 'contracts'
export type GitView = 'changes' | 'history' | 'pulls' | 'issues' | 'ci'

/** The page in the window's sheet. */
export type Page =
  | { place: 'home'; view: HomeView }
  | { place: 'task'; run: string }
  | { place: 'design'; view: DesignView; item?: string }
  | { place: 'code'; file?: string; line?: number }
  | { place: 'git'; view: GitView; item?: string }
  | { place: 'terminals'; shell: string | null }
  | { place: 'browser' }
export type Place = Page['place']

/** The page on screen, and its workspace. */
export interface Shown {
  root: string
  page: Page
}
