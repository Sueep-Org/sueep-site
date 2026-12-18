import { NextResponse } from "next/server";
import { getErpAuth, canApproveInvoices } from "@/lib/erpAuth";
import { confirmInvoiceDeliveryNotAccepted, reconcileInvoiceDelivery } from "@/lib/erp/invoiceDelivery";

type Ctx = { params: Promise<{ id: string }> };

/** Verifies an existing Resend message and marks its invoice delivered; never sends email. */
export async function POST(req: Request, ctx: Ctx) {
  const auth = await getErpAuth();
  if (!auth || !canApproveInvoices(auth.role)) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

  const body = await req.json().catch(() => null);
  const { id } = await ctx.params;
  if (body?.action === "confirm_not_accepted") {
    if (body.confirmedNotAccepted !== true) {
      return NextResponse.json({ error: "Confirm that Resend did not accept the invoice before unlocking a retry." }, { status: 400 });
    }
    const result = await confirmInvoiceDeliveryNotAccepted(id, auth.email);
    return "error" in result ? NextResponse.json(result, { status: 400 }) : NextResponse.json(result);
  }
  if (!body || typeof body.providerMessageId !== "string") {
    return NextResponse.json({ error: "A Resend message ID is required." }, { status: 400 });
  }
  const result = await reconcileInvoiceDelivery(id, body.providerMessageId, auth.email);
  return "error" in result
    ? NextResponse.json(result, { status: 400 })
    : NextResponse.json(result);
}
