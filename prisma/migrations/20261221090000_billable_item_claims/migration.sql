CREATE TABLE "BillableItemClaim" (
    "id" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "batchId" TEXT NOT NULL,
    "sourceItemKey" TEXT NOT NULL,
    "environment" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "groupType" TEXT NOT NULL,
    "groupId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "createdByEmail" TEXT,
    "reason" TEXT,
    "hubspotInvoiceId" TEXT,
    "qboInvoiceId" TEXT,
    "qboInvoiceDraftId" TEXT,
    "itemInvoiceDraftId" TEXT,

    CONSTRAINT "BillableItemClaim_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "BillableItemClaim_qboInvoiceDraftId_fkey"
      FOREIGN KEY ("qboInvoiceDraftId") REFERENCES "QboInvoiceDraft"("id")
      ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "BillableItemClaim_itemInvoiceDraftId_fkey"
      FOREIGN KEY ("itemInvoiceDraftId") REFERENCES "ItemInvoiceDraft"("id")
      ON DELETE SET NULL ON UPDATE CASCADE
);

CREATE INDEX "BillableItemClaim_batchId_idx" ON "BillableItemClaim"("batchId");
CREATE INDEX "BillableItemClaim_status_createdAt_idx" ON "BillableItemClaim"("status", "createdAt");
CREATE INDEX "BillableItemClaim_sourceItemKey_idx" ON "BillableItemClaim"("sourceItemKey");
CREATE INDEX "BillableItemClaim_environment_status_idx" ON "BillableItemClaim"("environment", "status");
CREATE UNIQUE INDEX "BillableItemClaim_one_active_per_source_key_environment"
  ON "BillableItemClaim"("sourceItemKey", "environment")
  WHERE "status" IN ('CLAIMED', 'DRAFT', 'RECONCILIATION_REQUIRED');

ALTER TABLE "QboInvoiceDraft"
ADD COLUMN "reconciliationReason" TEXT,
ADD COLUMN "reconciledAt" TIMESTAMP(3),
ADD COLUMN "reconciledByEmail" TEXT,
ADD COLUMN "pdfVerifiedAt" TIMESTAMP(3),
ADD COLUMN "clientCompanyId" TEXT;

ALTER TABLE "HubSpotContractInvoice"
ADD COLUMN "pdfVerifiedAt" TIMESTAMP(3),
ADD COLUMN "pdfPreparationStartedAt" TIMESTAMP(3);
ALTER TABLE "ItemInvoiceDraft" ADD COLUMN "pdfVerifiedAt" TIMESTAMP(3);
ALTER TABLE "InvoiceDelivery" ADD COLUMN "qboCustomerId" TEXT;

-- Protect items already present on a waiting QuickBooks draft before this
-- claim table existed. Keep the oldest claim as the recovery anchor if the
-- earlier implementation already made duplicate waiting drafts.
INSERT INTO "BillableItemClaim" (
    "id", "createdAt", "updatedAt", "batchId", "sourceItemKey", "environment",
    "provider", "status", "groupType", "groupId", "title", "createdByEmail", "qboInvoiceDraftId"
)
SELECT DISTINCT ON (line->>'itemKey', d."environment")
    'legacy-' || md5(d."id" || ':' || (line->>'itemKey')),
    d."createdAt",
    CURRENT_TIMESTAMP,
    'legacy-' || d."id",
    line->>'itemKey',
    d."environment",
    'QUICKBOOKS',
    'DRAFT',
    d."groupType",
    d."groupId",
    d."title",
    d."createdByEmail",
    d."id"
FROM "QboInvoiceDraft" d
CROSS JOIN LATERAL jsonb_array_elements(d."lines") AS line
WHERE d."kind" = 'ITEMS'
  AND d."status" = 'DRAFT'
  AND line->>'itemKey' IS NOT NULL
ORDER BY line->>'itemKey', d."environment", d."createdAt", d."id";
