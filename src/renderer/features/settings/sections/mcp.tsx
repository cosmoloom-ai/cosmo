import { useState } from 'react'
import { Button } from '../../../kit/button'
import { Confirm } from '../../../kit/dialog'
import { t } from '../../../lib/i18n'
import { api, live, useLive } from '../../../lib/ipc'
import { useRoot } from '../../../lib/nav'
import { AddServer } from '../../mcp/add_page'
import { McpPage } from '../../mcp/mcp_page'
import { ServerSettings } from '../../mcp/server_page'
import { SettingsPage } from '../page'

/** The MCP servers agents get; adding one, and one of them, are pages of their own. */
export default function Mcp() {
  const root = useRoot()
  const list = useLive(live.mcp.list, 'all')
  const [open, setOpen] = useState<{ id: string } | 'add' | null>(null)
  const [removing, setRemoving] = useState(false)
  const home = (): void => setOpen(null)
  if (open === 'add') return <SettingsPage key="add" title={t('mcp.add_server')} onBack={home}><AddServer onAdded={([id, ...more]) => setOpen(id && more.length === 0 ? { id } : null)} /></SettingsPage>
  const server = open && list?.servers.find(({ id }) => id === open.id)
  if (!server) return <SettingsPage intro={t('mcp.intro')}><McpPage root={root} onAdd={() => setOpen('add')} onOpen={(id) => setOpen({ id })} /></SettingsPage>
  return (
    <SettingsPage key="server" title={server.title} onBack={home} controls={<Button small kind="danger" onClick={() => setRemoving(true)}>{t('mcp.remove')}…</Button>}>
      <ServerSettings server={server} agents={list!.agents} />
      {removing && <Confirm danger title={t('mcp.remove_ask', { name: server.title })} text={t('mcp.remove_text')} action={t('mcp.remove')} onConfirm={async () => { await api.mcp.remove(server.id); home() }} onClose={() => setRemoving(false)} />}
    </SettingsPage>
  )
}
