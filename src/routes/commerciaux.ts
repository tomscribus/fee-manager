import { Hono } from 'hono';

export function commerciauxRouter() {
  const router = new Hono();

  router.get('/', async (c) => {
    const crmBase  = process.env.CRM_BASE_URL  ?? '';
    const crmToken = process.env.CRM_API_TOKEN ?? '';
    if (!crmBase) return c.json({ error: 'CRM_BASE_URL non configuré' }, 503);

    const url = `${crmBase}/ref/crmusers`;

    let res: Response;
    try {
      res = await fetch(url, {
        headers: { Authorization: `Bearer ${crmToken}` },
      });
    } catch (err) {
      return c.json({ error: `CRM inaccessible : ${(err as Error).message}` }, 502);
    }

    if (!res.ok) return c.json({ error: `CRM → HTTP ${res.status}` }, 502);
    return c.json(await res.json(), 200);
  });

  return router;
}
