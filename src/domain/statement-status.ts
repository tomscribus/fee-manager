// Machine d'états d'un relevé de commission — SOURCE UNIQUE (statuts + transitions).
// Évite la double définition du type (schema vs repo) et rend les transitions
// EXPLICITES (elles étaient éparpillées dans les routes accept/refuse/status).

export const STATEMENT_STATUSES = ['generated', 'validated', 'contested', 'accepted', 'approved', 'paying', 'paid'] as const;
export type StatementStatus = typeof STATEMENT_STATUSES[number];

// Statuts que l'admin peut poser via la transition MANUELLE (override). 'contested'
// en est exclu (posé par le refus du commercial, route /refuse). 'approved'/'paying'/'paid'
// aussi : le 2e contrôle et le paiement sont RÉSERVÉS au DAF (SoD) et passent par des
// routes dédiées (transitions atomiques) — un admin non-DAF ne doit PAS y toucher via /status.
export const ADMIN_SETTABLE_STATUSES = ['generated', 'validated', 'accepted'] as const;

// Transitions sémantiques autorisées (SOURCE DE VÉRITÉ — appliquée à TOUTES les routes) :
//   generated → validated                 (manager valide)
//   validated → contested | accepted      (commercial refuse / accepte SANS facture)
//   accepted  → approved | contested      (DAF 2e contrôle : GO / NO-GO avec motif)
//   approved  → paying | contested        (DAF export SEPA / renvoi tardif)
//   contested → validated | accepted      (manager revalide → route selon l'origine du refus :
//                                           refus commercial → validated (re-accept) ;
//                                           refus DAF → accepted (le commercial n'est PAS re-sollicité))
//   paying    → paid | approved           (DAF confirme | annule l'envoi si rejet banque → re-export)
//   paid      → ∅                         (terminal)
// La FACTURE se dépose sur 'approved' (après le GO du DAF) : définitive, émise une fois tout figé.
// L'export SEPA ne pioche QUE dans 'approved' → un relevé exporté (paying) ne peut plus repartir.
export const STATEMENT_TRANSITIONS: Record<StatementStatus, readonly StatementStatus[]> = {
  generated: ['validated'],
  validated: ['contested', 'accepted'],
  contested: ['validated', 'accepted'],
  accepted:  ['approved', 'contested'],
  approved:  ['paying', 'contested'],
  paying:    ['paid', 'approved'],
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
