// Conformité du contenu SEPA (pain.001) : un fichier valide au schéma peut être REJETÉ
// par la banque si les noms/libellés sortent du jeu de caractères SEPA (sous-ensemble
// latin, pas d'accents) ou dépassent les longueurs (Nm ≤ 70, Ustrd ≤ 140). On vérifie
// la translittération (é→e, ç→c, œ→oe) + le filtrage + le cap. Test bank-side réel à faire
// au pilote (chaque banque a son sous-ensemble).
import { test, expect } from 'bun:test';
import { buildSepaXml } from './sepa';

const iban = (n: string) => `FR76${n.repeat(23).slice(0, 23)}`;

test('SEPA : accents translittérés et caractères hors charset retirés', () => {
  const xml = buildSepaXml(
    { name: 'Société & Forêt', iban: iban('0'), bic: 'BICXXFRPP' },
    [{ name: 'Désiré Lécuyer', iban: iban('1'), amount: 10, remittance: 'Commission relevé 1' }],
    { msgId: 'TEST-BATCH', at: new Date('2026-06-01T00:00:00Z') },
  );
  expect(xml).toContain('<Nm>Societe Foret</Nm>');         // débiteur : é→e, ê→e, & → espace
  expect(xml).toContain('<Nm>Desire Lecuyer</Nm>');        // créditeur
  expect(xml).toContain('<Ustrd>Commission releve 1</Ustrd>');
  expect(xml).not.toMatch(/[éèàçêœ&]/);                     // plus aucun caractère hors charset
});

test('SEPA : ligature œ et apostrophe typographique normalisées', () => {
  const xml = buildSepaXml(
    { name: 'Cœur', iban: iban('0'), bic: 'BICXXFRPP' },
    [{ name: "L’Œuvre", iban: iban('1'), amount: 10, remittance: 'r' }],
    { msgId: 'TEST-BATCH', at: new Date('2026-06-01T00:00:00Z') },
  );
  expect(xml).toContain('<Nm>Coeur</Nm>');
  expect(xml).toContain("<Nm>L'OEuvre</Nm>");
});

test('SEPA : nom capé à 70 caractères', () => {
  const xml = buildSepaXml(
    { name: 'A'.repeat(100), iban: iban('0'), bic: 'BICXXFRPP' },
    [{ name: 'B', iban: iban('1'), amount: 10, remittance: 'r' }],
    { msgId: 'TEST-BATCH', at: new Date('2026-06-01T00:00:00Z') },
  );
  expect(xml).toContain(`<Nm>${'A'.repeat(70)}</Nm>`);
  expect(xml).not.toContain('A'.repeat(71));
});
