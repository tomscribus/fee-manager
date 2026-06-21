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
