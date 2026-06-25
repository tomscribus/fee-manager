import { eq } from "drizzle-orm";
import type { AnySQLiteColumn, SQLiteTable } from "drizzle-orm/sqlite-core";
import type { Db } from "./client";

// Suppression par id — corps strictement identique dans tous les repositories.
// Retourne true si une ligne a été supprimée.
export async function deleteById(
  db: Db,
  table: SQLiteTable,
  idCol: AnySQLiteColumn,
  id: number,
): Promise<boolean> {
  const deleted = await db.delete(table).where(eq(idCol, id)).returning({ id: idCol });
  return deleted.length > 0;
}

// Ne conserve que les champs RÉELLEMENT fournis (≠ undefined) → objet `set` partiel
// pour les updates, sans écraser une colonne absente de l'input (PATCH sémantique).
export function pickDefined<T extends object, K extends keyof T>(obj: T, keys: K[]): Partial<Pick<T, K>> {
  const out: Partial<Pick<T, K>> = {};
  for (const k of keys) if (obj[k] !== undefined) out[k] = obj[k];
  return out;
}
