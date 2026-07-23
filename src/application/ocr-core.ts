// Pure invoice-analysis core (no Bun/Node/fs deps) — shared by the local Bun
// server (text via pdftotext/tesseract) and the Cloudflare Worker (text via
// Workers AI `toMarkdown`). Only the TEXT EXTRACTION differs per environment;
// the parsing + conformity logic lives here.

import { round2, TVA_RATE } from "../lib/money";

export type InvoiceTotals = {
  totalHt:  number | null;
  tva:      number | null;
  totalTtc: number | null;
};

export type OcrResult = {
  success:        boolean;
  match:          boolean;
  invoiceTotals:  InvoiceTotals;
  statementTotal: number;
  discrepancies:  string[];
};

// Lignes ATTENDUES (depuis le relevé) à retrouver dans la facture. On s'ancre sur
// l'ID DU DEVIS (dealProjectId, imprimé sur l'appel à facture) + le montant, PAS
// sur le libellé (matching flou = trop de faux rejets). `label` sert seulement aux
// messages d'erreur. dealProjectId null = ligne manuelle/globale (pas d'ancre id).
export type ExpectedLine = { dealProjectId: number | null; amountHt: number; label?: string };
// vatEligible (défaut true) : false = payé non assujetti (franchise 293 B) → sa
// facture est en HT seul (ni TVA ni TTC) → on NE vérifie PAS le total TTC ni le n° TVA.
export type Expected     = { totalHt: number; lines: ExpectedLine[]; vatEligible?: boolean };

const TOLERANCE = 0.10;

// Présence d'un SIREN (9 chiffres, éventuellement groupés) ou du mot-clé — contrôle
// de PRÉSENCE seulement (pas de comparaison de valeur : fee-manager ne stocke pas le SIREN).
const SIREN_RE = /siren|siret|\b\d{9}\b|\b\d{3}[ .]\d{3}[ .]\d{3}\b/i;
// Présence d'un n° de TVA intracom français (FR + 2 car. + 9 chiffres) ou du mot-clé.
const VAT_RE   = /\bFR[ ]?[0-9A-Z]{2}[ ]?\d{3}[ ]?\d{3}[ ]?\d{3}\b|tva\s*intra/i;

// Arrondi 2 décimales, format « 14799,14 » (évite les 14799.137999999999).
function eur(n: number): string {
  return round2(n).toFixed(2).replace('.', ',');
}

function parseAmount(s: string): number | null {
  const n = parseFloat(s.replace(/[\s  ]/g, '').replace(',', '.'));
  return isNaN(n) ? null : n;
}

// Tous les montants (xxx,dd) présents dans un fragment de texte.
function amountsIn(line: string): number[] {
  const out: number[] = [];
  // S\u00e9parateur de milliers = espace SEULEMENT si 1er groupe de 1-3 chiffres (vrai \u00ab 1 300,00 \u00bb),
  // sinon `\d+`. `(?<!\d)` = ne pas d\u00e9marrer au milieu d'un nombre. Sans \u00e7a \u00ab 2026 700,00 \u00bb
  // (ann\u00e9e coll\u00e9e au montant, cf. toMarkdown prod, s\u00e9par\u00e9s d'UN espace) \u2192 lu 2 026 700, le 700 perdu.
  const re = /(?<!\d)((?:\d{1,3}(?:[ \u00a0\u202f]\d{3})+|\d+)[.,]\d{2})/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(line)) !== null) {
    const n = parseAmount(m[1]);
    if (n !== null) out.push(n);
  }
  return out;
}

export function parseTotals(text: string): InvoiceTotals {
  const amt = '([\\d\\s\\u00a0\\u202f]+[,.]\\d{2})';
  // [^\n\d]* après le libellé : tolère les séparateurs (« : », « | » des tableaux
  // markdown de toMarkdown, etc.) jusqu'au montant, sans franchir la ligne.
  const ht  = text.match(new RegExp(`total\\s*h\\.?t\\.?[^\\n\\d]*${amt}`, 'i'));
  const tva = text.match(new RegExp(`t\\.?v\\.?a\\.?[^\\n\\d]*${amt}`, 'i'));
  const ttc = text.match(new RegExp(`total\\s*t\\.?t\\.?c\\.?[^\\n\\d]*${amt}`, 'i'));
  return {
    totalHt:  ht  ? parseAmount(ht[1])  : null,
    tva:      tva ? parseAmount(tva[1]) : null,
    totalTtc: ttc ? parseAmount(ttc[1]) : null,
  };
}

// Analyse le TEXTE déjà extrait — contrôle SIMPLIFIÉ, ancré sur des identifiants
// forts (plus de matching de libellé, source de faux rejets) :
//   (1) totaux : Total HT (+ TTC si assujetti) présents et conformes ;
//   (2) par ligne : l'ID DU DEVIS + le montant apparaissent (sur une même ligne
//       texte) ; ligne manuelle (sans id) → montant présent seul ;
//   (3) présence d'un SIREN ; (4) présence d'un n° de TVA (si assujetti).
export function analyzeText(text: string, expected: Expected): OcrResult {
  const inv  = parseTotals(text);
  const disc: string[] = [];
  const expHt = round2(expected.totalHt);
  const assujetti = expected.vatEligible !== false;   // assujetti TVA → facture HT + TVA + TTC

  if (inv.totalHt === null) {
    disc.push('Total HT non trouvé dans la facture');
  } else if (Math.abs(inv.totalHt - expHt) > TOLERANCE) {
    disc.push(`Total HT : facture ${eur(inv.totalHt)} € ≠ attendu ${eur(expHt)} €`);
  }

  // TTC vérifié uniquement si le payé est assujetti à la TVA. Un non-assujetti
  // (293 B) facture en HT seul → pas de ligne TTC à exiger.
  if (assujetti) {
    const expTtc = round2(expected.totalHt * TVA_RATE);
    if (inv.totalTtc === null) {
      disc.push('Total TTC non trouvé dans la facture');
    } else if (Math.abs(inv.totalTtc - expTtc) > TOLERANCE) {
      disc.push(`Total TTC : facture ${eur(inv.totalTtc)} € ≠ attendu ${eur(expTtc)} €`);
    }
  }

  // Vérification LIGNE À LIGNE : id du devis + montant. On ignore les lignes de
  // totaux. `used` évite qu'une même ligne facture couvre deux lignes attendues.
  const textLines = text
    .split(/\r?\n/)
    .map(l => l.trim())
    .filter(l => l && !/total|t\.?v\.?a|t\.?t\.?c/i.test(l));
  const used = new Set<number>();
  for (const exp of expected.lines) {
    const targetHt  = round2(exp.amountHt);
    const targetTtc = round2(exp.amountHt * TVA_RATE);
    // Assujetti : la facture peut détailler en HT OU en TTC (× 1,2) → on accepte les deux.
    const hasAmount = (l: string) =>
      amountsIn(l).some(a => Math.abs(a - targetHt) <= 0.02 || (assujetti && Math.abs(a - targetTtc) <= 0.02));
    const id = exp.dealProjectId;
    // id du devis borné par des non-chiffres (évite 374 ⊂ 3745).
    const hasId = id != null ? (l: string) => new RegExp(`(?<!\\d)${id}(?!\\d)`).test(l) : () => true;
    const idx = textLines.findIndex((l, i) => !used.has(i) && hasId(l) && hasAmount(l));
    if (idx === -1) {
      const who = id != null ? `Devis ${id}` : `Ligne « ${exp.label ?? ''} »`;
      disc.push(`${who} (${eur(targetHt)} €) introuvable dans la facture`);
    } else {
      used.add(idx);
    }
  }

  // Présence SIREN (toujours) et n° TVA (si assujetti) — contrôle de présence seul.
  if (!SIREN_RE.test(text)) disc.push('SIREN non trouvé dans la facture');
  if (assujetti && !VAT_RE.test(text)) disc.push('Numéro de TVA non trouvé dans la facture');

  return {
    success: true,
    match: disc.length === 0,
    invoiceTotals: inv,
    statementTotal: expected.totalHt,
    discrepancies: disc,
  };
}

export function extractionFailed(totalHt: number, message: string): OcrResult {
  return {
    success: false, match: false,
    invoiceTotals: { totalHt: null, tva: null, totalTtc: null },
    statementTotal: totalHt,
    discrepancies: [`Extraction échouée : ${message}`],
  };
}
