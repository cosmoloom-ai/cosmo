import type { Session } from './session'

/** A tool's failure in words, told to the agent as the call's result (`isError`). */
export class ToolError extends Error {}

/** A result with pictures beside its text, by where they are: the agent sees them without a request more. */
export class Illustrated {
  constructor(readonly text: string, readonly pictures: readonly string[]) {}
}

type Raw = Record<string, unknown>

/** One parameter: its JSON Schema and how its value is read. */
export interface Param<T> {
  schema: Raw
  required: boolean
  read(raw: unknown, name: string): T
}

type Params = Record<string, Param<unknown>>
type Args<P extends Params> = { [K in keyof P]: P[K] extends Param<infer T> ? T : never }

interface ToolSpec<P extends Params> {
  name: string
  description: string
  params: P
  /** Only reads (MCP's `readOnlyHint`). */
  read_only: boolean
  /** Stays open in Plan mode, though it does not only read. */
  in_plan?: boolean
  /** The result: text as it is (or `Illustrated`), anything else as JSON. `signal` aborts when nobody waits for the answer any more. */
  run(args: Args<P>, session: Session, signal: AbortSignal): unknown
}

export interface Tool {
  name: string
  /** What `tools/list` says about it. */
  json: Raw
  in_plan: boolean
  call(args: Raw, session: Session, signal: AbortSignal): Promise<unknown>
}

export function tool<P extends Params>(spec: ToolSpec<P>): Tool {
  const params = Object.entries(spec.params)
  const required = params.filter(([, param]) => param.required).map(([name]) => name)
  const inputSchema = {
    type: 'object',
    properties: Object.fromEntries(params.map(([name, param]) => [name, param.schema])),
    additionalProperties: false,
    ...(required.length ? { required } : {}),
  }
  return {
    name: spec.name,
    json: { name: spec.name, description: spec.description, inputSchema, annotations: { readOnlyHint: spec.read_only, openWorldHint: false } },
    in_plan: spec.read_only || spec.in_plan === true,
    async call(raw, session, signal) {
      const args = Object.fromEntries(params.map(([name, param]) => [name, param.read(raw[name], name)]))
      return spec.run(args as Args<P>, session, signal)
    },
  }
}

// ---- parameters -------------------------------------------------------------------

const missing = (raw: unknown): boolean => raw === undefined || raw === null

function optional<T>(type: Raw, description: string, read: (raw: unknown) => T | null, expected: string): Param<T | null> {
  return {
    schema: { ...type, description },
    required: false,
    read(raw, name) {
      if (missing(raw)) return null
      const value = read(raw)
      if (value === null) throw new ToolError(`\`${name}\` must be ${expected}`)
      return value
    },
  }
}

/** The parameter, refused when it is missing or blank. */
export const required = <T>(param: Param<T | null>): Param<T> => ({
  schema: param.schema,
  required: true,
  read(raw, name) {
    const value = param.read(raw, name)
    if (value === null) throw new ToolError(`\`${name}\` is required`)
    return value
  },
})

/** Text exactly as given, empty too. */
export const rawText = (description: string) => optional({ type: 'string' }, description, (raw) => (typeof raw === 'string' ? raw : null), 'text')

/** Text; blank counts as not given. */
export function text(description: string): Param<string | null> {
  const any = rawText(description)
  return {
    ...any,
    read(raw, name) {
      const value = any.read(raw, name)
      return value?.trim() ? value : null
    },
  }
}

export const integer = (description: string) =>
  optional({ type: 'integer' }, description, (raw) => (/^\d+$/.test(String(raw).trim()) ? Number(raw) : null), 'a whole number')

export function flag(description: string): Param<boolean> {
  const any = optional({ type: 'boolean' }, description, (raw) => (raw === true || raw === 'true' ? true : raw === false || raw === 'false' ? false : null), 'true or false')
  return { ...any, read: (raw, name) => any.read(raw, name) ?? false }
}

/** A list of texts; blank ones are left out. */
export function texts(description: string): Param<string[]> {
  const any = optional({ type: 'array', items: { type: 'string' } }, description, (raw) => (Array.isArray(raw) && raw.every((one) => typeof one === 'string') ? raw.filter((one) => one.trim()) : null), 'a list of texts')
  return { ...any, read: (raw, name) => any.read(raw, name) ?? [] }
}

/** A list of objects. */
export const objects = (description: string) =>
  optional({ type: 'array', items: { type: 'object' } }, description, (raw) => (Array.isArray(raw) && raw.every((one) => typeof one === 'object' && one !== null && !Array.isArray(one)) ? (raw as Raw[]) : null), 'a list of objects')

export const choice = <T extends string>(values: readonly T[], description: string) =>
  optional({ type: 'string', enum: values }, description, (raw) => values.find((v) => v === String(raw).trim().toLowerCase()) ?? null, `one of ${values.join(', ')}`)

export const object = (description: string) =>
  optional({ type: 'object' }, description, (raw) => (typeof raw === 'object' && !Array.isArray(raw) ? (raw as Raw) : null), 'an object')
