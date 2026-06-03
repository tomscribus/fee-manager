import { Hono } from 'hono';
import { zValidator } from '@hono/zod-validator';
import { z } from 'zod';

import { ConditionType, ConclusionType } from '../domain/rule';
import type { RuleRepository } from '../infrastructure/db/rule-repository';

const ConditionSchema = z.object({
  type: z.nativeEnum(ConditionType),
  params: z.union([
    z.object({ field: z.string(), value: z.union([z.string(), z.number(), z.boolean(), z.null()]) }),
    z.object({ field: z.string(), values: z.array(z.union([z.string(), z.number(), z.boolean()])) }),
    z.object({ field: z.string() }),
  ]),
  dataSourceId:    z.number().int().positive(),
  logicalOperator: z.enum(['and', 'or']),
});

const FormulaTermSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('fixed'), amount: z.number() }),
  z.object({ kind: z.literal('field'), field: z.string().min(1) }),
]);

const RangeBracketSchema = z.object({
  min:    z.number().optional(),
  max:    z.number().optional(),
  amount: z.number(),
});

const ConclusionSchema = z.object({
  params: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal(ConclusionType.Fixed),   amount: z.number() }),
    z.object({ kind: z.literal(ConclusionType.Formula), base: FormulaTermSchema, multipliers: z.array(FormulaTermSchema), additions: z.array(FormulaTermSchema) }),
    z.object({ kind: z.literal(ConclusionType.Range),   field: z.string().min(1), brackets: z.array(RangeBracketSchema).min(1) }),
  ]),
});

const CreateRuleSchema = z.object({
  name:           z.string().min(1),
  priority:       z.number().optional(),
  enabled:        z.boolean().optional(),
  parentRuleId:   z.number().int().positive().nullable().optional(),
  conclusionMode: z.enum(['replace', 'add', 'multiply', 'divide']).optional(),
  conditions:     z.array(ConditionSchema).min(1),
  conclusion:     ConclusionSchema,
});

const UpdateRuleSchema = CreateRuleSchema.partial();

export function rulesRouter(repository: RuleRepository) {
  const router = new Hono();

  router.get('/', async (c) => {
    const rules = await repository.findAll();
    return c.json(rules, 200);
  });

  router.post('/', zValidator('json', CreateRuleSchema), async (c) => {
    const rule = await repository.create(c.req.valid('json'));
    return c.json(rule, 201);
  });

  router.put('/:id', zValidator('json', UpdateRuleSchema), async (c) => {
    const id = Number(c.req.param('id'));
    const rule = await repository.update(id, c.req.valid('json'));
    if (!rule) return c.json({ error: 'Not found' }, 404);
    return c.json(rule, 200);
  });

  router.delete('/:id', async (c) => {
    const id = Number(c.req.param('id'));
    const deleted = await repository.delete(id);
    if (!deleted) return c.json({ error: 'Not found' }, 404);
    return c.body(null, 204);
  });

  return router;
}
