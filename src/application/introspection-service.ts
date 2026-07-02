import type { DataSource } from '../infrastructure/db/data-source-repository';
import type { DataSourceProperty } from '../domain/rule';

// ── Errors ────────────────────────────────────────────────────────────────────

export class EndpointUnreachableError  extends Error { constructor(cause: string) { super(cause); } }
export class InvalidJsonError          extends Error {}
export class NoSampleError             extends Error {}
export class TooManyValuesError        extends Error { constructor(public readonly count: number) { super(); } }

// Above this many distinct values a field is treated as free-text, not an enum.
const MAX_ENUM_VALUES = 100;

// ── OpenAPI types ─────────────────────────────────────────────────────────────

type OApiSchema = { enum?: string[]; properties?: Record<string, OApiSchema>; items?: OApiSchema };

// ── IntrospectionService ──────────────────────────────────────────────────────

export class IntrospectionService {
  constructor(private readonly crmBaseUrl: string, private readonly crmApiToken: string) {}

  async introspect(params: {
    url:         string;
    method:      'GET' | 'POST';
    headers:     Record<string, string>;
    roleFilters?: DataSource['roleFilters'];
    jwtClaims?:  Record<string, unknown>;
  }): Promise<DataSourceProperty[]> {
    const resolvedUrl = this.applyRoleFilters(
      this.removeTemplateVars(params.url),
      params.roleFilters ?? [],
      params.jwtClaims  ?? {},
    );
    const headers = this.withCrmAuth(params.headers, resolvedUrl);

    const json    = await this.fetchJson(resolvedUrl, params.method, headers);
    const sample  = this.extractItems(json)[0];
    if (!sample) throw new NoSampleError();

    const properties = this.flattenObject(sample as Record<string, unknown>);
    const enums      = await this.fetchOpenApiEnums(resolvedUrl, headers);
    for (const prop of properties) {
      const vals = enums.get(prop.name);
      if (vals) prop.values = vals;
    }
    // `feed_scope` est ajouté PAR crmuser (tagScope) côté CRM → il n'apparaît PAS dans
    // l'échantillon d'introspection (feed générique), mais c'est un VRAI champ. On l'inclut
    // toujours pour qu'il survive à une ré-introspection — sinon les règles qui filtrent
    // dessus (affilié/interne) se cassent en silence à chaque « recharger le datastore ».
    if (!properties.some(p => p.name === 'feed_scope')) {
      properties.push({ name: 'feed_scope', label: 'feed scope', type: 'string', values: ['affiliate', 'internal'] });
    }
    return properties;
  }

  async fieldValues(source: DataSource, field: string, jwtClaims: Record<string, unknown>): Promise<string[]> {
    const baseUrl = this.applyRoleFilters(this.removeTemplateVars(source.url), source.roleFilters, jwtClaims);
    const url     = this.withPageSize(baseUrl, 200);
    const headers = this.withCrmAuth(source.headers, url);
    const json    = await this.fetchJson(url, source.method, headers);
    const items   = this.extractItems(json);

    const values = [...new Set(
      items.flatMap(item => this.collectNestedValues(item, field.split('.')))
           .filter(v => v != null && v !== '')
           .map(String),
    )].sort();

    if (values.length > MAX_ENUM_VALUES) throw new TooManyValuesError(values.length);
    return values;
  }

  // ── Private helpers ─────────────────────────────────────────────────────────

  private applyRoleFilters(
    url:        string,
    filters:    DataSource['roleFilters'],
    jwtClaims:  Record<string, unknown>,
  ): string {
    if (!filters.length) return url;
    const parsed = new URL(url);
    for (const f of filters) {
      const val = jwtClaims[f.jwtClaim];
      if (val != null) parsed.searchParams.set(f.urlParam, String(val));
    }
    return parsed.toString();
  }

  private removeTemplateVars(url: string): string {
    const parsed = new URL(url.replace(/\{[^}]+\}/g, '__TPL__'));
    for (const [key, val] of [...parsed.searchParams.entries()]) {
      if (val === '__TPL__') parsed.searchParams.delete(key);
    }
    parsed.pathname = parsed.pathname.replace(/\/[^/]*__TPL__[^/]*/g, '');
    return parsed.toString();
  }

  private withCrmAuth(headers: Record<string, string>, url: string): Record<string, string> {
    if (this.crmBaseUrl && this.crmApiToken && url.startsWith(this.crmBaseUrl) && !headers['Authorization']) {
      return { ...headers, Authorization: `Bearer ${this.crmApiToken}` };
    }
    return headers;
  }

  private async fetchJson(url: string, method: string, headers: Record<string, string>): Promise<unknown> {
    let res: Response;
    try { res = await fetch(url, { method, headers }); }
    catch (err) { throw new EndpointUnreachableError((err as Error).message); }

    if (!res.ok) throw new EndpointUnreachableError(`${res.status} ${res.statusText}`);

    try { return await res.json(); }
    catch { throw new InvalidJsonError(); }
  }

  private extractItems(json: unknown): unknown[] {
    if (Array.isArray(json)) return json;
    if (json !== null && typeof json === 'object') {
      const data = (json as Record<string, unknown>)['data'];
      if (Array.isArray(data)) return data;
      if (data !== null && typeof data === 'object') {
        const inner = data as Record<string, unknown>;
        if ('data' in inner || 'current_page' in inner) return this.extractItems(data);
        return [data];
      }
    }
    return [];
  }

  private flattenObject(obj: Record<string, unknown>, prefix = ''): DataSourceProperty[] {
    const props: DataSourceProperty[] = [];
    for (const [key, value] of Object.entries(obj)) {
      const fullKey = prefix ? `${prefix}.${key}` : key;
      if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
        props.push(...this.flattenObject(value as Record<string, unknown>, fullKey));
      } else if (Array.isArray(value) && value.length > 0 && typeof value[0] === 'object' && value[0] !== null) {
        props.push(...this.flattenObject(value[0] as Record<string, unknown>, fullKey));
      } else {
        props.push({ name: fullKey, label: fullKey.replace(/_/g, ' ').replace(/\./g, ' › '), type: this.inferType(value) });
      }
    }
    return props;
  }

  private inferType(value: unknown): DataSourceProperty['type'] {
    if (typeof value === 'number')  return 'number';
    if (typeof value === 'boolean') return 'boolean';
    return 'string';
  }

  // Resolves a dotted path, flattening any array met along the way so that list
  // fields like `lines.material_brand` yield every leaf value, not undefined.
  private collectNestedValues(value: unknown, keys: string[]): unknown[] {
    if (value == null) return [];
    if (Array.isArray(value)) return value.flatMap(v => this.collectNestedValues(v, keys));
    if (keys.length === 0) return [value];
    if (typeof value === 'object') return this.collectNestedValues((value as Record<string, unknown>)[keys[0]], keys.slice(1));
    return [];
  }

  private withPageSize(url: string, perPage: number): string {
    const parsed = new URL(url);
    if (!parsed.searchParams.has('per_page')) parsed.searchParams.set('per_page', String(perPage));
    return parsed.toString();
  }

  private async fetchOpenApiEnums(dataUrl: string, headers: Record<string, string>): Promise<Map<string, string[]>> {
    try {
      const parsed   = new URL(dataUrl);
      const segments = parsed.pathname.split('/').filter(Boolean);
      for (let i = segments.length; i >= 0; i--) {
        // Construit le chemin via join (pas de double slash, ex. i=0) — l'ancien
        // .replace(/\/+/,'/') non-global cassait au contraire le `//` du protocole.
        const specUrl = `${parsed.origin}/${[...segments.slice(0, i), 'openapi.json'].join('/')}`;
        const res = await fetch(specUrl, { headers });
        if (!res.ok) continue;
        const spec    = await res.json() as { components?: { schemas?: Record<string, OApiSchema> } };
        const schemas = spec?.components?.schemas ?? {};
        const enums   = new Map<string, string[]>();
        for (const schema of Object.values(schemas)) this.collectEnums(schema, '', enums);
        return enums;
      }
    } catch { /* spec not available */ }
    return new Map();
  }

  private collectEnums(schema: OApiSchema, prefix: string, out: Map<string, string[]>): void {
    if (schema.enum) out.set(prefix, schema.enum);
    if (schema.properties) {
      for (const [k, v] of Object.entries(schema.properties)) {
        this.collectEnums(v, prefix ? `${prefix}.${k}` : k, out);
      }
    }
    if (schema.items) this.collectEnums(schema.items, prefix, out);
  }
}
