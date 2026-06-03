import { renderToBuffer } from '@react-pdf/renderer';
import React from 'react';
import { StatementDocument } from './StatementDocument';
import { enrichItems } from './enrich';
import type { CrmClient } from '../infrastructure/crm-client';
import type { StatementWithItems } from '../infrastructure/db/statement-repository';

// Renders a statement to a PDF buffer: enriches the items (contact names) then
// lays them out in the document. Keeps @react-pdf and React out of the routes.
export async function renderStatementPdf(crm: CrmClient, statement: StatementWithItems): Promise<Buffer> {
  const createdAt = new Date(statement.createdAt);
  const el = React.createElement(StatementDocument, {
    data: {
      statementNumber: String(statement.id).padStart(4, '0'),
      date:            createdAt.toLocaleDateString('fr-FR', { day: '2-digit', month: '2-digit', year: 'numeric' }),
      period:          createdAt.toLocaleDateString('fr-FR', { month: 'long', year: 'numeric' }),
      commercialName:  statement.commercialName,
      items:           await enrichItems(crm, statement.items),
    },
  });
  return (renderToBuffer as (el: unknown) => Promise<Buffer>)(el);
}
