// Modèle d'auth FAIL-CLOSED :
// - par DÉFAUT (aucun flag) → SSO vérifié obligatoire → un token forgé est REJETÉ
//   (c'est le footgun corrigé : plus de « absence de flag = on accepte tout »),
// - AUTH_MODE='dev' (local/test) → tokens non vérifiés acceptés,
// - ALLOW_DEV_AUTH='true' (démos, même en prod) → tokens .dev acceptés par-dessus le SSO.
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

test('démo : token .dev accepté SEULEMENT avec ALLOW_DEV_AUTH', async () => {
  const { app } = makeApp();
  const dev = devToken({ crmuser_id: 1, role: 'admin', scope: 'all', roles: ['admin'] });
  expect((await app.request('/api/me', { headers: { Authorization: `Bearer ${dev}` } }, {})).status).toBe(401);                          // défaut → rejeté
  expect((await app.request('/api/me', { headers: { Authorization: `Bearer ${dev}` } }, { ALLOW_DEV_AUTH: 'true' })).status).toBe(200);  // démo → accepté
});
