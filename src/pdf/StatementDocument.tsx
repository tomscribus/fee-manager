import React from 'react';
import { Document, Page, View, Text, StyleSheet } from '@react-pdf/renderer';

export type PdfLineItem = {
  index:       number;
  contactId:   number | null;
  contactName: string;
  label:       string;
  quoteRef:    string;
  quoteDate:   string | null;
  amountHt:    number;
};

export type StatementPdfData = {
  statementNumber: string;
  date:            string;
  period:          string;
  commercialName:  string;
  items:           PdfLineItem[];
};

const NAVY    = '#1a3050';
const BLUE    = '#2563eb';
const GREEN_BG  = '#ecf9ec';
const GREEN_TEXT = '#1c6b1c';
const BEIGE   = '#faf6ec';
const RED     = '#dc2626';
const GRAY    = '#6b7280';
const LGRAY   = '#f3f4f6';

const COL = {
  num:  20,
  cid:  45,
  name: 75,
  ref:  52,
  ht:   65,
  ttc:  65,
};

function fmtEur(n: number) {
  return new Intl.NumberFormat('fr-FR', { style: 'currency', currency: 'EUR' })
    .format(n)
    .replace(/ | /g, ' ');
}

const s = StyleSheet.create({
  page:       { fontFamily: 'Helvetica', fontSize: 9, color: '#111827', paddingHorizontal: 40, paddingVertical: 36 },

  banner:     { backgroundColor: GREEN_BG, borderRadius: 3, paddingHorizontal: 10, paddingVertical: 5, marginBottom: 20 },
  bannerText: { color: GREEN_TEXT, fontSize: 8 },

  headerRow:   { flexDirection: 'row', justifyContent: 'space-between', marginBottom: 14 },
  agencyTitle: { fontSize: 15, fontFamily: 'Helvetica-Bold', marginBottom: 3 },
  agencyMeta:  { color: GRAY, fontSize: 8, marginBottom: 1 },
  noteTitle:   { fontSize: 17, fontFamily: 'Helvetica-Bold', color: BLUE, marginBottom: 5, textAlign: 'right' },
  noteMeta:    { fontSize: 8, textAlign: 'right', marginBottom: 1 },
  noteMetaBold:{ fontSize: 9, fontFamily: 'Helvetica-Bold', textAlign: 'right', marginBottom: 1 },

  sep:        { height: 2, flexDirection: 'row', marginBottom: 18 },
  sepBlue:    { flex: 2, backgroundColor: BLUE },
  sepAmber:   { flex: 1, backgroundColor: '#f59e0b' },

  bodyRow:    { flexDirection: 'row', justifyContent: 'space-between', marginBottom: 20 },
  addrBlock:  { flex: 1 },
  addrLabel:  { fontSize: 7, color: GRAY, textTransform: 'uppercase', letterSpacing: 0.5, marginBottom: 4 },
  addrName:   { fontFamily: 'Helvetica-Bold', fontSize: 10, marginBottom: 2 },
  addrLine:   { fontSize: 8, color: '#374151', marginBottom: 1 },

  warnBox:    { flex: 1, marginLeft: 24, borderWidth: 1.5, borderColor: RED, borderRadius: 4, padding: 10 },
  warnText:   { color: RED, fontFamily: 'Helvetica-Bold', fontSize: 8, textAlign: 'center', lineHeight: 1.5 },

  table:      { marginTop: 4 },
  thRow:      { flexDirection: 'row', backgroundColor: NAVY, paddingHorizontal: 4, paddingVertical: 6 },
  th:         { color: 'white', fontFamily: 'Helvetica-Bold', fontSize: 7.5 },
  tdRow:      { flexDirection: 'row', paddingHorizontal: 4, paddingVertical: 7, borderBottomWidth: 0.5, borderBottomColor: '#e5e7eb' },
  tdRowAlt:   { backgroundColor: LGRAY },
  td:         { fontSize: 8, color: '#1f2937' },
  tdSub:      { fontSize: 7, color: BLUE, marginTop: 2 },
  tdBold:     { fontSize: 8, fontFamily: 'Helvetica-Bold' },

  badge:      { backgroundColor: '#eff6ff', borderRadius: 3, paddingHorizontal: 4, paddingVertical: 1, alignSelf: 'flex-start' },
  badgeText:  { color: BLUE, fontFamily: 'Helvetica-Bold', fontSize: 7.5 },

  totals:     { marginTop: 8, alignItems: 'flex-end' },
  totalRow:   { flexDirection: 'row', paddingVertical: 3 },
  totalLabel: { width: 90, textAlign: 'right', color: GRAY, fontSize: 8, paddingRight: 8 },
  totalVal:   { width: 68, textAlign: 'right', fontSize: 8 },
  grandRow:   { flexDirection: 'row', backgroundColor: BEIGE, paddingVertical: 6, paddingHorizontal: 6, marginTop: 3, borderRadius: 2 },
  grandLabel: { width: 90, textAlign: 'right', fontFamily: 'Helvetica-Bold', fontSize: 9, paddingRight: 8 },
  grandVal:   { width: 68, textAlign: 'right', fontFamily: 'Helvetica-Bold', fontSize: 10 },
});

export function StatementDocument({ data }: { data: StatementPdfData }) {
  const totalHt  = data.items.reduce((s, i) => s + i.amountHt, 0);
  const tva      = totalHt * 0.2;
  const totalTtc = totalHt + tva;

  return (
    <Document>
      <Page size="A4" style={s.page}>

        {/* Banner */}
        <View style={s.banner}>
          <Text style={s.bannerText}>Commission calculée sur CA HT — rule engine Verlaine</Text>
        </View>

        {/* Header */}
        <View style={s.headerRow}>
          <View style={s.addrBlock}>
            <Text style={s.agencyTitle}>AGENCE</Text>
            <Text style={s.agencyMeta}>{data.commercialName}</Text>
          </View>
          <View>
            <Text style={s.noteTitle}>APPEL À FACTURE</Text>
            <Text style={s.noteMetaBold}>N° {data.statementNumber}</Text>
            <Text style={s.noteMeta}>Date : {data.date}</Text>
            <Text style={s.noteMeta}>Période : {data.period}</Text>
          </View>
        </View>

        {/* Separator */}
        <View style={s.sep}>
          <View style={s.sepBlue} />
          <View style={s.sepAmber} />
        </View>

        {/* Address + Warning */}
        <View style={s.bodyRow}>
          <View style={s.addrBlock}>
            <Text style={s.addrLabel}>À l'attention de</Text>
            <Text style={s.addrName}>{data.commercialName}</Text>
          </View>
          <View style={s.warnBox}>
            <Text style={s.warnText}>
              Attention ! Une fois le justificatif de commission validé,{'\n'}
              les lignes de chaque note doivent être reproduites{'\n'}
              dans vos factures et envoyées à votre responsable de groupe.
            </Text>
          </View>
        </View>

        {/* Table */}
        <View style={s.table}>
          <View style={s.thRow}>
            <Text style={[s.th, { width: COL.num }]}>N°</Text>
            <Text style={[s.th, { width: COL.cid }]}>ID client</Text>
            <Text style={[s.th, { width: COL.name }]}>Nom client</Text>
            <Text style={[s.th, { flex: 1 }]}>Désignation</Text>
            <Text style={[s.th, { width: COL.ref, textAlign: 'right' }]}>Réf. vente</Text>
            <Text style={[s.th, { width: COL.ht, textAlign: 'right' }]}>Commission HT</Text>
            <Text style={[s.th, { width: COL.ttc, textAlign: 'right' }]}>Commission TTC</Text>
          </View>

          {data.items.map((item, i) => (
            <View key={item.index} style={[s.tdRow, i % 2 === 1 ? s.tdRowAlt : {}]}>
              <Text style={[s.td, { width: COL.num }]}>{item.index}</Text>

              <View style={{ width: COL.cid }}>
                {item.contactId ? (
                  <View style={s.badge}>
                    <Text style={s.badgeText}>{String(item.contactId).padStart(5, '0')}</Text>
                  </View>
                ) : (
                  <Text style={s.td}>—</Text>
                )}
              </View>

              <Text style={[s.tdBold, { width: COL.name }]}>{item.contactName || '—'}</Text>

              <View style={{ flex: 1 }}>
                <Text style={s.td}>{item.label}</Text>
              </View>

              <Text style={[s.td, { width: COL.ref, textAlign: 'right' }]}>{item.quoteRef}</Text>
              <Text style={[s.td, { width: COL.ht, textAlign: 'right' }]}>{fmtEur(item.amountHt)}</Text>
              <Text style={[s.td, { width: COL.ttc, textAlign: 'right' }]}>{fmtEur(item.amountHt * 1.2)}</Text>
            </View>
          ))}
        </View>

        {/* Totals */}
        <View style={s.totals}>
          <View style={s.totalRow}>
            <Text style={s.totalLabel}>Total HT</Text>
            <Text style={s.totalVal}>{fmtEur(totalHt)}</Text>
          </View>
          <View style={s.totalRow}>
            <Text style={s.totalLabel}>TVA 20%</Text>
            <Text style={s.totalVal}>{fmtEur(tva)}</Text>
          </View>
          <View style={s.grandRow}>
            <Text style={s.grandLabel}>TOTAL TTC</Text>
            <Text style={s.grandVal}>{fmtEur(totalTtc)}</Text>
          </View>
        </View>

      </Page>
    </Document>
  );
}
