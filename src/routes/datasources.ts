import { Hono } from 'hono';
import { zValidator } from '@hono/zod-validator';
import { z } from 'zod';
import type { DataSourceRepository } from '../infrastructure/db/data-source-repository';
import type { DataSourceProperty } from '../domain/rule';

const PropertySchema = z.object({
  name:   z.string().min(1),
  label:  z.string().min(1),
  type:   z.enum(['string', 'number', 'boolean']),
  values: z.array(z.string()).optional(),
});

const CreateSchema = z.object({
  name:       z.string().min(1),
  url:        z.string().url(),
  method:     z.enum(['GET', 'POST']).default('GET'),
  headers:    z.record(z.string()).default({}),
  properties: z.array(PropertySchema).default([]),
  isRoot:     z.boolean().default(false),
  isGlobal:   z.boolean().default(false),
  parentDsId: z.number().int().positive().nullable().optional(),
});

const UpdateSchema = CreateSchema.partial();

function inferType(value: unknown): DataSourceProperty['type'] {
  if (typeof value === 'number') return 'number';
  if (typeof value === 'boolean') return 'boolean';
  return 'string';
}

function flattenObject(obj: Record<string, unknown>, prefix = ''): DataSourceProperty[] {
  const props: DataSourceProperty[] = [];
  for (const [key, value] of Object.entries(obj)) {
    const fullKey = prefix ? `${prefix}.${key}` : key;
    if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
      props.push(...flattenObject(value as Record<string, unknown>, fullKey));
    } else {
      props.push({
        name:  fullKey,
        label: fullKey.replace(/_/g, ' ').replace(/\./g, ' › '),
        type:  inferType(value),
      });
    }
  }
  return props;
}


function removeTemplateVars(url: string): string {
  const parsed = new URL(url.replace(/\{[^}]+\}/g, '__TPL__'));
  for (const [key, val] of [...parsed.searchParams.entries()]) {
    if (val === '__TPL__') parsed.searchParams.delete(key);
  }
  parsed.pathname = parsed.pathname.replace(/\/[^/]*__TPL__[^/]*/g, '');
  return parsed.toString();
}

function withCrmAuth(headers: Record<string, string>, url: string): Record<string, string> {
  const base  = process.env.CRM_BASE_URL  ?? '';
  const token = process.env.CRM_API_TOKEN ?? '';
  if (base && token && url.startsWith(base) && !headers['Authorization']) {
    return { ...headers, Authorization: `Bearer ${token}` };
  }
  return headers;
}

function extractItems(json: unknown): unknown[] {
  if (Array.isArray(json)) return json;
  if (json !== null && typeof json === 'object') {
    const data = (json as Record<string, unknown>)['data'];
    if (Array.isArray(data)) return data;
    if (data !== null && typeof data === 'object') {
      const inner = data as Record<string, unknown>;
      if ('data' in inner || 'current_page' in inner) return extractItems(data);
      return [data];
    }
  }
  return [];
}

function getNestedField(obj: unknown, path: string): unknown {
  return path.split('.').reduce<unknown>(
    (cur, key) => cur !== null && typeof cur === 'object' ? (cur as Record<string, unknown>)[key] : undefined,
    obj,
  );
}

export function dataSourcesRouter(repository: DataSourceRepository) {
  const router = new Hono();

  router.post('/introspect', zValidator('json', z.object({
    url:     z.string().url(),
    method:  z.enum(['GET', 'POST']).default('GET'),
    headers: z.record(z.string()).default({}),
  })), async (c) => {
    const { url, method, headers } = c.req.valid('json');

    const resolvedUrl = removeTemplateVars(url).replace(/__TPL__/g, '1');
    const mergedHeaders = withCrmAuth(headers, resolvedUrl);

    let res: Response;
    try { res = await fetch(resolvedUrl, { method, headers: mergedHeaders }); }
    catch (err) { return c.json({ error: `Impossible de joindre l'endpoint : ${(err as Error).message}` }, 502); }

    if (!res.ok) return c.json({ error: `L'endpoint a répondu ${res.status} ${res.statusText}` }, 502);

    let json: unknown;
    try { json = await res.json(); }
    catch { return c.json({ error: "La réponse n'est pas du JSON valide" }, 422); }

    const sample = extractItems(json)[0];
    if (!sample) return c.json({ error: "Impossible d'extraire un objet de la réponse" }, 422);

    return c.json({ properties: flattenObject(sample as Record<string, unknown>) }, 200);
  });

  router.get('/:id/fields/:field/values', async (c) => {
    const id     = Number(c.req.param('id'));
    const field  = c.req.param('field');
    const source = await repository.findById(id);
    if (!source) return c.json({ error: 'Not found' }, 404);

    const url     = removeTemplateVars(source.url);
    const headers = withCrmAuth(source.headers, url);

    let res: Response;
    try { res = await fetch(url, { method: source.method, headers }); }
    catch (err) { return c.json({ error: (err as Error).message }, 502); }
    if (!res.ok) return c.json({ error: `HTTP ${res.status}` }, 502);

    const items = extractItems(await res.json());
    const values = [...new Set(
      items.map(item => getNestedField(item, field)).filter(v => v != null && v !== '').map(String)
    )].sort();

    return c.json({ values }, 200);
  });

  router.get('/', async (c) => {
    const sources = await repository.findAll();
    return c.json(sources, 200);
  });

  router.get('/:id', async (c) => {
    const id = Number(c.req.param('id'));
    const source = await repository.findById(id);
    if (!source) return c.json({ error: 'Not found' }, 404);
    return c.json(source, 200);
  });

  router.post('/', zValidator('json', CreateSchema), async (c) => {
    const source = await repository.create(c.req.valid('json'));
    return c.json(source, 201);
  });

  router.put('/:id', zValidator('json', UpdateSchema), async (c) => {
    const id = Number(c.req.param('id'));
    const source = await repository.update(id, c.req.valid('json'));
    if (!source) return c.json({ error: 'Not found' }, 404);
    return c.json(source, 200);
  });

  router.delete('/:id', async (c) => {
    const id = Number(c.req.param('id'));
    const deleted = await repository.delete(id);
    if (!deleted) return c.json({ error: 'Not found' }, 404);
    return c.body(null, 204);
  });

  return router;
}
