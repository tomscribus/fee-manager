import { Hono } from 'hono';
import { zValidator } from '@hono/zod-validator';
import { z } from 'zod';

import type { RuleRepository } from '../infrastructure/db/rule-repository';
import type { HonoEnv } from '../middleware/auth';
import { requireAdmin } from '../middleware/guards';
import { ConditionSchema, ConclusionSchema, normalizeConditions } from '../validation/schemas';
import { lintRules } from '../domain/rule-lint';

const CreateRuleSchema = z.object({
  name:          z.string().min(1),
  priority:      z.number().optional(),
  enabled:       z.boolean().optional(),
  ruleSetId:     z.number().int().positive(),
  conditionMode: z.enum(['each_any_line', 'all_same_line']).optional(),
  conditions:    z.array(ConditionSchema).min(1),
  conclusion:    ConclusionSchema,
});

const UpdateRuleSchema = CreateRuleSchema.partial();

export function rulesRouter(ruleRepo: RuleRepository) {
  const router = new Hono<HonoEnv>();
  router.use(requireAdmin);

  router.get('/', async (c) => {
    const rules = await ruleRepo.findAll();
    return c.json(rules, 200);
  });

  // Analyse statique (hors calcul) : chevauchements de modificateurs/productrices
  // qui ne tiennent que par convention sur les conditions → fragiles. On ne lint
  // que les règles ACTIVÉES (une règle désactivée ne se déclenche pas).
  router.get('/lint', async (c) => {
    const rules = await ruleRepo.findAll();
    return c.json({ warnings: lintRules(rules.filter(r => r.enabled)) }, 200);
  });

  // Lint « et-si » : lint d'un état HYPOTHÉTIQUE de règles (envoyé par le client)
  // pour avertir AVANT d'appliquer une modification.
  router.post('/lint', zValidator('json', z.object({ rules: z.array(z.any()) })), async (c) => {
    const { rules } = c.req.valid('json') as { rules: Parameters<typeof lintRules>[0] };
    return c.json({ warnings: lintRules(rules.filter(r => r.enabled)) }, 200);
  });

  router.post('/', zValidator('json', CreateRuleSchema), async (c) => {
    const body = c.req.valid('json');
    const rule = await ruleRepo.create({ ...body, conditions: normalizeConditions(body.conditions) });
    return c.json(rule, 201);
  });

  router.put('/:id', zValidator('json', UpdateRuleSchema), async (c) => {
    const id = Number(c.req.param('id'));
    const body = c.req.valid('json');
    const conditions = body.conditions ? normalizeConditions(body.conditions) : undefined;
    const rule = await ruleRepo.update(id, { ...body, conditions });
    if (!rule) return c.json({ error: 'Not found' }, 404);
    return c.json(rule, 200);
  });

  router.delete('/:id', async (c) => {
    const id = Number(c.req.param('id'));
    const deleted = await ruleRepo.delete(id);
    if (!deleted) return c.json({ error: 'Not found' }, 404);
    return c.body(null, 204);
  });

  return router;
}
