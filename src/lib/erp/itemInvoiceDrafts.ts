/**
 * Ready to bill: finished work that isn't billed and has no invoice yet
 * (unit turns, SOV lines, change orders since BILLING_DATA_START), and the
 * HubSpot drafts made from items someone picks. Nothing is drafted on its
 * own; companies without a billing day bill whenever the work is done.
 *
 * Picked items become one draft per building (turnovers and their change
 * orders, on the building's deal) or per job (post-construction, on the
 * project's deal), one line per item. Each item is linked to the draft with
 * a manual link (HubSpotUnitInvoice / HubSpotSovInvoice), so the syncs leave
 * it alone and the paid sync marks it Paid later. Approve opens the invoice
 * in HubSpot (QuickBooks), then marks the items Billed after PDF review, same follow-ups as the
 * Billing page. With QuickBooks drafts on (qboInvoiceDrafts.ts), the draft
 * lives in the ERP instead and needs no HubSpot deal.
 */
import { prisma } from "@/lib/prisma";
import { computeTurnoverPricing } from "@/lib/turnoverPricing";
import { loadPricingSettings } from "@/lib/pricingSettingsServer";
import type { PricingSettings } from "@/lib/pricingSettings";
import { normalizeBillingStatus } from "./billingStatus";
import { activeBillableItemClaims, claimBillableItems, updateBillableClaims } from "./billableItemClaims";
import { BILLING_DATA_START } from "./dashboardMoney";
import { todayEasternKey, utcDateKey } from "./dates";
import { addDaysKey } from "./manualHoursRepeat";
import { draftRecipients, loadBuildingInvoiceDestination, loadProjectInvoiceDestination } from "./invoiceDestination";
import { deliverApprovedInvoice, invoiceLinesFor, invoicePdfForReview } from "./invoiceDelivery";
import { syncProjectBillingFromRequest, syncProjectBillingFromSOV, syncSovPercentDone } from "@/lib/sovSync";
import { createItemsDraft, draftsGoToQuickBooks, itemKeysOnQboDrafts, type QboDraftLine } from "./qboInvoiceDrafts";
import { qboEnvironment } from "./qboClient";
import {
  associateDefault,
  createDraftInvoice,
  deleteDraftInvoice,
  fetchInvoiceSnapshot,
  findBillingParties,
  invoiceCustomerMatchesDeal,
  openInvoice,
  replaceInvoiceLines,
  setInvoiceDates,
  snapshotColumns,
  type InvoiceSnapshot,
} from "@/lib/hubspot/invoiceDrafts";

export type ItemKind = "TURN" | "SOV" | "CO";

export type BillableItem = {
  /** "TURN:<turnoverRequestId>", "SOV:<sovItemId>" or "CO:<changeOrderId>" */
  key: string;
  kind: ItemKind;
  title: string;
  /** Invoice line name and description */
  lineName: string;
  lineDescription: string;
  cents: number;
  /** A turn's priced services, one QuickBooks line each (empty when it has none) */
  parts: { name: string; cents: number }[];
  /** Why the source amount cannot be represented safely as billable lines. */
  billingIssue: string | null;
  doneKey: string;
  projectId: string;
  href: string;
};

export type BillableGroup = {
  /** "BUILDING:<id>" or "PROJECT:<id>" */
  key: string;
  type: "BUILDING" | "PROJECT";
  id: string;
  name: string;
  dealId: string | null;
  items: BillableItem[];
};

const since = () => new Date(`${BILLING_DATA_START}T00:00:00Z`);

/** "14" reads "Unit 14"; "Unit 228", "BLDG 1 - Unit 335" or "Exterior Window Cleaning" stay as typed. */
function unitLabel(unitNumber: string): string {
  return /^[a-z]?\d+[a-z]?$/i.test(unitNumber.trim()) ? `Unit ${unitNumber.trim()}` : unitNumber.trim();
}
const NOT_VOIDED = { status: { not: "voided" } };

/** A turn's services at the building's configured prices, plus its Other work. */
function turnParts(settings: Pick<PricingSettings, "nextDayPct" | "turnoverPackage">, tr: {
  requestType: string;
  bedrooms: number | null;
  bathrooms: number | null;
  fullPaint: boolean;
  touchUpPaint: number | null;
  fullClean: boolean;
  carpetCleaning: boolean;
  materialsAdditional: boolean;
  ceilingPaint: boolean;
  compounding: number | null;
  isPartialTurn: boolean;
  partialTurnLayout: string | null;
  selectedCustomLineItemIds: unknown;
  nextDayUpcharge: boolean;
  otherWork: boolean;
  otherDescription: string | null;
  otherCents: number | null;
  building: { name: string; pricingPackage: unknown } | null;
}): { name: string; cents: number }[] {
  const pricing = computeTurnoverPricing({
    nextDayPct: settings.nextDayPct,
    standardPackage: settings.turnoverPackage,
    requestType: tr.requestType === "REGULAR" ? "REGULAR" : "TURNOVER",
    buildingName: tr.building?.name,
    pricingPackage: tr.building?.pricingPackage,
    bedrooms: tr.bedrooms,
    bathrooms: tr.bathrooms,
    isCommonArea: tr.bedrooms === null && tr.bathrooms === null,
    fullPaint: tr.fullPaint,
    touchUpPaint: tr.touchUpPaint ?? 0,
    fullClean: tr.fullClean,
    carpetCleaning: tr.carpetCleaning,
    materialsAdditional: tr.materialsAdditional,
    ceilingPaint: tr.ceilingPaint,
    compounding: tr.compounding ?? 0,
    isPartialTurn: tr.isPartialTurn,
    partialTurnLayout: tr.partialTurnLayout,
    selectedCustomLineItemIds: Array.isArray(tr.selectedCustomLineItemIds) ? tr.selectedCustomLineItemIds.filter((v): v is string => typeof v === "string") : [],
    nextDayUpcharge: tr.nextDayUpcharge,
  });
  const parts = [...pricing.lines];
  if (tr.otherWork && tr.otherCents != null) parts.push({ name: tr.otherDescription?.trim() || "Other work", cents: tr.otherCents });
  return parts;
}

/**
 * A turn gets one line per service only when those saved service prices match
 * the approved total; never allocate a unit total across services.
 */
export function itemLines(item: BillableItem, amountCents: number): { name: string; amountCents: number }[] {
  if (item.kind === "TURN") {
    if (item.billingIssue) throw new Error(item.billingIssue);
    if (amountCents !== item.cents) throw new Error("Turnover service amounts must match the saved approved total.");
    return item.parts.map(({ name, cents }) => ({ name, amountCents: cents }));
  }
  return [{ name: item.lineName, amountCents }];
}

export function itemLineDescription(item: BillableItem): string {
  return `${item.lineDescription} · Work date ${item.doneKey}`;
}

/** Where an item's invoice belongs: its job's own deal, else its building's. */
function groupFor(p: {
  id: string;
  jobTitle: string;
  hubspotDealId: string | null;
  building: { id: string; name: string; hubspotDealId: string | null } | null;
  turnoverRequest: { building: { id: string; name: string; hubspotDealId: string | null } | null } | null;
}): Omit<BillableGroup, "items"> {
  if (p.hubspotDealId) return { key: `PROJECT:${p.id}`, type: "PROJECT", id: p.id, name: p.jobTitle, dealId: p.hubspotDealId };
  const b = p.turnoverRequest?.building ?? p.building;
  if (b) return { key: `BUILDING:${b.id}`, type: "BUILDING", id: b.id, name: b.name, dealId: b.hubspotDealId };
  return { key: `PROJECT:${p.id}`, type: "PROJECT", id: p.id, name: p.jobTitle, dealId: null };
}

const projectSelect = {
  id: true,
  jobTitle: true,
  hubspotDealId: true,
  building: { select: { id: true, name: true, hubspotDealId: true } },
  turnoverRequest: { select: { building: { select: { id: true, name: true, hubspotDealId: true } } } },
} as const;

/** Every finished, unbilled item with no invoice linked yet, grouped for invoicing. */
export async function loadBillableGroups(only?: Set<string>): Promise<BillableGroup[]> {
  const s = since();
  const pricingSettings = await loadPricingSettings();
  const [turns, sovItems, changeOrders] = await Promise.all([
    prisma.project.findMany({
      where: {
        status: "COMPLETE",
        turnoverRequestId: { not: null },
        OR: [{ turnoverCompletedAt: { gte: s } }, { turnoverCompletedAt: null, projectEndDate: { gte: s } }],
        turnoverRequest: { unitNumber: { not: null }, hubspotUnitInvoices: { none: NOT_VOIDED } },
      },
      select: {
        ...projectSelect,
        billingStatus: true,
        contractValueCents: true,
        turnoverCompletedAt: true,
        projectEndDate: true,
        turnoverRequest: {
          select: {
            id: true,
            unitNumber: true,
            billingStatus: true,
            approvedPriceCents: true,
            requestType: true,
            bedrooms: true,
            bathrooms: true,
            fullPaint: true,
            touchUpPaint: true,
            fullClean: true,
            carpetCleaning: true,
            materialsAdditional: true,
            ceilingPaint: true,
            compounding: true,
            isPartialTurn: true,
            partialTurnLayout: true,
            selectedCustomLineItemIds: true,
            nextDayUpcharge: true,
            otherWork: true,
            otherDescription: true,
            otherCents: true,
            building: { select: { id: true, name: true, hubspotDealId: true, pricingPackage: true } },
          },
        },
      },
    }),
    prisma.projectSOVItem.findMany({
      where: {
        completed: true,
        billingStatus: "NOT_BILLED",
        OR: [{ completedAt: { gte: s } }, { completedAt: null, updatedAt: { gte: s } }],
        hubspotSovInvoices: { none: NOT_VOIDED },
      },
      select: { id: true, description: true, scheduledValueCents: true, completedAt: true, updatedAt: true, sov: { select: { project: { select: projectSelect } } } },
    }),
    prisma.projectChangeOrder.findMany({
      where: {
        status: { in: ["COMPLETED", "BILLING"] },
        OR: [{ completedAt: { gte: s } }, { completedAt: null, updatedAt: { gte: s } }],
        hubspotSovInvoices: { none: NOT_VOIDED },
      },
      select: { id: true, title: true, billingStatus: true, contractValueCents: true, completedAt: true, updatedAt: true, project: { select: projectSelect } },
    }),
  ]);

  const onQboDrafts = await itemKeysOnQboDrafts();
  const activeClaims = new Map((await activeBillableItemClaims(undefined, ["production", qboEnvironment()])).map((claim) => [claim.sourceItemKey, claim]));
  const groups = new Map<string, BillableGroup>();
  const add = (g: Omit<BillableGroup, "items">, item: BillableItem) => {
    if (only && !only.has(item.key)) return;
    const claim = activeClaims.get(item.key);
    if (claim) {
      item.billingIssue = claim.reason ?? (claim.status === "RECONCILIATION_REQUIRED"
        ? "An invoice may already exist for this work. Reconcile the provider invoice before releasing this reservation."
        : claim.status === "CLAIMED"
          ? "An invoice draft is being created for this work."
          : "This work is already reserved by an invoice draft.");
    } else if (onQboDrafts.has(item.key)) {
      item.billingIssue = "This work is already present on a QuickBooks draft.";
    }
    const existing = groups.get(g.key) ?? { ...g, items: [] };
    existing.items.push(item);
    groups.set(g.key, existing);
  };

  for (const t of turns) {
    const tr = t.turnoverRequest!;
    if (normalizeBillingStatus(tr.billingStatus ?? t.billingStatus) !== "NOT_BILLED") continue;
    const g = groupFor(t);
    const parts = turnParts(pricingSettings, tr);
    const amountCents = tr.approvedPriceCents;
    const serviceTotalCents = parts.reduce((sum, part) => sum + part.cents, 0);
    const unpricedServices = parts.filter((part) => part.cents <= 0).map((part) => part.name);
    const billingIssue =
      amountCents == null || amountCents <= 0
        ? "No approved billable amount is saved for this unit. Record the approved price before billing; the calculated price is not used."
        : parts.length === 0
          ? "No separately priced services are available for this unit."
          : unpricedServices.length > 0
            ? `Missing or nonpositive price for: ${unpricedServices.join(", ")}. Reconcile pricing before billing.`
          : serviceTotalCents !== amountCents
            ? `Service prices total ${(serviceTotalCents / 100).toFixed(2)}, but the saved approved unit amount is ${(amountCents / 100).toFixed(2)}. Reconcile pricing before billing.`
            : null;
    add(g, {
      key: `TURN:${tr.id}`,
      kind: "TURN",
      title: t.jobTitle,
      lineName: "Turn Over",
      lineDescription: `${g.name} - ${unitLabel(tr.unitNumber!)}`,
      cents: amountCents ?? 0,
      parts,
      billingIssue,
      doneKey: t.turnoverCompletedAt ? todayEasternKey(t.turnoverCompletedAt) : utcDateKey(t.projectEndDate!),
      projectId: t.id,
      href: `/erp/projects/${t.id}`,
    });
  }
  for (const i of sovItems) {
    const p = i.sov.project;
    add(groupFor(p), {
      key: `SOV:${i.id}`,
      kind: "SOV",
      title: i.description,
      lineName: i.description,
      lineDescription: p.jobTitle,
      cents: i.scheduledValueCents,
      parts: [],
      billingIssue: i.scheduledValueCents <= 0 ? "No verified billable amount is saved for this SOV line." : null,
      doneKey: utcDateKey(i.completedAt ?? i.updatedAt),
      projectId: p.id,
      href: `/erp/projects/${p.id}`,
    });
  }
  for (const co of changeOrders) {
    if (normalizeBillingStatus(co.billingStatus) !== "NOT_BILLED") continue;
    add(groupFor(co.project), {
      key: `CO:${co.id}`,
      kind: "CO",
      title: `Change order: ${co.title}`,
      lineName: co.title,
      lineDescription: `${co.project.jobTitle} - Change order`,
      cents: co.contractValueCents ?? 0,
      parts: [],
      billingIssue: co.contractValueCents == null || co.contractValueCents <= 0 ? "No verified billable amount is saved for this change order." : null,
      doneKey: utcDateKey(co.completedAt ?? co.updatedAt),
      projectId: co.project.id,
      href: `/erp/projects/${co.project.id}/change-orders/${co.id}`,
    });
  }

  return [...groups.values()]
    .map((g) => ({ ...g, items: g.items.sort((a, b) => a.doneKey.localeCompare(b.doneKey)) }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

export type DraftItemsResult = { group: string; ok: boolean; note?: string };

/**
 * Drafts the picked items: one HubSpot draft per group. `amounts` can
 * change an item's amount for this invoice (e.g. to add an "Other" add-on).
 */
export async function draftItems(picks: { key: string; amountCents: number }[], email: string): Promise<DraftItemsResult[]> {
  const amountByKey = new Map(picks.map((p) => [p.key, p.amountCents]));
  const groups = await loadBillableGroups(new Set(amountByKey.keys()));
  const results: DraftItemsResult[] = [];
  const todayKey = todayEasternKey();
  const toQuickBooks = await draftsGoToQuickBooks();

  for (const g of groups) {
    const issue = g.items.find((item) => item.billingIssue)?.billingIssue;
    if (issue) {
      results.push({ group: g.name, ok: false, note: issue });
      continue;
    }
    const changedTurnAmount = g.items.find((item) => item.kind === "TURN" && amountByKey.get(item.key) !== item.cents);
    if (changedTurnAmount) {
      results.push({ group: g.name, ok: false, note: `${changedTurnAmount.lineDescription}: turnover service amounts must match the saved approved total.` });
      continue;
    }
    if (toQuickBooks) {
      const dest = g.type === "BUILDING" ? await loadBuildingInvoiceDestination(g.id) : await loadProjectInvoiceDestination(g.id);
      if (!dest?.company) {
        results.push({ group: g.name, ok: false, note: `No client company on this ${g.type === "BUILDING" ? "building" : "job"}.` });
        continue;
      }
      const lines: QboDraftLine[] = g.items.flatMap((i) =>
        itemLines(i, amountByKey.get(i.key) ?? i.cents).map((l) => ({
          itemKey: i.key,
          projectId: i.projectId,
          lineKind: i.kind,
          name: l.name,
          description: itemLineDescription(i),
          amountCents: l.amountCents,
          serviceDateKey: i.doneKey,
        })),
      );
      const claim = await claimBillableItems({
        keys: g.items.map((item) => item.key),
        environment: qboEnvironment(),
        provider: "QUICKBOOKS",
        group: g,
        createdByEmail: email,
      });
      if ("error" in claim) {
        results.push({ group: g.name, ok: false, note: claim.error });
        continue;
      }
      try {
        await createItemsDraft(g, lines, email, claim.batchId);
        results.push({ group: g.name, ok: true });
      } catch (error) {
        await updateBillableClaims(claim.batchId, "RELEASED", {
          reason: "QuickBooks draft creation failed before an invoice was created.",
        });
        results.push({ group: g.name, ok: false, note: error instanceof Error ? error.message : String(error) });
      }
      continue;
    }
    if (!g.dealId) {
      results.push({ group: g.name, ok: false, note: g.type === "BUILDING" ? "No HubSpot deal is linked to this building." : "No HubSpot deal is linked to this job." });
      continue;
    }
    const lines = g.items.flatMap((i) =>
      itemLines(i, amountByKey.get(i.key) ?? i.cents).map((line) => ({
        name: line.name,
        description: itemLineDescription(i),
        amountCents: line.amountCents,
      })),
    );
    const claim = await claimBillableItems({
      keys: g.items.map((item) => item.key),
      environment: "production",
      provider: "HUBSPOT",
      group: g,
      createdByEmail: email,
    });
    if ("error" in claim) {
      results.push({ group: g.name, ok: false, note: claim.error });
      continue;
    }
    let invoiceId: string | null = null;
    let providerCreateStarted = false;
    try {
      const dest = g.type === "BUILDING" ? await loadBuildingInvoiceDestination(g.id) : await loadProjectInvoiceDestination(g.id);
      const dueDateKey = addDaysKey(todayKey, dest?.paymentTermsDays ?? 0);
      const parties = await findBillingParties(g.dealId);

      providerCreateStarted = true;
      invoiceId = await createDraftInvoice({ invoiceDateKey: todayKey, dueDateKey });
      await associateDefault("invoices", invoiceId, "deals", g.dealId);
      if (parties.contactId) await associateDefault("invoices", invoiceId, "contacts", parties.contactId);
      if (parties.companyId) await associateDefault("invoices", invoiceId, "companies", parties.companyId);
      await replaceInvoiceLines(invoiceId, lines);
      const snap = snapshotColumns(await fetchInvoiceSnapshot(invoiceId));
      const link = { hubspotInvoiceId: invoiceId, manual: true, linkedByName: "ERP draft", ...snap };
      const createdInvoiceId = invoiceId;
      const dealId = g.dealId;
      if (!createdInvoiceId || !dealId) throw new Error("The HubSpot invoice draft could not be linked to its expected job.");

      await prisma.$transaction(async (tx) => {
        for (const item of g.items) {
          const amountCents = item.kind === "TURN" ? item.parts.reduce((sum, part) => sum + part.cents, 0) : amountByKey.get(item.key) ?? item.cents;
          const [kind, id] = item.key.split(":") as [ItemKind, string];
          if (kind === "TURN") {
            const tr = await tx.turnoverRequest.findUniqueOrThrow({ where: { id }, select: { buildingId: true, unitNumber: true } });
            const invoiceLines = itemLines(item, item.cents).map((line) => ({
              ...line,
              description: itemLineDescription(item),
            }));
            await tx.hubSpotUnitInvoice.create({ data: { ...link, buildingId: tr.buildingId!, unitNumber: tr.unitNumber!, turnoverRequestId: id, amountCents, invoiceLines } });
          } else {
            const invoiceLines = itemLines(item, amountCents).map((line) => ({ ...line, description: itemLineDescription(item) }));
            await tx.hubSpotSovInvoice.create({ data: { ...link, projectId: item.projectId, ...(kind === "SOV" ? { sovItemId: id } : { changeOrderId: id }), amountCents, invoiceLines } });
          }
        }
        const draft = await tx.itemInvoiceDraft.create({
          data: {
            hubspotInvoiceId: createdInvoiceId,
            dealId,
            groupType: g.type,
            groupId: g.id,
            title: g.name,
            totalCents: lines.reduce((s, l) => s + l.amountCents, 0),
            createdByEmail: email,
            note: parties.contactId ? null : "No billing contact found on the deal. Add one to the draft in HubSpot before approving.",
          },
        });
        const claims = await tx.billableItemClaim.updateMany({
          where: { batchId: claim.batchId, status: "CLAIMED" },
          data: { status: "DRAFT", hubspotInvoiceId: createdInvoiceId, itemInvoiceDraftId: draft.id, reason: null },
        });
        if (claims.count !== g.items.length) throw new Error("Invoice draft was created, but its source-work reservations could not be finalized.");
      });
      results.push({ group: g.name, ok: true });
    } catch (e) {
      if (invoiceId) {
        try {
          await deleteDraftInvoice(invoiceId);
          await updateBillableClaims(claim.batchId, "RELEASED", { reason: "The incomplete HubSpot draft was deleted." });
        } catch (cleanupError) {
          const reason = `HubSpot invoice ${invoiceId} may exist after draft creation failed. Verify or delete it in HubSpot before releasing this work.`;
          await updateBillableClaims(claim.batchId, "RECONCILIATION_REQUIRED", { hubspotInvoiceId: invoiceId, reason });
          results.push({ group: g.name, ok: false, note: `${reason} Cleanup failed: ${cleanupError instanceof Error ? cleanupError.message : String(cleanupError)}` });
          continue;
        }
      } else if (providerCreateStarted) {
        const reason = "The HubSpot invoice creation outcome is unknown. Verify the provider before releasing this work.";
        await updateBillableClaims(claim.batchId, "RECONCILIATION_REQUIRED", { reason });
        results.push({ group: g.name, ok: false, note: reason });
        continue;
      } else {
        await updateBillableClaims(claim.batchId, "RELEASED", { reason: "Draft creation failed before contacting HubSpot." });
      }
      results.push({ group: g.name, ok: false, note: e instanceof Error ? e.message : String(e) });
    }
  }
  const found = new Set(groups.flatMap((g) => g.items.map((i) => i.key)));
  const gone = picks.filter((p) => !found.has(p.key)).length;
  if (gone) results.push({ group: `${gone} item${gone === 1 ? "" : "s"}`, ok: false, note: "Already billed or on another invoice." });
  return results;
}

/** Every item linked to this invoice, across the link tables. */
async function linkedItems(hubspotInvoiceId: string) {
  const [units, sov] = await Promise.all([
    prisma.hubSpotUnitInvoice.findMany({ where: { hubspotInvoiceId }, select: { id: true, turnoverRequestId: true } }),
    prisma.hubSpotSovInvoice.findMany({ where: { hubspotInvoiceId }, select: { id: true, projectId: true, sovItemId: true, changeOrderId: true } }),
  ]);
  return { units, sov };
}

export async function prepareItemDraft(draftId: string): Promise<{ ok: true; number: string; pdfUrl: string } | { error: string }> {
  const draft = await prisma.itemInvoiceDraft.findUnique({ where: { id: draftId } });
  if (!draft || !["DRAFT", "PDF_PREPARING", "PDF_READY"].includes(draft.status)) return { error: "This draft isn't waiting anymore." };
  try {
    if (!(await invoiceCustomerMatchesDeal(draft.hubspotInvoiceId, draft.dealId))) {
      return { error: "The HubSpot invoice customer does not match the source job. Correct the customer association before approval." };
    }
    const { lines } = await invoiceLinesFor(draft.hubspotInvoiceId);
    if (!lines.length || lines.reduce((sum, line) => sum + line.amountCents, 0) !== draft.totalCents) {
      return { error: "The saved invoice lines do not reconcile to the approved total. Correct the invoice draft before approval." };
    }
    if (draft.status !== "PDF_READY") {
      const todayKey = todayEasternKey();
      const dest = draft.groupType === "BUILDING" ? await loadBuildingInvoiceDestination(draft.groupId) : await loadProjectInvoiceDestination(draft.groupId);
      const setDue = (await invoiceLinesFor(draft.hubspotInvoiceId)).dueDate?.slice(0, 10) ?? null;
      const dueDateKey = dest?.paymentTermsDays != null ? addDaysKey(todayKey, dest.paymentTermsDays) : setDue && setDue > todayKey ? setDue : todayKey;
      if (draft.status === "DRAFT") {
        await setInvoiceDates(draft.hubspotInvoiceId, { invoiceDateKey: todayKey, dueDateKey });
        await prisma.itemInvoiceDraft.update({ where: { id: draftId, status: "DRAFT" }, data: { status: "PDF_PREPARING" } });
      }
      await openInvoice(draft.hubspotInvoiceId);
    }
    const snap = await fetchInvoiceSnapshot(draft.hubspotInvoiceId);
    if (!snap.number || snap.status !== "open" || snap.totalCents !== draft.totalCents) {
      return { error: "The opened HubSpot invoice number, status, or total does not match the approved draft." };
    }
    const checked = await invoicePdfForReview({
      hubspotInvoiceId: draft.hubspotInvoiceId,
      number: snap.number,
      title: draft.title,
      totalCents: draft.totalCents,
      dueDate: snap.dueDate,
      viewUrl: snap.viewUrl,
      pdfUrl: snap.pdfUrl,
      lines,
      destType: draft.groupType === "PROJECT" ? "PROJECT" : "BUILDING",
      destId: draft.groupId,
      link: "",
    });
    if (!checked.pdf) return { error: `Approval is blocked: ${checked.error}` };
    await prisma.$transaction([
      prisma.hubSpotUnitInvoice.updateMany({ where: { hubspotInvoiceId: draft.hubspotInvoiceId }, data: snapshotColumns(snap) }),
      prisma.hubSpotSovInvoice.updateMany({ where: { hubspotInvoiceId: draft.hubspotInvoiceId }, data: snapshotColumns(snap) }),
      prisma.itemInvoiceDraft.update({ where: { id: draftId, status: { in: ["PDF_PREPARING", "PDF_READY"] } }, data: { status: "PDF_READY", invoiceNumber: snap.number, pdfVerifiedAt: new Date(), note: null } }),
    ]);
    return { ok: true, number: snap.number, pdfUrl: `/api/erp/invoice-drafts/review-pdf?kind=items&rowId=${encodeURIComponent(draftId)}` };
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
}

export async function approveItemDraft(draftId: string, email: string): Promise<{ ok: true; number: string | null; delivery: string } | { error: string }> {
  const draft = await prisma.itemInvoiceDraft.findUnique({ where: { id: draftId } });
  if (!draft || draft.status !== "PDF_READY" || !draft.pdfVerifiedAt) return { error: "Prepare and review the verified invoice PDF before approving." };
  let snap: InvoiceSnapshot;
  try {
    snap = await fetchInvoiceSnapshot(draft.hubspotInvoiceId);
    const { lines } = await invoiceLinesFor(draft.hubspotInvoiceId);
    if (snap.number !== draft.invoiceNumber || snap.status !== "open" || snap.totalCents !== draft.totalCents) {
      return { error: "The provider invoice changed after PDF review. Prepare and review it again before approval." };
    }
    if (!(await invoiceCustomerMatchesDeal(draft.hubspotInvoiceId, draft.dealId))) {
      return { error: "The HubSpot invoice customer no longer matches the source job." };
    }
    const checked = await invoicePdfForReview({
      hubspotInvoiceId: draft.hubspotInvoiceId,
      number: snap.number,
      title: draft.title,
      totalCents: draft.totalCents,
      dueDate: snap.dueDate,
      viewUrl: snap.viewUrl,
      pdfUrl: snap.pdfUrl,
      lines,
      destType: draft.groupType === "PROJECT" ? "PROJECT" : "BUILDING",
      destId: draft.groupId,
      link: "",
    });
    if (!checked.pdf) return { error: `Approval is blocked: ${checked.error}` };
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
  const cols = snapshotColumns(snap);
  const { units, sov } = await linkedItems(draft.hubspotInvoiceId);
  await prisma.$transaction([
    prisma.hubSpotUnitInvoice.updateMany({ where: { hubspotInvoiceId: draft.hubspotInvoiceId }, data: cols }),
    prisma.hubSpotSovInvoice.updateMany({ where: { hubspotInvoiceId: draft.hubspotInvoiceId }, data: cols }),
    prisma.itemInvoiceDraft.update({ where: { id: draftId }, data: { status: "APPROVED", approvedAt: new Date(), approvedByEmail: email, invoiceNumber: snap.number } }),
    prisma.billableItemClaim.updateMany({
      where: { hubspotInvoiceId: draft.hubspotInvoiceId, status: "DRAFT" },
      data: { status: "COMPLETED", reason: null },
    }),
  ]);

  await markItemsBilled(units, sov);
  const { lines } = await invoiceLinesFor(draft.hubspotInvoiceId);
  const delivery = await deliverApprovedInvoice(
    {
      recipients: draftRecipients(draft),
      hubspotInvoiceId: draft.hubspotInvoiceId,
      number: snap.number,
      title: draft.title,
      totalCents: draft.totalCents,
      dueDate: snap.dueDate,
      viewUrl: snap.viewUrl,
      pdfUrl: snap.pdfUrl,
      lines,
      destType: draft.groupType === "PROJECT" ? "PROJECT" : "BUILDING",
      destId: draft.groupId,
      link: draft.groupType === "PROJECT" ? `/erp/projects/${draft.groupId}` : `/erp/buildings/${draft.groupId}`,
    },
    email,
  );
  return { ok: true, number: snap.number, delivery };
}

export async function itemDraftReviewPdf(draftId: string): Promise<{ pdf: Buffer; number: string } | { error: string }> {
  const draft = await prisma.itemInvoiceDraft.findUnique({ where: { id: draftId } });
  if (!draft || draft.status !== "PDF_READY" || !draft.pdfVerifiedAt) return { error: "Prepare the invoice PDF before opening it." };
  if (!(await invoiceCustomerMatchesDeal(draft.hubspotInvoiceId, draft.dealId))) return { error: "The HubSpot invoice customer no longer matches the source job." };
  const [snap, { lines }] = await Promise.all([fetchInvoiceSnapshot(draft.hubspotInvoiceId), invoiceLinesFor(draft.hubspotInvoiceId)]);
  if (snap.number !== draft.invoiceNumber || snap.status !== "open" || snap.totalCents !== draft.totalCents) return { error: "The provider invoice changed after PDF review. Prepare it again." };
  const checked = await invoicePdfForReview({
    hubspotInvoiceId: draft.hubspotInvoiceId,
    number: snap.number,
    title: draft.title,
    totalCents: draft.totalCents,
    dueDate: snap.dueDate,
    viewUrl: snap.viewUrl,
    pdfUrl: snap.pdfUrl,
    lines,
    destType: draft.groupType === "PROJECT" ? "PROJECT" : "BUILDING",
    destId: draft.groupId,
    link: "",
  });
  return checked.pdf ? { pdf: checked.pdf, number: snap.number! } : { error: checked.error };
}

/** Marks each item Billed, with the same follow-ups as the Billing page. Never moves a Paid item back. */
export async function markItemsBilled(
  units: { turnoverRequestId: string | null }[],
  sov: { projectId: string; sovItemId: string | null; changeOrderId: string | null }[],
) {
  for (const u of units) {
    if (!u.turnoverRequestId) continue;
    const { count } = await prisma.turnoverRequest.updateMany({ where: { id: u.turnoverRequestId, billingStatus: { notIn: ["BILLED", "PAID", "VOIDED"] } }, data: { billingStatus: "BILLED" } });
    if (count) await syncProjectBillingFromRequest(u.turnoverRequestId, "BILLED");
  }
  const sovProjects = new Set<string>();
  for (const l of sov) {
    if (l.sovItemId) {
      const { count } = await prisma.projectSOVItem.updateMany({ where: { id: l.sovItemId, billingStatus: "NOT_BILLED" }, data: { billingStatus: "BILLED" } });
      if (count) sovProjects.add(l.projectId);
    }
    if (l.changeOrderId) {
      const co = await prisma.projectChangeOrder.findUnique({ where: { id: l.changeOrderId }, select: { billingStatus: true } });
      if (co && normalizeBillingStatus(co.billingStatus) === "NOT_BILLED") {
        await prisma.projectChangeOrder.update({ where: { id: l.changeOrderId }, data: { billingStatus: "BILLED" } });
      }
    }
  }
  for (const projectId of sovProjects) {
    await syncSovPercentDone(projectId);
    await syncProjectBillingFromSOV(projectId);
  }
}

/** Deletes the draft in HubSpot; its items go back on Ready to bill. */
export async function discardItemDraft(draftId: string, email: string): Promise<{ ok: true } | { error: string }> {
  const draft = await prisma.itemInvoiceDraft.findUnique({ where: { id: draftId } });
  if (!draft || draft.status !== "DRAFT") return { error: "This draft isn't waiting anymore." };
  try {
    await deleteDraftInvoice(draft.hubspotInvoiceId);
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
  await prisma.$transaction([
    prisma.hubSpotUnitInvoice.deleteMany({ where: { hubspotInvoiceId: draft.hubspotInvoiceId } }),
    prisma.hubSpotSovInvoice.deleteMany({ where: { hubspotInvoiceId: draft.hubspotInvoiceId } }),
    prisma.itemInvoiceDraft.update({ where: { id: draftId }, data: { status: "DISCARDED", discardedAt: new Date(), discardedByEmail: email } }),
    prisma.billableItemClaim.updateMany({
      where: { hubspotInvoiceId: draft.hubspotInvoiceId, status: "DRAFT" },
      data: { status: "RELEASED", reason: "The HubSpot draft was discarded." },
    }),
  ]);
  return { ok: true };
}

/** Lines of a waiting draft, rebuilt from its links, for the list. */
export async function loadWaitingItemDrafts() {
  const drafts = await prisma.itemInvoiceDraft.findMany({ where: { status: { in: ["DRAFT", "PDF_PREPARING", "PDF_READY"] } }, orderBy: { createdAt: "asc" } });
  const ids = drafts.map((d) => d.hubspotInvoiceId);
  const [units, sov] = await Promise.all([
    prisma.hubSpotUnitInvoice.findMany({ where: { hubspotInvoiceId: { in: ids } }, select: { hubspotInvoiceId: true, unitNumber: true, amountCents: true, dueDate: true, invoiceLines: true } }),
    prisma.hubSpotSovInvoice.findMany({ where: { hubspotInvoiceId: { in: ids } }, select: { hubspotInvoiceId: true, amountCents: true, dueDate: true, invoiceLines: true, sovItem: { select: { description: true } }, changeOrder: { select: { title: true } } } }),
  ]);
  return drafts.map((d) => {
    const lines = [
      ...units.filter((u) => u.hubspotInvoiceId === d.hubspotInvoiceId).flatMap((u) => {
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
        return (saved.length ? saved : [{ name: "Turn Over", description: unitLabel(u.unitNumber), amountCents: u.amountCents }]).map((line) => ({ ...line, due: u.dueDate }));
      }),
      ...sov
        .filter((s) => s.hubspotInvoiceId === d.hubspotInvoiceId)
        .flatMap((s) => {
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
          const fallback = [{ name: s.sovItem?.description ?? s.changeOrder?.title ?? "Line", description: s.changeOrder ? "Change order" : "SOV line", amountCents: s.amountCents }];
          return (saved.length ? saved : fallback).map((line) => ({ ...line, due: s.dueDate }));
        }),
    ];
    return { draft: d, lines, dueDate: lines.find((l) => l.due)?.due ?? null };
  });
}
