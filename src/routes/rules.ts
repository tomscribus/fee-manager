import { Hono } from 'hono';
import { zValidator } from '@hono/zod-validator';
import { z } from 'zod';

import type { RuleRepository } from '../infrastructure/db/rule-repository';
import type { HonoEnv } from '../middleware/auth';
import { requirePermission } from '../middleware/guards';
import { PERM } from '../middleware/auth';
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
  router.use(requirePermission(PERM.CONFIG));

  // Liste vivante (sans les archivées).
  router.get('/', async (c) => {
    return c.json(await ruleRepo.findActive(), 200);
  });

  // Règles archivées (consultation/restauration).
  router.get('/archived', async (c) => {
    return c.json(await ruleRepo.findArchived(), 200);
  });

  // Backfill ponctuel : fige une v1 pour les règles qui n'ont pas encore de
  // version courante (migration). Idempotent (n'agit que sur current_version_id null).
  router.post('/backfill-versions', async (c) => {
    let n = 0;
    for (const r of await ruleRepo.findAll()) {
      if (r.currentVersionId == null) { await ruleRepo.snapshotVersion(r); n++; }
    }
    return c.json({ backfilled: n }, 200);
  });

  // Snapshot immuable d'une version de règle (audit : « règle exacte appliquée »).
  router.get('/versions/:vid', async (c) => {
    const version = await ruleRepo.getVersion(Number(c.req.param('vid')));
    if (!version) return c.json({ error: 'Not found' }, 404);
    return c.json(version, 200);
  });

  // Analyse statique (hors calcul) : chevauchements de modificateurs/productrices
  // qui ne tiennent que par convention sur les conditions → fragiles. On ne lint
  // que les règles ACTIVES (non archivées) ET activées.
  router.get('/lint', async (c) => {
    const rules = await ruleRepo.findActive();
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

  // Archiver (retire du moteur, conserve) / restaurer.
  router.patch('/:id/archive', async (c) => {
    return (await ruleRepo.archive(Number(c.req.param('id'))))
      ? c.body(null, 204) : c.json({ error: 'Not found' }, 404);
  });
  router.patch('/:id/restore', async (c) => {
    return (await ruleRepo.restore(Number(c.req.param('id'))))
      ? c.body(null, 204) : c.json({ error: 'Not found' }, 404);
  });

  // Suppression DURE (depuis la vue archivées, pour le ménage définitif). Les
  // versions et les relevés gardent leur snapshot, donc l'historique survit.
  router.delete('/:id', async (c) => {
    const id = Number(c.req.param('id'));
    const deleted = await ruleRepo.delete(id);
    if (!deleted) return c.json({ error: 'Not found' }, 404);
    return c.body(null, 204);
  });

  return router;
}
