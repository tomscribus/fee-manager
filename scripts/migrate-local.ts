// Applique les migrations drizzle/*.sql à la base locale bun-sqlite (fee-manager.db).
// Équivalent dev de `wrangler d1 ... --remote` (qui ne touche QUE la prod D1).
// Les migrations déjà passées sont suivies dans `_bun_migrations` → seules les
// nouvelles sont rejouées. Usage : `bun run db:migrate:bun`.
import { Database } from 'bun:sqlite';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const DB_PATH = process.env.LOCAL_DB ?? 'fee-manager.db';
const DIR     = 'drizzle';

const db = new Database(DB_PATH);
db.run(`CREATE TABLE IF NOT EXISTS _bun_migrations (name TEXT PRIMARY KEY, applied_at TEXT DEFAULT (datetime('now')))`);

const applied = new Set(
  (db.query('SELECT name FROM _bun_migrations').all() as { name: string }[]).map(r => r.name),
);
const files = readdirSync(DIR).filter(f => f.endsWith('.sql')).sort();

let count = 0;
for (const file of files) {
  if (applied.has(file)) continue;
  try {
    db.exec(readFileSync(join(DIR, file), 'utf8'));
    db.run('INSERT INTO _bun_migrations (name) VALUES (?)', [file]);
    console.log(`✓ ${file}`);
    count++;
  } catch (e) {
    console.error(`✗ ${file} : ${(e as Error).message}`);
    process.exit(1);
  }
}
console.log(count === 0 ? 'Base locale déjà à jour.' : `${count} migration(s) appliquée(s) à ${DB_PATH}.`);
