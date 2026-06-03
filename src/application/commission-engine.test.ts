import { test, expect } from 'bun:test';
import { operationCategories } from './commission-engine';

test('operationCategories returns distinct non-empty operation categories', () => {
  const estimate = { lines: [{ operation_category: 'PV' }, { operation_category: 'PV' }, { operation_category: 'PAC' }, { operation_category: null }] };
  expect(operationCategories(estimate).sort()).toEqual(['PAC', 'PV']);
});

test('operationCategories handles missing or empty lines', () => {
  expect(operationCategories({ lines: [] })).toEqual([]);
  expect(operationCategories({})).toEqual([]);
});
