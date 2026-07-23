import { test, expect } from 'bun:test';
import { analyzeText, type Expected } from './ocr-core';

const inv = (lines: string[]) => lines.join('\n');
const money = (n: number) => n.toFixed(2).replace('.', ',');
const totals = (ht: number) => [
  `Total H.T. : ${money(ht)} €`,
  `TVA 20% : ${money(ht * 0.2)} €`,
  `Total TTC : ${money(ht * 1.2)} €`,
];
// Identité émetteur : SIREN + n° TVA — contrôle de PRÉSENCE (pas de valeur attendue).
const IDENT = ['SIREN 812 329 860', 'TVA intracom. FR42 812329860'];

test('id devis + montant par ligne + totaux + SIREN + TVA → conforme', () => {
  const text = inv([
    'Désignation                         Montant HT',
    'Devis 374491 — Commission PV Dupont   500,00 €',
    'Devis 375000 — Commission ITE Martin  544,00 €',
    ...totals(1044), ...IDENT,
  ]);
  const expected: Expected = { totalHt: 1044, lines: [
    { dealProjectId: 374491, amountHt: 500, label: 'PV' },
    { dealProjectId: 375000, amountHt: 544, label: 'ITE' },
  ] };
  expect(analyzeText(text, expected).match).toBe(true);
});

test('devis attendu absent de la facture → non conforme', () => {
  const text = inv(['Devis 374491 — Dupont 500,00 €', ...totals(1044), ...IDENT]);
  const r = analyzeText(text, { totalHt: 1044, lines: [
    { dealProjectId: 374491, amountHt: 500 }, { dealProjectId: 375000, amountHt: 544 },
  ] });
  expect(r.match).toBe(false);
  expect(r.discrepancies.some(d => d.includes('Devis 375000') && d.includes('introuvable'))).toBe(true);
});

test('bon devis mais mauvais montant → non conforme', () => {
  const text = inv(['Devis 374491 — Dupont 450,00 €', ...totals(450), ...IDENT]);
  const r = analyzeText(text, { totalHt: 500, lines: [{ dealProjectId: 374491, amountHt: 500 }] });
  expect(r.match).toBe(false);
});

test('id devis n’est pas un préfixe (374 ≠ 3745)', () => {
  const text = inv(['Devis 3745 — Dupont 500,00 €', ...totals(500), ...IDENT]);
  const r = analyzeText(text, { totalHt: 500, lines: [{ dealProjectId: 374, amountHt: 500 }] });
  expect(r.match).toBe(false);   // « 374 » ne doit PAS matcher « 3745 »
});

test('SIREN absent → non conforme', () => {
  // Ni mot-clé SIREN/SIRET ni suite de 9 chiffres (un vrai n° TVA FR embarque le SIREN).
  const text = inv(['Devis 374491 — Dupont 500,00 €', ...totals(500)]);
  const r = analyzeText(text, { totalHt: 500, lines: [{ dealProjectId: 374491, amountHt: 500 }] });
  expect(r.match).toBe(false);
  expect(r.discrepancies.some(d => d.includes('SIREN'))).toBe(true);
});

test('n° TVA absent (assujetti) → non conforme', () => {
  const text = inv(['Devis 374491 — Dupont 500,00 €', ...totals(500), 'SIREN 812 329 860']);
  const r = analyzeText(text, { totalHt: 500, lines: [{ dealProjectId: 374491, amountHt: 500 }] });
  expect(r.match).toBe(false);
  expect(r.discrepancies.some(d => d.includes('TVA'))).toBe(true);
});

test('non-assujetti (293 B) : ni TTC ni n° TVA exigés → conforme (SIREN seul)', () => {
  const text = inv(['Devis 374491 — Dupont 500,00 €', 'Total H.T. : 500,00 €', 'SIREN 812 329 860']);
  const r = analyzeText(text, { totalHt: 500, vatEligible: false, lines: [{ dealProjectId: 374491, amountHt: 500 }] });
  expect(r.match).toBe(true);
});

test('total HT faux → non conforme (garde contre lignes en trop)', () => {
  const text = inv(['Devis 374491 — Dupont 500,00 €', ...totals(700), ...IDENT]);
  expect(analyzeText(text, { totalHt: 500, lines: [{ dealProjectId: 374491, amountHt: 500 }] }).match).toBe(false);
});

test('ligne manuelle (sans id devis) : match sur le montant seul', () => {
  const text = inv(['Régularisation exceptionnelle  120,00 €', ...totals(120), ...IDENT]);
  const r = analyzeText(text, { totalHt: 120, lines: [{ dealProjectId: null, amountHt: 120, label: 'Régul' }] });
  expect(r.match).toBe(true);
});

test('deux lignes manuelles de même montant → deux lignes distinctes exigées', () => {
  const text = inv(['Client A  500,00 €', ...totals(500), ...IDENT]);   // une seule ligne à 500
  const r = analyzeText(text, { totalHt: 1000, lines: [
    { dealProjectId: null, amountHt: 500, label: 'A' }, { dealProjectId: null, amountHt: 500, label: 'B' },
  ] });
  expect(r.match).toBe(false);   // la 2e ligne à 500 manque
});

// Régression : en prod toMarkdown colle l'année de la date au montant, séparés d'UN espace
// (« …08 juil. 2026 700,00 € »). Le parseur ne doit PAS lire « 2026 700,00 » = 2 026 700 mais 700.
test('toMarkdown : année collée au montant (« 2026 700,00 ») → ligne trouvée', () => {
  const text = inv([
    'Gilles ESTIOT Client #354955 Devis 374491 Réf. D374491 29 juin 2026 08 juil. 2026 700,00 €',
    ...totals(700), ...IDENT,
  ]);
  expect(analyzeText(text, { totalHt: 700, lines: [{ dealProjectId: 374491, amountHt: 700 }] }).match).toBe(true);
});

// Assujetti : la facture peut détailler ses lignes en TTC (ligne × 1,2) — ne doit PAS
// être faussement rejetée (le HT n'apparaît alors nulle part en détail).
test('assujetti : facture détaillée en TTC (ligne × 1,2) → conforme', () => {
  const text = inv([
    'Devis 374491 — PV Dupont   600,00 €',   // 500 HT affiché en TTC
    'Devis 375000 — ITE Martin  600,00 €',   // 500 HT affiché en TTC
    ...totals(1000), ...IDENT,
  ]);
  const expected: Expected = { totalHt: 1000, lines: [
    { dealProjectId: 374491, amountHt: 500 }, { dealProjectId: 375000, amountHt: 500 },
  ] };
  expect(analyzeText(text, expected).match).toBe(true);
});

// Format RÉEL de Workers AI toMarkdown : tableau markdown à pipes.
test('format markdown toMarkdown (pipes) → totaux + lignes reconnus', () => {
  const text = inv([
    '| Designation | Devis | Montant HT |',
    '| - | - | - |',
    '| Commissions PV — Marc DEBOU | 500001 | 500,00 EUR |',
    '| Commissions PV — Damien KANDULA | 500002 | 800,00 EUR |',
    '| Total H.T. : | | 1 300,00 EUR |',
    '| T.V.A. 20% : | | 260,00 EUR |',
    '| Total T.T.C. : | | 1 560,00 EUR |',
    ...IDENT,
  ]);
  const r = analyzeText(text, { totalHt: 1300, lines: [
    { dealProjectId: 500001, amountHt: 500 }, { dealProjectId: 500002, amountHt: 800 },
  ] });
  expect(r.discrepancies).toEqual([]);
  expect(r.match).toBe(true);
});
