import { Hono } from 'hono';
import { db } from './infrastructure/db/client';
import { RuleRepository } from './infrastructure/db/rule-repository';
import { StatementRepository } from './infrastructure/db/statement-repository';
import { RuleEngine } from './application/rule-engine';
import { StatementService } from './application/statement-service';
import { rulesRouter } from './routes/rules';
import { engineRouter } from './routes/engine';
import { commerciauxRouter } from './routes/commerciaux';
import { statementsRouter } from './routes/statements';
import { commercialRouter } from './routes/commercial';
import { dataSourcesRouter } from './routes/datasources';
import { DataSourceRepository } from './infrastructure/db/data-source-repository';

const repository        = new RuleRepository(db);
const statementRepo     = new StatementRepository(db);
const dataSourceRepo    = new DataSourceRepository(db);
const engine            = new RuleEngine(repository, dataSourceRepo);
const statementService  = new StatementService(statementRepo, engine);

const app = new Hono();

app.onError((err, c) => {
  console.error(err);
  return c.json({ error: err.message }, 500);
});

app.route('/api/rules',        rulesRouter(repository));
app.route('/api/engine',       engineRouter(engine));
app.route('/api/commerciaux',  commerciauxRouter());
app.route('/api/statements',   statementsRouter(statementService));
app.route('/api/commercial',   commercialRouter(statementRepo, statementService));
app.route('/api/data-sources', dataSourcesRouter(dataSourceRepo));

export default {
  port: 3000,
  fetch: app.fetch,
};
