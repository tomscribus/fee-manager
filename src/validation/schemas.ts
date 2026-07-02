import { z } from 'zod';
import { ConditionType, ConclusionType } from '../domain/rule';

export const ConditionSchema = z.object({
  type:            z.nativeEnum(ConditionType),
  params:          z.union([
    z.object({ field: z.string(), value: z.union([z.string(), z.number(), z.boolean(), z.null()]) }),
    z.object({ field: z.string(), values: z.array(z.union([z.string(), z.number(), z.boolean()])) }),
    z.object({ field: z.string() }),
  ]),
  dataSourceId:    z.number().int().positive().nullable().optional(),
});

export type ConditionInput = z.infer<typeof ConditionSchema>;

export function normalizeConditions(conditions: ConditionInput[]): (Omit<ConditionInput, 'dataSourceId'> & { dataSourceId: number | null })[] {
  return conditions.map(c => ({ ...c, dataSourceId: c.dataSourceId ?? null }));
}

export const RangeBracketSchema = z.object({
  min:    z.number().optional(),
  max:    z.number().optional(),
  amount: z.number(),
});

export const FormulaTermSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('fixed'), amount: z.number() }),
  z.object({ kind: z.literal('field'), field: z.string().min(1) }),
  z.object({ kind: z.literal('range'), field: z.string().min(1), brackets: z.array(RangeBracketSchema).min(1) }),
]);

export const ConclusionSchema = z.object({
  params: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal(ConclusionType.Fixed),    amount: z.number() }),
    z.object({ kind: z.literal(ConclusionType.Formula),  base: FormulaTermSchema, multipliers: z.array(FormulaTermSchema), additions: z.array(FormulaTermSchema) }),
    z.object({ kind: z.literal(ConclusionType.Range),    field: z.string().min(1), brackets: z.array(RangeBracketSchema).min(1) }),
    z.object({ kind: z.literal(ConclusionType.Modifier), operation: z.enum(['multiply', 'add', 'subtract']), value: z.number() }),
  ]),
  // 'sum' = applique la conclusion à chaque ligne matchée et somme (cf. moteur).
  aggregate: z.literal('sum').optional(),
});
