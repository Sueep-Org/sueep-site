import { NextResponse } from "next/server";
import { getErpAuth, canApproveInvoices } from "@/lib/erpAuth";
import { releaseBillableClaimBatch } from "@/lib/erp/billableItemClaims";

type Ctx = { params: Promise<{ batchId: string }> };

export async function POST(req: Request, ctx: Ctx) {
  const auth = await getErpAuth();
  if (!auth || !canApproveInvoices(auth.role)) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

  const body = (await req.json().catch(() => null)) as {
    reason?: unknown;
    disposition?: unknown;
  } | null;
  const reason = typeof body?.reason === "string" ? body.reason.trim().slice(0, 500) : "";
  const disposition = body?.disposition;
  if (reason.length < 12) return NextResponse.json({ error: "Explain what you checked before releasing this reservation." }, { status: 400 });
  if (disposition !== "NEVER_CREATED" && disposition !== "VOIDED_OR_DELETED") {
    return NextResponse.json({ error: "Confirm the provider invoice was never created, or was voided/deleted." }, { status: 400 });
  }

  const { batchId } = await ctx.params;
  const result = await releaseBillableClaimBatch({ batchId, email: auth.email, reason, disposition });
  return "error" in result ? NextResponse.json(result, { status: 400 }) : NextResponse.json(result);
}
