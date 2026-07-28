// Annuaire de génération : seuls les crmusers ATTRIBUÉS à un manager
// (iso_crmusers_managers) apparaissent — MÊME pour un scope global (admin).
import { test, expect } from 'bun:test';
import { makeApp, req, body, ADMIN, fakeCrm } from '../test-helpers/harness';
import type { CrmClient } from '../infrastructure/crm-client';

// CRM qui répond selon le chemin : annuaire complet + un manager gérant 42 et 77.
function crmWith(crmusers: number[], managed: number[]): CrmClient {
  return {
    ...fakeCrm,
    get: async (path: string) =>
      path.includes('/ref/managers')
        ? { data: [{ id_crmuser: 1, user_name: 'Mgr', managed_crmusers: managed }] }
        : { data: crmusers.map(id => ({ id, id_affiliate: 0 })) },
  } as unknown as CrmClient;
}

test('commerciaux : admin ne voit QUE les crmusers attribués à un manager', async () => {
  const crm = crmWith([42, 77, 99, 123], [42, 77]);   // 99 et 123 non attribués
  const { app } = makeApp({ crm });
  const res = await req(app, 'GET', '/api/commerciaux', ADMIN);
  expect(res.status).toBe(200);
  const ids = (await body<{ data: { id: number }[] }>(res)).data.map(u => u.id).sort();
  expect(ids).toEqual([42, 77]);   // les non-attribués (99, 123) sont exclus malgré le scope all
});

test('commerciaux : aucun manager configuré → liste vide (personne n\'est attribué)', async () => {
  const crm = crmWith([42, 77, 99], []);
  const { app } = makeApp({ crm });
  const ids = (await body<{ data: { id: number }[] }>(await req(app, 'GET', '/api/commerciaux', ADMIN))).data;
  expect(ids).toEqual([]);
});

test('commerciaux : tolère le format `managed` en chaîne (GROUP_CONCAT)', async () => {
  const crm = {
    ...fakeCrm,
    get: async (path: string) =>
      path.includes('/ref/managers')
        ? { data: [{ id_crmuser: 1, managed: '42, 99' }] }
        : { data: [42, 77, 99].map(id => ({ id, id_affiliate: 0 })) },
  } as unknown as CrmClient;
  const { app } = makeApp({ crm });
  const ids = (await body<{ data: { id: number }[] }>(await req(app, 'GET', '/api/commerciaux', ADMIN))).data.map(u => u.id).sort();
  expect(ids).toEqual([42, 99]);
});
