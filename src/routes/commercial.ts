import { Hono } from 'hono';
import { join } from 'path';
import { renderToBuffer } from '@react-pdf/renderer';
import React from 'react';
import type { StatementRepository } from '../infrastructure/db/statement-repository';
import type { StatementService } from '../application/statement-service';
import { StatementDocument } from '../pdf/StatementDocument';
import { enrichItems } from '../pdf/enrich';

const UPLOADS_DIR = './uploads/invoices';

function devIdentity(): { id: number; name: string; email?: string } | null {
  const raw = process.env.COMMERCIAL_DEV_IDENTITY;
  return raw ? JSON.parse(raw) as { id: number; name: string; email?: string } : null;
}

async function resolveIdentity(auth: string | undefined): Promise<{ id: number; name: string; email?: string } | null> {
  const dev = devIdentity();
  if (dev) return dev;
  if (!auth) return null;
  const crmBase = process.env.CRM_BASE_URL ?? '';
  if (!crmBase) return null;
  try {
    const res = await fetch(`${crmBase}/me`, { headers: { Authorization: auth } });
    if (!res.ok) return null;
    const json = await res.json() as { user: { id_crmuser: number; user_name: string; email?: string } };
    return { id: json.user.id_crmuser, name: json.user.user_name, email: json.user.email };
  } catch {
    return null;
  }
}

type Identity = { id: number; name: string; email?: string };

async function authenticate(c: { req: { header: (k: string) => string | undefined } }): Promise<Identity | null> {
  const dev = devIdentity();
  if (dev) return dev;
  const auth = c.req.header('Authorization');
  return auth ? resolveIdentity(auth) : null;
}

export function commercialRouter(statementRepo: StatementRepository, statementService: StatementService) {
  const router = new Hono();

  router.get('/me', async (c) => {
    const me = await authenticate(c);
    if (!me) return c.json({ error: 'Non authentifié' }, 401);
    return c.json(me, 200);
  });

  router.get('/current', async (c) => {
    const me = await authenticate(c);
    if (!me) return c.json({ error: 'Non authentifié' }, 401);
    const statement = await statementService.currentStatement(me.id, me.name);
    return c.json(statement, 200);
  });

  router.get('/statements', async (c) => {
    const me = await authenticate(c);
    if (!me) return c.json({ error: 'Non authentifié' }, 401);
    const statements = await statementRepo.findByCommercialId(me.id);
    return c.json(statements, 200);
  });

  router.get('/statements/:id', async (c) => {
    const me = await authenticate(c);
    if (!me) return c.json({ error: 'Non authentifié' }, 401);
    const id = Number(c.req.param('id'));
    const statement = await statementRepo.findById(id);
    if (!statement) return c.json({ error: 'Not found' }, 404);
    if (statement.commercialId !== me.id) return c.json({ error: 'Accès refusé' }, 403);
    return c.json(statement, 200);
  });

  router.patch('/statements/:id/validate', async (c) => {
    const me = await authenticate(c);
    if (!me) return c.json({ error: 'Non authentifié' }, 401);
    const id = Number(c.req.param('id'));
    const statement = await statementRepo.findById(id);
    if (!statement) return c.json({ error: 'Not found' }, 404);
    if (statement.commercialId !== me.id) return c.json({ error: 'Accès refusé' }, 403);
    if (statement.status !== 'draft') return c.json({ error: 'Seul un brouillon peut être validé' }, 400);
    const validated = await statementService.validateStatement(id, me.id);
    return c.json(validated, 200);
  });

  router.get('/current/enrich', async (c) => {
    const me = await authenticate(c);
    if (!me) return c.json({ error: 'Non authentifié' }, 401);
    const statement = await statementService.currentStatement(me.id, me.name);
    const enriched = await enrichItems(statement.items);
    return c.json(enriched, 200);
  });

  router.get('/statements/:id/enrich', async (c) => {
    const me = await authenticate(c);
    if (!me) return c.json({ error: 'Non authentifié' }, 401);
    const id = Number(c.req.param('id'));
    const statement = await statementRepo.findById(id);
    if (!statement) return c.json({ error: 'Not found' }, 404);
    if (statement.commercialId !== me.id) return c.json({ error: 'Accès refusé' }, 403);
    const enriched = await enrichItems(statement.items);
    return c.json(enriched, 200);
  });

  router.get('/statements/:id/pdf', async (c) => {
    const me = await authenticate(c);
    if (!me) return c.json({ error: 'Non authentifié' }, 401);
    const id = Number(c.req.param('id'));
    const statement = await statementRepo.findById(id);
    if (!statement) return c.json({ error: 'Not found' }, 404);
    if (statement.commercialId !== me.id) return c.json({ error: 'Accès refusé' }, 403);

    const createdAt = new Date(statement.createdAt);
    const period = createdAt.toLocaleDateString('fr-FR', { month: 'long', year: 'numeric' });
    const date   = createdAt.toLocaleDateString('fr-FR', { day: '2-digit', month: '2-digit', year: 'numeric' });
    const pdfItems = await enrichItems(statement.items);

    const el = React.createElement(StatementDocument, {
      data: {
        statementNumber: String(statement.id).padStart(4, '0'),
        date,
        period,
        commercialName: statement.commercialName,
        items: pdfItems,
      },
    });
    const buffer = await (renderToBuffer as (el: unknown) => Promise<Buffer>)(el);
    return c.body(buffer as unknown as ReadableStream, 200, {
      'Content-Type':        'application/pdf',
      'Content-Disposition': `inline; filename="note-commission-${statement.id}.pdf"`,
    });
  });

  router.get('/estimates/:id/items', async (c) => {
    const me = await authenticate(c);
    if (!me) return c.json({ error: 'Non authentifié' }, 401);
    const id = Number(c.req.param('id'));
    const crmBase  = process.env.CRM_BASE_URL  ?? '';
    const crmToken = process.env.CRM_API_TOKEN ?? '';
    const res = await fetch(`${crmBase}/estimate-items?estimate_id=${id}&per_page=50`, {
      headers: { Authorization: `Bearer ${crmToken}` },
    });
    if (!res.ok) return c.json([], 200);
    const json = await res.json() as { data?: unknown[] } | unknown[];
    const items = Array.isArray(json) ? json : ((json as { data?: unknown[] }).data ?? []);
    return c.json(items, 200);
  });

  router.post('/statements/:id/invoice', async (c) => {
    const me = await authenticate(c);
    if (!me) return c.json({ error: 'Non authentifié' }, 401);
    const id = Number(c.req.param('id'));
    const statement = await statementRepo.findById(id);
    if (!statement) return c.json({ error: 'Not found' }, 404);
    if (statement.commercialId !== me.id) return c.json({ error: 'Accès refusé' }, 403);
    if (statement.status !== 'draft') return c.json({ error: 'Seul un brouillon peut être modifié' }, 400);
    const formData = await c.req.formData();
    const file = formData.get('file');
    if (!(file instanceof File)) return c.json({ error: 'Fichier manquant' }, 400);
    const ext = file.name.split('.').pop() ?? 'bin';
    const filename = `statement-${id}-${Date.now()}.${ext}`;
    const path = join(UPLOADS_DIR, filename);
    await Bun.write(path, file);
    const updated = await statementRepo.updateInvoicePath(id, path);
    return c.json(updated, 200);
  });

  return router;
}
