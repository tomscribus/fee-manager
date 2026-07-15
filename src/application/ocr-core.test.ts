import { test, expect } from 'bun:test';
import { analyzeText, type Expected } from './ocr-core';

const inv = (lines: string[]) => lines.join('\n');
const totals = (ht: number) => [
  `Total H.T. : ${ht.toFixed(2).replace('.', ',')} €`,
  `TVA 20% : ${(ht * 0.2).toFixed(2).replace('.', ',')} €`,
  `Total TTC : ${(ht * 1.2).toFixed(2).replace('.', ',')} €`,
];

test('toutes les lignes présentes + totaux OK → conforme', () => {
  const text = inv([
    'Désignation                 Montant HT',
    'Pose photovoltaïque Dupont   500,00 €',
    'Pose ITE Martin              544,00 €',
    ...totals(1044),
  ]);
  const expected: Expected = { totalHt: 1044, lines: [{ label: 'PV', amountHt: 500 }, { label: 'ITE', amountHt: 544 }] };
  expect(analyzeText(text, expected).match).toBe(true);
});

test('une ligne attendue absente → non conforme', () => {
  const text = inv(['Pose Dupont 500,00 €', ...totals(1044)]);
  const r = analyzeText(text, { totalHt: 1044, lines: [{ label: 'PV', amountHt: 500 }, { label: 'ITE', amountHt: 544 }] });
  expect(r.match).toBe(false);
  expect(r.discrepancies.some(d => d.includes('introuvable'))).toBe(true);
});

test('montant présent mais sans libellé → flag', () => {
  const text = inv(['500,00 €', ...totals(500)]);
  const r = analyzeText(text, { totalHt: 500, lines: [{ label: 'PV', amountHt: 500 }] });
  expect(r.discrepancies.some(d => d.includes('sans libellé'))).toBe(true);
});

test('deux lignes de même montant → exigent deux lignes distinctes', () => {
  const text = inv(['Client A  500,00 €', ...totals(500)]); // une seule ligne à 500
  const r = analyzeText(text, { totalHt: 1000, lines: [{ label: 'A', amountHt: 500 }, { label: 'B', amountHt: 500 }] });
  expect(r.match).toBe(false); // la 2e ligne à 500 manque
});

test('total HT faux → non conforme (garde contre lignes en trop)', () => {
  const text = inv(['Pose 500,00 €', ...totals(700)]);
  expect(analyzeText(text, { totalHt: 500, lines: [{ label: 'A', amountHt: 500 }] }).match).toBe(false);
});

// Régression : en prod toMarkdown colle l'année de la date au montant, séparés d'UN espace
// (« …08 juil. 2026 700,00 € »). Le parseur ne doit PAS lire « 2026 700,00 » = 2 026 700 mais 700.
test('toMarkdown : année collée au montant (« 2026 700,00 ») → ligne trouvée', () => {
  const text = inv([
    'Gilles ESTIOT Client #354955 Devis 374491 Réf. D374491 29 juin 2026 08 juil. 2026 700,00 €',
    ...totals(700),
  ]);
  expect(analyzeText(text, { totalHt: 700, lines: [{ label: 'Devis 374491', amountHt: 700 }] }).match).toBe(true);
});

// Assujetti : la facture peut détailler ses lignes en TTC (ligne × 1,2) — ne doit PAS
// être faussement rejetée (le HT n'apparaît alors nulle part en détail).
test('assujetti : facture détaillée en TTC (ligne × 1,2) → conforme', () => {
  const text = inv([
    'Pose photovoltaïque Dupont   600,00 €',   // 500 HT affiché en TTC
    'Pose ITE Martin              600,00 €',   // 500 HT affiché en TTC
    ...totals(1000),
  ]);
  const expected: Expected = { totalHt: 1000, lines: [{ label: 'PV', amountHt: 500 }, { label: 'ITE', amountHt: 500 }] };
  expect(analyzeText(text, expected).match).toBe(true);
});

test('non-assujetti (293 B) : pas d’alternative TTC, la ligne doit matcher en HT', () => {
  const text = inv(['Prestation  600,00 €', 'Total H.T. : 500,00 €']);  // ligne 600 ≠ 500 HT, pas de TVA
  const r = analyzeText(text, { totalHt: 500, vatEligible: false, lines: [{ label: 'X', amountHt: 500 }] });
  expect(r.match).toBe(false);  // 600 ne matche pas 500, et un non-assujetti n'a pas de TTC
});

// Format RÉEL de Workers AI toMarkdown : tableau markdown à pipes (les totaux
// « | Total H.T. : | 1 300,00 EUR | » buttaient sur le `|`).
test('format markdown toMarkdown (pipes) → totaux + lignes reconnus', () => {
  const text = inv([
    '| Designation |  Montant HT |',
    '| - | - |',
    '| Commissions photovoltaiques — Marc DEBOU |  500,00 EUR |',
    '| Commissions photovoltaiques — Damien KANDULA |  800,00 EUR |',
    '| Total H.T. : |  1 300,00 EUR |',
    '| - | - |',
    '| T.V.A. 20% : |  260,00 EUR |',
    '| Total T.T.C. : |  1 560,00 EUR |',
  ]);
  const r = analyzeText(text, { totalHt: 1300, lines: [{ label: 'DEBOU', amountHt: 500 }, { label: 'KANDULA', amountHt: 800 }] });
  expect(r.discrepancies).toEqual([]);
  expect(r.match).toBe(true);
});
