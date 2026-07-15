-- Facture recalée par l'OCR, garée en attente de contrôle manuel par le DAF (bypass OCR).
ALTER TABLE commission_statements ADD COLUMN pending_invoice_path TEXT;
ALTER TABLE commission_statements ADD COLUMN pending_ocr TEXT;
