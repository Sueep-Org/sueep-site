import { NextResponse } from "next/server";
import { getErpAuth, canApproveInvoices } from "@/lib/erpAuth";
import { monthDraftReviewPdf } from "@/lib/erp/janitorialInvoiceDrafts";
import { itemDraftReviewPdf } from "@/lib/erp/itemInvoiceDrafts";
import { qboDraftReviewPdf } from "@/lib/erp/qboInvoiceDrafts";

export async function GET(req: Request) {
  const auth = await getErpAuth();
  if (!auth || !canApproveInvoices(auth.role)) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  const url = new URL(req.url);
  const kind = url.searchParams.get("kind");
  const rowId = url.searchParams.get("rowId");
  if (!rowId || !["month", "items", "qbo"].includes(kind ?? "")) return NextResponse.json({ error: "Invoice draft not found." }, { status: 404 });
  const result = kind === "qbo"
    ? await qboDraftReviewPdf(rowId)
    : kind === "items"
      ? await itemDraftReviewPdf(rowId)
      : await monthDraftReviewPdf(rowId);
  if ("error" in result) return NextResponse.json(result, { status: 409 });
  return new NextResponse(new Uint8Array(result.pdf), {
    headers: {
      "content-type": "application/pdf",
      "content-disposition": 'inline; filename="invoice.pdf"',
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    },
  });
}
