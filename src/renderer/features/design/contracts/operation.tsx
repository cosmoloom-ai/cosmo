import type { ReactNode } from 'react'
import type { Body, Op } from '../../../../shared/contracts'
import { Icon, type IconName } from '../../../kit/icon'
import { Markdown } from '../../../kit/markdown'
import { Tag } from '../../../kit/text'
import { t } from '../../../lib/i18n'
import { goTo } from '../../../lib/nav'
import styles from './contracts.module.css'

const SHORT: Record<string, string> = { DELETE: 'DEL', OPTIONS: 'OPT', RECEIVE: 'RECV', PUBLISH: 'PUB', SUBSCRIBE: 'SUB', CHANNEL: 'CH' }
/** What an operation does to the data, by colour: reads, writes, takes away. */
const TONES: Record<string, string> = { GET: 'read', HEAD: 'read', RECEIVE: 'read', SUBSCRIBE: 'read', DELETE: 'remove', POST: 'write', PUT: 'write', PATCH: 'write', SEND: 'write', PUBLISH: 'write' }

export const Method = ({ name, whole }: { name: string; whole?: boolean }) => <span className={styles.method} data-does={TONES[name]} data-whole={whole || undefined}>{whole ? name : (SHORT[name] ?? name)}</span>

/** One operation as a page: what it is for, what it takes and what it answers. */
export function Operation({ op }: { op: Op }) {
  const { method, path, id, summary, description, deprecated, params, request, responses, messages, way } = op
  const isPacket = messages.some(({ packet }) => packet)
  return (
    <article className={styles.column}>
      <h1 className={styles.path}><Method name={method} whole /><code className="selectable">{path}</code>{deprecated && <Tag tone="wait">{t('contracts.deprecated')}</Tag>}</h1>
      {summary && <p className={styles.summary}>{summary}</p>}
      {isPacket && (id || way) && <p className={styles.facts}>{id && <code className="selectable">{id}</code>}{id && way && ' · '}{way}</p>}
      <Links op={op} />
      {description && <Markdown text={description} />}
      {params.length > 0 && (
        <Part title={t('contracts.parameters')}>
          {params.map((param) => <Row key={`${param.location} ${param.name}`} name={param.name} type={param.ty} required={param.required} note={param.description} end={param.location} />)}
        </Part>
      )}
      {request.map((body, at) => <Part key={at} title={t('contracts.request')} note={body.title}><Fields body={body} /></Part>)}
      {messages.map((body, at) => <Part key={at} title={t(isPacket ? 'contracts.fields' : 'contracts.message')} note={body.title}><Fields body={body} /></Part>)}
      {responses.length > 0 && <h2 className={styles.big}>{t('contracts.responses')}</h2>}
      {responses.map(({ status, description: says, bodies }) => (
        <details key={status} className={styles.response} open={/^2/.test(status)}>
          <summary><span className={styles.status} data-does={/^2/.test(status) ? 'read' : /^[45]/.test(status) ? 'remove' : undefined}>{status}</span><span className="cut">{says}</span><Icon name="chevron-right" size={13} /></summary>
          {bodies.length ? bodies.map((body, at) => <div key={at}>{bodies.length > 1 && <h3>{body.title}</h3>}<Fields body={body} /></div>) : <p className={styles.nothing}>{t('contracts.no_body')}</p>}
        </details>
      ))}
      {id && !isPacket && <p className={styles.facts}>{t('contracts.operation_id')}: <code className="selectable">{id}</code></p>}
    </article>
  )
}

function Part({ title, note, children }: { title: string; note?: string; children: ReactNode }) {
  return <section className={styles.part}><h2>{title}{note && <small>{note}</small>}</h2>{children}</section>
}

function Row({ name, type, required, note, end, depth = 0 }: { name: string; type: string; required: boolean; note: string; end?: string; depth?: number }) {
  return (
    <div className={styles.field} style={{ paddingLeft: depth * 18 }}>
      <code className={styles.key}>{name}{required && <b data-tip={t('contracts.required')}>*</b>}</code>
      <code className={styles.type}>{type}</code>
      <span className={styles.note}>{note}</span>
      {end && <small>{end}</small>}
    </div>
  )
}

/** The fields of a schema, those of an object inside it further in. */
export function Fields({ body: { lines, packet } }: { body: Body }) {
  if (packet?.fields.length) return <Bytes packet={packet} />
  if (!lines.length) return <p className={styles.nothing}>{t('contracts.no_fields')}</p>
  return <div className={styles.fields}>{lines.map(({ depth, name, ty, required, note }, at) => <Row key={at} depth={depth} name={name} type={ty} required={required} note={note} />)}</div>
}

/** The fields of a message in bytes, each with its place in it. */
function Bytes({ packet: { fields, size } }: { packet: NonNullable<Body['packet']> }) {
  return (
    <table className={styles.bytes}>
      <thead><tr>{['offset', 'size', 'type', 'name', 'byte_order', 'description'].map((key) => <th key={key}>{t(`contracts.${key}`)}</th>)}</tr></thead>
      <tbody>
        {fields.map(({ offset, size: own, type, name, endian, note, depth }, at) => (
          <tr key={at}>
            <td>{offset}</td><td>{own}</td><td><code>{type}</code></td><td style={{ paddingLeft: 10 + depth * 16 }}><code>{name}</code></td><td>{endian ? t(`contracts.${endian}`) : '–'}</td><td>{note}</td>
          </tr>
        ))}
      </tbody>
      <tfoot><tr><td colSpan={6}>{t('contracts.total_bytes', { size })}</td></tr></tfoot>
    </table>
  )
}

/** Where it is drawn, and where it is in the code. */
function Links({ op: { diagrams, code } }: { op: Op }) {
  const link = (icon: IconName, text: string, open: () => void) => <button type="button" key={text} onClick={open}><Icon name={icon} size={12} />{text}</button>
  if (!diagrams.length && !code.length) return null
  return (
    <p className={styles.links}>
      {diagrams.map((where) => link('workflow', where.split('#')[0]!.split('/').at(-1)!.replace(/(\.cosmo)?\.json$/, ''), () => goTo({ place: 'design', view: 'diagrams', item: where.split('#')[0]! })))}
      {code.map((where) => link('code', where, () => goTo({ place: 'code', file: where.replace(/:\d+$/, ''), ...(/:\d+$/.test(where) && { line: Number(/:(\d+)$/.exec(where)![1]) }) })))}
    </p>
  )
}
