-- Type de la date d'éligibilité affichée sous la ligne : 'pose' (PV/PAC), 'mairie' ou
-- 'acompte' (ITE = accord mairie + acompte, jamais la pose). Null = lignes générées avant
-- l'ajout du champ (affichées « Pose » par défaut côté front).
ALTER TABLE fee_items ADD COLUMN install_date_kind TEXT;
