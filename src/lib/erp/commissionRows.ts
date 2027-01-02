/**
 * Every commission row, worked out one way for both the Payroll page's
 * Commission tab and the dashboard's Finance tab, so they can't disagree:
 * one-time deals (with their change orders), janitorial contract months,
 * and weekly bid bonuses.
 */

import { prisma } from "@/lib/prisma";
import { computeProjectActualsWithChangeOrders } from "@/lib/erp/projectMargin";
import { computeCommissionCentsByDeal, computeRecurringCommissionCents, resolveCommissionEmployeeId } from "@/lib/erp/commission";
import { isPaidStatus } from "@/lib/erp/billingStatus";
import type { CommissionDealRow, RecurringCommissionRow } from "@/app/erp/(shell)/commission/CommissionByRep";
import type { UnitInvoiceChip } from "@/app/erp/components/UnitInvoiceChips";
import { invoiceKey } from "./invoiceLinkSource";
import { loadPayrollRules } from "./payrollRulesServer";
import { eligibleCommissionRepresentatives } from "./commissionReporting";
import { commissionAmountForDisplay, commissionSettingOn, type EmployeeCommissionSetting } from "./employeeCommission";
import { todayEasternKey } from "./dates";

export type CommissionDeal = CommissionDealRow & { ownerId: string | null; year: number };
export type CommissionRecurring = RecurringCommissionRow & { ownerId: string | null; ownerName: string | null; year: number };

/** Commission is scoped to 2026 onward, deals and recurring periods are
 * excluded entirely rather than just hidden behind the year selector,
 * since the accelerator threshold resets independently per (owner,
 * calendar year) anyway, so dropping older years can't change what 2026+
 * commission looks like. */
const COMMISSION_MIN_YEAR = 2026;

type InvoiceLinkRow = {
  id: string;
  hubspotInvoiceId: string | null;
  qboInvoiceId: string | null;
  invoiceNumber: string | null;
  status: string | null;
  dueDate: Date | null;
  paidDate: Date | null;
  amountCents: number;
  viewUrl: string | null;
};

/** One chip per invoice, HubSpot or QuickBooks (an invoice split over several lines of the
 * same row shows once, with the shares added up). Voided invoices are left out. */
function invoiceChips(rows: InvoiceLinkRow[]): UnitInvoiceChip[] {
  const byInvoice = new Map<string, UnitInvoiceChip>();
  for (const r of rows) {
    if (r.status === "voided") continue;
    const chip = byInvoice.get(invoiceKey(r));
    if (chip) {
      chip.amountCents += r.amountCents;
      continue;
    }
    byInvoice.set(invoiceKey(r), {
      id: r.id,
      invoiceNumber: r.invoiceNumber,
      status: r.status,
      dueDate: r.dueDate?.toISOString() ?? null,
      paidDate: r.paidDate?.toISOString() ?? null,
      amountCents: r.amountCents,
      viewUrl: r.viewUrl,
    });
  }
  return [...byInvoice.values()];
}

export async function loadCommissionRows(): Promise<{
  deals: CommissionDeal[];
  recurring: CommissionRecurring[];
  representatives: { id: string; name: string }[];
}> {
  const rules = await loadPayrollRules();
  const [projects, employees, recurringPeriods] = await Promise.all([
    prisma.project.findMany({
      // Commission eligibility (is this project's own billing paid, AND is
      // every one of its change orders done and paid too) is decided in
      // memory below, not in this where clause, it needs to look at the
      // change orders included here, not just the project's own billingStatus.
      where: { contractValueCents: { not: null } },
      orderBy: { createdAt: "desc" },
      select: {
        id: true,
        jobTitle: true,
        segment: true,
        contractValueCents: true,
        actualLaborCents: true,
        actualMaterialCents: true,
        billingStatus: true,
        commissionPaidAt: true,
        commissionEmployeeId: true,
        hubspotOwnerEmail: true,
        hubspotOwnerName: true,
        createdByEmployeeId: true,
        buildingId: true,
        building: { select: { name: true } },
        turnoverRequestId: true,
        sov: { select: { items: { select: { id: true, description: true }, orderBy: { order: "asc" } } } },
        projectDate: true,
        projectEndDate: true,
        billingCompletedAt: true,
        createdAt: true,
        laborEntries: {
          select: { id: true, employeeId: true, workDate: true, createdAt: true, hours: true, hourlyRateCents: true },
        },
        materialEntries: { select: { costCents: true } },
        contractorAssignments: { select: { costCents: true } },
        // Change orders roll into the same combined commission row as their
        // parent project (revenue, cost, and the "is this all paid yet" gate
        // below) rather than showing as their own separate row.
        changeOrders: {
          select: {
            id: true,
            title: true,
            status: true,
            billingStatus: true,
            contractValueCents: true,
            estimatedCostCents: true,
            actualLaborCents: true,
            actualMaterialCents: true,
            commissionPaidAt: true,
            completedAt: true,
            updatedAt: true,
            materialEntries: { select: { costCents: true } },
            laborers: {
              select: { id: true, employeeId: true, workDate: true, createdAt: true, hours: true, hourlyRateCents: true },
            },
            contractorAssignments: { select: { costCents: true } },
          },
        },
      },
    }),
    prisma.employee.findMany({
      select: {
        id: true,
        email: true,
        firstName: true,
        lastName: true,
        status: true,
        commissionEligible: true,
        commissionSettings: {
          orderBy: { effectiveFrom: "asc" },
          select: { effectiveFrom: true, commissionEligible: true, commissionRateBps: true },
        },
      },
    }),
    prisma.recurringContractPeriod.findMany({
      include: {
        recurringContract: {
          select: { buildingId: true, startDate: true, commissionEmployeeId: true, building: { select: { name: true } } },
        },
        hubspotInvoices: true,
      },
    }),
  ]);

  const employeeById = new Map(employees.map((employee) => [employee.id, employee]));
  const commissionHistoryById = new Map(employees.map((employee) => [
    employee.id,
    employee.commissionSettings.map((setting) => ({
      effectiveFrom: setting.effectiveFrom.toISOString().slice(0, 10),
      commissionEligible: setting.commissionEligible,
      commissionRateBps: setting.commissionRateBps,
    })) satisfies EmployeeCommissionSetting[],
  ]));
  const settingFor = (employeeId: string, dateKey: string) => commissionSettingOn(
    commissionHistoryById.get(employeeId) ?? [],
    dateKey,
    employeeById.get(employeeId)?.commissionEligible ?? false,
  );

  // Only people ticked Eligible for commission on their profile.
  const representatives = eligibleCommissionRepresentatives(employees.map((employee) => ({
    id: employee.id,
    name: `${employee.firstName} ${employee.lastName}`.trim(),
    commissionEligible: settingFor(employee.id, todayEasternKey()).commissionEligible,
  })));
  const eligibleEmployeesOn = (dateKey: string) => employees
    .filter((employee) => settingFor(employee.id, dateKey).commissionEligible)
    .map(({ id, email, firstName, lastName }) => ({ id, email, firstName, lastName }));
  const nameOf = (id: string | null) => {
    const e = id ? employeeById.get(id) : null;
    return e ? `${e.firstName} ${e.lastName}`.trim() : null;
  };

  // A change order that's VOID/REJECTED never happened, it's excluded from
  // consideration entirely, matching computeProjectActualsWithChangeOrders'
  // own "qualifying" filter. Anything else still open (DRAFT/SUBMITTED/
  // APPROVED/BILLING, or COMPLETED but not yet paid) means the deal isn't
  // fully settled yet, so the whole project's commission row waits rather
  // than showing the base project while a change order is still pending
  // (unit turns don't wait, see settledProjects below).
  function qualifyingChangeOrders<T extends { status: string }>(p: { changeOrders: T[] }): T[] {
    return p.changeOrders.filter((co) => co.status !== "VOID" && co.status !== "REJECTED");
  }

  function isFullyPaidCo(co: { status: string; billingStatus: string | null }): boolean {
    return co.status === "COMPLETED" && isPaidStatus(co.billingStatus);
  }

  // A project only becomes commissionable once its own billing is fully paid
  // (isPaidStatus accepts old and new spellings, see billingStatus.ts) AND
  // every real change order on it is done and
  // paid too. Unbilled/unpaid revenue isn't tracked here at all, so it also
  // doesn't count toward the annual accelerator threshold.
  function isCommissionEligible(p: {
    contractValueCents: number | null;
    billingStatus: string | null;
    changeOrders: { status: string; billingStatus: string | null }[];
  }): boolean {
    if (!p.contractValueCents) return false;
    if (!isPaidStatus(p.billingStatus)) return false;
    return qualifyingChangeOrders(p).every(isFullyPaidCo);
  }

  // A deal's commission date is based on when billing actually completed,
  // not when the work was scheduled, projectDate/projectEndDate are
  // scheduling dates, so billingCompletedAt (when set) is the real signal.
  // When a project has change orders, the combined row is dated to whichever
  // closed last (the project's own billing, or its latest paid CO), that's
  // when it actually became fully commissionable.
  function dealDate(p: {
    billingCompletedAt: Date | null;
    projectEndDate: Date | null;
    projectDate: Date | null;
    createdAt: Date;
    changeOrders: { status: string; completedAt: Date | null; updatedAt: Date }[];
  }): Date {
    const base = p.billingCompletedAt ?? p.projectEndDate ?? p.projectDate ?? p.createdAt;
    const coDates = qualifyingChangeOrders(p).map((co) => co.completedAt ?? co.updatedAt);
    return coDates.length === 0 ? base : new Date(Math.max(base.getTime(), ...coDates.map((d) => d.getTime())));
  }

  // Unit turns are the exception to "every change order must be paid first":
  // a unit that's billed and paid earns its commission now, even while a
  // change order on it (say a repair) is still open. Only its done-and-paid
  // change orders are rolled into the row, the rest join once they're paid.
  const settledProjects = projects.map((p) =>
    p.turnoverRequestId ? { ...p, changeOrders: qualifyingChangeOrders(p).filter(isFullyPaidCo) } : p
  );
  const eligibleProjects = settledProjects.filter(isCommissionEligible);
  const commissionProjects = eligibleProjects.filter((p) => dealDate(p).getUTCFullYear() >= COMMISSION_MIN_YEAR);
  const commissionRecurringPeriods = recurringPeriods.filter(
    (period) => period.periodStart.getUTCFullYear() >= COMMISSION_MIN_YEAR
  );
  const payoutSnapshots = await prisma.commissionPayout.findMany({
    where: {
      OR: [
        { sourceType: "PROJECT", sourceId: { in: commissionProjects.map((project) => project.id) } },
        { sourceType: "RECURRING_PERIOD", sourceId: { in: commissionRecurringPeriods.map((period) => period.id) } },
      ],
    },
    select: { sourceType: true, sourceId: true, amountCents: true, paidAt: true },
  });
  const payoutBySource = new Map(payoutSnapshots.map((payout) => [`${payout.sourceType}:${payout.sourceId}`, payout]));

  // Combined revenue + cost across each project and its (already-verified-
  // paid, by isCommissionEligible above) change orders, same shared
  // methodology the Projects table and dashboard margin widgets use, so this
  // page never quietly disagrees with them on what a project's real value is.
  const actuals = await computeProjectActualsWithChangeOrders(commissionProjects);
  const ownerIdByProject = new Map(commissionProjects.map((project) => {
    const dateKey = dealDate(project).toISOString().slice(0, 10);
    return [project.id, resolveCommissionEmployeeId(project, eligibleEmployeesOn(dateKey))] as const;
  }));

  // Recurring janitorial contract commission: one percent for months 1-12,
  // another for 13-24 (Settings, Commission), $0 after — a separate schedule from one-time deals, keyed
  // off each period's own snapshotted rate rather than margin. See
  // computeRecurringCommissionCents. Computed before the one-time-deal
  // commission calc below, since recurring revenue also counts toward the
  // yearly cumulative threshold (Settings) that unlocks the accelerator rate on deals.
  // Only counts once that month's invoice is actually paid — mirrors the
  // one-time-deal gate above, and matches the Billing page's Recurring tab,
  // which is what marks a period paid. Commission is on the flat monthly
  // amount only, one-off extras (RecurringContractCharge) aren't commissioned.
  const recurring: CommissionRecurring[] = commissionRecurringPeriods
    .map((period) => {
      if (!period.amountCents) return null;
      if (period.billingStatus !== "PAID") return null;
      // A month's own owner (set when a contract changed hands) beats the contract's.
      const assigned = period.commissionEmployeeId ?? period.recurringContract.commissionEmployeeId;
      const periodStartKey = period.periodStart.toISOString().slice(0, 10);
      const setting = assigned ? settingFor(assigned, periodStartKey) : null;
      const ownerId = assigned && setting?.commissionEligible ? assigned : null;
      const monthIndex =
        (period.periodStart.getUTCFullYear() - period.recurringContract.startDate.getUTCFullYear()) * 12 +
        (period.periodStart.getUTCMonth() - period.recurringContract.startDate.getUTCMonth());
      return {
        contractId: period.recurringContractId,
        buildingId: period.recurringContract.buildingId,
        periodId: period.id,
        buildingName: period.recurringContract.building.name,
        periodStart: period.periodStart.toISOString(),
        monthlyRateCents: period.amountCents,
        monthIndex,
        // No eligible salesperson means nobody earns commission on it (e.g.
        // a contract the owner sold himself), the same as a one-time deal
        // with no owner in computeCommissionCentsByDeal.
        commissionCents: ownerId
          ? commissionAmountForDisplay(
              computeRecurringCommissionCents(period.amountCents, monthIndex, periodStartKey, rules, setting?.commissionRateBps),
              payoutBySource.get(`RECURRING_PERIOD:${period.id}`) ?? null,
            )
          : 0,
        commissionRateBps: ownerId ? setting?.commissionRateBps ?? null : null,
        paidAt: payoutBySource.get(`RECURRING_PERIOD:${period.id}`)?.paidAt.toISOString()
          ?? (period.commissionPaidAt ? period.commissionPaidAt.toISOString() : null),
        invoices: invoiceChips(period.hubspotInvoices),
        ownerId,
        ownerName: nameOf(ownerId),
        year: period.periodStart.getUTCFullYear(),
      };
    })
    .filter((r): r is NonNullable<typeof r> => r !== null);

  // Commission rate depends on margin % and is applied to contract value
  // (not margin dollars), plus an accelerator once a rep's cumulative
  // revenue for the calendar year passes the Settings threshold, see computeCommissionCentsByDeal.
  // One event per project, combining its own value with every qualifying
  // change order's (already rolled into contractValueCents/marginCents by
  // computeProjectActualsWithChangeOrders above), since a project that
  // reached this point already has all its change orders finished and paid.
  const dealsForCalc = commissionProjects.map((p) => {
    const a = actuals.get(p.id)!;
    const contractValueCents = a.contractValueCents ?? p.contractValueCents!;
    const marginCents = a.marginCents ?? 0;
    return {
      id: p.id,
      contractValueCents,
      marginPercent: contractValueCents === 0 ? 0 : (marginCents / contractValueCents) * 100,
      ownerId: ownerIdByProject.get(p.id) ?? null,
      commissionRateBps: ownerIdByProject.get(p.id)
        ? settingFor(ownerIdByProject.get(p.id)!, dealDate(p).toISOString().slice(0, 10)).commissionRateBps
        : null,
      // Must match the `completedAt` precedence below — otherwise a deal can be
      // bucketed into one year while displaying a date from a different year,
      // which looks like a bug in the UI.
      date: dealDate(p),
    };
  });
  const recurringRevenueForCalc = recurring.map((r) => ({
    contractValueCents: r.monthlyRateCents,
    ownerId: r.ownerId,
    date: new Date(r.periodStart),
  }));
  const commissionCentsByDeal = computeCommissionCentsByDeal(dealsForCalc, recurringRevenueForCalc, rules);
  const yearByDeal = new Map(dealsForCalc.map((d) => [d.id, d.date.getUTCFullYear()]));

  // HubSpot invoices linked to each row's lines, the same links the Billing
  // page shows: a unit turn's invoices (HubSpotUnitInvoice), and an SOV
  // item's or change order's (HubSpotSovInvoice).
  const [turnInvoices, lineInvoices] = await Promise.all([
    prisma.hubSpotUnitInvoice.findMany({
      where: { turnoverRequestId: { in: commissionProjects.flatMap((p) => p.turnoverRequestId ?? []) } },
      orderBy: { invoiceDate: "desc" },
    }),
    prisma.hubSpotSovInvoice.findMany({
      where: {
        projectId: { in: commissionProjects.map((p) => p.id) },
        OR: [{ sovItemId: { not: null } }, { changeOrderId: { not: null } }],
      },
      orderBy: { invoiceDate: "desc" },
    }),
  ]);
  const liveTurnInvoices = turnInvoices.filter((i) => i.status !== "voided");
  const liveLineInvoices = lineInvoices.filter((i) => i.status !== "voided");
  const invoicedSovItemIds = new Set(liveLineInvoices.flatMap((i) => i.sovItemId ?? []));
  const invoicedChangeOrderIds = new Set(liveLineInvoices.flatMap((i) => i.changeOrderId ?? []));

  const deals: CommissionDeal[] = commissionProjects.map((p) => {
    const a = actuals.get(p.id)!;
    const ownerId = ownerIdByProject.get(p.id) ?? null;
    const qualifyingCOs = qualifyingChangeOrders(p);
    // The combined row only shows as Paid once the project's own commission
    // AND every included change order's have all been marked paid together
    // (see the single combined toggle in CommissionByRep), a partial state
    // (e.g. data from before this was combined) reads as unpaid rather than
    // falsely paid.
    const fullyPaid = !!p.commissionPaidAt && qualifyingCOs.every((co) => !!co.commissionPaidAt);
    const ownTurnInvoices = p.turnoverRequestId ? liveTurnInvoices.filter((i) => i.turnoverRequestId === p.turnoverRequestId) : [];
    const sovItems = p.sov?.items ?? [];
    // Every paid line of this row that has no invoice behind it. A project
    // with no SOV items has nothing an invoice can be linked to, so its own
    // contract always lands here.
    const uninvoicedLines = [
      ...(p.turnoverRequestId
        ? ownTurnInvoices.length === 0 ? ["Unit turn"] : []
        : sovItems.length === 0
          ? ["Contract (no SOV items to link an invoice to)"]
          : sovItems.filter((i) => !invoicedSovItemIds.has(i.id)).map((i) => i.description)),
      ...qualifyingCOs.filter((co) => !invoicedChangeOrderIds.has(co.id)).map((co) => `Change order: ${co.title}`),
    ];
    return {
      projectId: p.id,
      jobTitle: p.jobTitle,
      segment: p.segment,
      ownerId,
      ownerName: nameOf(ownerId),
      buildingId: p.buildingId,
      buildingName: p.building?.name ?? null,
      contractValueCents: a.contractValueCents ?? p.contractValueCents!,
      marginCents: a.marginCents,
      commissionCents: commissionAmountForDisplay(
        commissionCentsByDeal.get(p.id) ?? 0,
        payoutBySource.get(`PROJECT:${p.id}`) ?? null,
      ),
      commissionRateBps: ownerId
        ? settingFor(ownerId, dealDate(p).toISOString().slice(0, 10)).commissionRateBps
        : null,
      paidAt: payoutBySource.get(`PROJECT:${p.id}`)?.paidAt.toISOString() ?? (fullyPaid ? p.commissionPaidAt!.toISOString() : null),
      invoices: invoiceChips([...ownTurnInvoices, ...liveLineInvoices.filter((i) => i.projectId === p.id)]),
      uninvoicedLines,
      isUnitTurn: !!p.turnoverRequestId,
      completedAt: dealDate(p).toISOString(),
      includedChangeOrders: qualifyingCOs.map((co) => ({
        id: co.id,
        title: co.title,
        contractValueCents: co.contractValueCents ?? co.estimatedCostCents ?? 0,
      })),
      year: yearByDeal.get(p.id)!,
    };
  });

  return {
    deals,
    recurring,
    representatives,
  };
}
