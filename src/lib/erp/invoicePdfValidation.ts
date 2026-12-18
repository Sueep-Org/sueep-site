import { PDFDocument } from "pdf-lib";

export async function validateInvoicePdf(pdf: Buffer): Promise<{ pdf: Buffer; error: null } | { pdf: null; error: string }> {
  if (pdf.subarray(0, 5).toString("ascii") !== "%PDF-") return { pdf: null, error: "The invoice file is not a PDF." };
  try {
    const document = await PDFDocument.load(pdf, { throwOnInvalidObject: true });
    if (!document.getPageCount()) return { pdf: null, error: "The invoice PDF has no pages." };
    return { pdf, error: null };
  } catch {
    return { pdf: null, error: "The invoice PDF is damaged or unreadable." };
  }
}
