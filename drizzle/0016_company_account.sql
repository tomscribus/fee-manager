-- Comptes débiteurs de l'entreprise, configurables depuis l'écran Paiements.
-- DEUX entités fixes : une qui paie les commerciaux INTERNES, une qui paie les AFFILIÉS.
-- Clé = 'internal' | 'affiliate'. Table vide au départ : le SEPA retombe sur les secrets
-- Cloudflare COMPANY_NAME/IBAN/BIC, donc aucune régression.
DROP TABLE IF EXISTS company_account;

CREATE TABLE company_account (
  key        TEXT PRIMARY KEY,          -- 'internal' | 'affiliate'
  name       TEXT NOT NULL,
  iban       TEXT NOT NULL,
  bic        TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_by TEXT
);

-- Entité effectivement utilisée pour l'export d'un relevé. Nécessaire pour que le
-- RE-TÉLÉCHARGEMENT d'un lot reproduise le fichier À L'IDENTIQUE (même débiteur), même si la
-- configuration a changé depuis ou si le DAF choisit une autre entité entre-temps.
ALTER TABLE commission_statements ADD COLUMN sepa_payer TEXT;
