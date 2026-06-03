import { Hono } from 'hono';
import { zValidator } from '@hono/zod-validator';
import { z } from 'zod';
import { join } from 'path';
import { renderToBuffer } from '@react-pdf/renderer';
import React from 'react';
import type { StatementService } from '../application/statement-service';
import { StatementDocument } from '../pdf/StatementDocument';
import { enrichItems } from '../pdf/enrich';

const UPLOADS_DIR = './uploads/invoices';

export function statementsRouter(service: StatementService) {
  const router = new Hono();

  router.get('/', async (c) => {
    const statements = await service.findAll();
    return c.json(statements, 200);
  });

  router.post(
    '/',
    zValidator('json', z.object({ commercial_id: z.number(), commercial_name: z.string().min(1) })),
    async (c) => {
      const { commercial_id, commercial_name } = c.req.valid('json');
      const statement = await service.createForCommercial(commercial_id, commercial_name);
      return c.json(statement, 201);
    },
  );

  router.get('/:id', async (c) => {
    const id = Number(c.req.param('id'));
    const statement = await service.findById(id);
    if (!statement) return c.json({ error: 'Not found' }, 404);
    return c.json(statement, 200);
  });

  router.delete('/:id', async (c) => {
    const id = Number(c.req.param('id'));
    const deleted = await service.delete(id);
    if (!deleted) return c.json({ error: 'Not found' }, 404);
    return c.body(null, 204);
  });

  router.patch(
    '/:id/status',
    zValidator('json', z.object({ status: z.enum(['draft', 'submitted', 'validated', 'paid']) })),
    async (c) => {
      const id = Number(c.req.param('id'));
      const { status } = c.req.valid('json');
      const updated = await service.updateStatus(id, status);
      if (!updated) return c.json({ error: 'Not found' }, 404);
      return c.json(updated, 200);
    },
  );

  router.post(
    '/:id/fee-items',
    zValidator('json', z.object({ label: z.string().min(1), amount: z.number() })),
    async (c) => {
      const id = Number(c.req.param('id'));
      const { label, amount } = c.req.valid('json');
      const item = await service.addFeeItem(id, { type: 'manual', label, amount });
      return c.json(item, 201);
    },
  );

  router.delete('/:id/fee-items/:itemId', async (c) => {
    const id     = Number(c.req.param('id'));
    const itemId = Number(c.req.param('itemId'));
    const deleted = await service.deleteFeeItem(id, itemId);
    if (!deleted) return c.json({ error: 'Not found' }, 404);
    return c.body(null, 204);
  });

  router.get('/:id/pdf', async (c) => {
    const id = Number(c.req.param('id'));
    const statement = await service.findById(id);
    if (!statement) return c.json({ error: 'Not found' }, 404);

    const createdAt = new Date(statement.createdAt);
    const period = createdAt.toLocaleDateString('fr-FR', { month: 'long', year: 'numeric' });
    const date   = createdAt.toLocaleDateString('fr-FR', { day: '2-digit', month: '2-digit', year: 'numeric' });

    const pdfItems = await enrichItems(statement.items);

    const pdfData = {
      statementNumber: String(statement.id).padStart(4, '0'),
      date,
      period,
      commercialName: statement.commercialName,
      items: pdfItems,
    };

    const el = React.createElement(StatementDocument, { data: pdfData });
    const buffer = await (renderToBuffer as (el: unknown) => Promise<Buffer>)(el);
    return c.body(buffer as unknown as ReadableStream, 200, {
      'Content-Type':        'application/pdf',
      'Content-Disposition': `inline; filename="note-commission-${statement.id}.pdf"`,
    });
  });

  router.post('/:id/invoice', async (c) => {
    const id = Number(c.req.param('id'));
    const statement = await service.findById(id);
    if (!statement) return c.json({ error: 'Not found' }, 404);

    const formData = await c.req.formData();
    const file = formData.get('file');
    if (!(file instanceof File)) return c.json({ error: 'Fichier manquant' }, 400);

    const ext = file.name.split('.').pop() ?? 'bin';
    const filename = `statement-${id}-${Date.now()}.${ext}`;
    const path = join(UPLOADS_DIR, filename);

    await Bun.write(path, file);
    const updated = await service.updateInvoicePath(id, path);
    return c.json(updated, 200);
  });

  return router;
}
