// Harnais de tests d'INTÉGRATION des routes : monte la vraie app (buildApp) sur une
// base in-memory + des dépendances externes stubées, et permet de forger n'importe
// quelle identité. But premier : figer la matrice d'autorisation (qui accède à quoi)
// AVANT de refactorer les gardes.
//
// Astuce auth : on ne passe PAS `IDP_AUTH=true` dans l'env de test → le middleware
// décode l'identité directement depuis le Bearer (chemin dev, non vérifié). Donc un
// token forgé `header.payload.sig` suffit à incarner un rôle/scope donné.
import { Database } from 'bun:sqlite';
import { drizzle } from 'drizzle-orm/bun-sqlite';
import * as schema from '../infrastructure/db/schema';
import type { Db } from '../infrastructure/db/client';
import { buildApp, type AppDeps } from '../app';
import type { CrmClient } from '../infrastructure/crm-client';
import type { InvoiceBackend } from '../routes/statements';

// Base in-memory avec le schéma EXACT de la base locale `fee-manager.db` (clonée à
// vide). On ne rejoue pas les migrations drizzle/*.sql : elles sont incomplètes
// (certaines colonnes — ex. dispute_comment — ont été poussées directement, dérive
// connue). La base locale est la source de vérité du schéma courant.
export function makeTestDb(): Db {
  const srcPath = process.env.LOCAL_DB ?? 'fee-manager.db';
  const src = new Database(srcPath, { readonly: true });
  const ddl = (src.query(
    "SELECT sql FROM sqlite_master WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%' AND name <> '_bun_migrations'",
  ).all() as { sql: string }[]);
  src.close();

  const sqlite = new Database(':memory:');
  sqlite.exec('PRAGMA foreign_keys = ON;');
  for (const { sql } of ddl) sqlite.exec(`${sql};`);
  return drizzle(sqlite, { schema }) as unknown as Db;
}

// CRM stub : les routes gardées renvoient 403 AVANT de l'appeler ; pour les routes
// qui passent la garde, on renvoie du vide (suffisant pour distinguer 200/403).
export const fakeCrm = {
  baseUrl: 'http://crm.test',
  apiToken: 'test',
  get: async () => ({ data: [] }),
  getOptional: async () => null,
  post: async () => ({}),
} as unknown as CrmClient;

export const fakeInvoiceBackend = {
  store:    async () => 'invoices/test.pdf',
  analyze:  async () => ({ match: true, lines: [], invoiceTotals: { totalHt: null, tva: null, totalTtc: null } }),
  retrieve: async () => null,
} as unknown as InvoiceBackend;

// Forge un JWT non signé `header.payload.sig` (accepté en test car IDP_AUTH off).
function b64url(s: string): string {
  return Buffer.from(s).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
export function tok(claims: Record<string, unknown>): string {
  return `${b64url(JSON.stringify({ alg: 'none', typ: 'JWT' }))}.${b64url(JSON.stringify(claims))}.sig`;
}

// Identités prêtes à l'emploi (claims décodés par claimsToIdentity). Modèle PERMISSION-based :
// `permissions` = axe action ('*' = super-admin) ; `managed_crmusers` = ownership (team lead).
export const ADMIN      = tok({ crmuser_id: 1, name: 'Admin', permissions: ['*'] });   // super-admin (tout)
export const DAF        = tok({ crmuser_id: 1, name: 'DAF',   permissions: ['fees.statements.manage', 'fees.control', 'fees.payments', 'fees.audit'] });
// Manager : gère UNIQUEMENT ses crmusers (42), pas de control/payments/config.
export const MGR        = tok({ crmuser_id: 1, name: 'Mgr',   permissions: ['fees.statements.manage'], managed_crmusers: [42] });
// Rôles scindés (remplacent le DAF combiné) : fee controller = 2e contrôle seul,
// fee payer = paiement seul. Les deux ont l'ownership global (voient tous les relevés).
export const CONTROLLER = tok({ crmuser_id: 1, name: 'Fee controller', permissions: ['fees.control'] });
export const PAYER      = tok({ crmuser_id: 1, name: 'Fee payer', permissions: ['fees.payments'] });
export const COMMERCIAL = tok({ crmuser_id: 42, name: 'Commercial', permissions: [] });

export function makeApp(over?: Partial<AppDeps>): { app: ReturnType<typeof buildApp>; db: Db } {
  const db = over?.db ?? makeTestDb();
  const app = buildApp({ db, crm: fakeCrm, invoiceBackend: fakeInvoiceBackend, ...over });
  return { app, db };
}

// Helper requête : `req(app, 'GET', '/api/x', token?)`.
export async function req(
  app: ReturnType<typeof buildApp>,
  method: string,
  path: string,
  token?: string,
  payload?: unknown,
): Promise<Response> {
  const headers: Record<string, string> = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (payload !== undefined) headers['Content-Type'] = 'application/json';
  // Mode dev (identités forgées non vérifiées) — comme le serveur local.
  return app.request(path, { method, headers, body: payload !== undefined ? JSON.stringify(payload) : undefined }, { AUTH_MODE: 'dev' });
}

// Corps JSON typé (res.json() est `unknown` en strict).
export async function body<T>(res: Response): Promise<T> {
  return (await res.json()) as T;
}
