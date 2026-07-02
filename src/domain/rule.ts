export enum ConditionType {
  FieldEq = "field_eq",
  FieldNeq = "field_neq",
  FieldGt = "field_gt",
  FieldGte = "field_gte",
  FieldLt = "field_lt",
  FieldLte = "field_lte",
  FieldContains = "field_contains",
  FieldIn = "field_in",
  FieldExists = "field_exists",
}

export enum ConclusionType {
  Fixed = "fixed",
  Formula = "formula",
  Range = "range",
  Modifier = "modifier",
}

export type FormulaTerm =
  | { kind: "fixed"; amount: number }
  | { kind: "field"; field: string }
  | { kind: "range"; field: string; brackets: RangeBracket[] };

export type ConditionParams =
  | { field: string; value: string | number | boolean | null }
  | { field: string; value: number }
  | { field: string; value: string }
  | { field: string; values: (string | number | boolean)[] }
  | { field: string };

export type RangeBracket = {
  min?: number;
  max?: number;
  amount: number;
};

export type ConclusionParams =
  | { kind: ConclusionType.Fixed; amount: number }
  | {
      kind: ConclusionType.Formula;
      base: FormulaTerm;
      multipliers: FormulaTerm[];
      additions: FormulaTerm[];
    }
  | { kind: ConclusionType.Range; field: string; brackets: RangeBracket[] }
  | {
      kind: ConclusionType.Modifier;
      operation: "multiply" | "add" | "subtract";
      value: number;
    };

export type DataSourceProperty = {
  name: string;
  label: string;
  type: "string" | "number" | "boolean";
  values?: string[];
};

export type RoleFilter = {
  role: string;
  urlParam: string;
  jwtClaim: string;
};

export type Condition = {
  type: ConditionType;
  params: ConditionParams;
  dataSourceId: number | null;
  sortOrder: number;
};

export type Conclusion = {
  params: ConclusionParams;
  // 'sum' : applique la conclusion à CHAQUE ligne qui remplit les conditions-ligne
  // (lines.*) de la règle, et somme les résultats. Nécessite ≥1 condition-ligne ; sinon
  // repli sur la ligne primaire. Absent = comportement standard (ligne primaire unique).
  aggregate?: 'sum';
};

export type RuleSetMode = 'cumulative' | 'exclusive';

export type RuleSet = {
  id: number;
  name: string;
  enabled: boolean;
  dataSourceId: number | null;
  conditions: Condition[];
  // 'cumulative' (défaut) : s'additionne aux autres groupes cumulatifs (historique).
  // 'exclusive' : dès qu'il PRODUIT, il court-circuite tout le reste POUR CE DEVIS (bypass) ;
  //   les groupes exclusifs sont évalués par priorité décroissante, le 1er qui produit gagne.
  mode: RuleSetMode;
  priority: number;   // ordonne les groupes exclusifs (plus grand = évalué en premier)
};

export type Rule = {
  id: number;
  name: string;
  priority: number;
  enabled: boolean;
  archived: boolean;
  currentVersionId: number | null;
  ruleSetId: number;
  conditionMode: "each_any_line" | "all_same_line";
  conditions: Condition[];
  conclusion: Conclusion | null;
};
