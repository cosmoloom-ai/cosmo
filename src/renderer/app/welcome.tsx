import type { RecentFolder } from '../../shared/app'
import { Tile } from '../features/workspaces/switcher'
import { openFolder, useWorkedIn, useWorkspaceName } from '../features/workspaces/workspaces'
import { Button } from '../kit/button'
import { Mark } from '../kit/status'
import { Cut, SectionLabel } from '../kit/text'
import { runCommand, useKeys } from '../lib/commands'
import { t } from '../lib/i18n'
import styles from './frame.module.css'

/** No project is open: Open folder, the projects opened before, and those where the user's agents worked without Cosmo. */
export function Welcome({ recent }: { recent: readonly RecentFolder[] }) {
  const keys = useKeys('app.openFolder')
  return (
    <div className={styles.welcome}>
      <header className={styles.drag} />
      <main className={styles.greeting}>
        <Mark size={48} />
        <div className={styles.hello}><h1>{t('welcome.title')}</h1><p>{t('welcome.hint')}</p></div>
        <Button kind="primary" data-testid="open-folder" onClick={() => runCommand('app.openFolder')}>{t('welcome.open')}{keys && <kbd>{keys}</kbd>}</Button>
        <div className={styles.folders}>
          <Folders title={t('project.recent')} folders={recent} />
          <Folders title={t('project.worked_in')} folders={useWorkedIn()} />
        </div>
      </main>
    </div>
  )
}

const Folders = ({ title, folders }: { title: string; folders: readonly RecentFolder[] }) => folders.length > 0 && (
  <section aria-label={title}>
    <SectionLabel className={styles.foldersTitle}>{title}</SectionLabel>
    {folders.map((folder) => <Folder key={folder.path} folder={folder} />)}
  </section>
)

function Folder({ folder: { path, name, shown } }: { folder: RecentFolder }) {
  const workspace = { root: path, name }
  return <button type="button" className={styles.folder} onClick={() => openFolder(path)}><Tile workspace={workspace} /><Cut>{useWorkspaceName(workspace)}</Cut><Cut>{shown}</Cut></button>
}
