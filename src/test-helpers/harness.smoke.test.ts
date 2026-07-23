import { test, expect } from 'bun:test';
import { makeApp, req, body, ADMIN, COMMERCIAL } from './harness';

test('harness: /api/me résout l\'identité forgée (perms admin)', async () => {
  const { app } = makeApp();
  const res = await req(app, 'GET', '/api/me', ADMIN);
  expect(res.status).toBe(200);
  expect((await body<{ perms: string[] }>(res)).perms).toEqual(['*']);
});

test('harness: sans token → 401', async () => {
  const { app } = makeApp();
  const res = await req(app, 'GET', '/api/me');
  expect(res.status).toBe(401);
});

test('harness: DB in-memory opérationnelle (GET /api/data-sources admin → 200)', async () => {
  const { app } = makeApp();
  const res = await req(app, 'GET', '/api/data-sources', ADMIN);
  expect(res.status).toBe(200);
});

test('datasources gardé : GET commercial → 403 (correctif lot 4)', async () => {
  const { app } = makeApp();
  const res = await req(app, 'GET', '/api/data-sources', COMMERCIAL);
  expect(res.status).toBe(403);
});
