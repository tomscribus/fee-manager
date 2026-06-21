import { join } from 'path';
import { mkdirSync, rmSync } from 'fs';
import { analyzeText, extractionFailed, type OcrResult, type Expected } from './ocr-core';

export type { InvoiceTotals, OcrResult, Expected, ExpectedLine } from './ocr-core';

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

// Local Bun server: extract text via pdftotext/tesseract, then analyse (core).
export async function analyzeInvoice(pdfPath: string, expected: Expected): Promise<OcrResult> {
  let text: string;
  try {
    text = await extractText(pdfPath);
  } catch (e) {
    return extractionFailed(expected.totalHt, (e as Error).message);
  }
  return analyzeText(text, expected);
}
