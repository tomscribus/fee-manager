// Cache + distinction CRM-indispo de la résolution /identity :
// - un même token ne touche le CRM qu'une fois (latence/résilience),
// - 5xx/réseau → 'unavailable' (→ 503), NON mémorisé,
// - 4xx → 'ok' avec identity null (pas d'accès → 401), distinct du 503.
import { test, expect, beforeEach, afterAll } from 'bun:test';
import { resolveCrmIdentity, clearIdentityCache } from './auth';

const realFetch = globalThis.fetch;
const IDENTITY = { id_crmuser: 5, user_name: 'X', id_affiliate: 0 };
let calls = 0;
function mockFetch(status = 200, data: unknown = { data: IDENTITY }) {
  calls = 0;
  globalThis.fetch = (async () => {
    calls++;
    return { ok: status >= 200 && status < 300, status, json: async () => data } as Response;
  }) as unknown as typeof fetch;
}

beforeEach(() => clearIdentityCache());
afterAll(() => { globalThis.fetch = realFetch; });

test('même token → un seul appel CRM (cache hit)', async () => {
  mockFetch();
  const a = await resolveCrmIdentity('tok-1', 'http://crm');
  const b = await resolveCrmIdentity('tok-1', 'http://crm');
  expect(calls).toBe(1);
  expect(a).toEqual({ status: 'ok', identity: IDENTITY });
  expect(a).toEqual(b);
});

test('tokens différents → un appel chacun', async () => {
  mockFetch();
  await resolveCrmIdentity('tok-A', 'http://crm');
  await resolveCrmIdentity('tok-B', 'http://crm');
  expect(calls).toBe(2);
});

test('CRM 5xx → unavailable, NON mémorisé → re-tente au retour du CRM', async () => {
  mockFetch(503, {});
  expect(await resolveCrmIdentity('tok-down', 'http://crm')).toEqual({ status: 'unavailable' });
  mockFetch(200);                                   // le CRM revient
  expect((await resolveCrmIdentity('tok-down', 'http://crm')).status).toBe('ok');
  expect(calls).toBe(1);                            // a bien re-fetché (rien de figé)
});

test('CRM 4xx → ok avec identity null (pas d\'accès, PAS 503)', async () => {
  mockFetch(403, {});
  expect(await resolveCrmIdentity('tok-noacc', 'http://crm')).toEqual({ status: 'ok', identity: null });
});
