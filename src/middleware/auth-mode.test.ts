// Modèle d'auth FAIL-CLOSED :
// - par DÉFAUT (aucun flag) → SSO vérifié obligatoire → un token forgé est REJETÉ
//   (c'est le footgun corrigé : plus de « absence de flag = on accepte tout »),
// - AUTH_MODE='dev' (local/test) → tokens non vérifiés acceptés,
// - IMPERSONATION (AUTH_MODE=dev ou DEV_IMPERSONATION=true) → un VRAI admin peut prendre
//   l'identité passée dans X-Impersonate ; un non-admin ne peut jamais (header ignoré). Les
//   tokens .dev anonymes en BASE ne sont PLUS acceptés en prod (ancien trou supprimé).
import { test, expect } from 'bun:test';
import { makeApp, ADMIN } from '../test-helpers/harness';

function devToken(claims: Record<string, unknown>): string {
  const b = (s: string) => Buffer.from(s).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  return `${b('{"alg":"none","typ":"JWT"}')}.${b(JSON.stringify(claims))}.dev`;
}

test('fail-closed : par défaut, un token forgé est REJETÉ (401)', async () => {
  const { app } = makeApp();
  const res = await app.request('/api/me', { headers: { Authorization: `Bearer ${ADMIN}` } }, {});
  expect(res.status).toBe(401);
});

test('mode dev explicite : token forgé accepté (local/test)', async () => {
  const { app } = makeApp();
  const res = await app.request('/api/me', { headers: { Authorization: `Bearer ${ADMIN}` } }, { AUTH_MODE: 'dev' });
  expect(res.status).toBe(200);
});

test('sécu : un token .dev en BASE n\'est PLUS accepté en prod, même avec DEV_IMPERSONATION', async () => {
  const { app } = makeApp();
  const dev = devToken({ crmuser_id: 1, role: 'admin', scope: 'all', roles: ['admin'] });
  // DEV_IMPERSONATION n'ouvre PAS l'auth : sans vrai token SSO, rien ne passe.
  expect((await app.request('/api/me', { headers: { Authorization: `Bearer ${dev}` } }, {})).status).toBe(401);
  expect((await app.request('/api/me', { headers: { Authorization: `Bearer ${dev}` } }, { DEV_IMPERSONATION: 'true' })).status).toBe(401);
});

test('impersonation : un admin prend une autre identité via X-Impersonate', async () => {
  const { app } = makeApp();
  const target = devToken({ crmuser_id: 42, role: 'commercial', name: 'Commercial' });
  const res = await app.request('/api/me', {
    headers: { Authorization: `Bearer ${ADMIN}`, 'X-Impersonate': target },
  }, { AUTH_MODE: 'dev' });
  expect(res.status).toBe(200);
  const body = await res.json() as { id: number; role: string; canImpersonate: boolean };
  expect(body.id).toBe(42);
  expect(body.role).toBe('commercial');
  expect(body.canImpersonate).toBe(true);   // reste vrai : le VRAI user est admin
});

test('impersonation : un NON-admin ne peut PAS impersonner (header ignoré, pas d\'escalade)', async () => {
  const { app } = makeApp();
  const base   = devToken({ crmuser_id: 42, role: 'commercial', name: 'Commercial' });
  const target = devToken({ crmuser_id: 1, role: 'admin', roles: ['admin'] });
  const res = await app.request('/api/me', {
    headers: { Authorization: `Bearer ${base}`, 'X-Impersonate': target },
  }, { AUTH_MODE: 'dev' });
  expect(res.status).toBe(200);
  const body = await res.json() as { role: string; canImpersonate: boolean };
  expect(body.role).toBe('commercial');       // pas d'escalade
  expect(body.canImpersonate).toBe(false);
});
