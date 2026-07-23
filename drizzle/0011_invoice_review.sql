-- Revue explicite de la facture par le contrôle de gestion avant export SEPA.
-- Null = facture déposée mais pas encore validée → non exportable. Posé au clic
-- « Valider la facture », remis à null à chaque (re)dépôt de facture.
ALTER TABLE commission_statements ADD COLUMN invoice_reviewed_at TEXT;
