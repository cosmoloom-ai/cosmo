/** A contract as its page shows it. */

import type { PacketLayout } from '../packets'

export type Spec = 'openapi' | 'asyncapi' | 'packets' | 'other'

/** One row of a schema's list of fields. */
export interface Line {
  depth: number
  name: string
  ty: string
  required: boolean
  note: string
}

/** A schema under a title: a media type, the name of a message. */
export interface Body {
  title: string
  lines: Line[]
  /** A message in bytes has a table of them instead of `lines`. */
  packet?: PacketLayout
}

export interface Param {
  name: string
  location: string
  required: boolean
  ty: string
  description: string
}

export interface Response {
  status: string
  description: string
  bodies: Body[]
}

/** An HTTP operation, or one of AsyncAPI on a channel (`method` is SEND or RECEIVE, before version 3 PUBLISH or SUBSCRIBE; CHANNEL: one nobody uses), or a message in bytes
 * (`method` is its protocol, `path` its name). */
export interface Op {
  method: string
  path: string
  id: string
  summary: string
  description: string
  deprecated: boolean
  params: Param[]
  request: Body[]
  responses: Response[]
  messages: Body[]
  /** Who sends a message in bytes to whom. */
  way?: string
  /** `<diagram>#<node>` where it is drawn. */
  diagrams: string[]
  /** `<file>:<line>` where it is in the code. */
  code: string[]
}

export interface Section {
  title: string
  description: string
  ops: Op[]
}

export interface Doc {
  spec: Spec
  /** `OpenAPI 3.1.0`. */
  spec_version: string
  title: string
  version: string
  description: string
  servers: string[]
  sections: Section[]
  /** The shared schemas; of AsyncAPI the messages. */
  schemas: Body[]
  op_count: number
  /** Lines that were no valid YAML and were read after a repair: the file needs fixing. */
  repaired: number[]
}
