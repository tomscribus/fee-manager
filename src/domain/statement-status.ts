// Machine d'états d'un relevé de commission — SOURCE UNIQUE (statuts + transitions).
// Évite la double définition du type (schema vs repo) et rend les transitions
// EXPLICITES (elles étaient éparpillées dans les routes accept/refuse/status).

export const STATEMENT_STATUSES = ['generated', 'validated', 'contested', 'accepted', 'paid'] as const;
export type StatementStatus = typeof STATEMENT_STATUSES[number];

// Statuts que l'admin peut poser via la transition MANUELLE (override). 'contested'
// en est exclu (posé par le refus du commercial, route /refuse). 'paid' aussi : le
// paiement est RÉSERVÉ au DAF (SoD) et passe par /payments/mark-paid (transition
// atomique race-safe) — un admin non-DAF ne doit PAS pouvoir marquer payé via /status.
export const ADMIN_SETTABLE_STATUSES = ['generated', 'validated', 'accepted'] as const;

// Transitions sémantiques autorisées (SOURCE DE VÉRITÉ — appliquée à TOUTES les
// routes, y compris l'admin /status et le paiement) :
//   generated → validated                 (admin valide)
//   validated → contested | accepted      (commercial refuse / accepte)
//   contested → validated                 (admin revalide → résout le litige)
//   accepted  → paid                      (paiement — UNIQUEMENT depuis accepted)
//   paid      → ∅                         (terminal)
export const STATEMENT_TRANSITIONS: Record<StatementStatus, readonly StatementStatus[]> = {
  generated: ['validated'],
  validated: ['contested', 'accepted'],
  contested: ['validated'],
  accepted:  ['paid'],
  paid:      [],
};

export function canTransition(from: StatementStatus, to: StatementStatus): boolean {
  return STATEMENT_TRANSITIONS[from].includes(to);
}

// Statuts dans lesquels l'admin/manager peut MODIFIER les lignes d'un relevé :
// « à valider » (generated) ou « contesté » (après refus du commercial). Une fois
// validé / accepté / payé, le relevé est figé. (Étendre ici si besoin.)
export const EDITABLE_STATUSES = ['generated', 'contested'] as const;
export function isEditable(status: StatementStatus): boolean {
  return (EDITABLE_STATUSES as readonly StatementStatus[]).includes(status);
}
