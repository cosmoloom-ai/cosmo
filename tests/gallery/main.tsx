/** Every piece of the kit on one page, to look at: `npx vite tests/gallery`. */
import { type ReactNode, useState } from 'react'
import { createRoot } from 'react-dom/client'
import '../../src/renderer/base.css'
import { Button, IconButton } from '../../src/renderer/kit/button'
import { CheckBox, Segments, Switch } from '../../src/renderer/kit/choice'
import { Confirm, Dialog } from '../../src/renderer/kit/dialog'
import { Field, Labelled, TextArea } from '../../src/renderer/kit/field'
import { Markdown } from '../../src/renderer/kit/markdown'
import { Menu, MenuItem, MenuLine, MenuTitle, Select, SubMenu, useContextMenu } from '../../src/renderer/kit/menu'
import { SavedArea, SavedField, Setting, SettingGroup, Slider, Stepper, SwitchSetting } from '../../src/renderer/kit/setting'
import { AgentGlyph, Avatar, Busy, CrewGlyph, Mark, Person, type Status, StatusDot } from '../../src/renderer/kit/status'
import { Chip, Code, Count, Empty, Kbd, Muted, Note, SectionLabel, Tag } from '../../src/renderer/kit/text'
import { toast, Toasts } from '../../src/renderer/kit/toasts'
import { installTooltips } from '../../src/renderer/kit/tooltip'
import { setLocale } from '../../src/renderer/lib/i18n'
import { setTheme } from '../../src/renderer/lib/theme'

const STATUSES: Status[] = ['working', 'waiting', 'done', 'unseen', 'idle', 'error']
const TEXT = `# Heading\n\nSome **bold**, *slanted* and \`code\` with a [link](https://example.com) :tada:\n\n- one\n- two\n  1. nested\n- [x] done\n- [ ] open\n\n\`\`\`ts\nexport const add = (a: number, b: number): number => a + b // sum\nconst text = "hello"\n\`\`\`\n\n| Agent | Tokens |\n|---|---:|\n| Claude | 12k |\n| Codex | 3k |\n\n> A quote`

const Part = ({ title, children }: { title: string; children: ReactNode }) => (
  <section className="col gap8"><SectionLabel>{title}</SectionLabel><div className="row gap8 wrap">{children}</div></section>
)

function Gallery() {
  const [segment, setSegment] = useState<'chat' | 'terminal'>('chat')
  const [on, setOn] = useState(true)
  const [text, setText] = useState('')
  const [model, setModel] = useState('opus')
  const [count, setCount] = useState(3)
  const [share, setShare] = useState(60)
  const [dialog, setDialog] = useState<'dialog' | 'confirm' | null>(null)
  const [menu, openMenu] = useContextMenu(() => <><MenuItem icon="copy">Copy</MenuItem><MenuItem icon="trash" danger>Delete</MenuItem></>)
  return (
    <div style={{ height: '100%', overflow: 'auto', padding: 24, display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 24, alignContent: 'start', background: 'var(--sheet)' }} onContextMenu={(event) => openMenu(event)}>
      <div className="col gap16">
        <Part title="Buttons">
          <Button kind="primary" icon="plus">New task</Button><Button>Secondary</Button><Button kind="ghost">Ghost</Button><Button kind="danger">Delete</Button><Button small icon="git-branch">Small</Button><Button disabled>Disabled</Button>
          <IconButton icon="settings" tip="Settings" /><IconButton icon="bell" tip="Notifications" pressed />
        </Part>
        <Part title="Choices">
          <Segments value={segment} onChange={setSegment} items={[{ value: 'chat', label: 'Chat', icon: 'message-square' }, { value: 'terminal', label: 'Terminal', icon: 'terminal' }]} />
          <Switch on={on} onChange={setOn}>Notifications</Switch><CheckBox on={on} onChange={setOn}>Remember</CheckBox><CheckBox on mixed onChange={setOn} name="some" />
        </Part>
        <Part title="Menus">
          <Menu trigger={<Button data-testid="menu">Open menu</Button>}>
            <MenuTitle>Session</MenuTitle><MenuItem icon="copy" trail="⌘C">Copy</MenuItem><MenuItem icon="pencil" hint="Another name for this session">Rename</MenuItem>
            <SubMenu icon="arrow-right" label="Move to"><MenuItem>Left</MenuItem><MenuItem>Right</MenuItem></SubMenu><MenuLine /><MenuItem icon="trash" danger>Delete</MenuItem>
          </Menu>
          <div style={{ width: 220 }}><Select name="Model" value={model} onChange={setModel} options={[{ value: 'opus', label: 'Opus', lead: <AgentGlyph agent="claude_code" /> }, { value: 'sonnet', label: 'Sonnet', hint: 'Faster' }]} /></div>
          <Select bare name="Model" value={model} onChange={setModel} options={[{ value: 'opus', label: 'Opus' }, { value: 'sonnet', label: 'Sonnet' }]} />
          <Chip icon="git-branch" outline>main</Chip>
        </Part>
        <Part title="Fields">
          <Field icon="search" placeholder="Search" value={text} onChange={setText} />
          <Labelled label="Name" error="Taken"><Field invalid value={text} onChange={setText} /></Labelled>
          <TextArea placeholder="Describe the task" value={text} onChange={setText} rows={2} />
        </Part>
        <SettingGroup title="Settings" hint="A row says what it is at the left and how it is set at the right.">
          <SwitchSetting label="Turned on" on={on} onChange={setOn} />
          <SwitchSetting label="Turned on, with more behind it" hint="The label opens it, only the switch turns it." on={on} onChange={setOn} onOpen={() => {}} />
          <Setting label="Opens a page" onOpen={() => {}}><Tag>Always on</Tag></Setting>
          <Setting label="A number"><Stepper name="A number" min={0} max={9} value={count} onChange={setCount} /></Setting>
          <Setting label="A share"><Slider name="A share" value={share} onChange={setShare} /></Setting>
          <Setting label="A text" hint="Saved with Enter, or when the keyboard leaves it."><SavedField aria-label="A text" value={text} onSave={setText} /></Setting>
          <Setting label="More room" below={<SavedArea aria-label="More room" rows={2} value={text} onSave={setText} />} />
        </SettingGroup>
        <Part title="Status">{STATUSES.map((status) => <StatusDot key={status} status={status} />)}{STATUSES.map((status) => <StatusDot key={status} status={status} symbols />)}<Busy>Working…</Busy></Part>
        <Part title="Logos">
          {['claude_code', 'codex', 'antigravity', 'cursor', 'opencode', 'aider', 'unknown_agent'].map((agent) => <AgentGlyph key={agent} agent={agent} name={agent === 'unknown_agent' ? 'My Agent' : agent} size={22} />)}
          <Avatar status="working"><AgentGlyph agent="claude_code" /></Avatar><CrewGlyph badge={{ icon: 1, tone: 4 }} size={24} /><Person name="Ada Lovelace" /><Mark />
        </Part>
        <Part title="Text"><Tag>Draft</Tag><Tag tone="accent">New</Tag><Tag tone="ok">Passed</Tag><Tag tone="err">Failed</Tag><Tag tone="wait">Waiting</Tag><Tag tone="info">Info</Tag><Code>v1.2.0</Code><Kbd>Cmd K</Kbd><Count n={3} /><Note tone="wait">Something to know.</Note><Muted>Small grey text.</Muted></Part>
        <Part title="Dialogs">
          <Button data-testid="dialog" onClick={() => setDialog('dialog')}>Dialog</Button><Button onClick={() => setDialog('confirm')}>Confirm</Button>
          <Button data-testid="toast" onClick={() => toast({ title: 'Claude finished', detail: 'Fix the login page', lead: <AgentGlyph agent="claude_code" />, stay: null, actions: [{ label: 'Open', run: () => {} }] })}>Toast</Button>
        </Part>
      </div>
      <div className="col gap16"><Markdown text={TEXT} /><div style={{ height: 180 }}><Empty icon="bot" title="No agents yet" hint="Start one with New task."><Button small kind="primary">New task</Button></Empty></div></div>
      {menu}
      {dialog === 'dialog' && <Dialog title="New worktree" icon="git-branch" onClose={() => setDialog(null)} footer={<><Button kind="ghost" className="start">Help</Button><Button kind="primary">Create</Button></>}><Labelled label="Branch" hint="Made from main"><Field value={text} onChange={setText} autoFocus /></Labelled></Dialog>}
      {dialog === 'confirm' && <Confirm title="Delete the worktree?" text="Its branch stays." action="Delete" danger onClose={() => setDialog(null)} onConfirm={async () => { throw new Error('It has changes.') }} />}
      <Toasts place="bottom-right" />
    </div>
  )
}

const dark = new URLSearchParams(location.search).get('mode') !== 'light'
setTheme({ mode: dark ? 'dark' : 'light', look: { dark_theme: null, light_theme: null, accent: null, custom: {} }, motion: false })
installTooltips()
void setLocale('en').then(() => createRoot(document.getElementById('root')!).render(<Gallery />))
