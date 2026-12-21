import { NextResponse } from "next/server";
import { getErpAuth, canApproveInvoices } from "@/lib/erpAuth";
import { prepareMonthDraft } from "@/lib/erp/janitorialInvoiceDrafts";
import { prepareItemDraft } from "@/lib/erp/itemInvoiceDrafts";
import { prepareQboDraft } from "@/lib/erp/qboInvoiceDrafts";

export async function POST(req: Request) {
  const auth = await getErpAuth();
  if (!auth || !canApproveInvoices(auth.role)) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  const body = (await req.json().catch(() => null)) as { kind?: unknown; rowId?: unknown } | null;
  if (!["month", "items", "qbo"].includes(String(body?.kind)) || typeof body?.rowId !== "string" || !body.rowId.trim()) {
    return NextResponse.json({ error: "Choose a valid invoice draft." }, { status: 400 });
  }
  const result = body.kind === "qbo"
    ? await prepareQboDraft(body.rowId, auth.email)
    : body.kind === "items"
      ? await prepareItemDraft(body.rowId)
      : await prepareMonthDraft(body.rowId);
  return "error" in result ? NextResponse.json(result, { status: 400 }) : NextResponse.json(result);
}
