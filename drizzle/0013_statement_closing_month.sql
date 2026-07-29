-- Mois de clôture (référence) 'YYYY-MM' posé à la génération = borne cumulative choisie.
-- Distinct de la période des lignes (déborde avec le rattrapage). Null = relevé généré sans
-- mois (ancien comportement / génération non bornée).
ALTER TABLE commission_statements ADD COLUMN closing_month TEXT;
