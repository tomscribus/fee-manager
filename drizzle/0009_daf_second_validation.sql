-- 2e validation DAF : origine du refus (commercial → revalider vers validated ; daf → accepted).
ALTER TABLE commission_statements ADD COLUMN contested_by TEXT;
