import type { DB } from '.'

type Transaction = Parameters<Parameters<DB['transaction']>[0]>[0]

/** Saves rows in one transaction, then notifies once. If a row fails, the rows before it are still committed and its error is rethrown. */
export const saveBatch = <T>(db: DB, rows: T[], save: (tx: Transaction, row: T) => void, changedHandlers: (() => void)[]): void => {
  if (rows.length === 0) return
  const failures: unknown[] = []
  let saved = 0
  try {
    db.transaction(tx => {
      for (const row of rows) {
        try {
          save(tx, row)
          saved++
        } catch (error) {
          failures.push(error)
          break
        }
      }
    })
  } catch (error) {
    // On a full disk SQLite rolls the batch back itself, so the commit fails too. The row's error is the cause.
    throw failures[0] ?? error
  }
  if (saved > 0) changedHandlers.forEach(h => h())
  if (failures.length > 0) throw failures[0]
}
