ALTER TABLE "HubSpotUnitInvoice"
ADD COLUMN "invoiceLines" JSONB;

ALTER TABLE "HubSpotSovInvoice"
ADD COLUMN "invoiceLines" JSONB;

ALTER TABLE "EmailLog"
ADD COLUMN "fromAddress" TEXT,
ADD COLUMN "invoiceDeliveryId" TEXT;

ALTER TABLE "InvoiceDelivery"
ADD COLUMN "senderAddress" TEXT,
ADD COLUMN "providerMessageId" TEXT;

CREATE INDEX "EmailLog_invoiceDeliveryId_createdAt_idx"
ON "EmailLog"("invoiceDeliveryId", "createdAt");

ALTER TABLE "EmailLog"
ADD CONSTRAINT "EmailLog_invoiceDeliveryId_fkey"
FOREIGN KEY ("invoiceDeliveryId") REFERENCES "InvoiceDelivery"("id")
ON DELETE SET NULL ON UPDATE CASCADE;
