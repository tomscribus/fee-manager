import { eq, asc } from "drizzle-orm";
import type { Db } from "./client";
import { dataSources } from "./schema";
import type { DataSourceProperty, RoleFilter } from "../../domain/rule";

export type DataSource = {
  id: number;
  name: string;
  url: string;
  method: "GET" | "POST";
  headers: Record<string, string>;
  properties: DataSourceProperty[];
  roleFilters: RoleFilter[];
  createdAt: string;
  updatedAt: string;
};

export type CreateDataSourceInput = {
  name: string;
  url: string;
  method?: "GET" | "POST";
  headers?: Record<string, string>;
  properties: DataSourceProperty[];
  roleFilters?: RoleFilter[];
};

export type UpdateDataSourceInput = Partial<CreateDataSourceInput>;

export class DataSourceRepository {
  constructor(private readonly db: Db) {}

  async findAll(): Promise<DataSource[]> {
    const rows = await this.db
      .select()
      .from(dataSources)
      .orderBy(asc(dataSources.id));
    return rows.map(this.toDto);
  }

  async findById(id: number): Promise<DataSource | null> {
    const rows = await this.db
      .select()
      .from(dataSources)
      .where(eq(dataSources.id, id))
      .limit(1);
    return rows[0] ? this.toDto(rows[0]) : null;
  }

  async create(input: CreateDataSourceInput): Promise<DataSource> {
    const [row] = await this.db
      .insert(dataSources)
      .values({
        name: input.name,
        url: input.url,
        method: input.method ?? "GET",
        headers: input.headers ?? {},
        properties: input.properties,
        roleFilters: input.roleFilters ?? [],
      })
      .returning();
    return this.toDto(row);
  }

  async update(
    id: number,
    input: UpdateDataSourceInput,
  ): Promise<DataSource | null> {
    const [row] = await this.db
      .update(dataSources)
      .set({
        ...(input.name !== undefined && { name: input.name }),
        ...(input.url !== undefined && { url: input.url }),
        ...(input.method !== undefined && { method: input.method }),
        ...(input.headers !== undefined && { headers: input.headers }),
        ...(input.properties !== undefined && { properties: input.properties }),
        ...(input.roleFilters !== undefined && {
          roleFilters: input.roleFilters,
        }),
        updatedAt: new Date().toISOString(),
      })
      .where(eq(dataSources.id, id))
      .returning();
    return row ? this.toDto(row) : null;
  }

  async delete(id: number): Promise<boolean> {
    const deleted = await this.db
      .delete(dataSources)
      .where(eq(dataSources.id, id))
      .returning({ id: dataSources.id });
    return deleted.length > 0;
  }

  private toDto(row: typeof dataSources.$inferSelect): DataSource {
    return {
      id: row.id,
      name: row.name,
      url: row.url,
      method: row.method,
      headers: row.headers as Record<string, string>,
      properties: row.properties as DataSourceProperty[],
      roleFilters: row.roleFilters as RoleFilter[],
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }
}
