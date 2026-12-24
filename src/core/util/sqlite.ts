import type { DatabaseSync, SQLInputValue, StatementSync } from 'node:sqlite'

/** Runs a statement that changes something. Not with `run`: that reads the last row id too, which a word index can leave at a value no number holds. */
export function change(statement: StatementSync, ...values: SQLInputValue[]): void {
  statement.all(...values)
}

/** All of `work`, or nothing of it. */
export function transaction<T>(db: DatabaseSync, work: () => T): T {
  db.exec('BEGIN IMMEDIATE')
  try {
    const result = work()
    db.exec('COMMIT')
    return result
  } catch (e) {
    db.exec('ROLLBACK')
    throw e
  }
}
