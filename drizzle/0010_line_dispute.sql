-- Contestation ligne par ligne (commercial) : montant proposé + motif par fee_item.
ALTER TABLE fee_items ADD COLUMN dispute_amount INTEGER;
ALTER TABLE fee_items ADD COLUMN dispute_comment TEXT;
