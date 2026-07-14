// Génération d'un virement SEPA de masse au format ISO 20022 pain.001.001.03
// (Customer Credit Transfer Initiation). Le fichier est déposé sur le portail de
// la banque, qui exécute les virements. Aucun appel réseau ici : pure génération.

export type SepaDebtor  = { name: string; iban: string; bic: string };
export type SepaPayment = { name: string; iban: string; bic?: string | null; amount: number; remittance: string };

function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
// Réduit une chaîne au jeu de caractères SEPA (sous-ensemble latin) + longueur max.
// Translittère les accents (é→e, ç→c, œ→oe…) puis remplace tout caractère hors charset
// par un espace. Sinon un nom/raison sociale français (accents) ou trop long ferait
// REJETER le fichier par la banque. Charset SEPA : a-z A-Z 0-9 / - ? : ( ) . , ' + espace.
function sepaText(s: string, maxLen: number): string {
  return s
    .normalize('NFD').replace(/[̀-ͯ]/g, '')   // accents : é→e, à→a, ç→c…
    .replace(/œ/g, 'oe').replace(/Œ/g, 'OE')
    .replace(/æ/g, 'ae').replace(/Æ/g, 'AE')
    .replace(/ß/g, 'ss').replace(/ø/g, 'o').replace(/Ø/g, 'O')
    .replace(/[‘’]/g, "'")                     // apostrophe typographique → '
    .replace(/[^A-Za-z0-9/\-?:().,'+ ]/g, ' ')           // hors charset SEPA → espace
    .replace(/\s+/g, ' ').trim()
    .slice(0, maxLen).trimEnd();
}
const amt = (n: number) => n.toFixed(2);
// Somme en CENTIMES (entiers) pour une somme de contrôle exacte (pas de dérive
// flottante), puis formatée en euros.
const sumEuros = (xs: number[]) => (xs.reduce((s, n) => s + Math.round(n * 100), 0) / 100).toFixed(2);
// IBAN/BIC : on retire les espaces et on majuscule (la banque refuse sinon).
const cleanIban = (s: string) => s.replace(/\s+/g, '').toUpperCase();

// Nouvel identifiant de lot (= MsgId du pain.001). Suffixe aléatoire : deux exports
// dans la même milliseconde ne doivent pas produire le même MsgId — certaines banques
// rejettent ou dédupliquent (donc perdent) un MsgId déjà vu.
export function newSepaBatchId(): string {
  return `FEEMGR-${Date.now()}-${crypto.randomUUID().split('-')[0]}`;
}

// `batch` est fourni par l'appelant et STOCKÉ sur les relevés à l'export (accepted →
// paying). Le re-télécharger avec le MÊME `batch.msgId`/`batch.at` reproduit un fichier
// équivalent (même MsgId → la banque dédupe) → pas de double-virement si le DAF a perdu
// le fichier. Les relevés `paying` étant figés, la régénération est déterministe.
export function buildSepaXml(debtor: SepaDebtor, payments: SepaPayment[], batch: { msgId: string; at: Date }): string {
  const now      = batch.at;
  const msgId    = batch.msgId;
  const created  = now.toISOString().slice(0, 19);
  const execDate = now.toISOString().slice(0, 10);
  const total    = sumEuros(payments.map(p => p.amount));   // déjà formaté « xxx.xx »
  const nbTx     = payments.length;

  const txs = payments.map((p, i) => `
      <CdtTrfTxInf>
        <PmtId><EndToEndId>${msgId}-${i + 1}</EndToEndId></PmtId>
        <Amt><InstdAmt Ccy="EUR">${amt(p.amount)}</InstdAmt></Amt>${p.bic ? `
        <CdtrAgt><FinInstnId><BIC>${cleanIban(p.bic)}</BIC></FinInstnId></CdtrAgt>` : ''}
        <Cdtr><Nm>${esc(sepaText(p.name, 70))}</Nm></Cdtr>
        <CdtrAcct><Id><IBAN>${cleanIban(p.iban)}</IBAN></Id></CdtrAcct>
        <RmtInf><Ustrd>${esc(sepaText(p.remittance, 140))}</Ustrd></RmtInf>
      </CdtTrfTxInf>`).join('');

  return `<?xml version="1.0" encoding="UTF-8"?>
<Document xmlns="urn:iso:std:iso:20022:tech:xsd:pain.001.001.03">
  <CstmrCdtTrfInitn>
    <GrpHdr>
      <MsgId>${msgId}</MsgId>
      <CreDtTm>${created}</CreDtTm>
      <NbOfTxs>${nbTx}</NbOfTxs>
      <CtrlSum>${total}</CtrlSum>
      <InitgPty><Nm>${esc(sepaText(debtor.name, 70))}</Nm></InitgPty>
    </GrpHdr>
    <PmtInf>
      <PmtInfId>${msgId}</PmtInfId>
      <PmtMtd>TRF</PmtMtd>
      <BtchBookg>true</BtchBookg>
      <NbOfTxs>${nbTx}</NbOfTxs>
      <CtrlSum>${total}</CtrlSum>
      <PmtTpInf><SvcLvl><Cd>SEPA</Cd></SvcLvl></PmtTpInf>
      <ReqdExctnDt>${execDate}</ReqdExctnDt>
      <Dbtr><Nm>${esc(sepaText(debtor.name, 70))}</Nm></Dbtr>
      <DbtrAcct><Id><IBAN>${cleanIban(debtor.iban)}</IBAN></Id></DbtrAcct>
      <DbtrAgt><FinInstnId><BIC>${cleanIban(debtor.bic)}</BIC></FinInstnId></DbtrAgt>
      <ChrgBr>SLEV</ChrgBr>${txs}
    </PmtInf>
  </CstmrCdtTrfInitn>
</Document>`;
}
