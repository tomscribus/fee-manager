import type { Rule, ConditionType, ConditionParams, ConclusionParams } from "../../domain/rule";
import type { RuleVersionSnapshot } from "./schema";

// (Dé)sérialisation UNIQUE d'une règle pour l'historisation (rule_versions.snapshot).
//
// `snapshotOf` et `ruleFromSnapshot` forment LA paire inverse : une règle snapshottée
// puis reconstruite doit produire le MÊME résultat moteur que l'originale (idempotence
// vs le calcul initial). Le garde-fou est le test de roundtrip (rule-snapshot.test.ts) :
// si un jour le moteur se met à lire un champ que le snapshot ne capture pas, il casse.
//
// NB : `ruleFromSnapshot` n'est PAS branché en prod — c'est la fondation pour un futur
// recompute « rejouer la chaîne appliquée d'une ligne » (cf. rulesDetail.ruleVersionId).

// Projection « moteur » = EXACTEMENT les champs que RuleEngine lit pour CALCULER.
// Vérifié : l'évaluateur ne lit que `type` + `params` d'une condition ; le moteur lit
// priority / conditionMode / ruleSetId / conditions / conclusion (+ id/name pour libeller
// les hits). Sont EXCLUS car jamais lus au calcul : enabled/archived/currentVersionId
// (pré-filtrage), et sortOrder/dataSourceId/logicalOperator d'une condition.
export function snapshotOf(rule: Rule): RuleVersionSnapshot {
  return {
    name: rule.name,
    priority: rule.priority,
    conditionMode: rule.conditionMode,
    ruleSetId: rule.ruleSetId,
    conditions: rule.conditions.map((c) => ({ type: c.type, params: c.params })),
    conclusion: rule.conclusion
      ? { params: rule.conclusion.params, ...(rule.conclusion.aggregate && { aggregate: rule.conclusion.aggregate }) }
      : null,
  };
}

// Inverse de `snapshotOf` : reconstruit une Rule ALIMENTABLE PAR LE MOTEUR depuis un
// snapshot (+ l'id de la règle, porté par la ligne rule_versions). Les champs ignorés au
// calcul sont remis à des valeurs neutres — le moteur ne les regarde pas.
export function ruleFromSnapshot(s: RuleVersionSnapshot, ruleId: number): Rule {
  return {
    id: ruleId,
    name: s.name,
    priority: s.priority,
    enabled: true,
    archived: false,
    currentVersionId: null,
    ruleSetId: s.ruleSetId,
    conditionMode: s.conditionMode,
    conditions: s.conditions.map((c) => ({
      type: c.type as ConditionType,
      params: c.params as ConditionParams,
      dataSourceId: null,
      sortOrder: 0,
    })),
    conclusion: s.conclusion
      ? { params: s.conclusion.params as ConclusionParams, ...(s.conclusion.aggregate && { aggregate: s.conclusion.aggregate }) }
      : null,
  };
}
