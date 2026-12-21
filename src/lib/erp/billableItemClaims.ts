import { randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";

export type BillableClaimProvider = "HUBSPOT" | "QUICKBOOKS";
export type BillableClaimStatus = "CLAIMED" | "DRAFT" | "RECONCILIATION_REQUIRED" | "COMPLETED" | "RELEASED";

export type BillableClaimGroup = {
  type: "BUILDING" | "PROJECT";
  id: string;
  name: string;
};

function isUniqueConflict(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002";
}

/**
 * Claims every source item in a group in one transaction. The database's
 * partial unique index is the concurrency boundary; application prechecks
 * only improve the message and are not relied upon for safety.
 */
export async function claimBillableItems(input: {
  keys: string[];
  environment: "sandbox" | "production";
  provider: BillableClaimProvider;
  group: BillableClaimGroup;
  createdByEmail: string;
}): Promise<{ batchId: string } | { error: string }> {
  const keys = [...new Set(input.keys)];
  if (!keys.length) return { error: "No billable work was selected." };
  const batchId = randomUUID();

  try {
    await prisma.$transaction(async (tx) => {
      await tx.billableItemClaim.createMany({
        data: keys.map((sourceItemKey) => ({
          batchId,
          sourceItemKey,
          environment: input.environment,
          provider: input.provider,
          status: "CLAIMED",
          groupType: input.group.type,
          groupId: input.group.id,
          title: input.group.name,
          createdByEmail: input.createdByEmail,
        })),
      });
    });
    return { batchId };
  } catch (error) {
    if (isUniqueConflict(error)) {
      return { error: "Some selected work is already reserved by another invoice draft or needs reconciliation." };
    }
    throw error;
  }
}

export async function updateBillableClaims(
  batchId: string,
  status: BillableClaimStatus,
  extra: {
    reason?: string | null;
    hubspotInvoiceId?: string | null;
    qboInvoiceId?: string | null;
    qboInvoiceDraftId?: string | null;
    itemInvoiceDraftId?: string | null;
  } = {},
): Promise<void> {
  await prisma.billableItemClaim.updateMany({
    where: { batchId, status: { in: ["CLAIMED", "DRAFT", "RECONCILIATION_REQUIRED"] } },
    data: { status, ...extra },
  });
}

export async function activeBillableItemClaims(sourceItemKeys?: string[], environments: ("sandbox" | "production")[] = ["production"]) {
  return prisma.billableItemClaim.findMany({
    where: {
      status: { in: ["CLAIMED", "DRAFT", "RECONCILIATION_REQUIRED"] },
      environment: { in: environments },
      ...(sourceItemKeys ? { sourceItemKey: { in: sourceItemKeys } } : {}),
    },
    select: {
      batchId: true,
      sourceItemKey: true,
      status: true,
      provider: true,
      environment: true,
      createdAt: true,
      reason: true,
      groupType: true,
      groupId: true,
      title: true,
      hubspotInvoiceId: true,
      qboInvoiceId: true,
      qboInvoiceDraftId: true,
    },
  });
}

export async function releaseBillableClaimBatch(input: {
  batchId: string;
  email: string;
  reason: string;
  disposition: "NEVER_CREATED" | "VOIDED_OR_DELETED";
}): Promise<{ ok: true } | { error: string }> {
  const claims = await prisma.billableItemClaim.findMany({
    where: { batchId: input.batchId, status: { in: ["CLAIMED", "DRAFT", "RECONCILIATION_REQUIRED"] } },
    select: { id: true, status: true, createdAt: true, hubspotInvoiceId: true, qboInvoiceId: true, qboInvoiceDraftId: true },
  });
  if (!claims.length) return { error: "This reservation is no longer active." };
  if (claims.some((claim) => claim.status === "DRAFT" || claim.qboInvoiceDraftId)) {
    return { error: "This work belongs to a waiting invoice draft. Discard that draft through Ready to Send instead." };
  }
  if (claims.some((claim) => claim.status === "CLAIMED" && Date.now() - claim.createdAt.getTime() < 15 * 60_000)) {
    return { error: "This reservation is still recent. Wait at least 15 minutes, then verify the provider before recovery." };
  }
  const providerInvoiceExists = claims.some((claim) => claim.hubspotInvoiceId || claim.qboInvoiceId);
  if (providerInvoiceExists && input.disposition !== "VOIDED_OR_DELETED") {
    return { error: "A provider invoice ID is recorded. Confirm that invoice was voided or deleted before releasing the work." };
  }
  if (!providerInvoiceExists && input.disposition !== "NEVER_CREATED") {
    return { error: "No provider invoice ID is recorded. Confirm the provider did not create an invoice." };
  }

  const updated = await prisma.billableItemClaim.updateMany({
    where: {
      batchId: input.batchId,
      status: { in: ["CLAIMED", "RECONCILIATION_REQUIRED"] },
    },
    data: {
      status: "RELEASED",
      reason: `Manually released by ${input.email} after confirming ${input.disposition === "NEVER_CREATED" ? "no provider invoice exists" : "the provider invoice was voided or deleted"}: ${input.reason}`,
    },
  });
  if (updated.count !== claims.length) return { error: "The reservation changed while recovery was being recorded. Refresh and review its status." };
  return { ok: true };
}
