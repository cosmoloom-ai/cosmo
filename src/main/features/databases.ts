import { databases } from '../../core/databases'
import type { CellRequest, DatabaseInfo, RowsRequest, TableRows } from '../../shared/databases'
import type { App } from '../app'

/** The databases Cosmo keeps in a project (`.cosmo/runs`), to look into. */
export const databasesFeature = (app: App) => {
  const dirOf = (root: string): string => app.sessions.of(root).workspace.store.runsDir()
  return {
    call: {
      list: (root: string): Promise<DatabaseInfo[]> => databases.list(dirOf(root)),
      rows: (root: string, name: string, request: RowsRequest): Promise<TableRows> => databases.rows(dirOf(root), name, request),
      /** The whole of a cell that is longer than a row shows. */
      cell: (root: string, name: string, request: CellRequest): Promise<string | null> => databases.cell(dirOf(root), name, request)
    }
  }
}
