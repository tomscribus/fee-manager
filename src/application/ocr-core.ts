// Pure invoice-analysis core (no Bun/Node/fs deps) — shared by the local Bun
// server (text via pdftotext/tesseract) and the Cloudflare Worker (text via
// Workers AI `toMarkdown`). Only the TEXT EXTRACTION differs per environment;
// the parsing + conformity logic lives here.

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

const TOLERANCE = 0.10;
const TVA_RATE  = 1.20;

const round2 = (n: number) => Math.round(n * 100) / 100;

// Arrondi 2 décimales, format « 14799,14 » (évite les 14799.137999999999).
function eur(n: number): string {
  return round2(n).toFixed(2).replace('.', ',');
}

function parseAmount(s: string): number | null {
  const n = parseFloat(s.replace(/[\s  ]/g, '').replace(',', '.'));
  return isNaN(n) ? null : n;
}

export function parseTotals(text: string): InvoiceTotals {
  const amt = '([\\d\\s\\u00a0\\u202f]+[,.]\\d{2})';
  const ht  = text.match(new RegExp(`total\\s*h\\.?t\\.?[\\s:]*${amt}`, 'i'));
  const tva = text.match(new RegExp(`t\\.?v\\.?a\\.?[^\\n\\d]*${amt}`, 'i'));
  const ttc = text.match(new RegExp(`total\\s*t\\.?t\\.?c\\.?[\\s:]*${amt}`, 'i'));
  return {
    totalHt:  ht  ? parseAmount(ht[1])  : null,
    tva:      tva ? parseAmount(tva[1]) : null,
    totalTtc: ttc ? parseAmount(ttc[1]) : null,
  };
}

// Analyse le TEXTE déjà extrait : cohérence des montants HT/TTC vs le relevé.
export function analyzeText(text: string, statementTotal: number): OcrResult {
  const inv  = parseTotals(text);
  const disc: string[] = [];
  const expHt  = round2(statementTotal);
  const expTtc = round2(statementTotal * TVA_RATE);

  if (inv.totalHt === null) {
    disc.push('Total HT non trouvé dans la facture');
  } else if (Math.abs(inv.totalHt - expHt) > TOLERANCE) {
    disc.push(`Total HT : facture ${eur(inv.totalHt)} € ≠ attendu ${eur(expHt)} €`);
  }

  if (inv.totalTtc === null) {
    disc.push('Total TTC non trouvé dans la facture');
  } else if (Math.abs(inv.totalTtc - expTtc) > TOLERANCE) {
    disc.push(`Total TTC : facture ${eur(inv.totalTtc)} € ≠ attendu ${eur(expTtc)} €`);
  }

  return {
    success: true,
    match: disc.length === 0,
    invoiceTotals: inv,
    statementTotal,
    discrepancies: disc,
  };
}

export function extractionFailed(statementTotal: number, message: string): OcrResult {
  return {
    success: false, match: false,
    invoiceTotals: { totalHt: null, tva: null, totalTtc: null },
    statementTotal,
    discrepancies: [`Extraction échouée : ${message}`],
  };
}
