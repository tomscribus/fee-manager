import { Hono } from 'hono';
import { z } from 'zod';
import { zValidator } from '@hono/zod-validator';
import { PERM, type HonoEnv } from '../middleware/auth';
import { requirePermission } from '../middleware/guards';
import type { AdvanceRepository } from '../infrastructure/db/advance-repository';

// Portefeuille d'avances (grand-livre). RÉSERVÉ AU DAF (`fees.payments`) : une avance est un
// mouvement de trésorerie, au même titre que le virement — même habilitation que l'écran
// Paiements où elle sera prélevée.
export function advancesRouter(advanceRepo: AdvanceRepository) {
  const router = new Hono<HonoEnv>();
  router.use('*', requirePermission(PERM.PAYMENTS));

  const toDto = (a: { id: number; crmuserId: number; commercialName: string; label: string; amount: number; statementId: number | null; createdAt: string }) => ({
    id: a.id,
    crmuser_id:      a.crmuserId,
    commercial_name: a.commercialName,
    label:           a.label,
    amount:          a.amount,          // signé : >0 avance accordée, <0 prélèvement
    statement_id:    a.statementId,     // non-null = prélèvement né d'un paiement
    created_at:      a.createdAt,
  });

  // Soldes par commercial (non nuls) + tous les mouvements (historique).
  router.get('/', async (c) => {
    const [balances, entries] = await Promise.all([advanceRepo.balances(), advanceRepo.listAll()]);
    return c.json({
      balances: balances.map(b => ({ crmuser_id: b.crmuserId, commercial_name: b.commercialName, balance: b.balance })),
      entries:  entries.map(toDto),
    }, 200);
  });

  // Mouvements d'un commercial + son solde.
  router.get('/:crmuserId', async (c) => {
    const crmuserId = Number(c.req.param('crmuserId'));
    if (!Number.isInteger(crmuserId) || crmuserId <= 0) return c.json({ error: 'crmuser_id invalide' }, 400);
    const [entries, balance] = await Promise.all([advanceRepo.listFor(crmuserId), advanceRepo.balanceFor(crmuserId)]);
    return c.json({ crmuser_id: crmuserId, balance, entries: entries.map(toDto) }, 200);
  });

  // Crée une AVANCE (montant > 0) ou une correction manuelle (montant < 0, sans relevé). Les
  // prélèvements liés à un paiement ne passent PAS par ici : ils sont posés par l'export SEPA.
  router.post(
    '/',
    zValidator('json', z.object({
      crmuser_id:      z.number().int().positive(),
      commercial_name: z.string().min(1),
      label:           z.string().min(1),
      amount:          z.number().refine(n => n !== 0, 'Le montant ne peut pas être nul'),
    })),
    async (c) => {
      const body = c.req.valid('json');
      const me   = c.get('identity');
      const created = await advanceRepo.create({
        crmuserId:      body.crmuser_id,
        commercialName: body.commercial_name,
        label:          body.label,
        amount:         body.amount,
        createdBy:      me.id,
      });
      return c.json(toDto(created), 201);
    },
  );

  // Supprime un mouvement (correction d'erreur de saisie). Un prélèvement né d'un paiement
  // (statement_id) n'est pas supprimable ici : il se relâche via le revert du virement.
  router.delete('/:id', async (c) => {
    const id = Number(c.req.param('id'));
    if (!Number.isInteger(id) || id <= 0) return c.json({ error: 'id invalide' }, 400);
    const all = await advanceRepo.listAll();
    const row = all.find(a => a.id === id);
    if (!row) return c.json({ error: 'Not found' }, 404);
    if (row.statementId != null) {
      return c.json({ error: 'Prélèvement lié à un paiement : annulez le virement pour le relâcher' }, 409);
    }
    await advanceRepo.delete(id);
    return c.json({ ok: true }, 200);
  });

  return router;
}
