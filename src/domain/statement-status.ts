// Machine d'états d'un relevé de commission — SOURCE UNIQUE (statuts + transitions).
// Évite la double définition du type (schema vs repo) et rend les transitions
// EXPLICITES (elles étaient éparpillées dans les routes accept/refuse/status).

export const STATEMENT_STATUSES = ['generated', 'validated', 'contested', 'accepted', 'paying', 'paid'] as const;
export type StatementStatus = typeof STATEMENT_STATUSES[number];

// Statuts que l'admin peut poser via la transition MANUELLE (override). 'contested'
// en est exclu (posé par le refus du commercial, route /refuse). 'paying'/'paid' aussi :
// le paiement est RÉSERVÉ au DAF (SoD) et passe par /payments/* (transitions atomiques
// race-safe) — un admin non-DAF ne doit PAS pouvoir toucher au paiement via /status.
export const ADMIN_SETTABLE_STATUSES = ['generated', 'validated', 'accepted'] as const;

// Transitions sémantiques autorisées (SOURCE DE VÉRITÉ — appliquée à TOUTES les
// routes, y compris l'admin /status et le paiement) :
//   generated → validated                 (admin valide)
//   validated → contested | accepted      (commercial refuse / accepte)
//   contested → validated                 (admin revalide → résout le litige)
//   accepted  → paying                    (DAF génère le fichier SEPA → envoyé à la banque)
//   paying    → paid | accepted           (DAF confirme le virement | annule l'envoi si rejet banque)
//   paid      → ∅                         (terminal)
// L'état 'paying' (« Envoyé à la banque ») empêche le double-virement : l'export SEPA ne
// pioche QUE dans 'accepted', donc un relevé déjà exporté (paying) ne peut plus repartir.
export const STATEMENT_TRANSITIONS: Record<StatementStatus, readonly StatementStatus[]> = {
  generated: ['validated'],
  validated: ['contested', 'accepted'],
  contested: ['validated'],
  accepted:  ['paying'],
  paying:    ['paid', 'accepted'],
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
