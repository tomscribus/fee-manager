import { join } from 'path';
import { mkdirSync, rmSync } from 'fs';

export type InvoiceTotals = {
  totalHt:  number | null;
  tva:      number | null;
  totalTtc: number | null;
};

export type OcrResult = {
  success:        boolean;
  match:          boolean;
  invoiceTotals:  InvoiceTotals;
  statementTotal: number;
  discrepancies:  string[];
};

const TOLERANCE  = 0.10;
const TVA_RATE   = 1.20;

async function run(cmd: string[]): Promise<{ out: string; ok: boolean }> {
  const proc = Bun.spawn(cmd, { stdout: 'pipe', stderr: 'pipe' });
  const out = await new Response(proc.stdout).text();
  await proc.exited;
  return { out, ok: proc.exitCode === 0 };
}

async function extractText(pdfPath: string): Promise<string> {
  const direct = await run(['pdftotext', '-layout', pdfPath, '-']);
  if (direct.ok && direct.out.trim().length > 50) return direct.out;

  // Fallback: convert first page to image then OCR
  const tmp = `/tmp/ocr-${Date.now()}`;
  mkdirSync(tmp, { recursive: true });
  try {
    await run(['pdftoppm', '-r', '200', '-l', '1', pdfPath, join(tmp, 'page')]);
    const ls = await run(['ls', tmp]);
    const img = ls.out.trim().split('\n')[0];
    if (!img) throw new Error("pdftoppm n'a généré aucune image");
    const ocr = await run(['tesseract', join(tmp, img), 'stdout', '-l', 'fra', '--psm', '6']);
    return ocr.out;
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

function parseAmount(s: string): number | null {
  const n = parseFloat(s.replace(/[\s  ]/g, '').replace(',', '.'));
  return isNaN(n) ? null : n;
}

function parseTotals(text: string): InvoiceTotals {
  const amt = '([\\d\\s\\u00a0\\u202f]+[,.]\\d{2})';
  const ht  = text.match(new RegExp(`total\\s*h\\.?t\\.?[\\s:]*${amt}`, 'i'));
  const tva = text.match(new RegExp(`t\\.?v\\.?a\\.?[^\\n\\d]*${amt}`, 'i'));
  const ttc = text.match(new RegExp(`total\\s*t\\.?t\\.?c\\.?[\\s:]*${amt}`, 'i'));
  return {
    totalHt:  ht  ? parseAmount(ht[1])  : null,
    tva:      tva ? parseAmount(tva[1]) : null,
    totalTtc: ttc ? parseAmount(ttc[1]) : null,
  };
}

export async function analyzeInvoice(pdfPath: string, statementTotal: number): Promise<OcrResult> {
  let text: string;
  try {
    text = await extractText(pdfPath);
  } catch (e) {
    return {
      success: false, match: false,
      invoiceTotals: { totalHt: null, tva: null, totalTtc: null },
      statementTotal,
      discrepancies: [`Extraction échouée : ${(e as Error).message}`],
    };
  }

  const inv  = parseTotals(text);
  const disc: string[] = [];
  const expHt  = statementTotal;
  const expTtc = Math.round(statementTotal * TVA_RATE * 100) / 100;

  if (inv.totalHt === null) {
    disc.push('Total HT non trouvé dans la facture');
  } else if (Math.abs(inv.totalHt - expHt) > TOLERANCE) {
    disc.push(`Total HT : facture ${inv.totalHt} € ≠ attendu ${expHt} €`);
  }

  if (inv.totalTtc === null) {
    disc.push('Total TTC non trouvé dans la facture');
  } else if (Math.abs(inv.totalTtc - expTtc) > TOLERANCE) {
    disc.push(`Total TTC : facture ${inv.totalTtc} € ≠ attendu ${expTtc} €`);
  }

  return {
    success: true,
    match: disc.length === 0,
    invoiceTotals: inv,
    statementTotal,
    discrepancies: disc,
  };
}
