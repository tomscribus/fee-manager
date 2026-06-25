// Machine d'états d'un relevé de commission — SOURCE UNIQUE (statuts + transitions).
// Évite la double définition du type (schema vs repo) et rend les transitions
// EXPLICITES (elles étaient éparpillées dans les routes accept/refuse/status).

export const STATEMENT_STATUSES = ['generated', 'validated', 'contested', 'accepted', 'paid'] as const;
export type StatementStatus = typeof STATEMENT_STATUSES[number];

// Statuts que l'admin peut poser via la transition MANUELLE (override). 'contested'
// en est exclu : il n'est posé que par le refus du commercial (route /refuse).
export const ADMIN_SETTABLE_STATUSES = ['generated', 'validated', 'accepted', 'paid'] as const;

// Transitions sémantiques autorisées :
//   generated → validated                 (admin valide)
//   validated → contested | accepted | paid
//   contested → validated                 (admin revalide → résout le litige)
//   accepted  → paid                      (paiement)
//   paid      → ∅                         (terminal)
export const STATEMENT_TRANSITIONS: Record<StatementStatus, readonly StatementStatus[]> = {
  generated: ['validated'],
  validated: ['contested', 'accepted', 'paid'],
  contested: ['validated'],
  accepted:  ['paid'],
  paid:      [],
};

export function canTransition(from: StatementStatus, to: StatementStatus): boolean {
  return STATEMENT_TRANSITIONS[from].includes(to);
}
