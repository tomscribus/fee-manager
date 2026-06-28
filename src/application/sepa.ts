// Génération d'un virement SEPA de masse au format ISO 20022 pain.001.001.03
// (Customer Credit Transfer Initiation). Le fichier est déposé sur le portail de
// la banque, qui exécute les virements. Aucun appel réseau ici : pure génération.

export type SepaDebtor  = { name: string; iban: string; bic: string };
export type SepaPayment = { name: string; iban: string; bic?: string | null; amount: number; remittance: string };

function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
const amt = (n: number) => n.toFixed(2);
// Somme en CENTIMES (entiers) pour une somme de contrôle exacte (pas de dérive
// flottante), puis formatée en euros.
const sumEuros = (xs: number[]) => (xs.reduce((s, n) => s + Math.round(n * 100), 0) / 100).toFixed(2);
// IBAN/BIC : on retire les espaces et on majuscule (la banque refuse sinon).
const cleanIban = (s: string) => s.replace(/\s+/g, '').toUpperCase();

export function buildSepaXml(debtor: SepaDebtor, payments: SepaPayment[]): string {
  const now      = new Date();
  const stamp    = now.getTime();
  // Suffixe aléatoire : deux exports dans la même milliseconde (ou un re-download)
  // ne doivent pas produire le même MsgId/EndToEndId — certaines banques rejettent
  // ou dédupliquent (donc perdent) un MsgId déjà vu.
  const uid      = crypto.randomUUID().split('-')[0];
  const msgId    = `FEEMGR-${stamp}-${uid}`;
  const created  = now.toISOString().slice(0, 19);
  const execDate = now.toISOString().slice(0, 10);
  const total    = sumEuros(payments.map(p => p.amount));   // déjà formaté « xxx.xx »
  const nbTx     = payments.length;

  const txs = payments.map((p, i) => `
      <CdtTrfTxInf>
        <PmtId><EndToEndId>${msgId}-${i + 1}</EndToEndId></PmtId>
        <Amt><InstdAmt Ccy="EUR">${amt(p.amount)}</InstdAmt></Amt>${p.bic ? `
        <CdtrAgt><FinInstnId><BIC>${cleanIban(p.bic)}</BIC></FinInstnId></CdtrAgt>` : ''}
        <Cdtr><Nm>${esc(p.name)}</Nm></Cdtr>
        <CdtrAcct><Id><IBAN>${cleanIban(p.iban)}</IBAN></Id></CdtrAcct>
        <RmtInf><Ustrd>${esc(p.remittance)}</Ustrd></RmtInf>
      </CdtTrfTxInf>`).join('');

  return `<?xml version="1.0" encoding="UTF-8"?>
<Document xmlns="urn:iso:std:iso:20022:tech:xsd:pain.001.001.03">
  <CstmrCdtTrfInitn>
    <GrpHdr>
      <MsgId>${msgId}</MsgId>
      <CreDtTm>${created}</CreDtTm>
      <NbOfTxs>${nbTx}</NbOfTxs>
      <CtrlSum>${total}</CtrlSum>
      <InitgPty><Nm>${esc(debtor.name)}</Nm></InitgPty>
    </GrpHdr>
    <PmtInf>
      <PmtInfId>${msgId}</PmtInfId>
      <PmtMtd>TRF</PmtMtd>
      <BtchBookg>true</BtchBookg>
      <NbOfTxs>${nbTx}</NbOfTxs>
      <CtrlSum>${total}</CtrlSum>
      <PmtTpInf><SvcLvl><Cd>SEPA</Cd></SvcLvl></PmtTpInf>
      <ReqdExctnDt>${execDate}</ReqdExctnDt>
      <Dbtr><Nm>${esc(debtor.name)}</Nm></Dbtr>
      <DbtrAcct><Id><IBAN>${cleanIban(debtor.iban)}</IBAN></Id></DbtrAcct>
      <DbtrAgt><FinInstnId><BIC>${cleanIban(debtor.bic)}</BIC></FinInstnId></DbtrAgt>
      <ChrgBr>SLEV</ChrgBr>${txs}
    </PmtInf>
  </CstmrCdtTrfInitn>
</Document>`;
}
