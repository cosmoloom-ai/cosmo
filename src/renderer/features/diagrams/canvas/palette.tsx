import { type PointerEvent, type ReactElement, type ReactNode, useEffect, useRef, useState } from 'react'
import { Diagram, type NodeData, type Pos } from '../../../../core/diagrams/model'
import { seedData } from '../../../../core/diagrams/size'
import { boxOf } from '../../../../core/diagrams/layout/frames'
import type { PackIcon } from '../../../../shared/diagrams'
import { Field } from '../../../kit/field'
import { Menu, useCloseMenu } from '../../../kit/menu'
import { t } from '../../../lib/i18n'
import { api } from '../../../lib/ipc'
import { plain } from '../../../lib/plain'
import * as actions from '../editor/actions'
import { TypeIcon } from '../looks'
import { typeName } from '../model/edits'
import type { Tools } from './canvas'
import { findLogos, Logo, logoTitle } from './logo'
import styles from './palette.module.css'

/** Something that can be put on the canvas. */
interface Item {
  id: string
  type: string
  name: string
  picture: ReactNode
  label?: string
  data?: NodeData
}

/** The box that shows a logo or a vendor's icon, in this kind of diagram. */
const boxType = (d: Diagram): string | undefined => ['service', 'container', 'component', 'box', 'node', 'participant', 'process', 'system', 'server', 'device', 'iso-service', 'module', 'medallion'].find((type) => actions.partsOf(d).nodes.includes(type))

const MOST_LOGOS = 30

export function Palette({ tools, doc, trigger }: { tools: Tools; doc: Diagram; trigger: ReactElement<{ popoverTarget?: string; style?: React.CSSProperties }> }) {
  return <Menu role="dialog" side="right" className={styles.panel} trigger={trigger}><Items tools={tools} doc={doc} /></Menu>
}

function Items({ tools, doc }: { tools: Tools; doc: Diagram }) {
  const { board } = tools
  const close = useCloseMenu()
  const [query, setQuery] = useState('')
  const [icons, setIcons] = useState<PackIcon[]>([])
  const words = plain(query.trim())
  const type = boxType(doc)
  useEffect(() => {
    if (!words || !type) return setIcons([])
    let isLate = false
    void api.diagrams.searchIcons(words).then((found) => { if (!isLate) setIcons(found) }, () => {})
    return () => { isLate = true }
  }, [words, type])

  const parts = actions.partsOf(doc).nodes.map((one): Item => ({ id: one, type: one, name: typeName(one), picture: <TypeIcon type={one} size={20} /> })).filter(({ name, id }) => plain(`${name} ${id}`).includes(words))
  const logos = type ? findLogos(words).slice(0, words ? MOST_LOGOS : 12).map((slug): Item => ({ id: `logo ${slug}`, type, name: logoTitle(slug), label: logoTitle(slug), data: { tech: logoTitle(slug) }, picture: <Logo slug={slug} /> })) : []
  const vendors = type ? icons.map((icon): Item => ({ id: `icon ${icon.provider} ${icon.icon}`, type, name: icon.name, label: icon.name, data: { provider: icon.provider, icon: icon.icon }, picture: <img src={icon.url} alt="" /> })) : []
  const add = (item: Item, at?: Pos): void => {
    close()
    actions.add(board, item.type, { at, label: item.label, data: item.data })
  }
  const groups = [{ title: t('diagrams.parts'), items: parts }, { title: t('diagrams.vendor_icons'), items: vendors }, { title: t('diagrams.logos'), items: logos }].filter(({ items }) => items.length > 0)
  return (
    <>
      <Field autoFocus icon="search" value={query} onChange={setQuery} placeholder={t('diagrams.palette_search')} aria-label={t('diagrams.palette_search')} onEnter={() => { const first = groups[0]?.items[0]; if (first) add(first) }} />
      <div className={styles.list}>
        {groups.map(({ title, items }) => (
          <section key={title}>
            <h3>{title}</h3>
            <div className={styles.grid}>{items.map((item) => <Part key={item.id} item={item} tools={tools} onAdd={(at) => add(item, at)} />)}</div>
          </section>
        ))}
        {!groups.length && <p className={styles.none}>{t('diagrams.palette_none')}</p>}
      </div>
    </>
  )
}

const THRESHOLD = 4

/** A part: a press puts it beside what is selected, dragging it puts it where it is let go. */
function Part({ item, tools: { board }, onAdd }: { item: Item; tools: Tools; onAdd: (at?: Pos) => void }) {
  const from = useRef<{ x: number; y: number; isDragged: boolean } | null>(null)
  /** The click that ends a drag adds nothing. */
  const isDone = useRef(false)
  const placeOf = (event: PointerEvent): Pos | null => {
    const box = board.stage.element.getBoundingClientRect()
    const [x, y] = [event.clientX - box.left, event.clientY - box.top]
    const over = document.elementsFromPoint(event.clientX, event.clientY)
    return over.includes(board.stage.element) && !over.some((element) => element.closest('[popover]')) ? board.toWorld({ x, y }) : null
  }
  const move = (event: PointerEvent): void => {
    if (!from.current) return
    if (Math.hypot(event.clientX - from.current.x, event.clientY - from.current.y) > THRESHOLD) from.current.isDragged = true
    if (!from.current.isDragged) return
    const at = placeOf(event)
    const node = { id: '', type: item.type, label: item.name, data: { ...item.data } }
    seedData(node)
    const { w, h } = boxOf(node)
    board.setOverlay({ ghost: at && { x: at.x - w / 2, y: at.y - h / 2, w, h } })
  }
  const end = (event: PointerEvent): void => {
    const was = from.current
    from.current = null
    board.setOverlay({ ghost: null })
    if (!was?.isDragged) return
    isDone.current = true
    const at = placeOf(event)
    if (at) onAdd(at)
  }
  return (
    <button
      type="button" className={styles.part} data-tip={item.name} data-tip-when="cut" data-testid={`diagram-part-${item.id}`}
      onPointerDown={(event) => {
        if (event.button !== 0) return
        event.currentTarget.setPointerCapture(event.pointerId)
        from.current = { x: event.clientX, y: event.clientY, isDragged: false }
      }}
      onPointerMove={move} onPointerUp={end} onPointerCancel={() => { from.current = null; board.setOverlay({ ghost: null }) }}
      onClick={() => {
        if (!isDone.current) onAdd()
        isDone.current = false
      }}
    >
      {item.picture}
      <span className="cut">{item.name}</span>
    </button>
  )
}
