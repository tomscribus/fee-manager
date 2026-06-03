import type { Db } from './client';

/**
 * Runs a group of write statements atomically across both runtimes.
 *
 * The two drivers expose disjoint atomicity primitives:
 *  - D1 (prod) rejects `BEGIN`/`COMMIT` and must use `batch()`.
 *  - bun-sqlite (local) has no `batch()` and uses an interactive `transaction()`.
 *
 * `build` is called with the executor the statements must be bound to (the D1
 * db for `batch`, the transaction handle for bun) so they enroll correctly.
 * It must only *construct* statements (drizzle is lazy), never await them.
 */
export async function runAtomic(db: Db, build: (tx: Db) => readonly unknown[]): Promise<void> {
  const batch = (db as { batch?: (statements: readonly unknown[]) => Promise<unknown> }).batch;

  if (typeof batch === 'function') {
    const statements = build(db);
    if (statements.length > 0) await batch.call(db, statements);
    return;
  }

  await db.transaction(async (tx) => {
    for (const statement of build(tx as unknown as Db)) {
      await (statement as Promise<unknown>);
    }
  });
}
