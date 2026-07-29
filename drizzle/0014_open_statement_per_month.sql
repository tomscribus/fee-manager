-- Clôture mensuelle : le garde-fou « un seul relevé ouvert » passe de PAR commercial à
-- PAR (commercial, mois de clôture). Juillet et août sont des périodes distinctes → générer
-- août ne doit pas être bloqué parce que juillet est encore ouvert. ifnull(closing_month,'')
-- conserve « un seul ouvert non borné » pour les relevés sans mois (legacy).
DROP INDEX IF EXISTS idx_one_open_statement_per_commercial;
CREATE UNIQUE INDEX idx_one_open_statement_per_commercial
  ON commission_statements (commercial_id, ifnull(closing_month, ''))
  WHERE status in ('generated','contested');
