import { eq, inArray, and, isNotNull, desc, sql } from "drizzle-orm";
import type { Db } from "./client";
import { advances } from "./schema";

// Un mouvement du grand-livre des avances (montant SIGNÉ : >0 avance accordée, <0 prélèvement).
export type Advance = typeof advances.$inferSelect;

export type CreateAdvanceInput = {
  crmuserId:      number;
  commercialName: string;
  label:          string;
  amount:         number;          // euros, signé
  statementId?:   number | null;   // posé uniquement sur un prélèvement
  createdBy?:     number | null;
};

// Solde d'un commercial = somme de ses mouvements (positif = avance restant à récupérer).
export type AdvanceBalance = { crmuserId: number; commercialName: string; balance: number };

export class AdvanceRepository {
  constructor(private readonly db: Db) {}

  async create(input: CreateAdvanceInput): Promise<Advance> {
    const [row] = await this.db
      .insert(advances)
      .values({
        crmuserId:      input.crmuserId,
        commercialName: input.commercialName,
        label:          input.label,
        amount:         input.amount,
        statementId:    input.statementId ?? null,
        createdBy:      input.createdBy ?? null,
      })
      .returning();
    return row as Advance;
  }

  // Mouvements d'un commercial, du plus récent au plus ancien.
  async listFor(crmuserId: number): Promise<Advance[]> {
    return (await this.db
      .select()
      .from(advances)
      .where(eq(advances.crmuserId, crmuserId))
      .orderBy(desc(advances.id))) as Advance[];
  }

  async listAll(): Promise<Advance[]> {
    return (await this.db.select().from(advances).orderBy(desc(advances.id))) as Advance[];
  }

  // Soldes par commercial. On ne renvoie QUE les soldes non nuls : un commercial dont les
  // avances ont été intégralement récupérées n'a plus rien à afficher.
  async balances(): Promise<AdvanceBalance[]> {
    const rows = await this.db
      .select({
        crmuserId:      advances.crmuserId,
        commercialName: sql<string>`max(${advances.commercialName})`.as("commercial_name"),
        balanceCents:   sql<number>`sum(${advances.amount})`.as("balance_cents"),
      })
      .from(advances)
      .groupBy(advances.crmuserId);
    return rows
      .map(r => ({ crmuserId: r.crmuserId, commercialName: r.commercialName, balance: (r.balanceCents ?? 0) / 100 }))
      .filter(r => r.balance !== 0);
  }

  async balanceFor(crmuserId: number): Promise<number> {
    const [row] = await this.db
      .select({ balanceCents: sql<number>`sum(${advances.amount})`.as("balance_cents") })
      .from(advances)
      .where(eq(advances.crmuserId, crmuserId));
    return (row?.balanceCents ?? 0) / 100;
  }

  // Prélèvements déjà appliqués sur des relevés donnés → { statementId: montant prélevé (>0) }.
  // Sert à afficher le net viré sur les relevés déjà exportés.
  async deductionsByStatement(statementIds: number[]): Promise<Map<number, number>> {
    if (statementIds.length === 0) return new Map();
    const rows = await this.db
      .select({
        statementId:  advances.statementId,
        amountCents:  sql<number>`sum(${advances.amount})`.as("amount_cents"),
      })
      .from(advances)
      .where(and(isNotNull(advances.statementId), inArray(advances.statementId, statementIds)))
      .groupBy(advances.statementId);
    return new Map(rows.map(r => [r.statementId as number, -((r.amountCents ?? 0) / 100)]));
  }

  // Annule les prélèvements nés de ces relevés (virement rejeté/annulé) : l'avance n'a pas été
  // consommée puisqu'il n'y a pas eu de virement → le solde remonte. Renvoie le nb de lignes.
  async releaseForStatements(statementIds: number[]): Promise<number> {
    if (statementIds.length === 0) return 0;
    const deleted = await this.db
      .delete(advances)
      .where(and(isNotNull(advances.statementId), inArray(advances.statementId, statementIds)))
      .returning({ id: advances.id });
    return deleted.length;
  }

  async delete(id: number): Promise<boolean> {
    const deleted = await this.db.delete(advances).where(eq(advances.id, id)).returning({ id: advances.id });
    return deleted.length > 0;
  }
}
