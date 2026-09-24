# Comprendre les règles de commission

Ce document explique **comment le calcul des commissions fonctionne**, pour qui configure les règles
dans l'application (écrans *Règles*, *Groupes de règles*, *Sources de données*). Aucune connaissance
technique n'est nécessaire.

> Les règles ne sont **pas** dans le code : elles vivent en base et se modifient dans l'interface.
> Une modification prend effet à la **prochaine génération** de relevés, pas sur les relevés existants.

---

## 1. Les deux niveaux

| | Rôle |
|---|---|
| **Groupe de règles** | Délimite un **périmètre** : une activité, une population. Ex. « Photovoltaïque télévendeurs internes ». Il répond à la question *« ce devis me concerne-t-il ? »* |
| **Règle** | À l'intérieur d'un groupe, calcule **un montant**. Ex. « Offre Groupe Verlaine → 500 € ». |

Un groupe est rattaché à **une seule source de données** (les commerciaux internes et les affiliés ont
des sources distinctes) : c'est ce qui garde leurs barèmes séparés.

---

## 2. Le parcours d'un devis

Pour **chaque devis**, le moteur procède ainsi :

### Étape 1 — Quels groupes s'appliquent ?
Un groupe est retenu si ses conditions sont remplies. **Un groupe sans condition s'applique à tout.**

### Étape 2 — Dans chaque groupe retenu : UNE SEULE règle productrice gagne
C'est le point le plus important, et le plus contre-intuitif :

> Les règles productrices du groupe sont classées par **priorité décroissante**.
> La **première** dont les conditions sont remplies **gagne et consomme le devis**.
> Les suivantes ne sont **même pas évaluées**.

Ce n'est donc **pas** « la règle la plus précise gagne », ni « on additionne » : c'est **la première
dans l'ordre**. Deux conséquences :

- Une règle générale placée **trop haut** masque toutes les règles plus fines en dessous.
- Une règle qui gagne **mais calcule 0** consomme quand même le devis — aucune règle moins
  prioritaire ne passera derrière. C'est volontaire (cela évite qu'un barème de repli s'applique en
  douce), mais c'est une cause classique de « commission à 0 » inexpliquée.

### Étape 3 — Les modificateurs s'appliquent ensuite
Une fois le montant de base obtenu, **tous** les modificateurs du groupe dont les conditions sont
remplies s'appliquent, par priorité décroissante. Ici on ne s'arrête pas au premier : ils se cumulent.

L'ordre compte, car les opérations ne sont pas commutatives : `(100 + 50) × 1,2` ≠ `100 × 1,2 + 50`.

### Étape 4 — Plancher à zéro
Le montant final ne peut jamais être négatif : un malus plus grand que la base donne **0**, pas une
dette.

---

## 3. Groupes cumulatifs et groupes exclusifs

| Mode | Comportement |
|---|---|
| **Cumulatif** *(par défaut)* | Tous les groupes cumulatifs qui s'appliquent **s'additionnent**. |
| **Exclusif** | Dès qu'un groupe exclusif **produit** un montant, il **court-circuite tout le reste** pour ce devis : les autres groupes, cumulatifs comme exclusifs, sont ignorés. |

Les groupes exclusifs sont évalués **en premier**, par priorité décroissante ; le premier qui produit
gagne. On passe aux groupes cumulatifs seulement si **aucun** exclusif n'a produit.

Utilisez l'exclusif pour un cas particulier qui doit **remplacer** le barème normal (par exemple un
montant forfaitaire négocié), et non s'y ajouter.

---

## 4. Ce qu'une règle peut calculer

| Type de conclusion | Ce que ça fait |
|---|---|
| **Montant fixe** | Un montant en dur. Ex. 500 €. |
| **Formule** | Une base, des multiplicateurs et des additions. Chaque élément peut être un montant fixe, un champ du devis, ou une grille de tranches. Ex. « prix au m² × surface ». |
| **Tranches** | Un montant selon l'intervalle dans lequel tombe une valeur. Ex. prix/m² d'isolation → 16,67 €. |
| **Modificateur** | Modifie le montant déjà calculé : **multiplier**, **ajouter** ou **soustraire**. C'est la forme des bonus et des malus. |

### ⚠️ Les tranches : borne basse incluse, borne haute EXCLUE
Une tranche `min = 100`, `max = 200` couvre **100 à 199,99** — **pas** 200. Une valeur exactement
égale à 200 tombe dans la tranche suivante.

C'est la cause la plus fréquente d'un « prix pile sur la borne » qui semble mal classé. Pour qu'une
grille n'ait pas de trou, la borne `max` d'une tranche doit être **identique** à la borne `min` de la
suivante.

### L'agrégation « somme »
Normalement une règle calcule **un** montant pour le devis. Avec l'agrégation activée, elle applique
son calcul à **chaque ligne** qui remplit ses conditions de ligne, puis **additionne**. Utile quand un
même produit est éclaté en plusieurs lignes. Cela nécessite au moins une condition portant sur les
lignes.

Sans agrégation et avec une conclusion qui porte sur les lignes, le moteur retient la **première
ligne qui donne un montant non nul**.

---

## 5. Les conditions

| Opérateur | Sens |
|---|---|
| **égal / différent** | Comparaison exacte |
| **supérieur / supérieur ou égal** | Comparaison numérique |
| **inférieur / inférieur ou égal** | Comparaison numérique |
| **contient** | Le texte contient le fragment |
| **fait partie de** | La valeur est dans une liste |
| **existe** | Le champ est renseigné |

### Toutes les conditions sont combinées en **ET**
Il n'y a **pas de OU**. Pour exprimer « A ou B », utilisez l'opérateur **« fait partie de »** avec une
liste de valeurs, ou créez **deux règles** de priorités différentes.

### Conditions sur les lignes du devis
Un devis a des lignes (produits, poses, remises). Deux modes de lecture :

- **Chaque condition sur n'importe quelle ligne** *(défaut)* — chaque condition est testée
  indépendamment sur l'ensemble des lignes. Permet d'exprimer « le devis a une ligne A **et** une
  ligne B », même si ce sont deux lignes différentes.
- **Toutes sur la même ligne** — toutes les conditions doivent être vraies sur **une seule et même**
  ligne. À utiliser quand la combinaison doit décrire **un** produit précis.

Choisir le mauvais mode est une source d'erreur discrète : en mode « n'importe quelle ligne », une
règle censée décrire un produit précis peut matcher un devis où les critères sont éparpillés sur
plusieurs produits sans rapport.

---

## 6. L'ordre d'affichage EST la priorité

Dans l'écran *Règles*, **glisser-déposer une règle réécrit les priorités de tout le groupe**. Ce que
vous voyez de haut en bas est l'ordre exact d'évaluation.

Règle pratique : **du plus spécifique (en haut) au plus général (en bas)**. Une règle sans aucune
condition est un **filet de sécurité** : placée en bas, elle ne s'applique que si rien d'autre n'a
matché ; placée en haut, elle capte tout et rend le reste du groupe inutile.

---

## 7. Les avertissements de cohérence

L'application signale deux fragilités. Ce sont des **avertissements**, pas des erreurs : le calcul
fonctionne, mais il repose sur une convention fragile.

| Avertissement | Ce qu'il veut dire | Quoi faire |
|---|---|---|
| **Productrices ambiguës** | Deux règles productrices de **même priorité** peuvent matcher le même devis → le gagnant n'est **pas déterministe**. | Leur donner des priorités différentes (il suffit de les réordonner). |
| **Modificateurs qui se chevauchent** | Deux modificateurs contraignant les **mêmes champs** peuvent s'appliquer **ensemble** → cumul silencieux (ex. deux bonus qui se multiplient). | Vérifier que le cumul est voulu ; sinon rendre leurs conditions mutuellement exclusives. |

Le premier ne se déclenche **que** pour des règles de **priorité identique**. Deux règles de
priorités différentes ne sont jamais signalées, puisque l'ordre les départage.

---

## 8. Pièges à connaître

**Un devis que personne ne couvre est ignoré en silence.** Si aucune règle productrice ne matche, le
devis ne produit **aucune commission et aucune alerte** — il disparaît simplement du relevé. C'est la
première chose à vérifier quand une commission « manque ».

**Un modificateur sans condition ne s'applique jamais.** Contrairement à une règle productrice sans
condition (qui, elle, matche tout), un modificateur doit avoir au moins une condition pour se
déclencher. Un malus qui ne part jamais vient souvent de là.

**Un modificateur n'agit que sur une base strictement positive.** Si la règle productrice a donné 0,
aucun bonus ni malus ne s'applique : un modificateur ne crée pas une commission de rien.

**La règle qui gagne consomme le devis même à 0 €.** Voir l'étape 2.

**Un devis « consommé » ne réapparaît plus.** Dès qu'une règle productrice a matché, le devis est
rattaché au relevé — même si le montant final est 0. Il ne sera pas repris lors d'une génération
ultérieure. À l'inverse, un devis qu'aucune règle ne couvre reste « libre » et sera capté dès qu'une
règle le couvrira.

---

## 9. Traçabilité

Chaque modification d'une règle **fige une version** immuable, et chaque ligne de commission
enregistre **la version exactement appliquée**. Un relevé de juin reste donc explicable avec les
règles de juin, même si la règle a changé depuis.

C'est pourquoi les règles doivent se modifier **dans l'interface** : une modification faite
directement en base casse cette traçabilité et rend les relevés passés inexplicables.

Le détail des règles appliquées est visible sur chaque ligne de relevé : la règle qui a produit le
montant de base, puis chaque bonus et malus avec son effet.
