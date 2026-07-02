import { Semaphore } from './semaphore';

export class CrmClient {
  private readonly semaphore = new Semaphore(3);

  constructor(readonly baseUrl: string, readonly apiToken: string) {}

  get<T>(path: string): Promise<T> {
    return this.request(`${this.baseUrl}${path}`);
  }

  async getOptional<T>(path: string): Promise<T | null> {
    await this.semaphore.acquire();
    const controller = new AbortController();
    const timeout    = setTimeout(() => controller.abort(), 8_000);
    try {
      const res = await fetch(`${this.baseUrl}${path}`, { headers: this.authHeaders(), signal: controller.signal });
      if (!res.ok) return null;
      return res.json() as Promise<T>;
    } catch {
      return null;
    } finally {
      clearTimeout(timeout);
      this.semaphore.release();
    }
  }

  async request<T>(url: string, attempt = 0): Promise<T> {
    await this.semaphore.acquire();
    const controller = new AbortController();
    const timeout    = setTimeout(() => controller.abort(), 10_000);
    let res: Response;
    try {
      res = await fetch(url, { headers: this.authHeaders(), signal: controller.signal });
    } finally {
      clearTimeout(timeout);
      this.semaphore.release();
    }

    if (res.status === 429 && attempt < 4) {
      // Retry-After peut être un nombre de secondes OU une date HTTP : on n'utilise
      // que la forme numérique, sinon backoff exponentiel (évite un setTimeout(NaN)
      // ≈ 0 qui re-spammerait le CRM).
      const retryAfter = Number(res.headers.get('Retry-After'));
      const backoff = Math.min(1000 * 2 ** attempt, 16000);
      const delay = Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : backoff;
      await new Promise(r => setTimeout(r, delay));
      return this.request(url, attempt + 1);
    }

    if (!res.ok) throw new Error(`Fetch ${url} → HTTP ${res.status}`);
    return res.json() as Promise<T>;
  }

  /** POST JSON (écriture CRM). Lève sur !ok — l'appelant décide du sort de l'échec. */
  async post<T>(path: string, body: unknown): Promise<T> {
    await this.semaphore.acquire();
    const controller = new AbortController();
    const timeout    = setTimeout(() => controller.abort(), 10_000);
    try {
      const res = await fetch(`${this.baseUrl}${path}`, {
        method:  'POST',
        headers: { ...this.authHeaders(), 'Content-Type': 'application/json' },
        body:    JSON.stringify(body),
        signal:  controller.signal,
      });
      if (!res.ok) throw new Error(`POST ${this.baseUrl}${path} → HTTP ${res.status}`);
      return res.json() as Promise<T>;
    } finally {
      clearTimeout(timeout);
      this.semaphore.release();
    }
  }

  authHeaders(): Record<string, string> {
    return this.apiToken ? { Authorization: `Bearer ${this.apiToken}` } : {};
  }
}
