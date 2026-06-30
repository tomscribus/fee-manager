import { test, expect } from 'bun:test';
import { normalizeIban, normalizeBic } from './iban';

test('IBAN valides (longueur pays + clé mod-97) → normalisés', () => {
  expect(normalizeIban('FR14 2004 1010 0505 0001 3M02 606')).toBe('FR1420041010050500013M02606'); // espaces tolérés
  expect(normalizeIban('de89370400440532013000')).toBe('DE89370400440532013000');                 // minuscules
  expect(normalizeIban('BE68539007547034')).toBe('BE68539007547034');
});

test('IBAN invalides → null', () => {
  expect(normalizeIban('FR7600000000000')).toBeNull();               // FR mais 13 car. (≠ 27) — le cas réel qui passait avant
  expect(normalizeIban('FR1520041010050500013M02606')).toBeNull();  // bonne longueur, MAUVAISE clé mod-97
  expect(normalizeIban('FR142004101005050001')).toBeNull();         // FR trop court
  expect(normalizeIban('pas un iban')).toBeNull();
});

test('BIC : 8 ou 11, banque + pays en lettres', () => {
  expect(normalizeBic('bnpafrpp')).toBe('BNPAFRPP');
  expect(normalizeBic('BNPAFRPPXXX')).toBe('BNPAFRPPXXX');
  expect(normalizeBic('1234FRPP')).toBeNull();   // les 6 premiers doivent être des lettres
  expect(normalizeBic('TOO')).toBeNull();
});
