CREATE INDEX IF NOT EXISTS idx_statements_commercial_status ON commission_statements (commercial_id, status);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_fee_items_statement ON fee_items (statement_id);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_fee_items_quote_date ON fee_items (quote_date);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_audit_created ON audit_log (created_at);
