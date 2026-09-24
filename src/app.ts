import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { HTTPException } from 'hono/http-exception';
import type { Db } from './infrastructure/db/client';
import { RuleRepository } from './infrastructure/db/rule-repository';
import { RuleSetRepository } from './infrastructure/db/rule-set-repository';
import { StatementRepository } from './infrastructure/db/statement-repository';
import { DataSourceRepository } from './infrastructure/db/data-source-repository';
import { AuditRepository } from './infrastructure/db/audit-repository';
import { AdvanceRepository } from './infrastructure/db/advance-repository';
import { BillingRepository } from './infrastructure/db/billing-repository';
import { CompanyAccountRepository } from './infrastructure/db/company-account-repository';
import { CommissionEngine } from './application/commission-engine';
import { StatementService } from './application/statement-service';
import { IntrospectionService } from './application/introspection-service';
import type { CrmClient } from './infrastructure/crm-client';
import { rulesRouter } from './routes/rules';
import { ruleSetsRouter } from './routes/rule-sets';
import { commissionsRouter } from './routes/commissions';
import { commerciauxRouter } from './routes/commerciaux';
import { managersRouter } from './routes/managers';
import { statementsRouter, type InvoiceBackend } from './routes/statements';
import { dataSourcesRouter } from './routes/datasources';
import { auditRouter } from './routes/audit';
import { billingRouter } from './routes/billing';
import { paymentsRouter } from './routes/payments';
import { advancesRouter } from './routes/advances';
import type { SepaDebtor } from './application/sepa';
import { authMiddleware, type HonoEnv } from './middleware/auth';
import { auditMiddleware } from './middleware/audit';

export type AppDeps = {
  db:             Db;
  crm:            CrmClient;
  invoiceBackend: InvoiceBackend;
  corsOrigins?:   string[];
  company?:       SepaDebtor;   // compte débiteur entreprise pour le SEPA
};

// Wires the dependency graph and mounts the routes. Both entrypoints (the
// Cloudflare Worker and the local bun server) only differ by their db, CRM,
// invoice backend and CORS — everything else lives here.
export function buildApp({ db, crm, invoiceBackend, corsOrigins, company }: AppDeps) {
  const ruleRepo       = new RuleRepository(db);
  const ruleSetRepo    = new RuleSetRepository(db);
  const statementRepo  = new StatementRepository(db);
  const dataSourceRepo = new DataSourceRepository(db);
  const auditRepo      = new AuditRepository(db);
  const billingRepo    = new BillingRepository(db);
  const advanceRepo    = new AdvanceRepository(db);
  const companyRepo   = new CompanyAccountRepository(db);
  const engine         = new CommissionEngine(ruleRepo, ruleSetRepo, crm);
  const statementSvc   = new StatementService(statementRepo, dataSourceRepo, engine);
  const introspection  = new IntrospectionService(crm.baseUrl, crm.apiToken);

  const app = new Hono<HonoEnv>();

  app.onError((err, c) => {
    // Intentional, client-facing errors carry their own status/message.
    if (err instanceof HTTPException) return err.getResponse();
    // Everything else is unexpected: log the detail, never leak it to the client.
    console.error(err);
    return c.json({ error: 'Erreur interne du serveur' }, 500);
  });

  if (corsOrigins) {
    app.use(cors({
      origin:       corsOrigins,   // tableau d'origines explicites → ACAO reflète l'origine (jamais `*`)
      credentials:  true,          // requis pour que le cookie SSO `id_at` soit envoyé/accepté en cross-origin
      allowHeaders: ['Authorization', 'Content-Type', 'X-Impersonate'],
      allowMethods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'],
    }));
  }

  app.use(authMiddleware);
  app.use(auditMiddleware(auditRepo));

  // « Qui suis-je » : identité résolue par authMiddleware (id/name/role). Sert au
  // front en mode SSO (le token Fees ne porte pas crmuser_id/role en clair).
  app.get('/api/me', (c) => c.json(c.get('identity')));

  app.route('/api/rules',        rulesRouter(ruleRepo));
  app.route('/api/rule-sets',    ruleSetsRouter(ruleSetRepo));
  app.route('/api/commerciaux',  commerciauxRouter(crm));
  app.route('/api/managers',     managersRouter(crm));
  app.route('/api/statements',   statementsRouter(statementSvc, crm, invoiceBackend, billingRepo));
  app.route('/api/commissions',  commissionsRouter(statementSvc));
  app.route('/api/data-sources', dataSourcesRouter(dataSourceRepo, introspection));
  app.route('/api/audit',        auditRouter(auditRepo));
  app.route('/api/billing',      billingRouter(billingRepo));
  app.route('/api/advances',     advancesRouter(advanceRepo));
  app.route('/api/payments',     paymentsRouter(statementSvc, billingRepo, company ?? { name: '', iban: '', bic: '' }, crm, advanceRepo, companyRepo));

  return app;
}
