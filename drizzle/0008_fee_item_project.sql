-- id du PROJET CRM sur la ligne de commission (distinct de l'id du devis), pour l'affichage.
ALTER TABLE fee_items ADD COLUMN crm_project_id INTEGER;
