import { Hono } from 'hono';
import type { RuleEngine } from '../application/rule-engine';

export function engineRouter(engine: RuleEngine) {
  const router = new Hono();

  router.get('/commercial/:id', async (c) => {
    const commercialId = Number(c.req.param('id'));
    if (!Number.isInteger(commercialId) || commercialId <= 0) {
      return c.json({ error: 'commercial id invalide' }, 400);
    }
    const result = await engine.runForCommercial(commercialId);
    return c.json(result, 200);
  });

  return router;
}
