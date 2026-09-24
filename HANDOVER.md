# fee-manager — dossier de reprise

Application de calcul et de paiement des **commissions commerciales** du Groupe Verlaine.
Ce document est le point d'entrée pour reprendre le projet. Il décrit les trois briques, comment
les lancer, comment les déployer, et les pièges à connaître.

---

## 1. Les trois briques

| Brique | Dépôt / chemin | Rôle |
|---|---|---|
| **Backend** | `fee-manager` (ce dépôt) — Hono + Cloudflare Workers + D1 + Drizzle | Moteur de règles, relevés, paiements SEPA, avances |
| **Frontend** | `fee-manager-app` — Vite + React + TanStack Query/Table | Back-office (gestion, paiements) + espace du commercial |
| **Feed CRM** | `crm api` — PHP, `api/v2/` | Expose les devis « commissionnables » du CRM au backend |

⚠️ **Le feed CRM est aussi critique que le backend.** Toute la logique d'**éligibilité** (quels devis
sont commissionnables) et de **détection des remises** y vit. Un développeur qui ne regarde que
`fee-manager` ne comprendra pas la moitié des décisions.

### Flux de données

```
CRM (MariaDB)
  └─ feed PHP  api/v2/stores/EstimatesStore.php
        │  GET /estimates?crmuser_id=…   → devis éligibles, une ligne par devis + ses lignes produit
        ▼
Backend Worker (fee-manager)
  ├─ moteur de règles (D1)      → calcule la commission de chaque devis
  ├─ relevés (commission_statements + fee_items)
  └─ paiements SEPA + avances
        ▼
Frontend (fee-manager-app)
```

Le backend **ne lit jamais la base du CRM directement** : tout passe par le feed HTTP.

---

## 2. Démarrer en local

### Prérequis
- **Bun** (runtime du backend et des tests) et **Node** (pour `npx wrangler`).
- Un accès au compte Cloudflare **GROUPE VERLAINE** si vous devez déployer ou lire la base de
  production : `npx wrangler login`, puis `npx wrangler whoami` doit afficher ce compte.

### Backend — port 3000
```bash
cd fee-manager
bun install
bun run db:migrate:bun     # applique drizzle/*.sql à la base locale fee-manager.db
bun run dev                # http://localhost:3000
bun test                   # doit être tout vert
```

Créez un `.env` à la racine (il est gitignoré ; demandez les valeurs) :
```
CRM_BASE_URL=…      # feed CRM — sans lui, aucun devis ne remonte
CRM_API_TOKEN=…
COMPANY_NAME=…      # compte débiteur SEPA. Facultatif : depuis la gestion multi-entités,
COMPANY_IBAN=…      # il ne sert plus que de REPLI si aucune entité n'est saisie dans l'UI.
COMPANY_BIC=…
```

### Frontend — port 5173
```bash
cd fee-manager-app
bun install
bun run dev                # http://localhost:5173
```

Aucun `.env` n'est nécessaire en local : Vite **proxifie `/api` vers `http://localhost:3000`**
(`vite.config.ts`). Démarrez donc le backend d'abord, sinon toutes les requêtes échouent.

### ⚠️ L'authentification est DÉSACTIVÉE en local — c'est voulu
`DEV_AUTH_ENABLED = import.meta.env.DEV` : en `vite dev`, le SSO est **contourné** et le front
s'auto-connecte via une **bannière de développement** qui permet de basculer d'identité (Admin,
Fee controller, Fee payer, et chaque manager nommé avec son vrai périmètre). Côté backend, le
serveur local pose `AUTH_MODE: 'dev'` : les jetons ne sont **pas vérifiés cryptographiquement**.

Conséquences :
- inutile de chercher à se connecter en SSO en local, le bouton « Déconnexion » n'apparaît même pas ;
- le SSO réel ne peut **pas** être testé en local (le `redirect_uri` enregistré côté IdP pointe
  `https://fees.groupeverlaine.com/auth/callback`) — cela se teste uniquement en production ;
- le worker de production ne pose **jamais** `AUTH_MODE`, donc ce mode n'existe pas en prod.

### ⚠️ Sans les règles, l'application calcule 0 partout
Les règles de commission vivent **en base**, pas dans le code (cf. §7). Une base locale fraîche n'en
contient aucune : la génération produira des relevés vides. Récupérez un **dump des six tables**
depuis la production avant de vous étonner.

---

## 3. Se connecter en production

| | |
|---|---|
| Back-office | `https://fees.groupeverlaine.com` (alias : `payments.groupeverlaine.com`) |
| API | `https://api-fee-manager.groupeverlaine.com` |

L'accès passe par le **SSO Verlaine** (`account.groupeverlaine.com`, OAuth code + PKCE). Il n'y a
pas de compte local : il faut un compte sur l'IdP **autorisé sur l'application « Fees »**.

**Ce que vous devez demander à l'administrateur de l'IdP :**
1. votre compte rattaché à l'application **Fees** (`fees.groupeverlaine.com`) ;
2. les **permissions** correspondant à votre besoin — ce sont elles, et elles seules, qui ouvrent les
   écrans (cf. §9) ; un super-admin (`*`) voit tout ;
3. que l'**adresse e-mail de votre compte IdP soit la même** que celle de votre fiche
   `iso_crmusers` dans le CRM. C'est ce qui relie l'identité IdP à l'identité CRM via l'endpoint
   `/identity`. Si elles diffèrent, la connexion aboutit à une erreur « aucun compte CRM lié » et
   l'application reste inutilisable.

**Pour tester une autre identité sans changer de compte**, un administrateur peut utiliser
l'**impersonation** : elle nécessite la permission `fees.impersonate` et la variable
`DEV_IMPERSONATION=true` sur le worker. Une bannière permet alors d'incarner un manager avec son
périmètre réel. À laisser désactivée en temps normal.

**La déconnexion est GLOBALE** : le bouton appelle l'end-session de l'IdP, qui efface les cookies
sur `.groupeverlaine.com` — vous serez donc aussi déconnecté du CRM et des autres applications
Verlaine. C'est le comportement attendu d'un SSO.

---

## 4. Déploiement

Les trois briques se déploient **séparément**. Compte Cloudflare : **GROUPE VERLAINE**
(`53d8505eb2c4bf3b7862200e6e3b886b`).

### Backend → Cloudflare Workers
```bash
cd fee-manager
npx wrangler deploy
```
Domaine : `https://api-fee-manager.groupeverlaine.com` (custom domain, cf. `wrangler.toml`).
Bindings : D1 `fee-manager`, R2 `fee-manager-invoices` (factures), Workers AI (OCR des factures).

### Frontend → Cloudflare Pages
```bash
cd fee-manager-app
bun run build
grep -o api-fee-manager.groupeverlaine.com dist/assets/*.js   # sanity : doit matcher
npx wrangler pages deploy dist --project-name=fee-manager-app --commit-dirty=true
npx wrangler pages deployment list --project-name=fee-manager-app   # vérifier « Production »
```
Servi sur `payments.groupeverlaine.com` et `fees.groupeverlaine.com`.
Le déploiement est **manuel** (le projet Pages n'est pas connecté à git).

### Feed CRM → rsync
```bash
rsync -avzc -i --no-times --no-perms --no-owner --no-group \
    <chemin>/api/api/v2/stores/EstimatesStore.php \
    thom_api@<serveur>:~/project/web/api/v2/stores/EstimatesStore.php
```
Le `-i` affiche `>f.st……` si le fichier part réellement. **Vérifier cette ligne** : un déploiement
silencieusement sans effet a déjà fait perdre du temps. Pour confirmer côté API, appeler le feed et
vérifier qu'un champ nouvellement ajouté est bien présent dans la réponse.

---

## 5. Bases de données — DEUX bases, DEUX cycles

| | Base | Usage |
|---|---|---|
| Local | `fee-manager.db` (bun-sqlite) | dev + tests |
| Prod | D1 `fee-manager` (`5c39f1f8-708a-48cc-84b6-efbb69073a53`) | production |

**Toute migration doit être appliquée aux deux :**
```bash
bun run db:migrate:bun                                            # local
npx wrangler d1 execute fee-manager --remote --file=drizzle/00XX_….sql   # prod
```

⚠️ **Pièges connus**
- La table de suivi `d1_migrations` de Wrangler est **figée à `0009`** : les migrations suivantes ont
  été appliquées **à la main** via `d1 execute`. Ne pas lancer `wrangler d1 migrations apply` en prod,
  il tenterait de rejouer des migrations déjà passées.
- `drizzle-kit generate` a tendance à dériver du schéma réel → les migrations sont **écrites à la main**
  dans `drizzle/`, en repartant de `src/infrastructure/db/schema.ts`.
- Les tests construisent leur base **en mémoire à partir du DDL de la base locale**
  (`src/test-helpers/harness.ts`) : si la base locale n'est pas migrée, les tests échouent.

---

## 6. Config et secrets (hors git — à récupérer auprès de Thomas)

| Élément | Où |
|---|---|
| `fee-manager/.env` → `CRM_BASE_URL`, `CRM_API_TOKEN` | gitignore |
| `fee-manager-app/.env.production.local` → `VITE_API_URL` | gitignore |
| Secrets du Worker (`CRM_BASE_URL`, `CRM_API_TOKEN`, `FRONTEND_URL`, IBAN/BIC société) | `npx wrangler secret list` |
| Config CRM (identifiants MariaDB) | `api/v2/config.local.php` sur le serveur (gitignoré ; un `config.local.example.php` sert de modèle) |
| Accès compte Cloudflare, IdP Verlaine, serveur CRM | à demander |

---

## 7. ⚠️ Les règles de commission ne sont PAS dans le code

Elles vivent **en base (D1)**, dans six tables :

```
data_sources · rule_sets · rule_set_conditions · rules · rule_conditions · rule_conclusions
```

Cloner le dépôt donne donc le **moteur**, mais **aucune règle** : l'application calculera 0 partout.
Pour monter un environnement utilisable, il faut un **dump de ces six tables** depuis la prod, à
rejouer en local (`DELETE` puis `INSERT`).

Les règles s'éditent **dans l'interface** (écrans *Règles* / *Groupes de règles*), pas en SQL — l'UI
gère le **versionnement** (`rule_versions` : chaque modification fige un snapshot immuable, et chaque
ligne de commission référence la version exactement appliquée). Modifier une règle directement en SQL
casse cette traçabilité.

**Modèle du moteur** (`src/domain/`) :
- un **groupe de règles** (`rule_set`) est rattaché à **une** datasource et gaté par des conditions
  (activité, périmètre) ;
- dans un groupe, les règles **productrices** sont triées par **priorité décroissante** et la
  **première qui matche gagne et consomme le devis** (court-circuit) — d'où l'importance de priorités
  **distinctes** ; les **modificateurs** (bonus, malus) s'appliquent ensuite ;
- dans l'UI, **l'ordre d'affichage pilote la priorité** : réordonner par glisser-déposer réécrit les
  priorités de tout le groupe.

---

## 8. Concepts métier indispensables

### Éligibilité au commissionnement (dans le feed, `const INSTALLED`)
Elle dépend de l'**activité** :
- **PV / PAC** → la **pose du projet** est faite et datée (`status_pose`, `date_pose <= aujourd'hui`) ;
- **ITE** → **accord mairie** (`status_dpm ∈ (2,13)`) **ET acompte encaissé** — *jamais* la pose.
  La date d'acompte se lit dans `iso_suivi_dossier` (historique append-only, donc la date survit au
  passage au solde), pas dans `iso_projects.date_paiement` qui est écrasée.

Un projet déjà payé (`iso_projects.fee_status = 'paid'`) est exclu du feed → anti-double-paiement.

### Clôture mensuelle
La génération accepte un **mois de clôture** (`month`, `YYYY-MM`). La borne est **cumulative** :
un run du mois M prend tout ce qui est devenu éligible **≤ fin de M** et n'est pas déjà sur un relevé.
Conséquence : un dossier éligible en juin mais jamais capté est **automatiquement rattrapé** plus tard.
Garde-fou : **un seul relevé « ouvert » par (commercial, mois)** — juillet et août coexistent.

### Remises commerciales (malus)
La remise n'est **pas** lue sur une ligne « remise » (impossible à classer de façon fiable) mais
calculée comme l'**écart entre le catalogue et le vendu** sur tout le devis :
```
remise = max(0, Σ lignes AVEC prix catalogue      : (tarif × qté − vendu)
              + Σ lignes négatives SANS catalogue : |vendu|)
```
Propriété clé : une offre **gonflée** puis « remisée » donne un écart **négatif** qui compense → rien
n'est compté. Et une remise maison (Consuel, Friends & Family) vendue à son tarif catalogue donne un
écart **nul** → ignorée ; seul un **dépassement** est compté.
Périmètre : **devis PV purs**.

### Avances
Portefeuille par commercial en **grand-livre** (table `advances`, montants signés ; solde = somme).
Le DAF accorde une avance, puis **prélève à sa main** au moment du paiement : le virement part
diminué, le **relevé n'est jamais modifié** (l'avance réduit le cash versé, pas la commission due).
Si la banque rejette le lot, le prélèvement est **relâché** automatiquement.

---

## 9. Autorisations

Tout est **permission-based** (plus de rôles) : `fees.statements.manage`, `fees.control`,
`fees.payments`, `fees.audit`, `fees.config`, `fees.impersonate`, `fees.purge`, `*` = super-admin.
Les permissions viennent de l'**IdP Verlaine** via SSO (OAuth code + PKCE, cf. `src/auth/sso.ts` côté
front et `src/middleware/auth.ts` côté back). L'identité CRM (`crmuser_id`, `id_affiliate`,
`managed_crmusers`) est résolue via l'endpoint `/identity` du CRM.

Séparation des pouvoirs volontaire : celui qui **valide** un relevé n'est pas celui qui **paie**.
Une **impersonation** (bannière dev) existe pour tester, réservée à un vrai admin SSO et pilotée par
la variable `DEV_IMPERSONATION`.

---

## 10. Tests

```bash
cd fee-manager && bun test
```
Le harness (`src/test-helpers/harness.ts`) monte l'app complète sur une base **en mémoire** et fournit
des jetons par permission (`ADMIN`, `DAF`, `MGR`, `COMMERCIAL`…). Les tests couvrent notamment
l'anti-double-génération, la clôture mensuelle, les avances et la matrice d'autorisations.

Il n'y a **pas de tests côté frontend** (typecheck seulement) ni côté feed PHP : le feed se valide par
des requêtes SQL de contrôle sur la base CRM, en lecture seule.
