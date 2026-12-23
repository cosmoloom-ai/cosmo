import { Component, type ReactNode } from 'react'
import { t } from '../lib/i18n'
import { api } from '../lib/ipc'
import { Button } from './button'
import { Empty } from './text'

interface BoundaryProps {
  /** Which part it is, for the log. */
  part: string
  children: ReactNode
  /** What stands in its place instead of the usual words; null for a part nobody would miss at once. */
  instead?: ReactNode
  onFailed?: () => void
}

/** A view that fails takes only itself away: the rest of the window goes on, and the log says what happened. */
export class Boundary extends Component<BoundaryProps, { error: Error | null }> {
  override state = { error: null as Error | null }

  static getDerivedStateFromError = (error: unknown): { error: Error } => ({ error: error instanceof Error ? error : new Error(String(error)) })

  override componentDidCatch(error: unknown, { componentStack }: { componentStack?: string | null }): void {
    const { part, onFailed } = this.props
    void api.crash.viewFailed(part, `${error instanceof Error ? error.stack ?? error.message : String(error)}${componentStack ?? ''}`).catch(() => {})
    onFailed?.()
  }

  override render(): ReactNode {
    const { error } = this.state
    const { children, instead } = this.props
    if (!error) return children
    if (instead !== undefined) return instead
    return (
      <Empty icon="circle-alert" title={t('failed.title')} hint={t('failed.hint')}>
        <Button onClick={() => this.setState({ error: null })}>{t('failed.again')}</Button>
      </Empty>
    )
  }
}
