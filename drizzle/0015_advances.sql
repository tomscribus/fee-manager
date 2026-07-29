-- Portefeuille d'avances par commercial, en grand-livre : amount > 0 = avance accordée,
-- amount < 0 = prélèvement au paiement d'un relevé (statement_id posé, null sinon).
-- Solde du commercial = SUM(amount) → le reliquat roule d'un paiement au suivant.
CREATE TABLE advances (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  crmuser_id INTEGER NOT NULL,
  commercial_name TEXT NOT NULL,
  label TEXT NOT NULL,
  amount INTEGER NOT NULL,
  statement_id INTEGER,
  created_by INTEGER,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_advances_crmuser ON advances(crmuser_id);
CREATE INDEX idx_advances_statement ON advances(statement_id);
