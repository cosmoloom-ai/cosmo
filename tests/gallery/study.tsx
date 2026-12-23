/** The design on sample data, to look at and to refine: `npx vite tests/gallery`, then /study.html?mode=dark&page=task. */
import type { ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import '../../src/renderer/base.css'
import { Button, IconButton } from '../../src/renderer/kit/button'
import { Segments } from '../../src/renderer/kit/choice'
import { Icon, type IconName } from '../../src/renderer/kit/icon'
import { AgentGlyph, Mark, type Status, StatusDot } from '../../src/renderer/kit/status'
import { Kbd } from '../../src/renderer/kit/text'
import { installTooltips } from '../../src/renderer/kit/tooltip'
import { highlight, languageNamed, type Line } from '../../src/renderer/lib/highlight'
import { setLocale } from '../../src/renderer/lib/i18n'
import { setTheme } from '../../src/renderer/lib/theme'
import s from './study.module.css'

interface Task {
  project?: string
  title: string
  agent: string
  status: Status
  now: string
  age: string
  added?: number
  removed?: number
  branch: string
}
const TASKS: Record<'turn' | 'working' | 'review' | 'earlier', Task[]> = {
  turn: [
    { title: 'Discount codes at checkout', agent: 'claude_code', status: 'waiting', now: 'Wants to run npm test', age: '2m', added: 214, removed: 38, branch: 'feature/discounts' },
    { title: 'Stripe webhook for refunds', project: 'payments', agent: 'codex', status: 'waiting', now: 'Which refund states count as final?', age: '9m', added: 61, removed: 4, branch: 'feature/refunds' }
  ],
  working: [
    { title: 'Rate-limit the cart API', agent: 'codex', status: 'working', now: 'Editing src/limits.ts', age: '12m', added: 88, removed: 12, branch: 'feature/rate-limit' },
    { title: 'Order totals in the e-mail', agent: 'claude_code', status: 'working', now: 'Running the mail tests', age: '4m', added: 23, removed: 9, branch: 'fix/order-mail' },
    { title: 'Move prices to integers', project: 'mobile-app', agent: 'opencode', status: 'working', now: 'Reading 14 files', age: '1m', branch: 'chore/money' }
  ],
  review: [
    { title: 'Product search with typo tolerance', agent: 'claude_code', status: 'unseen', now: 'Finished · 9 files', age: '26m', added: 312, removed: 57, branch: 'feature/search' }
  ],
  earlier: [
    { title: 'Health check for the store', agent: 'claude_code', status: 'idle', now: 'Merged', age: '1d', branch: 'main' },
    { title: 'Upgrade to Fastify 5', agent: 'codex', status: 'idle', now: 'Merged', age: '2d', branch: 'main' }
  ]
}

const TaskRow = ({ task, on }: { task: Task; on?: boolean }) => (
  <button type="button" className={s.task} data-on={on || undefined} data-status={task.status}>
    <StatusDot status={task.status} />
    <span className={s.taskText}>
      <span className={s.taskTitle}><b className="cut">{task.title}</b><small>{task.age}</small></span>
      <span className={s.taskNow}><AgentGlyph agent={task.agent} size={13} /><span className="cut">{task.now}</span></span>
    </span>
  </button>
)
const Group = ({ name, count, turn, children }: { name: string; count?: number; turn?: boolean; children: ReactNode }) => (
  <section className={s.group}><h2 data-turn={turn || undefined}>{name}{count !== undefined && <span>{count}</span>}</h2>{children}</section>
)
const Place = ({ icon, on, children }: { icon: IconName; on?: boolean; children: string }) => <button type="button" className={s.place} data-on={on || undefined}><Icon name={icon} size={16} />{children}</button>

const Sidebar = ({ home }: { home?: boolean }) => (
  <aside className={s.side}>
    <div className={s.sideTop}><IconButton icon="search" tip="Search · Cmd K" /><IconButton icon="panel-left" tip="Hide sidebar" /></div>
    <button type="button" className={s.project}><Mark size={22} /><b className="cut">acme-store</b><Icon name="chevrons-up-down" size={14} /></button>
    <button type="button" className={s.newTask}><Icon name="plus" size={16} />New task<Kbd>⌘ N</Kbd></button>
    <nav className={s.places}><Place icon="house" on={home}>Home</Place><Place icon="list-checks">Plan</Place><Place icon="file-code">Code</Place><Place icon="git-branch">Git</Place><Place icon="terminal">Terminals</Place></nav>
    <div className={s.tasks}>
      <Group name="Your turn" count={2} turn>{TASKS.turn.map((task, i) => <TaskRow key={task.title} task={task} on={!home && i === 0} />)}</Group>
      <Group name="Working" count={3}>{TASKS.working.map((task) => <TaskRow key={task.title} task={task} />)}</Group>
      <Group name="To review" count={1}>{TASKS.review.map((task) => <TaskRow key={task.title} task={task} />)}</Group>
      <Group name="Earlier">{TASKS.earlier.map((task) => <TaskRow key={task.title} task={task} />)}</Group>
    </div>
    <footer className={s.sideFoot}><IconButton icon="settings" tip="Settings" /><IconButton icon="bell" tip="Notifications" /><span className="grow" /><button type="button" className={s.usage}><i style={{ ['--used' as string]: '62%' }} />62% of the 5 h limit</button></footer>
  </aside>
)

const Counts = ({ added, removed }: { added: number; removed: number }) => <span className={s.counts}><ins>+{added}</ins> <del>−{removed}</del></span>

const Steps = ({ children, done = true }: { children: string; done?: boolean }) => <button type="button" className={s.steps}><Icon name={done ? 'check' : 'loader-circle'} size={14} />{children}<Icon name="chevron-right" size={13} /></button>

const Chat = () => (
  <div className={s.chat}>
    <div className={s.reading}>
      <div className={s.mine}>Customers should be able to use a discount code at checkout. Codes are a percentage or a fixed amount, expire, and never take the total below zero.</div>
      <Steps>Worked 3 min · 12 steps</Steps>
      <div className={s.prose}>
        <p>Codes now apply at checkout. I kept the rules in one module so the cart and the order e-mail compute the same total:</p>
        <ul>
          <li><code>src/discounts.ts</code> knows percentage and fixed codes, their expiry, and stops at zero.</li>
          <li><code>subtotal()</code> takes an optional discount. Existing calls did not change.</li>
        </ul>
        <p>An expired code returns <code>410</code> with a message the shop can show. Next I want to run the cart tests before I touch the e-mail.</p>
      </div>
      <button type="button" className={s.edited}><Icon name="file-diff" size={14} />3 files changed<Counts added={214} removed={38} /></button>
    </div>
  </div>
)

const Ask = () => (
  <div className={s.ask}>
    <div className={s.askText}><strong><StatusDot status="waiting" />Claude wants to run a command</strong><code>npm test -- cart</code></div>
    <div className={s.askButtons}><Button kind="answer">Allow <kbd>Y</kbd></Button><Button>Always in this project</Button><Button kind="ghost">Deny <kbd>N</kbd></Button></div>
  </div>
)
const Composer = () => (
  <div className={s.dock}>
    <div className={s.reading}>
      <Ask />
      <div className={s.composer}>
        <div className={s.placeholder}>Reply, or steer Claude while it works</div>
        <div className={s.tools}><IconButton icon="plus" tip="Add files" /><button type="button" className={s.pick}><AgentGlyph agent="claude_code" size={14} />Opus 5.6<Icon name="chevron-down" size={12} /></button><button type="button" className={s.pick}>High<Icon name="chevron-down" size={12} /></button><button type="button" className={s.pick}>Asks first<Icon name="chevron-down" size={12} /></button><span className="grow" /><IconButton icon="mic" tip="Dictate" /><button type="button" className={s.send} aria-label="Send"><Icon name="arrow-up" size={16} /></button></div>
      </div>
    </div>
  </div>
)

const DIFF: [kind: ' ' | '+' | '-', from: number | '', to: number | '', text: string][] = [
  [' ', 1, 1, 'import type { FastifyInstance } from "fastify";'], [' ', 2, 2, 'import { z } from "zod";'], ['+', '', 3, 'import { applyDiscount, type Discount } from "./discounts";'], [' ', 3, 4, ''],
  [' ', 4, 5, 'export interface CartItem {'], [' ', 5, 6, '  sku: string;'], [' ', 6, 7, '  quantity: number;'], [' ', 7, 8, '  unitPrice: number;'], [' ', 8, 9, '}'], [' ', 9, 10, ''],
  ['-', 12, '', 'export function subtotal(items: CartItem[]): number {'], ['-', 13, '', '  return items.reduce((sum, item) => sum + item.unitPrice * item.quantity, 0);'],
  ['+', '', 13, 'export function subtotal(items: CartItem[], discount?: Discount): number {'], ['+', '', 14, '  const total = items.reduce((sum, item) => sum + item.unitPrice * item.quantity, 0);'], ['+', '', 15, '  return discount ? applyDiscount(total, discount) : total;'],
  [' ', 14, 16, '}'], [' ', 15, 17, ''], [' ', 16, 18, 'export async function cartRoutes(app: FastifyInstance) {'], [' ', 17, 19, '  app.post("/items", async (req) => {'], [' ', 18, 20, '    const item = Item.parse(req.body);'],
  ['-', 19, '', '    return { added: item.sku };'], ['+', '', 21, '    app.log.info({ sku: item.sku }, "item added");'], ['+', '', 22, '    return { added: item.sku, quantity: item.quantity };'], [' ', 20, 23, '  });'], [' ', 21, 24, '}']
]
const lines: readonly Line[] = await highlight(DIFF.map(([, , , text]) => text).join('\n'), languageNamed('ts')!)
const FILES = [['src/', 'cart.ts', 6, 3], ['src/', 'discounts.ts', 164, 0], ['tests/', 'cart.test.ts', 44, 35]] as const
const Review = () => (
  <section className={s.review}>
    <header className={s.reviewHead}><b>Changes</b><Counts added={214} removed={38} /><span className="grow" /><IconButton icon="ellipsis" tip="More" /><IconButton icon="x" tip="Close" /></header>
    <div className={s.files}>{FILES.map(([dir, name, added, removed], i) => <button type="button" key={name} data-on={i === 0 || undefined}><Icon name={i === 1 ? 'file-plus' : 'file'} size={14} /><span className="cut"><span className="dim">{dir}</span>{name}</span><Counts added={added} removed={removed} /></button>)}</div>
    <div className={s.diff}>{DIFF.map(([kind, , to], i) => <div key={i} data-kind={kind}><i>{to}</i><s>{kind === ' ' ? '' : kind === '+' ? '+' : '−'}</s><code>{lines[i]?.map((span, n) => <span key={n} className={span.className}>{span.text}</span>)}</code></div>)}</div>
    <footer className={s.commit}><div className={s.message}>Discount codes at checkout</div><Button kind="primary">Commit 3 files</Button></footer>
  </section>
)

const narrow = innerWidth < 1200
const TaskPage = () => (
  <main className={s.sheet}>
    <header className={s.head}>
      <h1 className="cut">Discount codes at checkout</h1><span className={s.state}>Your turn</span>
      <span className={s.branch}><Icon name="git-branch" size={13} />feature/discounts</span>
      <span className="grow" />
      <Segments value="chat" onChange={() => {}} items={[{ value: 'chat', label: 'Chat' }, { value: 'terminal', label: 'Terminal' }]} />
      <button type="button" className={s.toggle} aria-pressed={!narrow}>Changes<small>3</small></button><IconButton icon="ellipsis" tip="More" />
    </header>
    <div className={s.split}><div className={s.talk}><Chat /><Composer /></div>{!narrow && <Review />}</div>
  </main>
)

const HomeTask = ({ task }: { task: Task }) => (
  <button type="button" className={s.line}><StatusDot status={task.status} /><b className="cut">{task.title}{task.project && <span className={s.where}>{task.project}</span>}</b><span className={s.lineNow}><AgentGlyph agent={task.agent} size={14} /><span className="cut">{task.now}</span></span><span className={s.lineCounts}>{task.added !== undefined && <Counts added={task.added} removed={task.removed!} />}</span><small>{task.age}</small></button>
)
const HomePage = () => (
  <main className={s.sheet}>
    <header className={s.head} />
    <div className={s.home}>
      <h1>Two agents wait for you</h1>
      <p>Three more are working in two projects. One finished 26 minutes ago.</p>
      <div className={s.cards}>
        <article className={s.card}><header><StatusDot status="waiting" /><b className="cut">Discount codes at checkout</b><small>2m</small></header><p>Claude wants to run a command</p><code>npm test -- cart</code><footer><Button kind="answer" small>Allow</Button><Button small>Always</Button><Button small kind="ghost">Deny</Button><span className="grow" /><Button small kind="ghost">Open</Button></footer></article>
        <article className={s.card}><header><StatusDot status="waiting" /><b className="cut">Stripe webhook for refunds</b><small>payments · 9m</small></header><p>Which refund states count as final?</p><div className={s.choices}><button type="button">Only succeeded</button><button type="button">Succeeded and canceled</button></div><footer><div className={s.reply}>Or write an answer</div></footer></article>
      </div>
      <Group name="Working">{TASKS.working.map((task) => <HomeTask key={task.title} task={task} />)}</Group>
      <Group name="To review">{TASKS.review.map((task) => <HomeTask key={task.title} task={task} />)}</Group>
    </div>
  </main>
)

const Launcher = () => (
  <div className={s.veil}>
    <div className={s.launcher} role="dialog">
      <div className={s.brief}>Let customers save a cart and come back to it on another device. Signed-in customers only; keep it for 30 days.<i /></div>
      <div className={s.attach}><IconButton icon="plus" tip="Add files" /><button type="button" className={s.pick}><Icon name="list-checks" size={14} />From the plan</button><button type="button" className={s.pick}><Icon name="circle-dot" size={14} />From an issue</button><span className="grow" /><IconButton icon="mic" tip="Dictate" /></div>
      <div className={s.who}>
        {([['claude_code', 'Claude Code', 'Opus 5.6 · High', true], ['codex', 'Codex', 'GPT-6 Astra · Medium', true], ['opencode', 'OpenCode', 'Sonnet 5.6', false]] as const).map(([agent, name, model, on]) => <button type="button" key={agent} data-on={on || undefined}><AgentGlyph agent={agent} size={20} /><span><b>{name}</b><small>{model}</small></span>{on && <Icon name="check" size={14} />}</button>)}
      </div>
      <p className={s.note}>Two agents work on it side by side, each in a worktree of its own. You keep the better result.</p>
      <footer><button type="button" className={s.pick}><Icon name="git-branch" size={14} />New worktree from main<Icon name="chevron-down" size={12} /></button><button type="button" className={s.pick}>Asks first<Icon name="chevron-down" size={12} /></button><span className="grow" /><Button kind="primary">Start 2 agents<kbd>⌘ ↵</kbd></Button></footer>
    </div>
  </div>
)

const query = new URLSearchParams(location.search)
document.documentElement.dataset.platform = 'darwin'
await setLocale('en')
setTheme({ mode: query.get('mode') === 'light' ? 'light' : 'dark', look: { dark_theme: null, light_theme: null, accent: null, custom: {} }, motion: false })
installTooltips()
const home = query.get('page') === 'home'
createRoot(document.getElementById('root')!).render(<div className={s.app}><Sidebar home={home} />{home ? <HomePage /> : <TaskPage />}{query.get('page') === 'new' && <Launcher />}</div>)
