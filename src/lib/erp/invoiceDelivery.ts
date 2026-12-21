/**
 * Getting an approved invoice to the client (DEALS_BILLING_PLAN Phase 4).
 *
 * Runs right after Approve. Where it goes comes from invoiceDestination.ts
 * (project override, building override, client company):
 * - Email or RealPage email inbox with a Send to: emailed from the configured
 *   invoice sender with a PDF attached and logged against its delivery.
 * - Procore, Coupa, vendor portal: Needs upload, with the portal link and
 *   the numbers to type.
 * - Anything else (no Send to, method Other, daily email limit reached, send
 *   failed): Needs sending, with the reason.
 * Each invoice gets one InvoiceDelivery row; concurrent sends are atomically
 * claimed, and uncertain provider outcomes remain locked for reconciliation.
 *
 * Invoices the ERP made in QuickBooks (ERP_QBO_INVOICING_PLAN.md Phase 4)
 * go the same way, with QuickBooks' PDF attached. A sandbox (local dev)
 * Approve only emails the approver a test copy (emailSandboxTest).
 */
import { prisma } from "@/lib/prisma";
import { buildInvoiceSentBackEmail, EmailSendError, escapeHtml, getResendEmail, sendEmail, sendEmailWithResult } from "@/lib/email";
import { DAILY_EMAIL_LIMIT, loadEmailQuota } from "./emailQuota";
import { centsToDollars } from "./money";
import { BILLING_METHOD_LABELS, PORTAL_METHODS, type BillingMethod } from "./clientCompanies";
import { loadBuildingInvoiceDestination, loadProjectInvoiceDestination, withDraftRecipients, type DraftRecipients, type InvoiceDestination } from "./invoiceDestination";
import { qboGet, qboGetPdf } from "./qboClient";
import { namesByEmail } from "./janitorialQualityChecks";
import { PORTAL_PICKABLE, isPortalStatus, type PortalStatus } from "./portalStatus";
import { fetchInvoiceSnapshot } from "@/lib/hubspot/invoiceDrafts";
import { invoiceEmailSubject, invoiceLinesMatch, invoiceNumbersMatch, invoiceSenderConfig, invoiceTotalMatches, matchesInvoiceProviderMessage, qboInvoiceLinesMatch } from "./invoiceDeliveryChecks";
import { validateInvoicePdf } from "./invoicePdfValidation";
import { fetchLineItemsByIds, listAssociatedLineItemIds } from "@/lib/hubspot/invoices";

export type DeliveryPlan =
  | { kind: "EMAIL"; to: string[]; cc: string[] }
  | { kind: "UPLOAD"; method: BillingMethod; portalUrl: string | null }
  | { kind: "MANUAL"; reason: string };

function invoiceSender(): { from: string; replyTo: string } | { error: string } {
  return invoiceSenderConfig(process.env.INVOICE_RESEND_FROM, process.env.INVOICE_REPLY_TO);
}

export function planDelivery(d: InvoiceDestination | null): DeliveryPlan {
  const method = d?.method.value ?? null;
  const to = d?.sendTo.value ?? [];
  const toAddresses = new Set(to.map((address) => address.trim().toLowerCase()));
  const cc = (d?.cc.value ?? []).filter((address) => !toAddresses.has(address.trim().toLowerCase()));
  if (method && (PORTAL_METHODS as readonly string[]).includes(method)) return { kind: "UPLOAD", method, portalUrl: d?.portalUrl.value ?? null };
  if (method === "OTHER") return { kind: "MANUAL", reason: "Billing method is Other" };
  if (!to.length) return { kind: "MANUAL", reason: method ? "No Send to address" : "No billing method or Send to set" };
  return { kind: "EMAIL", to, cc };
}

/** One line for the Approve confirm box. */
export function describePlan(p: DeliveryPlan): string {
  if (p.kind === "EMAIL") return `Emails it to ${p.to.join(", ")}${p.cc.length ? `, cc ${p.cc.join(", ")}` : ""}.`;
  if (p.kind === "UPLOAD") return `Goes on Needs upload (${BILLING_METHOD_LABELS[p.method]}).`;
  return `Goes on Needs sending: ${p.reason}.`;
}

export type InvoiceForDelivery = {
  /** Recipients set on the draft, which replace the billing settings' Send to and cc */
  recipients?: DraftRecipients | null;
  /** One of these two is set */
  hubspotInvoiceId: string | null;
  qboInvoiceId?: string | null;
  qboCustomerId?: string | null;
  number: string | null;
  title: string;
  totalCents: number;
  dueDate: string | null;
  viewUrl: string | null;
  pdfUrl: string | null;
  lines: { name: string; description: string; amountCents: number }[];
  destType: "BUILDING" | "PROJECT";
  destId: string;
  link: string;
};

async function loadDestination(destType: string, destId: string) {
  return destType === "PROJECT" ? loadProjectInvoiceDestination(destId) : loadBuildingInvoiceDestination(destId);
}

/** HubSpot's PDF, which can take a moment to exist after opening. Null if it can't be had. */
async function fetchPdf(url: string | null): Promise<{ pdf: Buffer | null; error: string }> {
  if (!url) return { pdf: null, error: "No invoice PDF URL is available." };
  let lastError = "HubSpot did not return a valid PDF.";
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch(url);
      const type = res.headers.get("content-type") ?? "";
      if (!res.ok) {
        lastError = `HubSpot returned HTTP ${res.status} for the invoice PDF.`;
      } else if (!type.toLowerCase().includes("pdf")) {
        lastError = "HubSpot returned a non-PDF file for the invoice.";
      } else {
        const pdf = Buffer.from(await res.arrayBuffer());
        const checked = await validateInvoicePdf(pdf);
        if (checked.pdf) return { pdf: checked.pdf, error: "" };
        lastError = checked.error;
      }
    } catch {
      lastError = "Could not retrieve the HubSpot invoice PDF. Check HubSpot access and try again.";
    }
    if (attempt < 2) await new Promise((r) => setTimeout(r, 2000));
  }
  return { pdf: null, error: lastError };
}

export function invoiceEmailHtml(inv: InvoiceForDelivery, hasPdf: boolean): string {
  const rows = inv.lines
    .map(
      (l) =>
        `<tr><td style="padding:6px 8px;border-bottom:1px solid #eee">${escapeHtml(l.name)}<div style="color:#6b7280;font-size:12px">${escapeHtml(l.description)}</div></td>` +
        `<td style="padding:6px 8px;border-bottom:1px solid #eee;text-align:right;white-space:nowrap">${centsToDollars(l.amountCents)}</td></tr>`,
    )
    .join("");
  return [
    `<p>Hello,</p>`,
    hasPdf
      ? `<p>Please find attached the invoice for the completed services at <strong>${escapeHtml(inv.title)}</strong>.</p>`
      : `<p>Invoice preview for the completed services at <strong>${escapeHtml(inv.title)}</strong>.</p>`,
    `<p>The invoice includes a detailed breakdown of the services performed, units, work dates, and applicable charges.</p>`,
    `<table style="border-collapse:collapse;width:100%;font-size:14px">${rows}<tr><td style="padding:8px;font-weight:bold">Total</td><td style="padding:8px;text-align:right;font-weight:bold">${centsToDollars(inv.totalCents)}</td></tr></table>`,
    inv.viewUrl
      ? `<p style="margin:20px 0"><a href="${escapeHtml(inv.viewUrl)}" style="background:#E73C6E;color:#fff;padding:10px 18px;border-radius:6px;text-decoration:none;display:inline-block">View and pay invoice</a></p>`
      : "",
    hasPdf ? `<p>The invoice PDF is attached.</p>` : "",
    `<p>Please let us know if you have any questions.</p>`,
    `<p>Thank you,<br>Sueep Accounting</p>`,
  ].join("");
}

/** The PDF fetched from the exact provider invoice record, not a stale caller-supplied link. */
async function invoicePdf(inv: InvoiceForDelivery): Promise<{ pdf: Buffer | null; error: string }> {
  if (inv.qboInvoiceId) {
    try {
      const { Invoice: record } = await qboGet<{
        Invoice?: {
          DocNumber?: string;
          TotalAmt?: number;
          CustomerRef?: { value?: string | null };
          Line?: { Description?: string | null; Amount?: number | null; SalesItemLineDetail?: { Qty?: number | null } }[];
        };
      }>(`/invoice/${encodeURIComponent(inv.qboInvoiceId)}`);
      if (!record || !invoiceNumbersMatch(inv.number, record.DocNumber ?? null)) {
        return { pdf: null, error: "The QuickBooks invoice number does not match the approved invoice. Review the invoice before sending." };
      }
      if (inv.qboCustomerId && record.CustomerRef?.value !== inv.qboCustomerId) {
        return { pdf: null, error: "The QuickBooks invoice customer does not match the approved customer. Review the invoice before sending." };
      }
      if (!invoiceTotalMatches(inv.totalCents, record.TotalAmt)) {
        return { pdf: null, error: "The QuickBooks invoice total does not match the approved total. Review the invoice before sending." };
      }
      if (!qboInvoiceLinesMatch(inv.lines, record.Line)) {
        return { pdf: null, error: "The QuickBooks invoice lines do not match the approved line items. Review the invoice before sending." };
      }
      const pdf = await qboGetPdf(`/invoice/${encodeURIComponent(inv.qboInvoiceId)}/pdf`);
      const checked = await validateInvoicePdf(pdf);
      return { pdf: checked.pdf, error: checked.error ?? "" };
    } catch {
      return { pdf: null, error: "QuickBooks could not provide this invoice's PDF. Check invoice access and try again." };
    }
  }
  if (!inv.hubspotInvoiceId) return { pdf: null, error: "No HubSpot invoice ID is available to verify the PDF." };
  try {
    const snapshot = await fetchInvoiceSnapshot(inv.hubspotInvoiceId);
    if (!invoiceNumbersMatch(inv.number, snapshot.number)) {
      return { pdf: null, error: "The HubSpot invoice number does not match the approved invoice. Review the invoice before sending." };
    }
    if (!invoiceTotalMatches(inv.totalCents, snapshot.totalCents == null ? null : snapshot.totalCents / 100)) {
      return { pdf: null, error: "The HubSpot invoice total does not match the approved total. Review the invoice before sending." };
    }
    const lineIds = await listAssociatedLineItemIds(inv.hubspotInvoiceId);
    const lineItems = await fetchLineItemsByIds(lineIds);
    if (
      !invoiceLinesMatch(
        inv.lines,
        lineItems.map((line) => ({
          name: line.properties.name,
          description: line.properties.description,
          amount: line.properties.amount,
          quantity: line.properties.quantity,
        })),
      )
    ) {
      return { pdf: null, error: "The HubSpot invoice lines do not match the approved line items. Review the invoice before sending." };
    }
    return fetchPdf(snapshot.pdfUrl);
  } catch {
    return { pdf: null, error: "Could not verify the HubSpot invoice details. Check HubSpot access and try again." };
  }
}

/** Fetches the exact provider invoice PDF after validating its saved invoice snapshot. */
export async function invoicePdfForReview(inv: InvoiceForDelivery): Promise<{ pdf: Buffer | null; error: string }> {
  return invoicePdf(inv);
}

/** Emails one invoice if the plan says email; missing PDFs fail closed. */
async function emailInvoice(
  inv: InvoiceForDelivery,
  plan: Extract<DeliveryPlan, { kind: "EMAIL" }>,
  replyTo: string,
  test?: { banner: string },
  sender?: string,
  deliveryId?: string,
  sentBy?: string,
): Promise<{ error: string | null; providerId: string | null; outcomeUncertain: boolean; sentTo: string[]; cc: string[] }> {
  if (!inv.number?.trim()) return { error: "Sending is blocked because the invoice number is missing.", providerId: null, outcomeUncertain: false, sentTo: [], cc: [] };
  if (!inv.title.trim()) return { error: "Sending is blocked because the property or project name is missing.", providerId: null, outcomeUncertain: false, sentTo: [], cc: [] };
  let quota;
  try {
    quota = await loadEmailQuota();
  } catch (error) {
    return {
      error: `Could not check the email limit: ${error instanceof Error ? error.message : String(error)}`.slice(0, 300),
      providerId: null,
      outcomeUncertain: false,
      sentTo: [],
      cc: [],
    };
  }
  if (quota.used + plan.to.length + plan.cc.length > DAILY_EMAIL_LIMIT) return { error: "Daily email limit reached. Email again after it resets.", providerId: null, outcomeUncertain: false, sentTo: [], cc: [] };
  const { pdf, error: pdfError } = await invoicePdf(inv);
  if (!pdf) return { error: `Sending is blocked: ${pdfError}`, providerId: null, outcomeUncertain: false, sentTo: [], cc: [] };
  try {
    const result = await sendEmailWithResult({
      type: test ? "INVOICE_PREVIEW" : "INVOICE_TO_CLIENT",
      to: plan.to,
      cc: plan.cc,
      replyTo,
      subject: invoiceEmailSubject(inv.number, inv.title, !!test),
      html: (test?.banner ?? "") + invoiceEmailHtml(inv, true),
      attachments: [{ filename: `Sueep invoice ${inv.number ?? inv.qboInvoiceId ?? inv.hubspotInvoiceId}.pdf`, content: pdf, mimeType: "application/pdf" }],
      link: inv.link,
      sentBy: sentBy ?? replyTo,
      from: sender,
      invoiceDeliveryId: deliveryId,
      keepAttachments: !test,
    });
    if (result.status === "SENT") {
      return {
        error: null,
        providerId: result.providerId,
        outcomeUncertain: false,
        sentTo: result.to,
        cc: result.cc,
      };
    }
    if (result.status === "SKIPPED") return { error: "Email isn't set up on this server, so it wasn't sent.", providerId: null, outcomeUncertain: false, sentTo: [], cc: [] };
    return { error: result.status === "OFF" ? "Invoice emails are turned off." : "No one to send it to.", providerId: null, outcomeUncertain: false, sentTo: [], cc: [] };
  } catch (e) {
    return {
      error: `Email failed: ${e instanceof Error ? e.message : String(e)}`.slice(0, 300),
      providerId: null,
      outcomeUncertain: e instanceof EmailSendError && e.outcomeUncertain,
      sentTo: [],
      cc: [],
    };
  }
}

export async function sendInvoiceDelivery(
  deliveryId: string,
  inv: InvoiceForDelivery,
  plan: Extract<DeliveryPlan, { kind: "EMAIL" }>,
  sentBy: string,
): Promise<{ ok: boolean; note: string }> {
  const sender = invoiceSender();
  if ("error" in sender) return { ok: false, note: sender.error };
  const claimed = await prisma.invoiceDelivery.updateMany({
    where: { id: deliveryId, status: "NEEDS_SENDING" },
    data: {
      status: "SENDING",
      reason: "Email delivery is in progress.",
      sentTo: plan.to,
      cc: plan.cc,
      senderAddress: sender.from,
    },
  });
  if (claimed.count !== 1) {
    const current = await prisma.invoiceDelivery.findUnique({ where: { id: deliveryId }, select: { status: true, reason: true, sentTo: true } });
    if (current?.status === "EMAILED" || current?.status === "DONE") return { ok: true, note: "This invoice has already been sent." };
    if (current?.status === "SENDING") return { ok: false, note: "An email attempt is already in progress or needs delivery-status reconciliation." };
    return { ok: false, note: current?.reason ?? "This invoice is not ready to send." };
  }

  const result = await emailInvoice(inv, plan, sender.replyTo, undefined, sender.from, deliveryId, sentBy);
  if (result.outcomeUncertain) {
    const reason = `${result.error} Provider acceptance could not be confirmed; do not retry until Resend is checked.`;
    await prisma.invoiceDelivery.updateMany({ where: { id: deliveryId, status: "SENDING" }, data: { reason, senderAddress: sender.from } });
    return { ok: false, note: reason };
  }
  if (result.error) {
    await prisma.invoiceDelivery.updateMany({
      where: { id: deliveryId, status: "SENDING" },
      data: { status: "NEEDS_SENDING", reason: result.error, senderAddress: sender.from },
    });
    return { ok: false, note: result.error };
  }

  const sent = await prisma.invoiceDelivery.updateMany({
    where: { id: deliveryId, status: "SENDING" },
    data: {
      status: "EMAILED",
      reason: null,
      senderAddress: sender.from,
      providerMessageId: result.providerId,
      emailedAt: new Date(),
      sentTo: result.sentTo,
      cc: result.cc,
    },
  });
  if (sent.count !== 1) return { ok: false, note: "The provider accepted the email, but delivery status needs reconciliation before retrying." };
  return { ok: true, note: `Emailed to ${plan.to.join(", ")}.` };
}

/** Right after Approve. Delivery problems remain on Needs sending; approval is not repeated. */
export async function deliverApprovedInvoice(inv: InvoiceForDelivery, approverEmail: string): Promise<string> {
  let dest: InvoiceDestination | null = null;
  let destinationError: string | null = null;
  try {
    dest = withDraftRecipients(await loadDestination(inv.destType, inv.destId), inv.recipients);
  } catch (error) {
    destinationError = error instanceof Error ? error.message : String(error);
  }
  const plan: DeliveryPlan = destinationError
    ? { kind: "MANUAL", reason: `Could not load invoice destination: ${destinationError}` }
    : planDelivery(dest);
  const base = {
    invoiceNumber: inv.number,
    qboCustomerId: inv.qboCustomerId ?? null,
    title: inv.title,
    totalCents: inv.totalCents,
    destType: inv.destType,
    destId: inv.destId,
    link: inv.link,
    clientCompanyId: dest?.company?.id ?? null,
    clientName: dest?.company?.name ?? null,
    method: dest?.method.value ?? null,
    portalUrl: dest?.portalUrl.value ?? null,
    viewUrl: inv.viewUrl,
    pdfUrl: inv.pdfUrl,
    approvedByEmail: approverEmail,
    lines: inv.lines,
    dueDate: inv.dueDate ? new Date(inv.dueDate) : null,
  };
  const initial = plan.kind === "UPLOAD"
    ? { status: "NEEDS_UPLOAD", reason: `Upload to ${BILLING_METHOD_LABELS[plan.method]}`, sentTo: [], cc: [] }
    : plan.kind === "EMAIL"
      ? { status: "NEEDS_SENDING", reason: "Ready to send.", sentTo: plan.to, cc: plan.cc }
      : { status: "NEEDS_SENDING", reason: plan.reason, sentTo: [], cc: [] };
  const row = await prisma.invoiceDelivery.upsert({
    where: inv.qboInvoiceId ? { qboInvoiceId: inv.qboInvoiceId } : { hubspotInvoiceId: inv.hubspotInvoiceId! },
    create: {
      hubspotInvoiceId: inv.hubspotInvoiceId,
      qboInvoiceId: inv.qboInvoiceId ?? null,
      ...base,
      ...initial,
    },
    update: {},
  });
  if (row.status === "EMAILED" || row.status === "DONE") return `Already sent to ${row.sentTo.join(", ")}.`;
  if (row.status === "SENDING") return "Email delivery is in progress or needs delivery-status reconciliation.";
  if (plan.kind === "UPLOAD") return `On Needs upload (${initial.reason}).`;
  if (plan.kind === "MANUAL") return `On Needs sending: ${plan.reason}`;
  const attempt = await sendInvoiceDelivery(row.id, inv, plan, approverEmail);
  return attempt.ok ? attempt.note : `On Needs sending: ${attempt.note}`;
}

/**
 * Sandbox Approve: emails only the approver what the client would get, with
 * the sandbox PDF, and says where the real one would go. No delivery row,
 * so nothing lands on the live Needs sending list.
 */
export async function emailSandboxTest(inv: InvoiceForDelivery, approverEmail: string): Promise<string> {
  const dest = withDraftRecipients(await loadDestination(inv.destType, inv.destId).catch(() => null), inv.recipients);
  const sender = invoiceSender();
  if ("error" in sender) return `Sandbox invoice created, but test email not sent: ${sender.error}`;
  const banner =
    `<div style="background:#e0f2fe;border:1px solid #7dd3fc;border-radius:6px;padding:10px 12px;margin-bottom:16px;font-size:13px;color:#0c4a6e">` +
    `<strong>Sandbox test.</strong> Made in the QuickBooks sandbox company and sent only to you. On the live site: ${escapeHtml(describePlan(planDelivery(dest)))}</div>`;
  const result = await emailInvoice(inv, { kind: "EMAIL", to: [approverEmail], cc: [] }, sender.replyTo, { banner }, sender.from, undefined, approverEmail);
  return result.error ? `Test email not sent: ${result.error}` : `Test copy emailed to you.`;
}

/** Email again after fixing the address (or the next day, past the limit). */
export async function emailAgain(deliveryId: string, email: string, lines: InvoiceForDelivery["lines"], dueDate: string | null): Promise<{ ok: true; note: string } | { error: string }> {
  const d = await prisma.invoiceDelivery.findUnique({ where: { id: deliveryId } });
  if (!d) return { error: "Not found." };
  if (d.status === "EMAILED" || d.status === "DONE") return { error: "This one is already sent." };
  if (d.status !== "NEEDS_SENDING") return { error: "This invoice is not ready for retry. Check its delivery status first." };
  const dest = await loadDestination(d.destType, d.destId);
  const plan = planDelivery(dest);
  if (plan.kind !== "EMAIL") return { error: plan.kind === "UPLOAD" ? "This client uses a portal. Upload it, then Mark done." : `${plan.reason}. Fix it on the company, building or project first.` };
  const inv: InvoiceForDelivery = {
    hubspotInvoiceId: d.hubspotInvoiceId,
    qboInvoiceId: d.qboInvoiceId,
    qboCustomerId: d.qboCustomerId,
    number: d.invoiceNumber,
    title: d.title,
    totalCents: d.totalCents,
    dueDate,
    viewUrl: d.viewUrl,
    pdfUrl: d.pdfUrl,
    lines,
    destType: d.destType === "PROJECT" ? "PROJECT" : "BUILDING",
    destId: d.destId,
    link: d.link ?? "/erp/ready-to-send",
  };
  const result = await sendInvoiceDelivery(d.id, inv, plan, email);
  if (result.ok) return { ok: true, note: result.note };
  return { error: result.note };
}

/** Confirms an existing Resend message matches this invoice; it never sends or retries. */
export async function reconcileInvoiceDelivery(
  deliveryId: string,
  providerMessageId: string,
  email: string,
): Promise<{ ok: true } | { error: string }> {
  const messageId = providerMessageId.trim();
  if (!messageId || messageId.length > 255 || /\s/.test(messageId)) return { error: "Enter a valid Resend message ID." };

  const delivery = await prisma.invoiceDelivery.findUnique({
    where: { id: deliveryId },
    select: { status: true, senderAddress: true, sentTo: true, cc: true, invoiceNumber: true, title: true },
  });
  if (!delivery) return { error: "Invoice delivery not found." };
  if (delivery.status !== "SENDING") return { error: "This invoice is not awaiting reconciliation." };

  let message;
  try {
    message = await getResendEmail(messageId);
  } catch (error) {
    return { error: error instanceof Error ? error.message : "Could not verify the Resend message." };
  }
  if (
    !matchesInvoiceProviderMessage(message, {
      senderAddress: delivery.senderAddress,
      to: delivery.sentTo,
      cc: delivery.cc,
      replyTo: "accounting@sueep.com",
      subject: invoiceEmailSubject(delivery.invoiceNumber, delivery.title),
    })
  ) {
    return { error: "That Resend message does not match this invoice's sender, recipients, reply-to, and subject. Delivery remains locked." };
  }

  const updated = await prisma.$transaction(async (tx) => {
    const result = await tx.invoiceDelivery.updateMany({
      where: { id: deliveryId, status: "SENDING" },
      data: {
        status: "EMAILED",
        reason: null,
        providerMessageId: message.id,
        emailedAt: new Date(),
      },
    });
    if (result.count !== 1) return false;
    await tx.invoiceDeliveryStatusChange.create({
      data: {
        deliveryId,
        fromStatus: "SENDING",
        toStatus: "EMAILED",
        note: `Resend message ${message.id} verified against this invoice.`,
        byEmail: email,
      },
    });
    return true;
  });
  if (!updated) return { error: "Delivery status changed before reconciliation completed. Refresh and verify its current status." };
  return { ok: true };
}

/** Returns a stuck delivery to the retry queue only after an approver confirms Resend did not accept it. */
export async function confirmInvoiceDeliveryNotAccepted(
  deliveryId: string,
  email: string,
): Promise<{ ok: true } | { error: string }> {
  const updated = await prisma.$transaction(async (tx) => {
    const result = await tx.invoiceDelivery.updateMany({
      where: { id: deliveryId, status: "SENDING" },
      data: {
        status: "NEEDS_SENDING",
        reason: "Accounting confirmed Resend did not accept an email. Retry is available after provider status was checked.",
      },
    });
    if (result.count !== 1) return false;
    await tx.invoiceDeliveryStatusChange.create({
      data: {
        deliveryId,
        fromStatus: "SENDING",
        toStatus: "NEEDS_SENDING",
        note: "Accounting confirmed in Resend that no email was accepted. No automatic retry was made.",
        byEmail: email,
      },
    });
    return true;
  });
  return updated ? { ok: true } : { error: "This invoice is no longer awaiting reconciliation." };
}

export type DeliveryDoneDetails = {
  portalReference: string | null;
  note: string | null;
  proof: { filename: string; mimeType: string; data: Buffer } | null;
};

/** Uploaded to the portal, or sent some other way by hand, with the portal's number, a note and a proof file. */
export async function markDeliveryDone(deliveryId: string, email: string, details: DeliveryDoneDetails): Promise<{ ok: true } | { error: string }> {
  const d = await prisma.invoiceDelivery.findUnique({ where: { id: deliveryId }, select: { status: true } });
  if (!d || (d.status !== "NEEDS_UPLOAD" && d.status !== "NEEDS_SENDING")) return { error: "This one isn't waiting anymore." };
  if (d.status === "NEEDS_UPLOAD" && !details.portalReference && !details.proof) {
    return { error: "Add the portal's number or a screenshot, so there's proof it was uploaded." };
  }
  const uploaded = d.status === "NEEDS_UPLOAD";
  const now = new Date();
  const done = await prisma.$transaction(async (tx) => {
    const { count } = await tx.invoiceDelivery.updateMany({
      where: { id: deliveryId, status: d.status },
      data: {
        status: "DONE",
        doneAs: uploaded ? "UPLOADED" : "SENT",
        doneAt: now,
        doneByEmail: email,
        portalReference: details.portalReference,
        doneNote: details.note,
        ...(uploaded ? { portalStatus: "SUBMITTED", portalStatusAt: now } : {}),
      },
    });
    if (count !== 1) return false;
    if (details.proof) await tx.invoiceDeliveryProof.create({ data: { deliveryId, ...details.proof, uploadedByEmail: email } });
    if (uploaded) {
      await tx.invoiceDeliveryStatusChange.create({
        data: { deliveryId, toStatus: "SUBMITTED", note: details.note, portalReference: details.portalReference, byEmail: email },
      });
    }
    return true;
  });
  return done ? { ok: true } : { error: "This one isn't waiting anymore." };
}

/**
 * Under review, Approved or Sent back, picked on the Invoices page after
 * checking the portal. Sent back needs the reason and emails the uploader,
 * and the invoice goes back on Ready to Send to resubmit.
 */
export async function setPortalStatus(deliveryId: string, email: string, status: unknown, note: string | null): Promise<{ ok: true } | { error: string }> {
  if (!isPortalStatus(status) || !PORTAL_PICKABLE.includes(status)) return { error: "Pick Under review, Approved or Sent back." };
  if (status === "SENT_BACK" && !note) return { error: "Say why the client sent it back." };
  const d = await prisma.invoiceDelivery.findUnique({
    where: { id: deliveryId },
    select: { doneAs: true, portalStatus: true, invoiceNumber: true, title: true, clientName: true, method: true, doneByEmail: true },
  });
  if (!d || d.doneAs !== "UPLOADED") return { error: "Only invoices uploaded to a portal have a portal status." };
  if (d.portalStatus === status) return { ok: true };
  const now = new Date();
  await prisma.$transaction([
    prisma.invoiceDelivery.update({
      where: { id: deliveryId },
      data: { portalStatus: status, portalStatusAt: now, sentBackReason: status === "SENT_BACK" ? note : null },
    }),
    prisma.invoiceDeliveryStatusChange.create({ data: { deliveryId, fromStatus: d.portalStatus, toStatus: status, note, byEmail: email } }),
  ]);

  if (status === "SENT_BACK") {
    const names = await namesByEmail([email]);
    const portal = d.method && d.method in BILLING_METHOD_LABELS ? BILLING_METHOD_LABELS[d.method as BillingMethod] : "the portal";
    const link = "/erp/ready-to-send";
    const invoice = d.invoiceNumber ? `${d.invoiceNumber}, ${d.title}` : d.title;
    await sendEmail({
      type: "INVOICE_SENT_BACK",
      to: d.doneByEmail ?? [],
      link,
      subject: `Sent back in ${portal}: ${invoice}`,
      html: buildInvoiceSentBackEmail({
        invoice,
        client: d.clientName,
        portal,
        reason: note!,
        by: names.get(email.toLowerCase()) ?? email.split("@")[0]!,
        url: `${(process.env.NEXT_PUBLIC_APP_URL?.trim() || "").replace(/\/$/, "")}${link}`,
      }),
    }).catch((e) => console.error("Invoice sent back email failed:", e));
  }
  return { ok: true };
}

/** Fixed and uploaded again after the client sent it back, with the new portal number or proof. */
export async function resubmitDelivery(deliveryId: string, email: string, details: DeliveryDoneDetails): Promise<{ ok: true } | { error: string }> {
  if (!details.portalReference && !details.proof) return { error: "Add the portal's number or a screenshot, so there's proof it was resubmitted." };
  const now = new Date();
  const done = await prisma.$transaction(async (tx) => {
    const { count } = await tx.invoiceDelivery.updateMany({
      where: { id: deliveryId, portalStatus: "SENT_BACK" },
      data: {
        portalStatus: "RESUBMITTED" satisfies PortalStatus,
        portalStatusAt: now,
        sentBackReason: null,
        ...(details.portalReference ? { portalReference: details.portalReference } : {}),
      },
    });
    if (count !== 1) return false;
    if (details.proof) await tx.invoiceDeliveryProof.create({ data: { deliveryId, ...details.proof, uploadedByEmail: email } });
    await tx.invoiceDeliveryStatusChange.create({
      data: { deliveryId, fromStatus: "SENT_BACK", toStatus: "RESUBMITTED", note: details.note, portalReference: details.portalReference, byEmail: email },
    });
    return true;
  });
  return done ? { ok: true } : { error: "This one isn't sent back anymore." };
}

/** The invoice's lines and due date as the ERP has them, from whichever link table holds it. */
export async function invoiceLinesFor(hubspotInvoiceId: string): Promise<{ lines: InvoiceForDelivery["lines"]; dueDate: string | null }> {
  const [months, units, sov] = await Promise.all([
    prisma.hubSpotContractInvoice.findMany({ where: { hubspotInvoiceId }, select: { amountCents: true, dueDate: true, period: { select: { periodStart: true, recurringContract: { select: { building: { select: { name: true } } } } } } } }),
    prisma.hubSpotUnitInvoice.findMany({ where: { hubspotInvoiceId }, select: { unitNumber: true, amountCents: true, dueDate: true, invoiceLines: true } }),
    prisma.hubSpotSovInvoice.findMany({ where: { hubspotInvoiceId }, select: { amountCents: true, dueDate: true, invoiceLines: true, sovItem: { select: { description: true } }, changeOrder: { select: { title: true } } } }),
  ]);
  const lines = [
    ...months.map((m) => ({
      name: `Recurring cleaning ${m.period.recurringContract.building.name}`,
      description: `Monthly contract, ${m.period.periodStart.toLocaleDateString("en-US", { month: "long", year: "numeric", timeZone: "UTC" })}`,
      amountCents: m.amountCents,
    })),
    ...units.flatMap((u) => {
      const saved = Array.isArray(u.invoiceLines)
        ? u.invoiceLines.filter((line): line is { name: string; description: string; amountCents: number } =>
            !!line &&
            typeof line === "object" &&
            "name" in line &&
            typeof line.name === "string" &&
            "description" in line &&
            typeof line.description === "string" &&
            "amountCents" in line &&
            typeof line.amountCents === "number",
          )
        : [];
      return saved.length ? saved : [{ name: "Turn Over", description: u.unitNumber, amountCents: u.amountCents }];
    }),
    ...sov.flatMap((s) => {
      const saved = Array.isArray(s.invoiceLines)
        ? s.invoiceLines.filter((line): line is { name: string; description: string; amountCents: number } =>
            !!line &&
            typeof line === "object" &&
            "name" in line &&
            typeof line.name === "string" &&
            "description" in line &&
            typeof line.description === "string" &&
            "amountCents" in line &&
            typeof line.amountCents === "number",
          )
        : [];
      return saved.length ? saved : [{ name: s.sovItem?.description ?? s.changeOrder?.title ?? "Line", description: s.changeOrder ? "Change order" : "", amountCents: s.amountCents }];
    }),
  ];
  const due = [...months, ...units, ...sov].find((r) => r.dueDate)?.dueDate ?? null;
  return { lines, dueDate: due?.toISOString() ?? null };
}
