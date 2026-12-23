import { useEffect } from 'react'
import { create } from 'zustand'
import type { TrustQuestion } from '../../../shared/app'
import { Confirm } from '../../kit/dialog'
import { t } from '../../lib/i18n'
import { api } from '../../lib/ipc'
import styles from './workspaces.module.css'
import { useWorkspace } from './workspaces'

const useQuestion = create<{ question: TrustQuestion | null }>(() => ({ question: null }))
/** The workspaces that were asked about since the window opened: nobody is asked twice, but can ask for it. */
const asked = new Set<string>()

/** Asks whether to trust a workspace, unless nothing depends on it. */
export async function askTrust(root: string): Promise<void> {
  asked.add(root)
  useQuestion.setState({ question: await api.workspaces.trustQuestion(root) })
}

/** "Trust this project?", with every command of the repository that would run. A project is asked about when it first comes on screen. */
export function TrustDialog() {
  const workspace = useWorkspace()
  const { question } = useQuestion()
  const root = workspace && !workspace.trusted ? workspace.root : null
  const trusted = workspace?.trusted ? workspace.root : null
  useEffect(() => {
    if (root && !asked.has(root)) void askTrust(root)
    // Whoever takes the trust back is not asked to give it again.
    if (trusted) asked.add(trusted)
  }, [root, trusted])

  if (!question) return null
  const { name, shown, code, git, agents, resumes } = question
  const commands = [
    ...code.setup.map((cmd) => t('trust.setup', { cmd })),
    ...code.archive.map((cmd) => t('trust.archive', { cmd })),
    ...code.hooks.map(({ plugin, event, command }) => t('trust.hook', { plugin, event, cmd: command }))
  ]
  return (
    <Confirm
      careful title={t('trust.title', { name })} text={<span className={styles.folder}>{shown}</span>} action={t('trust.action')} dismiss={t('trust.later')}
      onClose={() => useQuestion.setState({ question: null })} onConfirm={() => api.workspaces.setTrusted(question.root, true)}
    >
      {commands.length > 0 && <div className="col gap6"><p>{t('trust.body_scripts', { name })}</p><ul className={styles.commands}>{commands.map((line) => <li key={line}>{line}</li>)}</ul></div>}
      {agents && <p>{t('trust.body_agents')}</p>}
      {git && <p>{t('trust.body_git')}</p>}
      {resumes > 0 && <p>{t('trust.body_resume', { n: resumes })}</p>}
      <p>{t('trust.body_only')}</p>
    </Confirm>
  )
}
