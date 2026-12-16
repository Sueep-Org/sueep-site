import { notFound } from "next/navigation";
import { prisma } from "@/lib/prisma";
import {
  getErpAuth,
  canEditScheduleNotes,
  canSeeJobCosts,
  canViewInternalScheduleNotes,
} from "@/lib/erpAuth";
import { costLaborLogs, sumLineCosts } from "@/lib/erp/laborCost";
import { ChangeOrderDetailEditor } from "./ChangeOrderDetailEditor";
import {
  ChangeOrderSigningSection,
  type ContractItem,
} from "./ChangeOrderSigningSection";
import type { CoContractPrefill } from "./CreateCoContractForm";
import type { ContractorRow } from "./ChangeOrderContractorsSection";
import {
  ScheduleNotesSection,
  type ScheduleNoteRow,
} from "../../ScheduleNotesSection";
import { dayKey } from "@/lib/erp/schedule";

export const dynamic = "force-dynamic";

type PageProps = { params: Promise<{ id: string; changeOrderId: string }> };

export default async function ChangeOrderDetailPage({ params }: PageProps) {
  const { id, changeOrderId } = await params;
  const auth = await getErpAuth();
  const isSupervisor = auth?.role === "SUPERVISOR";
  const isEmployee = auth?.role === "EMPLOYEE";

  const [
    changeOrder,
    project,
    employees,
    contracts,
    materialEntries,
    safetyChecks,
    contractors,
    scheduleAssignments,
    projectScheduleAssignments,
  ] = await Promise.all([
    prisma.projectChangeOrder.findFirst({
      where: { id: changeOrderId, projectId: id },
      include: {
        laborers: { orderBy: { createdAt: "asc" } },
        contractorAssignments: {
          orderBy: { createdAt: "desc" },
          include: { contractor: { select: { id: true, name: true } } },
        },
      },
    }),
    prisma.project.findUnique({
      where: { id },
      select: {
        id: true,
        jobTitle: true,
        laborRateCard: true,
        // For Create contract's starting values (client, address, who it goes to)
        clientCompany: { select: { name: true } },
        building: { select: { address: true } },
        workOrderRecord: { select: { siteAddress: true } },
        contacts: {
          where: { email: { not: null } },
          orderBy: [{ isPrimary: "desc" }, { fullName: "asc" }],
          select: { fullName: true, email: true },
        },
      },
    }),
    prisma.employee.findMany({
      orderBy: [{ lastName: "asc" }, { firstName: "asc" }],
      select: {
        id: true,
        firstName: true,
        lastName: true,
        email: true,
        status: true,
        hourlyPayCents: true,
        role: true,
      },
    }),
    prisma.changeOrderContract.findMany({
      where: { changeOrderId },
      orderBy: { createdAt: "asc" },
      select: {
        id: true,
        contractPdfFilename: true,
        docusealTemplateId: true,
        signingStatus: true,
        customerEmail: true,
        docusealSubmissionId: true,
        signedAt: true,
        signedDocumentUrl: true,
        sentAt: true,
      },
    }),
    prisma.changeOrderMaterialEntry.findMany({
      where: { changeOrderId },
      orderBy: { usedOn: "desc" },
    }),
    prisma.dailySafetyCheck.findMany({
      where: { projectId: id },
      orderBy: { checkDate: "desc" },
      include: {
        workers: {
          orderBy: { createdAt: "asc" },
          include: {
            incidents: {
              orderBy: { createdAt: "desc" },
              select: {
                id: true,
                status: true,
                violationCount: true,
                createdAt: true,
              },
            },
          },
        },
      },
    }),
    prisma.contractor.findMany({
      orderBy: { name: "asc" },
      select: { id: true, name: true, status: true },
    }),
    prisma.changeOrderDayAssignment.findMany({
      where: { changeOrderId },
      orderBy: { date: "desc" },
      select: {
        id: true,
        date: true,
        comment: true,
        dayNote: true,
        internalNote: true,
        externalNote: true,
      },
    }),
    prisma.projectDayAssignment.findMany({
      where: { projectId: id, changeOrders: { some: { id: changeOrderId } } },
      orderBy: { date: "desc" },
      select: {
        id: true,
        date: true,
        comment: true,
        dayNote: true,
        internalNote: true,
        externalNote: true,
      },
    }),
  ]);

  if (!changeOrder || !project) notFound();

  const contractorRows: ContractorRow[] = changeOrder.contractorAssignments.map(
    (a) => ({
      id: a.id,
      contractorId: a.contractorId,
      contractorName: a.contractor.name,
      role: a.role,
      assignedDate: a.assignedDate ? a.assignedDate.toISOString() : null,
      startDate: a.startDate ? a.startDate.toISOString() : null,
      endDate: a.endDate ? a.endDate.toISOString() : null,
      notes: a.notes,
      costCents: a.costCents ?? null,
    }),
  );

  const todayDateStr = new Date().toLocaleDateString("en-CA", {
    timeZone: "America/New_York",
  });
  const safetyPassedKeysArr: string[] = [];
  const safetyCheckRows = safetyChecks.map((check) => {
    const dateStr = check.checkDate.toLocaleDateString("en-CA", {
      timeZone: "America/New_York",
    });
    for (const w of check.workers) {
      if (w.passed) {
        if (w.employeeId)
          safetyPassedKeysArr.push(`emp:${w.employeeId}:${dateStr}`);
        safetyPassedKeysArr.push(
          `name:${w.workerName.toLowerCase()}:${dateStr}`,
        );
      }
    }
    return {
      id: check.id,
      checkDate: check.checkDate.toISOString(),
      supervisorName: check.supervisorName,
      hasGroupPhoto: check.groupPhotoData != null,
      groupPhotoUploadedAt: check.groupPhotoUploadedAt
        ? check.groupPhotoUploadedAt.toISOString()
        : null,
      hasArrivalPhoto: check.siteArrivalPhotoData != null,
      siteArrivalPhotoUploadedAt: check.siteArrivalPhotoUploadedAt
        ? check.siteArrivalPhotoUploadedAt.toISOString()
        : null,
      approvedForWork: check.approvedForWork,
      approvedAt: check.approvedAt ? check.approvedAt.toISOString() : null,
      notes: check.notes,
      workers: check.workers.map((w) => ({
        id: w.id,
        workerName: w.workerName,
        employeeId: w.employeeId,
        hasVest: w.hasVest,
        hasHardHat: w.hasHardHat,
        hasBoots: w.hasBoots,
        hasUniform: w.hasUniform,
        hasPhoto: w.photoData != null,
        photoUploadedAt: w.photoUploadedAt
          ? w.photoUploadedAt.toISOString()
          : null,
        passed: w.passed,
        notes: w.notes,
        incidents: w.incidents.map((inc) => ({
          id: inc.id,
          status: inc.status,
          violationCount: inc.violationCount,
          createdAt: inc.createdAt.toISOString(),
        })),
      })),
    };
  });
  const hasApprovedCheckToday = safetyChecks.some((check) => {
    const checkStr = check.checkDate.toLocaleDateString("en-CA", {
      timeZone: "America/New_York",
    });
    return checkStr === todayDateStr && check.approvedForWork;
  });

  // Same shared labor cost rule as payroll and the Projects table (laborCost.ts).
  const laborCosts = await costLaborLogs(
    [],
    changeOrder.laborers.map((l) => ({ ...l, workerName: l.name })),
  );
  const computedLaborCents = sumLineCosts(changeOrder.laborers, laborCosts);
  const computedMaterialCents = materialEntries.reduce(
    (s, e) => s + e.costCents,
    0,
  );

  const data = {
    id: changeOrder.id,
    createdAt: changeOrder.createdAt.toISOString(),
    requestedDate: changeOrder.requestedDate?.toISOString() ?? null,
    startDate: changeOrder.startDate?.toISOString() ?? null,
    endDate: changeOrder.endDate?.toISOString() ?? null,
    completedAt: changeOrder.completedAt?.toISOString() ?? null,
    title: changeOrder.title,
    description: changeOrder.description,
    requestedBy: changeOrder.requestedBy,
    supervisor: changeOrder.supervisor,
    status: changeOrder.status as
      | "DRAFT"
      | "SUBMITTED"
      | "APPROVED"
      | "REJECTED"
      | "VOID"
      | "BILLING"
      | "COMPLETED",
    billingStatus: changeOrder.billingStatus,
    statusNote: changeOrder.statusNote,
    statusNoteBy: changeOrder.statusNoteBy,
    statusNoteAt: changeOrder.statusNoteAt?.toISOString() ?? null,
    percentInvoiced: changeOrder.percentInvoiced,
    estimatedCostCents: changeOrder.estimatedCostCents,
    estimatedDays: changeOrder.estimatedDays,
    contractValueCents: changeOrder.contractValueCents,
    estMaterialCents: changeOrder.estMaterialCents,
    estTravelCents: changeOrder.estTravelCents,
    estLaborCents: changeOrder.estLaborCents,
    actualLaborCents: changeOrder.actualLaborCents,
    actualMaterialCents: changeOrder.actualMaterialCents,
    actualTravelCents: changeOrder.actualTravelCents,
    estHours: changeOrder.estHours,
    actualHours: changeOrder.actualHours,
    estLaborers: changeOrder.estLaborers,
    estSupervisors: changeOrder.estSupervisors,
    noCrewRequired: changeOrder.noCrewRequired,
    computedLaborCents,
    computedMaterialCents,
    materialEntries: materialEntries.map((e) => ({
      id: e.id,
      usedOn: e.usedOn.toISOString(),
      category: e.category,
      itemName: e.itemName,
      quantity: e.quantity,
      unit: e.unit,
      costCents: e.costCents,
      notes: e.notes,
    })),
    laborers: changeOrder.laborers.map((l) => {
      const cost = laborCosts.get(l.id);
      const split = cost
        ? { regHours: cost.regHours, otHours: cost.otHours }
        : { regHours: l.hours, otHours: 0 };
      return {
        id: l.id,
        employeeId: l.employeeId,
        name: l.name,
        role: l.role,
        workDate: l.workDate.toISOString(),
        hours: l.hours,
        clockIn: l.clockIn ?? null,
        regHours: split.regHours,
        otHours: split.otHours,
        hourlyRateCents: l.hourlyRateCents,
        taskDescription: l.taskDescription,
        qualityRating: l.qualityRating ?? null,
        qualityNotes: l.qualityNotes ?? null,
        completed: l.completed ?? false,
      };
    }),
  };

  const initialContracts: ContractItem[] = contracts.map((c) => ({
    id: c.id,
    contractPdfFilename: c.contractPdfFilename,
    docusealTemplateId: c.docusealTemplateId,
    signingStatus: c.signingStatus,
    customerEmail: c.customerEmail,
    docusealSubmissionId: c.docusealSubmissionId,
    signedAt: c.signedAt?.toISOString() ?? null,
    signedDocumentUrl: c.signedDocumentUrl,
    sentAt: c.sentAt?.toISOString() ?? null,
  }));

  // Create contract (Signing tab): roles that see job costs, starting from this change order.
  const dayKey = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : "");
  const contractPrefill: CoContractPrefill | null =
    auth && canSeeJobCosts(auth.role) && changeOrder
      ? {
          coTitle: changeOrder.title,
          scope: changeOrder.description ?? "",
          startDateKey: dayKey(changeOrder.startDate),
          endDateKey: dayKey(changeOrder.endDate),
          laborRateCard: project?.laborRateCard ?? null,
          totalCents: changeOrder.contractValueCents,
          cleaners: changeOrder.estLaborers,
          foremen: changeOrder.estSupervisors,
          days: changeOrder.estimatedDays,
          clientCompany: project?.clientCompany?.name ?? "",
          clientAddress:
            project?.workOrderRecord?.siteAddress ??
            project?.building?.address ??
            "",
          contacts: (project?.contacts ?? []).map((c) => ({
            name: c.fullName,
            email: c.email!,
          })),
        }
      : null;

  return (
    <div className="mx-auto w-full max-w-4xl space-y-6 px-4 sm:px-0">
      <ChangeOrderDetailEditor
        projectId={id}
        projectTitle={project.jobTitle}
        laborRateCard={project.laborRateCard}
        data={data}
        employees={employees}
        isSupervisor={isSupervisor}
        isEmployee={isEmployee}
        safetyChecks={safetyCheckRows}
        safetyPassedKeys={safetyPassedKeysArr}
        hasApprovedCheckToday={hasApprovedCheckToday}
        contractors={contractors}
        contractorRows={contractorRows}
        signingContent={
          <ChangeOrderSigningSection
            projectId={id}
            changeOrderId={changeOrderId}
            initialContracts={initialContracts}
            coStatus={changeOrder.status}
            prefill={contractPrefill}
          />
        }
      />
      <ScheduleNotesSection
        canEdit={!!auth && canEditScheduleNotes(auth.role)}
        canViewInternal={!!auth && canViewInternalScheduleNotes(auth.role)}
        rows={(() => {
          const canEditNotes = !!auth && canEditScheduleNotes(auth.role);
          const canViewInternal =
            !!auth && canViewInternalScheduleNotes(auth.role);
          return [
            ...scheduleAssignments.map(
              (row): ScheduleNoteRow => ({
                id: row.id,
                ownerType: "changeOrder",
                ownerId: changeOrderId,
                dateKey: dayKey(row.date),
                label: "Change Order schedule",
                dayNote: row.dayNote,
                legacyComment: row.comment,
                internalNote: canViewInternal ? row.internalNote : null,
                externalNote: row.externalNote,
              }),
            ),
            ...projectScheduleAssignments.map(
              (row): ScheduleNoteRow => ({
                id: row.id,
                ownerType: "project",
                ownerId: id,
                dateKey: dayKey(row.date),
                label: "Project schedule · Change Order",
                dayNote: row.dayNote,
                legacyComment: row.comment,
                internalNote: canViewInternal ? row.internalNote : null,
                externalNote: row.externalNote,
              }),
            ),
          ]
            .filter(
              (row) =>
                canEditNotes ||
                row.dayNote ||
                row.legacyComment ||
                row.internalNote ||
                row.externalNote,
            )
            .sort((a, b) => b.dateKey.localeCompare(a.dateKey));
        })()}
      />
    </div>
  );
}
