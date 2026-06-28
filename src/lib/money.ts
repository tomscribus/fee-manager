// Utilitaires monétaires partagés (évite la redéfinition de `round2` et du taux
// de TVA dans plusieurs modules — OCR, paiements).

// Taux TTC = HT × TVA_RATE (TVA française à 20 %).
export const TVA_RATE = 1.2;

// Arrondi à 2 décimales (évite les 14799.137999999999).
export const round2 = (n: number): number => Math.round(n * 100) / 100;

// Montants stockés en CENTIMES (entiers) — exactitude financière : aucune dérive
// sur somme/comparaison. On n'arrondit qu'UNE fois, à la frontière (sortie moteur
// / saisie manuelle), via `toCents`. Convention : arrondi au plus proche (½ → haut).
export const toCents   = (euros: number): number => Math.round(euros * 100);
export const fromCents = (cents: number): number => cents / 100;
