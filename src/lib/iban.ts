// Validation/normalisation des coordonnées bancaires.
//
// IBAN : format + LONGUEUR officielle par pays (ISO 13616) + clé de contrôle mod-97
// (ISO 7064). Une simple regex de plage acceptait des IBAN trop courts ou mal formés
// (ex. « FR7600000000000 ») que la banque rejette → ici on valide COMPLÈTEMENT.

// Longueurs IBAN officielles — zone SEPA/EEA (les seules payables par virement SEPA).
const IBAN_LENGTHS: Record<string, number> = {
  AD: 24, AT: 20, BE: 16, BG: 22, CH: 21, CY: 28, CZ: 24, DE: 22, DK: 18, EE: 20,
  ES: 24, FI: 18, FO: 18, FR: 27, GB: 22, GI: 23, GL: 18, GR: 27, HR: 21, HU: 28,
  IE: 22, IS: 26, IT: 27, LI: 21, LT: 20, LU: 20, LV: 21, MC: 27, MT: 31, NL: 18,
  NO: 15, PL: 28, PT: 25, RO: 24, SE: 24, SI: 19, SK: 24, SM: 27, VA: 22,
};

// mod-97 (ISO 7064) : les 4 premiers caractères passent à la fin, lettres → nombres
// (A=10…Z=35), le grand entier doit valoir 1 modulo 97. Calcul par morceaux pour éviter
// tout dépassement de précision (un IBAN dépasse Number.MAX_SAFE_INTEGER).
function mod97(iban: string): number {
  const rearranged = iban.slice(4) + iban.slice(0, 4);
  let rem = 0;
  for (const ch of rearranged) {
    const code = ch.charCodeAt(0);
    const part = code >= 65 ? String(code - 55) : ch;   // A-Z → 10..35 ; chiffre inchangé
    for (const d of part) rem = (rem * 10 + (d.charCodeAt(0) - 48)) % 97;
  }
  return rem;
}

// Renvoie l'IBAN normalisé (sans espaces, majuscules) s'il est VALIDE, sinon null.
export function normalizeIban(raw: string): string | null {
  const iban = raw.replace(/\s+/g, '').toUpperCase();
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]+$/.test(iban)) return null;   // format de base
  const expected = IBAN_LENGTHS[iban.slice(0, 2)];
  // Pays connu → longueur EXACTE ; pays hors table → plage IBAN générique (15..34).
  if (expected !== undefined ? iban.length !== expected : iban.length < 15 || iban.length > 34) return null;
  if (mod97(iban) !== 1) return null;                       // clé de contrôle invalide
  return iban;
}

// BIC/SWIFT : 4 lettres (banque) + 2 lettres (pays) + 2 alphanum (localité) + 3 alphanum
// optionnels (agence) → 8 ou 11 caractères.
export function normalizeBic(raw: string): string | null {
  const bic = raw.replace(/\s+/g, '').toUpperCase();
  return /^[A-Z]{4}[A-Z]{2}[A-Z0-9]{2}([A-Z0-9]{3})?$/.test(bic) ? bic : null;
}
