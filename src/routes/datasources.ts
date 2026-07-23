import { Hono } from 'hono';
import { zValidator } from '@hono/zod-validator';
import { z } from 'zod';
import type { DataSourceRepository } from '../infrastructure/db/data-source-repository';
import type { HonoEnv } from '../middleware/auth';
import { requirePermission } from '../middleware/guards';
import { PERM } from '../middleware/auth';
import {
  IntrospectionService,
  EndpointUnreachableError,
  InvalidJsonError,
  NoSampleError,
  TooManyValuesError,
} from '../application/introspection-service';

const PropertySchema = z.object({
  name:   z.string().min(1),
  label:  z.string().min(1),
  type:   z.enum(['string', 'number', 'boolean']),
  values: z.array(z.string()).optional(),
});

const RoleFilterSchema = z.object({
  role:     z.string().min(1),
  urlParam: z.string().min(1),
  jwtClaim: z.string().min(1),
});

const CreateSchema = z.object({
  name:        z.string().min(1),
  url:         z.string().url(),
  method:      z.enum(['GET', 'POST']).default('GET'),
  headers:     z.record(z.string()).default({}),
  properties:  z.array(PropertySchema).default([]),
  roleFilters: z.array(RoleFilterSchema).default([]),
});

const UpdateSchema = CreateSchema.partial();

export function dataSourcesRouter(dataSourceRepo: DataSourceRepository, introspection: IntrospectionService) {
  const router = new Hono<HonoEnv>();

  // Configuration des sources de données = fonctionnalité ADMIN uniquement. On gate
  // TOUT le router (lecture, introspection ET mutations) : l'introspection fait
  // fetcher une URL arbitraire par le Worker (SSRF) et les sources exposent leurs
  // headers (token CRM) → aucune route ne doit être ouverte aux non-admins.
  router.use(requirePermission(PERM.CONFIG));

  router.post('/introspect', zValidator('json', z.object({
    url:          z.string().url(),
    method:       z.enum(['GET', 'POST']).default('GET'),
    headers:      z.record(z.string()).default({}),
    datasourceId: z.number().optional(),
  })), async (c) => {
    const { url, method, headers, datasourceId } = c.req.valid('json');

    const roleFilters = datasourceId != null
      ? (await dataSourceRepo.findById(datasourceId))?.roleFilters
      : undefined;

    try {
      const properties = await introspection.introspect({
        url, method, headers,
        roleFilters,
        jwtClaims: c.get('identity').claims,
      });
      return c.json({ properties }, 200);
    } catch (err) {
      if (err instanceof EndpointUnreachableError) return c.json({ error: `Impossible de joindre l'endpoint : ${err.message}` }, 502);
      if (err instanceof InvalidJsonError)         return c.json({ error: "La réponse n'est pas du JSON valide" }, 422);
      if (err instanceof NoSampleError)            return c.json({ error: "Impossible d'extraire un objet de la réponse" }, 422);
      throw err;
    }
  });

  router.get('/:id/fields/:field/values', async (c) => {
    const id     = Number(c.req.param('id'));
    const field  = c.req.param('field');
    const source = await dataSourceRepo.findById(id);
    if (!source) return c.json({ error: 'Not found' }, 404);

    try {
      const values = await introspection.fieldValues(source, field, c.get('identity').claims);
      return c.json({ values }, 200);
    } catch (err) {
      if (err instanceof EndpointUnreachableError) return c.json({ error: err.message }, 502);
      if (err instanceof TooManyValuesError)       return c.json({ error: `Trop de valeurs distinctes (${err.count}) — ce champ n'est pas un enum.` }, 422);
      throw err;
    }
  });

  router.get('/', async (c) => {
    const sources = await dataSourceRepo.findAll();
    return c.json(sources, 200);
  });

  router.get('/:id', async (c) => {
    const id = Number(c.req.param('id'));
    const source = await dataSourceRepo.findById(id);
    if (!source) return c.json({ error: 'Not found' }, 404);
    return c.json(source, 200);
  });

  router.post('/', zValidator('json', CreateSchema), async (c) => {
    const source = await dataSourceRepo.create(c.req.valid('json'));
    return c.json(source, 201);
  });

  router.put('/:id', zValidator('json', UpdateSchema), async (c) => {
    const id = Number(c.req.param('id'));
    const source = await dataSourceRepo.update(id, c.req.valid('json'));
    if (!source) return c.json({ error: 'Not found' }, 404);
    return c.json(source, 200);
  });

  router.delete('/:id', async (c) => {
    const id = Number(c.req.param('id'));
    const deleted = await dataSourceRepo.delete(id);
    if (!deleted) return c.json({ error: 'Not found' }, 404);
    return c.body(null, 204);
  });

  return router;
}
