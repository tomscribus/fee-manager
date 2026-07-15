import { test, expect } from 'bun:test';
import { operationCategories, estimateLabel } from './commission-engine';

// Libellé « Catégorie · Offre · Puissance » avec dégradation propre.
test('estimateLabel : PV avec offre + kWc', () => {
  const e = { lines: [
    { operation_category: 'PV', material_brand: 'OFFRE GROUPE VERLAINE', power_kwc: 7, material_name: 'Offre Solaire Groupe Verlaine 7kWc Monophasé' },
    { operation_category: 'PV', material_brand: '', power_kwc: 0, material_name: 'Remise CONSUEL' },
  ] };
  expect(estimateLabel(e)).toBe('PV · Offre Groupe Verlaine · 7 kWc');
});

test('estimateLabel : PAC avec marque + puissance dans le libellé matériel', () => {
  const e = { lines: [
    { operation_category: 'PAC', material_brand: '', power_kwc: 0, material_name: '.' },
    { operation_category: 'PAC', material_brand: 'ATLANTIC', power_kwc: 0, material_name: 'TRI SPLIT- 6,7 KW' },
    { operation_category: 'PAC', material_brand: '', power_kwc: 0, material_name: 'Forfait pose' },
  ] };
  expect(estimateLabel(e)).toBe('PAC · Atlantic · 6,7 KW');
});

test('estimateLabel : sans marque → reprend le libellé matériel produit', () => {
  const e = { lines: [
    { operation_category: 'PV', material_brand: '', power_kwc: 0, material_name: 'Batterie de stockage 5KW Marstek' },
    { operation_category: 'PV', material_brand: '', power_kwc: 0, material_name: 'Ligne libre' },
  ] };
  expect(estimateLabel(e)).toBe('PV · Batterie de stockage 5KW Marstek');
});

test('operationCategories returns distinct non-empty operation categories', () => {
  const estimate = { lines: [{ operation_category: 'PV' }, { operation_category: 'PV' }, { operation_category: 'PAC' }, { operation_category: null }] };
  expect(operationCategories(estimate).sort()).toEqual(['PAC', 'PV']);
});

test('operationCategories handles missing or empty lines', () => {
  expect(operationCategories({ lines: [] })).toEqual([]);
  expect(operationCategories({})).toEqual([]);
});
