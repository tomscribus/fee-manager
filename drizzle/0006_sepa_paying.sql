-- État intermédiaire « paying » (Envoyé à la banque) entre accepted et paid,
-- + traçage du lot SEPA (MsgId + horodatage) pour empêcher le double-virement.
-- status est un text libre (pas d'enum SQLite) → la valeur 'paying' ne nécessite
-- aucune contrainte à modifier ; on ajoute seulement les 2 colonnes de lot.
ALTER TABLE commission_statements ADD COLUMN sepa_batch_id TEXT;
ALTER TABLE commission_statements ADD COLUMN sepa_at TEXT;
