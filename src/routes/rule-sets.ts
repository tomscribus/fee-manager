import { Hono } from 'hono';
import { zValidator } from '@hono/zod-validator';
import { z } from 'zod';
import type { RuleSetRepository } from '../infrastructure/db/rule-set-repository';
import type { HonoEnv } from '../middleware/auth';
import { requirePermission } from '../middleware/guards';
import { PERM } from '../middleware/auth';
import { ConditionSchema, normalizeConditions } from '../validation/schemas';

const CreateRuleSetSchema = z.object({
  name:         z.string().min(1),
  enabled:      z.boolean().optional(),
  mode:         z.enum(['cumulative', 'exclusive']).optional(),
  priority:     z.number().int().optional(),
  dataSourceId: z.number().int().nullable().optional(),
  conditions:   z.array(ConditionSchema),
});

const UpdateRuleSetSchema = CreateRuleSetSchema.partial();

export function ruleSetsRouter(ruleSetRepo: RuleSetRepository) {
  const router = new Hono<HonoEnv>();
  router.use(requirePermission(PERM.CONFIG));

  router.get('/', async (c) => {
    const sets = await ruleSetRepo.findAll();
    return c.json(sets, 200);
  });

  router.post('/', zValidator('json', CreateRuleSetSchema), async (c) => {
    const body = c.req.valid('json');
    const ruleSet = await ruleSetRepo.create({ ...body, conditions: normalizeConditions(body.conditions) });
    return c.json(ruleSet, 201);
  });

  router.put('/:id', zValidator('json', UpdateRuleSetSchema), async (c) => {
    const id = Number(c.req.param('id'));
    const body = c.req.valid('json');
    const conditions = body.conditions ? normalizeConditions(body.conditions) : undefined;
    const ruleSet = await ruleSetRepo.update(id, { ...body, conditions });
    if (!ruleSet) return c.json({ error: 'Not found' }, 404);
    return c.json(ruleSet, 200);
  });

  router.delete('/:id', async (c) => {
    const id = Number(c.req.param('id'));
    const deleted = await ruleSetRepo.delete(id);
    if (!deleted) return c.json({ error: 'Not found' }, 404);
    return c.body(null, 204);
  });

  return router;
}
