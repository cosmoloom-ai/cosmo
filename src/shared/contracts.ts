import type { Doc } from '../core/contracts'

export type { Body, ContractFile, Doc, Line, Op, Param, Response, Section, Spec } from '../core/contracts'

/** A contract with its text, as it is on disk now. */
export interface ContractInfo {
  text: string
  /** null: it could not be read as a contract; `error` says why. */
  doc: Doc | null
  error: string | null
  /** The line `error` is about. */
  line: number | null
}
