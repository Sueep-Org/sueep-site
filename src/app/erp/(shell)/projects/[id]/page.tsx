import { notFound } from "next/navigation";
import { getDefaultNotifyEmails } from "@/lib/notificationSettings";
import { prisma } from "@/lib/prisma";
import { parseHubSpotPipelineStageMap } from "@/lib/hubspot/pipelineStages";
import { hasActiveChangeOrder } from "@/lib/erp/projectLifecycle";
import {
  getErpAuth,
  canEditPricing,
  canEditScheduleNotes,
  canViewInternalScheduleNotes,
  canSeeFinancials,
  canOverrideQualityChecklist,
  canOverrideSafetyCheck,
  canManageInsurance,
  canManageCommunications,
  canViewCompanies,
  canEditCompanies,
  isPmLevel,
} from "@/lib/erpAuth";
import {
  companyOptionLabel,
  overrideFromColumns,
} from "@/lib/erp/clientCompanies";
import { loadCompanyOptions } from "@/lib/erp/clientCompaniesServer";
import { loadProjectInvoiceDestination } from "@/lib/erp/invoiceDestination";
import { ProjectCompanySection } from "./ProjectCompanySection";
import { coiWarningLabel, projectCoiStatus } from "@/lib/erp/projectCois";
import { ProjectCoisTab } from "./ProjectCoisTab";
import { ProjectCommunicationsTab } from "./ProjectCommunicationsTab";
import { loadJobRequirements, subGaps } from "@/lib/erp/subRequirements";
import { insuranceWarning } from "@/lib/erp/subCoverage";
import { requirementSummary } from "@/lib/erp/insurance";
import {
  checklistCompletionPct,
  CHECKLIST_LABOR_THRESHOLD_PCT,
} from "@/lib/erp/unitTurnoverChecklistTemplate";
import { ENFORCE_LABOR_CHECKLIST_GATES } from "@/lib/erp/laborChecklistGates";
import { ProjectCommissionOwnerEditor } from "./ProjectCommissionOwnerEditor";
import { costLaborLogs, sumLineCosts } from "@/lib/erp/laborCost";
import {
  computeProjectActualsWithChangeOrders,
  changeOrderValueCents,
  isQualifyingChangeOrder,
} from "@/lib/erp/projectMargin";
import { ProjectSetupEditor } from "./ProjectSetupEditor";
import { ProjectFinancialsEditor } from "./ProjectFinancialsEditor";
import { billingPageHref, projectBillingHref } from "@/lib/erp/billingStatus";
import { ProjectLienEditor } from "./ProjectLienEditor";
import { ProjectLaborSection } from "./ProjectLaborSection";
import { ProjectContractorSection } from "./ProjectContractorSection";
import { ProjectDeleteButton } from "./ProjectDeleteButton";
import { MarkJobCompleteButton } from "./MarkJobCompleteButton";
import { ProjectChangeOrdersSection } from "./ProjectChangeOrdersSection";
import { SupervisorChangeOrderRequestForm } from "./SupervisorChangeOrderRequestForm";
import { ProjectJobTitleEditor } from "./ProjectJobTitleEditor";
import { ProjectMaterialsSection } from "./ProjectMaterialsSection";
import { DetailTabs, type DetailTab } from "@/app/erp/components/DetailTabs";
import { ProjectWorkOrderNotifier } from "./ProjectWorkOrderNotifier";
import { cleanContactList } from "@/lib/erp/workOrderContacts";
import { ProjectChecklistSection } from "./ProjectChecklistSection";
import { ProjectUnitTurnoverChecklist } from "./ProjectUnitTurnoverChecklist";
import { SubPhotosPanel } from "./SubPhotosPanel";
import { BuildingPricingPackageEditor } from "@/app/erp/(shell)/buildings/BuildingPricingPackageEditor";
import { UnitScopeCard } from "./UnitScopeCard";
import { UnitInvoiceChips } from "@/app/erp/components/UnitInvoiceChips";
import { HubSpotDocumentsSection } from "@/app/erp/components/HubSpotDocumentsSection";
import { UnitScopeEditor } from "./UnitScopeEditor";
import { UnitScopeChecklist } from "./UnitScopeChecklist";
import {
  contractedTurnoverScope,
  parseCompletedScopeItems,
} from "@/lib/erp/turnoverScope";
import { ProjectSOVSection } from "./ProjectSOVSection";
import type { SOVItem } from "./ProjectSOVSection";
import { WorkOrderAttachmentsSection } from "./WorkOrderAttachmentsSection";
import { ProjectSafetySection } from "./ProjectSafetySection";
import { RealEstateProjectDetails } from "./RealEstateProjectDetails";
import { RealEstatePricingPackageEditor } from "./RealEstatePricingPackageEditor";
import { NewQualityCheckForm } from "@/app/erp/(shell)/quality-checks/NewQualityCheckForm";
import { QualityChecksTable } from "@/app/erp/(shell)/quality-checks/QualityChecksTable";
import {
  ProjectSigningSection,
  type ProjectContractItem,
} from "./ProjectSigningSection";
import { ProjectNotesSection } from "./ProjectNotesSection";
import { resolveCommissionEmployeeId } from "@/lib/erp/commission";
import { ProjectsBackLink } from "@/app/erp/components/ProjectsBackLink";
import { ProjectInviteResponses } from "./ProjectInviteResponses";
import { inviteResponsesForProject } from "@/lib/erp/scheduleConfirmations";
import {
  ScheduleNotesSection,
  type ScheduleNoteRow,
} from "./ScheduleNotesSection";
import { dayKey } from "@/lib/erp/schedule";
import { todayEasternKey } from "@/lib/erp/dates";
import { ProjectSubCoRequests } from "./ProjectSubCoRequests";
import { loadSubCoTab } from "@/lib/erp/subCoRequestReview";
import { ProjectProposalsSection } from "./ProjectProposalsSection";
import { canSeeProposals } from "@/lib/erp/subBids";
import { serializeSubBid, subBidInclude } from "@/lib/erp/subBidRows";
import { loadAllSubScoresCached } from "@/lib/erp/subBidStats";
import { loadPastBidders } from "@/lib/erp/subBidLinks";

export const dynamic = "force-dynamic";

type PageProps = { params: Promise<{ id: string }> };

/**
 * Which project tabs share a dropdown, and the shorter name each one gets
 * inside it. Tabs keep their own label as the URL key, so links like
 * ?tab=Financials still land on the right one. Tabs not listed stay on the
 * bar by themselves.
 */
const PROJECT_TAB_GROUPS: { label: string; members: Record<string, string> }[] =
  [
    {
      label: "Financials",
      members: {
        Financials: "Summary",
        Materials: "Materials",
        "Pricing Package": "Pricing Package",
        "Invoices & Quotes": "Invoices & Quotes",
        Proposals: "Proposals",
        Liens: "Liens",
      },
    },
    {
      label: "Labor",
      members: { Labor: "Hourly", Contractors: "Contractors" },
    },
    // Sub Photos shows as Sub Reviews (same as the menu page); the key stays for ?tab= links in the schedule.
    {
      label: "Quality & Safety",
      members: {
        Checklist: "Checklist",
        "Sub Photos": "Sub Reviews",
        "Safety Checklist": "Safety Checklist",
        "Quality Checks": "Quality Checks",
      },
    },
    // Keeps "CO Requests" as the URL key: links in emails already sent use it (subCoOutcome.ts).
    {
      label: "Change Orders",
      members: {
        "Change Orders": "Change orders",
        "CO Requests": "Requests from subs",
      },
    },
  ];

/** Folds the flat tab list into PROJECT_TAB_GROUPS, each group sitting where its first tab was. */
function groupProjectTabs(
  flat: { label: string; content: React.ReactNode }[],
): DetailTab[] {
  const out: DetailTab[] = [];
  const groups = new Map<
    string,
    { label: string; menuLabel: string; content: React.ReactNode }[]
  >();
  for (const tab of flat) {
    const group = PROJECT_TAB_GROUPS.find((g) => tab.label in g.members);
    if (!group) {
      out.push(tab);
      continue;
    }
    let children = groups.get(group.label);
    if (!children) {
      children = [];
      groups.set(group.label, children);
      out.push({ label: group.label, children });
    }
    children.push({ ...tab, menuLabel: group.members[tab.label] });
  }
  return out;
}

export default async function ProjectDetailPage({ params }: PageProps) {
  const { id } = await params;
  const auth = await getErpAuth();
  // Ticked by default under Notify employees on change orders (Email Settings).
  const { emails: defaultNotifyEmails } = await getDefaultNotifyEmails();
  const isSupervisor = auth?.role === "SUPERVISOR";
  const isEmployee = auth?.role === "EMPLOYEE";
  const canEditSOV = !!auth && canEditPricing(auth.role);
  const canEditPricingForRole = auth ? canEditPricing(auth.role) : false;
  // Commission owner assignment — semantically canSeeFinancials, not
  // canEditPayInfo (same role set today, but this is about commission
  // visibility, not compensation fields, so it shouldn't move if the two
  // predicates ever diverge again).
  const canSeeCommission = auth ? canSeeFinancials(auth.role) : false;
  const canSeeCois = auth ? canManageInsurance(auth.role) : false;
  const cfg = parseHubSpotPipelineStageMap();
  const [
    project,
    laborEmployees,
    contractors,
    changeOrders,
    materialEntries,
    checklistItems,
    workOrderRecord,
    sov,
    safetyChecks,
    erpSupervisorUsers,
    qualityChecks,
    currentErpUser,
    projectScheduleAssignments,
    coScheduleAssignments,
  ] = await Promise.all([
    prisma.project.findUnique({
      where: { id },
      include: {
        laborEntries: {
          orderBy: { workDate: "desc" },
          include: {
            employee: { select: { firstName: true, lastName: true } },
            sovItems: { select: { id: true } },
          },
        },
        contractorAssignments: {
          orderBy: { createdAt: "desc" },
          include: {
            contractor: { select: { id: true, name: true } },
            sovItems: { select: { id: true } },
          },
        },
        contacts: {
          orderBy: [{ isPrimary: "desc" }, { createdAt: "asc" }],
          select: {
            id: true,
            fullName: true,
            role: true,
            email: true,
            phone: true,
          },
        },
        building: {
          select: { id: true, name: true, address: true, pricingPackage: true },
        },
        contracts: { orderBy: { createdAt: "asc" } },
        turnoverRequest: {
          select: {
            id: true,
            unitNumber: true,
            bedrooms: true,
            bathrooms: true,
            isPartialTurn: true,
            partialTurnLayout: true,
            sqft: true,
            unitQuality: true,
            fullClean: true,
            fullPaint: true,
            touchUpPaint: true,
            carpetCleaning: true,
            materialsAdditional: true,
            ceilingPaint: true,
            compounding: true,
            otherWork: true,
            otherDescription: true,
            otherCents: true,
            selectedCustomLineItemIds: true,
            priceCents: true,
            status: true,
            completedScopeItems: true,
            moveOutDate: true,
            moveInDate: true,
          },
        },
        notes: {
          orderBy: { createdAt: "desc" },
          select: {
            id: true,
            body: true,
            createdAt: true,
            authorName: true,
            authorUserId: true,
          },
        },
        unitTurnoverChecklist: { select: { completedItems: true } },
        cois: {
          select: {
            id: true,
            holderId: true,
            holderName: true,
            issuedOn: true,
            createdAt: true,
            expiresAt: true,
          },
        },
      },
    }),
    prisma.employee.findMany({
      orderBy: [{ lastName: "asc" }, { firstName: "asc" }],
      select: {
        id: true,
        firstName: true,
        lastName: true,
        hourlyPayCents: true,
        role: true,
        status: true,
        email: true,
        commissionEligible: true,
      },
    }),
    prisma.contractor.findMany({
      orderBy: { name: "asc" },
      select: {
        id: true,
        name: true,
        status: true,
        hasInsurance: true,
        glExpiresAt: true,
        autoExpiresAt: true,
        umbrellaExpiresAt: true,
        workersCompExpiresAt: true,
        workersCompExempt: true,
      },
    }),
    prisma.projectChangeOrder.findMany({
      where: { projectId: id },
      orderBy: { createdAt: "desc" },
      include: {
        laborers: { orderBy: { createdAt: "asc" } },
        materialEntries: { select: { costCents: true } },
        contractorAssignments: { select: { costCents: true } },
      },
    }),
    prisma.materialEntry.findMany({
      where: { projectId: id },
      orderBy: { usedOn: "desc" },
    }),
    prisma.projectChecklistItem.findMany({
      where: { projectId: id },
      orderBy: [{ date: "desc" }, { createdAt: "asc" }],
    }),
    prisma.projectWorkOrderRecord.findUnique({ where: { projectId: id } }),
    prisma.projectSOV.findUnique({
      where: { projectId: id },
      include: { items: { orderBy: [{ order: "asc" }, { createdAt: "asc" }] } },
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
    prisma.erpUser.findMany({
      where: { role: "SUPERVISOR" },
      select: { id: true, email: true },
      orderBy: { email: "asc" },
    }),
    prisma.qualityCheck.findMany({
      where: {
        OR: [
          { projectId: id },
          // also pick up checks filed against this project's turnover request (janitorial)
          { turnoverRequest: { projects: { some: { id } } } },
        ],
      },
      orderBy: { createdAt: "desc" },
      include: {
        turnoverRequest: { include: { building: true } },
        project: { select: { id: true, jobTitle: true } },
        sovItems: { select: { id: true, description: true } },
      },
    }),
    // auth.uid is the Firebase UID (from the session token), not the ErpUser.id — resolve the actual row.
    auth?.uid
      ? prisma.erpUser.findUnique({
          where: { firebaseUid: auth.uid },
          select: { id: true },
        })
      : Promise.resolve(null),
    prisma.projectDayAssignment.findMany({
      where: { projectId: id },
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
    prisma.changeOrderDayAssignment.findMany({
      where: { changeOrder: { projectId: id } },
      orderBy: { date: "desc" },
      select: {
        id: true,
        date: true,
        comment: true,
        dayNote: true,
        internalNote: true,
        externalNote: true,
        changeOrder: { select: { id: true, title: true } },
      },
    }),
  ]);
  if (!project) notFound();

  const showCompanies = !!auth && canViewCompanies(auth.role);
  const isTurnover = project.segment === "JANITORIAL_TURNOVER_REQUESTS";

  // Subs must carry what the GC requires on this job. Warn on any who fall
  // short (insurance roles only).
  async function loadContractorInsurance(): Promise<
    | { required: string[]; sources: string[]; gaps: Record<string, string[]> }
    | undefined
  > {
    const jobReq = (await loadJobRequirements([project!.id])).get(project!.id);
    if (!jobReq) return undefined;
    const subIds = [
      ...new Set(project!.contractorAssignments.map((a) => a.contractorId)),
    ];
    const subs = await prisma.contractor.findMany({
      where: { id: { in: subIds } },
      select: {
        id: true,
        glOccurrenceCents: true,
        glAggregateCents: true,
        autoLimitCents: true,
        umbrellaLimitCents: true,
        workersCompExpiresAt: true,
        workersCompExempt: true,
        sueepAdditionalInsured: true,
        sueepWaiverOfSubrogation: true,
        sueepPrimaryNoncontributory: true,
      },
    });
    return {
      required: requirementSummary(jobReq),
      sources: jobReq.sources,
      gaps: Object.fromEntries(subs.map((s) => [s.id, subGaps(s, jobReq)])),
    };
  }

  // Everything below needs only the project, so it all runs at once instead
  // of one step after another (each step is a database round trip).
  const [
    [companyOptions, invoiceDestination],
    companyCutoffDay,
    supervisorEmployees,
    unitInvoiceRows,
    lineCosts,
    contractorInsurance,
    inviteResponses,
    subCoTab,
    proposals,
  ] = await Promise.all([
    showCompanies
      ? Promise.all([
          loadCompanyOptions([project.clientCompanyId]),
          loadProjectInvoiceDestination(project.id),
        ])
      : Promise.resolve<
          [
            Awaited<ReturnType<typeof loadCompanyOptions>>,
            Awaited<ReturnType<typeof loadProjectInvoiceDestination>>,
          ]
        >([[], null]),
    // The client company's cutoff, shown as the default under this job's own.
    project.clientCompanyId
      ? prisma.clientCompany
          .findUnique({
            where: { id: project.clientCompanyId },
            select: { billingCutoffDay: true },
          })
          .then((c) => c?.billingCutoffDay ?? null)
      : Promise.resolve(null),
    // Display names for ERP supervisors from employee records, in one query.
    erpSupervisorUsers.length
      ? prisma.employee.findMany({
          where: {
            OR: erpSupervisorUsers.map((u) => ({
              email: { equals: u.email, mode: "insensitive" as const },
            })),
          },
          select: { email: true, firstName: true, lastName: true },
        })
      : Promise.resolve([]),
    project.turnoverRequest && canSeeCommission
      ? prisma.hubSpotUnitInvoice.findMany({
          where: { turnoverRequestId: project.turnoverRequest.id },
          orderBy: { invoiceDate: "desc" },
        })
      : Promise.resolve([]),
    // Costs and margin come from the one shared calculation (projectMargin.ts),
    // the same numbers the Projects table, dashboard, commission and Finance
    // tab show for this project.
    costLaborLogs(
      project.laborEntries,
      changeOrders.flatMap((co) =>
        co.laborers.map((l) => ({ ...l, workerName: l.name })),
      ),
    ),
    canSeeCois ? loadContractorInsurance() : Promise.resolve(undefined),
    inviteResponsesForProject(project.id).catch(() => []),
    // Subs' change order requests, office roles only (shows our charge and the sub pay)
    isTurnover && auth && isPmLevel(auth.role)
      ? loadSubCoTab(project.id)
      : Promise.resolve(null),
    canSeeProposals(auth?.role)
      ? Promise.all([
          prisma.subBid.findMany({
            where: { projectId: project.id },
            include: subBidInclude,
          }),
          loadAllSubScoresCached(),
          loadPastBidders(),
        ])
      : Promise.resolve(null),
  ]);

  // Commission owner must be someone ticked Eligible for commission on their profile.
  const commissionEligibleEmployees = laborEmployees.filter(
    (e) => e.commissionEligible,
  );

  // What the editor's "Auto" option resolves to absent an explicit override
  // — same resolver the Employee "Commission" tab uses, so the two always agree.
  const autoMatchedEmployeeId = resolveCommissionEmployeeId(
    {
      commissionEmployeeId: null,
      hubspotOwnerEmail: project.hubspotOwnerEmail,
      hubspotOwnerName: project.hubspotOwnerName,
      createdByEmployeeId: project.createdByEmployeeId,
    },
    commissionEligibleEmployees,
  );
  const autoMatchedCommissionEmployee =
    commissionEligibleEmployees.find((e) => e.id === autoMatchedEmployeeId) ??
    null;

  // Display names for ERP supervisors from employee records
  const employeeByEmail = new Map<
    string,
    { firstName: string; lastName: string }
  >();
  for (const e of supervisorEmployees)
    if (e.email && !employeeByEmail.has(e.email.toLowerCase()))
      employeeByEmail.set(e.email.toLowerCase(), e);
  const erpSupervisors = erpSupervisorUsers.map((u) => {
    const emp = employeeByEmail.get(u.email.toLowerCase());
    const displayName = emp
      ? `${emp.firstName} ${emp.lastName}`.trim()
      : u.email.split("@")[0];
    return { id: u.id, email: u.email, displayName };
  });

  // Build serializable array of keys for labor warning badge: "emp:{id}:{date}" or "name:{lower}:{date}"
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

  const sovItems: SOVItem[] = (sov?.items ?? []).map((item) => ({
    id: item.id,
    order: item.order,
    description: item.description,
    scheduledValueCents: item.scheduledValueCents,
    completed: item.completed,
    completedAt: item.completedAt?.toISOString() ?? null,
    billingStatus: item.billingStatus,
    voidReason: item.voidReason,
    paidAt: item.paidAt?.toISOString() ?? null,
  }));

  function stripDescLines(desc: string | null, labels: string[]) {
    if (!desc) return desc;
    const prefixes = labels.map((label) => `${label.toLowerCase()}:`);
    return (
      desc
        .split(/\r?\n/)
        .filter(
          (line) =>
            !prefixes.some((prefix) =>
              line.trim().toLowerCase().startsWith(prefix),
            ),
        )
        .join("\n")
        .trim() || null
    );
  }
  const unitInvoices = unitInvoiceRows.map((i) => ({
    id: i.id,
    invoiceNumber: i.invoiceNumber,
    status: i.status,
    dueDate: i.dueDate?.toISOString() ?? null,
    paidDate: i.paidDate?.toISOString() ?? null,
    amountCents: i.amountCents,
    viewUrl: i.viewUrl,
    pdfUrl: i.pdfUrl,
  }));
  // Once the unit's overall status is COMPLETED, every contracted scope item
  // counts as done regardless of what was individually checked off along the
  // way, that's the whole point of the overall status. Otherwise, only what
  // was actually toggled complete counts.
  const contractedScopeItems = project.turnoverRequest
    ? contractedTurnoverScope(project.turnoverRequest)
    : [];
  // completedScopeItems is force-persisted to the full contracted scope the
  // moment the unit actually completes (Project.status -> COMPLETE, see
  // becomingComplete in /api/erp/projects/[id]), so it's already correct to
  // read directly — no need to special-case turnoverRequest.status here.
  const completedScopeItems = project.turnoverRequest
    ? parseCompletedScopeItems(project.turnoverRequest.completedScopeItems)
    : [];
  const checklistCompletedItems = (project.unitTurnoverChecklist
    ?.completedItems ?? {}) as Record<string, boolean>;
  const qualityChecklistMeetsLaborThreshold =
    checklistCompletionPct(checklistCompletedItems) >=
    CHECKLIST_LABOR_THRESHOLD_PCT;
  const canOverrideChecklist = auth
    ? canOverrideQualityChecklist(auth.role)
    : false;
  const canOverrideSafety = auth ? canOverrideSafetyCheck(auth.role) : false;
  const qualityChecklistBlocking =
    ENFORCE_LABOR_CHECKLIST_GATES &&
    isTurnover &&
    !qualityChecklistMeetsLaborThreshold &&
    !canOverrideChecklist;
  // "Property" duplicates the page title (building - unit) and "Units" duplicates the Unit
  // Scope card shown above this block — both already shown elsewhere on Overview, so they're
  // dropped from the raw "Submitted details" dump.
  const displayDescription = isTurnover
    ? stripDescLines(project.description, ["Property", "Units"])
    : project.description;

  const actuals = (
    await computeProjectActualsWithChangeOrders(
      [
        {
          id: project.id,
          contractValueCents: project.contractValueCents,
          actualLaborCents: project.actualLaborCents,
          actualMaterialCents: project.actualMaterialCents,
          actualTravelCents: project.actualTravelCents,
          laborEntries: project.laborEntries,
          materialEntries,
          contractorAssignments: project.contractorAssignments,
          changeOrders,
        },
      ],
      lineCosts,
    )
  ).get(project.id)!;
  const contractorCostCents = actuals.base.contractorCents;
  const laborCentsFromLogs = sumLineCosts(project.laborEntries, lineCosts);
  const hoursFromLogs = project.laborEntries.reduce((s, e) => s + e.hours, 0);
  // Actual days worked = distinct calendar dates with a labor log, not a
  // simple date-span — a project can run for weeks without being worked every day.
  const daysFromLogs = new Set(
    project.laborEntries.map((e) => e.workDate.toISOString().slice(0, 10)),
  ).size;

  const isManual = !project.hubspotDealId;
  const isPostConstruction = cfg?.postConstruction.pipelineId
    ? project.hubspotPipelineId === cfg.postConstruction.pipelineId
    : true;

  const todayDateStr = new Date().toLocaleDateString("en-CA", {
    timeZone: "America/New_York",
  });
  const hasApprovedCheckToday =
    isPostConstruction &&
    safetyChecks.some((check) => {
      const checkStr = check.checkDate.toLocaleDateString("en-CA", {
        timeZone: "America/New_York",
      });
      return checkStr === todayDateStr && check.approvedForWork;
    });
  const safetyCheckBlocking =
    ENFORCE_LABOR_CHECKLIST_GATES &&
    isPostConstruction &&
    !hasApprovedCheckToday &&
    !canOverrideSafety;
  const pipelineOptions = cfg
    ? [
        { id: cfg.postConstruction.pipelineId, label: "Post-Construction" },
        { id: cfg.janitorial.pipelineId, label: "Janitorial" },
      ].filter((o) => o.id?.trim())
    : [];

  const laborRows = project.laborEntries.map((e) => {
    const cost = lineCosts.get(e.id);
    const split = cost
      ? { regHours: cost.regHours, otHours: cost.otHours }
      : { regHours: e.hours, otHours: 0 };
    return {
      id: e.id,
      employeeId: e.employeeId,
      employeeName: e.employee
        ? `${e.employee.firstName} ${e.employee.lastName}`.trim() || null
        : null,
      workDate: e.workDate.toISOString(),
      workerName: e.workerName,
      role: e.role,
      hours: e.hours.toString(),
      clockIn: e.clockIn ?? null,
      commuteHours: e.commuteHours ?? null,
      transportationMethod: e.transportationMethod ?? null,
      regHours: split.regHours,
      otHours: split.otHours,
      hourlyRateCents: e.hourlyRateCents,
      taskDescription: e.taskDescription,
      sovItemIds: e.sovItems.map((s) => s.id),
      qualityNotes: e.qualityNotes ?? null,
    };
  });

  // Same "counts unless it's dead" rule as the Projects table rollup —
  // display-only total, never written back to project.contractValueCents.
  // contractValueCents is only set once a CO's final value is confirmed;
  // until then, fall back to its estimatedCostCents so a CO with just an
  // estimate still counts instead of silently showing as $0.
  const qualifyingChangeOrders = changeOrders.filter(isQualifyingChangeOrder);
  const qualifyingCoContractValueCents = qualifyingChangeOrders.reduce(
    (s, co) => s + changeOrderValueCents(co),
    0,
  );

  const changeOrderRows = changeOrders.map((co) => ({
    id: co.id,
    createdAt: co.createdAt.toISOString(),
    title: co.title,
    description: co.description,
    requestedBy: co.requestedBy,
    supervisor: co.supervisor,
    status: co.status as
      | "DRAFT"
      | "SUBMITTED"
      | "APPROVED"
      | "REJECTED"
      | "VOID",
    estimatedCostCents: co.estimatedCostCents,
    estimatedDays: co.estimatedDays,
    reason: co.reason,
    resolutionNotes: co.resolutionNotes,
    statusNote: co.statusNote,
    statusNoteBy: co.statusNoteBy,
    statusNoteAt: co.statusNoteAt?.toISOString() ?? null,
    contractValueCents: co.contractValueCents,
    estMaterialCents: co.estMaterialCents,
    estTravelCents: co.estTravelCents,
    estLaborCents: co.estLaborCents,
    actualLaborCents: co.actualLaborCents,
    actualMaterialCents: co.actualMaterialCents,
    actualTravelCents: co.actualTravelCents,
    noCrewRequired: co.noCrewRequired,
    laborers: (co.laborers ?? []).map((l) => ({
      id: l.id,
      employeeId: l.employeeId,
      name: l.name,
      role: l.role,
    })),
  }));

  // Supervisors can request a change order but never see pricing, so this
  // strips every cost field before it ever reaches their browser (defense in
  // depth beyond just not rendering it).
  const changeOrderRowsForSupervisor = changeOrders.map((co) => ({
    id: co.id,
    createdAt: co.createdAt.toISOString(),
    title: co.title,
    description: co.description,
    requestedBy: co.requestedBy,
    status: co.status as
      | "DRAFT"
      | "SUBMITTED"
      | "APPROVED"
      | "REJECTED"
      | "VOID"
      | "BILLING"
      | "COMPLETED",
    noCrewRequired: co.noCrewRequired,
  }));

  const contractorRows = project.contractorAssignments.map((a) => ({
    id: a.id,
    contractorId: a.contractorId,
    contractorName: a.contractor.name,
    role: a.role,
    assignedDate: a.assignedDate ? a.assignedDate.toISOString() : null,
    startDate: a.startDate ? a.startDate.toISOString() : null,
    endDate: a.endDate ? a.endDate.toISOString() : null,
    notes: a.notes,
    costCents: a.costCents ?? null,
    taskDescription: a.taskDescription,
    sovItemIds: a.sovItems.map((s) => s.id),
    setOnSchedule: a.setOnSchedule,
  }));

  const allTabs = [
    {
      label: "Overview",
      content: (
        <>
          {project.segment === "REAL_ESTATE" && project.description && (
            <RealEstateProjectDetails description={project.description} />
          )}
          {project.turnoverRequest && (
            <div className="mb-6">
              <UnitScopeCard
                unitNumber={project.turnoverRequest.unitNumber}
                bedrooms={project.turnoverRequest.bedrooms}
                bathrooms={project.turnoverRequest.bathrooms}
                isPartialTurn={project.turnoverRequest.isPartialTurn}
                partialTurnLayout={project.turnoverRequest.partialTurnLayout}
                sqft={project.turnoverRequest.sqft}
                unitQuality={project.turnoverRequest.unitQuality}
                fullClean={project.turnoverRequest.fullClean}
                fullPaint={project.turnoverRequest.fullPaint}
                touchUpPaint={project.turnoverRequest.touchUpPaint}
                carpetCleaning={project.turnoverRequest.carpetCleaning}
                materialsAdditional={
                  project.turnoverRequest.materialsAdditional
                }
                ceilingPaint={project.turnoverRequest.ceilingPaint}
                compounding={project.turnoverRequest.compounding}
                otherWork={project.turnoverRequest.otherWork}
                otherDescription={project.turnoverRequest.otherDescription}
                pricingPackage={project.building?.pricingPackage ?? null}
                selectedCustomLineItemIds={
                  Array.isArray(
                    project.turnoverRequest.selectedCustomLineItemIds,
                  )
                    ? (project.turnoverRequest
                        .selectedCustomLineItemIds as string[])
                    : null
                }
                contractValueCents={project.contractValueCents}
                completedScopeItems={completedScopeItems}
              />
              {unitInvoices.length > 0 && (
                <div className="mt-2">
                  <UnitInvoiceChips invoices={unitInvoices} />
                </div>
              )}
            </div>
          )}
          <p className="mb-4 text-xs font-semibold uppercase tracking-wide text-gray-500">
            Project Setup
          </p>
          <ProjectSetupEditor
            projectId={project.id}
            status={project.status}
            segment={project.segment}
            hubspotPipelineId={project.hubspotPipelineId ?? null}
            isManual={isManual}
            pipelineOptions={pipelineOptions}
            supervisor={project.supervisor}
            supervisorUserId={project.supervisorUserId ?? null}
            employees={laborEmployees}
            erpSupervisors={erpSupervisors}
            projectDateIso={
              project.projectDate ? project.projectDate.toISOString() : null
            }
            projectEndDateIso={
              project.projectEndDate
                ? project.projectEndDate.toISOString()
                : null
            }
            hasActiveChangeOrder={hasActiveChangeOrder(changeOrders)}
            completedAtIso={
              project.completedAt ? project.completedAt.toISOString() : null
            }
            completedBy={project.completedBy ?? null}
            billingStatus={project.billingStatus ?? null}
            voidReason={project.voidReason ?? null}
            canVoid={!!auth && canSeeFinancials(auth.role)}
          />
          {invoiceDestination && (
            <>
              <hr className="my-6 border-gray-200" />
              <p className="mb-4 text-xs font-semibold uppercase tracking-wide text-gray-500">
                Client &amp; billing
              </p>
              <ProjectCompanySection
                projectId={project.id}
                clientCompanyId={project.clientCompanyId}
                hasBuilding={!!project.building}
                options={companyOptions.map((c) => ({
                  value: c.id,
                  label: companyOptionLabel(c),
                }))}
                canEditBilling={canEditCompanies(auth!.role)}
                override={overrideFromColumns(project)}
                destination={invoiceDestination}
                cutoffDay={project.billingCutoffDay}
                companyCutoffDay={companyCutoffDay}
              />
            </>
          )}
          <hr className="my-6 border-gray-200" />
          <ProjectWorkOrderNotifier
            projectId={project.id}
            segment={project.segment}
            jobTitle={project.jobTitle}
            description={project.description}
            buildingAddress={project.building?.address ?? null}
            projectDateIso={
              project.projectDate ? project.projectDate.toISOString() : null
            }
            contacts={project.contacts}
            employees={laborEmployees}
            savedRecord={
              workOrderRecord
                ? {
                    projectName: workOrderRecord.projectName,
                    siteAddress: workOrderRecord.siteAddress,
                    contacts: workOrderRecord.contacts,
                    contactList:
                      workOrderRecord.contactList == null
                        ? null
                        : cleanContactList(workOrderRecord.contactList),
                    startDate: workOrderRecord.startDate,
                    serviceType: workOrderRecord.serviceType,
                    notes: workOrderRecord.notes,
                    lastSentToName: workOrderRecord.lastSentToName,
                    lastSentAt: workOrderRecord.lastSentAt
                      ? workOrderRecord.lastSentAt.toISOString()
                      : null,
                  }
                : null
            }
          />
          <WorkOrderAttachmentsSection projectId={project.id} />
          <div className="mt-4" />
          {displayDescription && project.segment !== "REAL_ESTATE" ? (
            <div className="mb-4 rounded-md border border-gray-200 bg-gray-50 p-3">
              <p className="text-[10px] uppercase text-gray-500">
                Submitted details
              </p>
              <p className="mt-1 whitespace-pre-line text-sm text-gray-800">
                {displayDescription}
              </p>
            </div>
          ) : null}
          <ProjectNotesSection
            projectId={project.id}
            initialNotes={project.notes.map((n) => ({
              ...n,
              createdAt: n.createdAt.toISOString(),
            }))}
            currentUserId={currentErpUser?.id ?? null}
          />
          <ScheduleNotesSection
            canEdit={!!auth && canEditScheduleNotes(auth.role)}
            canViewInternal={!!auth && canViewInternalScheduleNotes(auth.role)}
            rows={(() => {
              const canEditNotes = !!auth && canEditScheduleNotes(auth.role);
              const canViewInternal =
                !!auth && canViewInternalScheduleNotes(auth.role);
              const projectRows: ScheduleNoteRow[] =
                projectScheduleAssignments.map((row) => ({
                  id: row.id,
                  ownerType: "project",
                  ownerId: project.id,
                  dateKey: dayKey(row.date),
                  label: "Project schedule",
                  dayNote: row.dayNote,
                  legacyComment: row.comment,
                  internalNote: canViewInternal ? row.internalNote : null,
                  externalNote: row.externalNote,
                }));
              const coRows: ScheduleNoteRow[] = coScheduleAssignments.map(
                (row) => ({
                  id: row.id,
                  ownerType: "changeOrder",
                  ownerId: row.changeOrder.id,
                  dateKey: dayKey(row.date),
                  label: `Change Order · ${row.changeOrder.title}`,
                  dayNote: row.dayNote,
                  legacyComment: row.comment,
                  internalNote: canViewInternal ? row.internalNote : null,
                  externalNote: row.externalNote,
                }),
              );
              return [...projectRows, ...coRows]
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
        </>
      ),
    },
    ...(isTurnover || project.turnoverRequest
      ? [
          {
            label: "Layout",
            content: (
              <UnitScopeEditor
                projectId={project.id}
                buildingId={project.building?.id ?? null}
                turnoverRequestId={project.turnoverRequest?.id ?? null}
                unitNumber={
                  project.turnoverRequest?.unitNumber ??
                  project.jobTitle
                    .replace(
                      new RegExp(
                        `^${(project.building?.name ?? "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s+-\\s+`,
                      ),
                      "",
                    )
                    .trim()
                }
                buildingName={project.building?.name ?? ""}
                pricingPackage={project.building?.pricingPackage ?? null}
                bedrooms={project.turnoverRequest?.bedrooms ?? null}
                bathrooms={project.turnoverRequest?.bathrooms ?? null}
                isPartialTurn={project.turnoverRequest?.isPartialTurn ?? false}
                partialTurnLayout={
                  project.turnoverRequest?.partialTurnLayout ?? null
                }
                sqft={project.turnoverRequest?.sqft ?? null}
                unitQuality={project.turnoverRequest?.unitQuality ?? null}
                fullClean={project.turnoverRequest?.fullClean ?? false}
                fullPaint={project.turnoverRequest?.fullPaint ?? false}
                touchUpPaint={project.turnoverRequest?.touchUpPaint ?? null}
                carpetCleaning={
                  project.turnoverRequest?.carpetCleaning ?? false
                }
                materialsAdditional={
                  project.turnoverRequest?.materialsAdditional ?? false
                }
                ceilingPaint={project.turnoverRequest?.ceilingPaint ?? false}
                compounding={project.turnoverRequest?.compounding ?? null}
                otherWork={project.turnoverRequest?.otherWork ?? false}
                otherDescription={
                  project.turnoverRequest?.otherDescription ?? null
                }
                otherCents={project.turnoverRequest?.otherCents ?? null}
                selectedCustomLineItemIds={
                  Array.isArray(
                    project.turnoverRequest?.selectedCustomLineItemIds,
                  )
                    ? (project.turnoverRequest
                        .selectedCustomLineItemIds as string[])
                    : null
                }
                moveOutDate={
                  project.turnoverRequest?.moveOutDate
                    ?.toISOString()
                    .slice(0, 10) ?? null
                }
                moveInDate={
                  project.turnoverRequest?.moveInDate
                    ?.toISOString()
                    .slice(0, 10) ?? null
                }
              />
            ),
          },
        ]
      : []),
    {
      label: "Financials",
      content: (
        <>
          <ProjectFinancialsEditor
            projectId={project.id}
            contractValueCents={project.contractValueCents}
            percentDone={project.percentDone}
            percentInvoiced={project.percentInvoiced}
            billingStatus={project.billingStatus}
            voidReason={project.voidReason}
            billingHref={projectBillingHref({
              jobTitle: project.jobTitle,
              segment: project.segment,
              isPostConstruction,
              hasSovItems: sovItems.length > 0,
            })}
            estMaterialCents={project.estMaterialCents}
            estTravelCents={project.estTravelCents}
            estLaborCents={project.estLaborCents}
            actualLaborCents={project.actualLaborCents}
            contractorCostCents={contractorCostCents}
            actualMaterialCents={project.actualMaterialCents}
            actualTravelCents={project.actualTravelCents}
            estHours={project.estHours}
            actualHours={project.actualHours}
            laborCentsFromLogs={laborCentsFromLogs}
            hoursFromLogs={hoursFromLogs}
            estimatedDays={project.estimatedDays}
            daysFromLogs={daysFromLogs}
            qualifyingCoContractValueCents={qualifyingCoContractValueCents}
            qualifyingCoCount={qualifyingChangeOrders.length}
            materialCentsFromLogs={
              actuals.base.materialFromLogs ? actuals.base.materialCents : null
            }
            totals={{
              contractValueCents: actuals.contractValueCents,
              costCents:
                actuals.actualLaborCents +
                actuals.actualMaterialCents +
                actuals.actualTravelCents,
              marginCents: actuals.marginCents,
            }}
          />
          <hr className="my-6 border-gray-200" />
          <p className="mb-4 text-xs font-semibold uppercase tracking-wide text-gray-500">
            Schedule of Values
          </p>
          <ProjectSOVSection
            projectId={project.id}
            initialItems={sovItems}
            canEdit={canEditSOV}
            billingHref={
              isPostConstruction
                ? billingPageHref("post-construction", project.jobTitle)
                : null
            }
          />
        </>
      ),
    },
    {
      label: "Labor",
      content: (
        <ProjectLaborSection
          projectId={project.id}
          initialEntries={laborRows}
          employees={laborEmployees}
          sovItems={sovItems}
          canEdit={!isEmployee}
          showFinancials={!isEmployee && !isSupervisor}
          isJanitorialUnit={isTurnover}
          safetyPassedKeys={safetyPassedKeysArr}
          hasApprovedCheckToday={hasApprovedCheckToday}
          requiresSafetyCheck={isPostConstruction}
          contractValueCents={project.contractValueCents}
          qualityChecklistBlocking={qualityChecklistBlocking}
          safetyCheckBlocking={safetyCheckBlocking}
          unitScope={
            isSupervisor && project.turnoverRequest
              ? {
                  unitNumber: project.turnoverRequest.unitNumber,
                  bedrooms: project.turnoverRequest.bedrooms,
                  bathrooms: project.turnoverRequest.bathrooms,
                  sqft: project.turnoverRequest.sqft,
                  unitQuality: project.turnoverRequest.unitQuality,
                  fullClean: project.turnoverRequest.fullClean,
                  fullPaint: project.turnoverRequest.fullPaint,
                  touchUpPaint: project.turnoverRequest.touchUpPaint,
                  carpetCleaning: project.turnoverRequest.carpetCleaning,
                  materialsAdditional:
                    project.turnoverRequest.materialsAdditional,
                  ceilingPaint: project.turnoverRequest.ceilingPaint,
                  compounding: project.turnoverRequest.compounding,
                  otherWork: project.turnoverRequest.otherWork,
                  otherDescription: project.turnoverRequest.otherDescription,
                  pricingPackage: project.building?.pricingPackage ?? null,
                  selectedCustomLineItemIds: Array.isArray(
                    project.turnoverRequest.selectedCustomLineItemIds,
                  )
                    ? (project.turnoverRequest
                        .selectedCustomLineItemIds as string[])
                    : null,
                }
              : null
          }
          contractedScopeItems={contractedScopeItems}
          completedScopeItems={completedScopeItems}
        />
      ),
    },
    {
      label: "Contractors",
      content: (
        <div className="space-y-6">
          <ProjectInviteResponses
            rows={inviteResponses}
            todayKey={todayEasternKey()}
          />
          <ProjectContractorSection
            projectId={project.id}
            initialAssignments={contractorRows}
            insurance={contractorInsurance}
            contractors={contractors.map((c) => {
              const w = insuranceWarning(c);
              return {
                id: c.id,
                name: c.name,
                status: c.status,
                insuranceShort: w?.short ?? null,
                insuranceWarning: w ? `${c.name}: ${w.detail}.` : null,
              };
            })}
            sovItems={sovItems}
            isJanitorialUnit={isTurnover}
            contractedScopeItems={contractedScopeItems}
            completedScopeItems={completedScopeItems}
          />
        </div>
      ),
    },
    {
      label: "Materials",
      content: (
        <ProjectMaterialsSection
          projectId={project.id}
          initialEntries={materialEntries.map((e) => ({
            id: e.id,
            usedOn: e.usedOn.toISOString(),
            category: e.category as "CLEANING_PRODUCTS" | "PAINT",
            itemName: e.itemName,
            quantity: e.quantity,
            unit: e.unit,
            costCents: e.costCents,
            notes: e.notes,
          }))}
        />
      ),
    },
    ...(!isPostConstruction
      ? [
          {
            label: "Checklist",
            content:
              project.segment === "JANITORIAL_TURNOVER_REQUESTS" ? (
                <div className="space-y-6">
                  <SubPhotosPanel projectId={project.id} hideWhenEmpty />
                  <UnitScopeChecklist
                    projectId={project.id}
                    contractedScopeItems={contractedScopeItems}
                    initialCompletedScopeItems={completedScopeItems}
                    canEdit={!isEmployee}
                  />
                  <ProjectUnitTurnoverChecklist
                    projectId={project.id}
                    buildingName={project.building?.name ?? null}
                  />
                </div>
              ) : (
                <ProjectChecklistSection
                  projectId={project.id}
                  initialItems={checklistItems.map(
                    (item: {
                      id: string;
                      createdAt: Date;
                      date: Date;
                      title: string;
                      completed: boolean;
                      notes: string | null;
                    }) => ({
                      id: item.id,
                      createdAt: item.createdAt.toISOString(),
                      date: item.date.toISOString(),
                      title: item.title,
                      completed: item.completed,
                      notes: item.notes,
                    }),
                  )}
                />
              ),
          },
        ]
      : []),
    ...(project.segment === "JANITORIAL_TURNOVER_REQUESTS" && project.building
      ? [
          {
            label: "Pricing Package",
            content: (
              <div className="max-w-4xl">
                <BuildingPricingPackageEditor
                  buildingId={project.building.id}
                  initialPackage={project.building.pricingPackage}
                  canEdit={canEditPricingForRole}
                />
              </div>
            ),
          },
        ]
      : []),
    ...(project.segment === "REAL_ESTATE"
      ? [
          {
            label: "Pricing Package",
            content: (
              <div className="max-w-4xl">
                <RealEstatePricingPackageEditor
                  projectId={project.id}
                  initialPackage={project.pricingPackage}
                />
              </div>
            ),
          },
        ]
      : []),
    {
      label: "Sub Photos",
      content: (
        <SubPhotosPanel
          projectId={project.id}
          showReviewsLink={isPmLevel(auth?.role)}
        />
      ),
    },
    ...(isPostConstruction
      ? [
          {
            label: "Safety Checklist",
            content: (
              <ProjectSafetySection
                projectId={project.id}
                initialChecks={safetyCheckRows}
                defaultSupervisorName={project.supervisor ?? ""}
                employees={laborEmployees.map((e) => ({
                  id: e.id,
                  firstName: e.firstName,
                  lastName: e.lastName,
                }))}
              />
            ),
          },
        ]
      : []),
    ...(isPostConstruction || isTurnover
      ? [
          {
            label: "Change Orders",
            content: isSupervisor ? (
              <SupervisorChangeOrderRequestForm
                projectId={project.id}
                defaultNotifyEmails={defaultNotifyEmails}
                defaultRequestedBy={project.supervisor ?? ""}
                initialEntries={changeOrderRowsForSupervisor}
                employees={laborEmployees.map((e) => ({
                  id: e.id,
                  firstName: e.firstName,
                  lastName: e.lastName,
                  email: e.email ?? null,
                }))}
              />
            ) : (
              <div className="space-y-6">
                <ProjectChangeOrdersSection
                  projectId={project.id}
                  defaultNotifyEmails={defaultNotifyEmails}
                  initialEntries={changeOrderRows}
                  employees={laborEmployees.map((e) => ({
                    id: e.id,
                    firstName: e.firstName,
                    lastName: e.lastName,
                    email: e.email ?? null,
                  }))}
                  laborRateCard={project.laborRateCard}
                  isEmployee={isEmployee}
                  canEditPricing={canEditPricingForRole}
                />
              </div>
            ),
          },
        ]
      : []),
    ...(subCoTab
      ? [
          {
            label: "CO Requests",
            content: (
              <ProjectSubCoRequests
                data={subCoTab}
                buildingId={project.buildingId}
                projectId={project.id}
              />
            ),
          },
        ]
      : []),
    // Hidden (not removed) for post-construction and janitorial for now —
    // signing for those segments happens per change order instead, via
    // ChangeOrderSigningSection on each CO's own detail page, which is
    // unaffected by this and stays visible regardless of project segment.
    ...(project.segment === "REAL_ESTATE"
      ? [
          {
            label: "Signing",
            content: (
              <ProjectSigningSection
                projectId={project.id}
                contracts={(project.contracts ?? []).map(
                  (c): ProjectContractItem => ({
                    id: c.id,
                    contractPdfFilename: c.contractPdfFilename,
                    docusealTemplateId: c.docusealTemplateId,
                    signingStatus: c.signingStatus,
                    customerEmail: c.customerEmail,
                    docusealSubmissionId: c.docusealSubmissionId,
                    signedAt: c.signedAt?.toISOString() ?? null,
                    signedDocumentUrl: c.signedDocumentUrl,
                  }),
                )}
              />
            ),
          },
        ]
      : []),
    ...(project.segment !== "JANITORIAL_TURNOVER_REQUESTS"
      ? [
          {
            label: "Quality Checks",
            content: (() => {
              const qcRows = qualityChecks.map((check) => ({
                id: check.id,
                label: check.turnoverRequest
                  ? `${check.turnoverRequest.building.name} • ${check.turnoverRequest.requestType}${check.turnoverRequest.unitNumber ? ` • ${check.turnoverRequest.unitNumber}` : ""}`
                  : (check.project?.jobTitle ?? "-"),
                supervisorName: check.supervisorName,
                pmApproval: check.pmApproval,
                evidencePhotoCount: Array.isArray(check.evidencePhotos)
                  ? check.evidencePhotos.length
                  : 0,
                notes: check.notes ?? null,
                sovItemLabels: check.sovItems.map((s) => s.description),
                scopeDescription: check.scopeDescription ?? null,
              }));
              return (
                <div className="space-y-4">
                  <div className="flex justify-end">
                    <NewQualityCheckForm
                      defaultProjectId={project.id}
                      defaultProjectTitle={project.jobTitle}
                    />
                  </div>
                  <QualityChecksTable checks={qcRows} />
                </div>
              );
            })(),
          },
        ]
      : []),
  ];

  // Turnover units share their building's deal and show invoice chips on
  // the Overview instead, so this is for projects with their own deal.
  if (canSeeCommission && project.hubspotDealId && !project.turnoverRequest) {
    allTabs.push({
      label: "Invoices & Quotes",
      content: (
        <HubSpotDocumentsSection
          endpoint={`/api/erp/projects/${project.id}/hubspot-documents`}
          noDealMessage="No HubSpot deal is linked to this project."
          invoicesInfo="Read live from this project's HubSpot deal."
        />
      ),
    });
  }
  if (proposals) {
    const [subBids, subScores, pastBidders] = proposals;
    allTabs.push({
      label: "Proposals",
      content: (
        <ProjectProposalsSection
          projectId={project.id}
          contractValueCents={project.contractValueCents}
          sovItems={sovItems}
          contractors={contractors.map((c) => {
            const sc = subScores.get(c.id);
            return {
              id: c.id,
              name: c.name,
              status: c.status,
              confidence: sc?.confidence ?? null,
              pricing: sc?.pricing ?? null,
            };
          })}
          initialBids={subBids.map(serializeSubBid)}
          pastBidders={pastBidders}
        />
      ),
    });
  }
  // Liens only apply to construction work, so the tab is post-construction
  // only. Unit turns are liened per building, on the building's Liens tab.
  if (isPostConstruction && !project.turnoverRequest) {
    allTabs.push({
      label: "Liens",
      content: (
        <ProjectLienEditor
          projectId={project.id}
          lienState={project.lienState}
          lienRole={project.lienRole}
          lienResidential={project.lienResidential}
          lienNoticeSentOnIso={
            project.lienNoticeSentOn
              ? project.lienNoticeSentOn.toISOString()
              : null
          }
          lienDecision={project.lienDecision}
          lienDecisionNote={project.lienDecisionNote}
          lienNoticeTracking={project.lienNoticeTracking}
          lienOwnerName={project.lienOwnerName}
          lienOwnerAddress={project.lienOwnerAddress}
          lienGcName={project.lienGcName}
          lienGcAddress={project.lienGcAddress}
        />
      ),
    });
  }
  if (canSeeCois)
    allTabs.push({
      label: "COIs",
      content: <ProjectCoisTab projectId={project.id} />,
    });
  allTabs.push({
    label: "Communications",
    content: (
      <ProjectCommunicationsTab
        projectId={project.id}
        canManage={auth ? canManageCommunications(auth.role) : false}
        senderEmail={auth?.email ?? ""}
      />
    ),
  });

  // Header warning when a current COI on this project is expired or close
  // to it, since the GC may hold payment over it.
  const coiWarning = canSeeCois
    ? (() => {
        const status = projectCoiStatus(project.cois);
        const label = coiWarningLabel(status);
        return label && status
          ? {
              label,
              expired: status.status === "EXPIRED",
              holderName: status.holderName,
            }
          : null;
      })()
    : null;

  const tabs = isEmployee
    ? allTabs.filter((t) => t.label === "Labor" || t.label === "Checklist")
    : isSupervisor
      ? allTabs.filter(
          (t) =>
            t.label === "Labor" ||
            t.label === "Checklist" ||
            t.label === "Safety Checklist" ||
            t.label === "Change Orders",
        )
      : allTabs;

  return (
    <div className="space-y-6">
      <div>
        <ProjectsBackLink />
        <div className="mt-2 flex flex-wrap items-start justify-between gap-3">
          <div>
            <ProjectJobTitleEditor
              projectId={project.id}
              jobTitle={project.jobTitle}
              hubspotDealId={project.hubspotDealId}
              canLinkDeal={
                !!auth &&
                isPmLevel(auth.role) &&
                project.segment !== "JANITORIAL_TURNOVER_REQUESTS"
              }
            />
            {coiWarning && (
              <span
                title={`${coiWarning.holderName}. The GC may hold payment until they get a new one. See the COIs tab.`}
                className={`mt-1 inline-block rounded-full px-2 py-0.5 text-xs font-semibold ${coiWarning.expired ? "bg-red-100 text-red-700" : "bg-amber-100 text-amber-700"}`}
              >
                {coiWarning.label}
              </span>
            )}
            {project.hubspotOwnerName && (
              <p className="mt-1 text-xs text-gray-500">
                Deal owner:{" "}
                <span className="font-medium text-gray-700">
                  {project.hubspotOwnerName}
                </span>
                {project.hubspotOwnerEmail && (
                  <a
                    href={`mailto:${project.hubspotOwnerEmail}`}
                    className="ml-1 text-pink-600 hover:underline"
                  >
                    {project.hubspotOwnerEmail}
                  </a>
                )}
              </p>
            )}
            {canSeeCommission && (
              <ProjectCommissionOwnerEditor
                projectId={project.id}
                employees={commissionEligibleEmployees.map((e) => ({
                  id: e.id,
                  firstName: e.firstName,
                  lastName: e.lastName,
                }))}
                commissionEmployeeId={project.commissionEmployeeId}
                autoMatchedEmployee={autoMatchedCommissionEmployee}
              />
            )}
          </div>
          {!isSupervisor && !isEmployee && (
            <div className="flex flex-wrap items-center gap-2">
              {/* Whole jobs are completed here; the Schedule marks single days (turns and change orders can also be finished there). */}
              <MarkJobCompleteButton
                projectId={project.id}
                jobTitle={project.jobTitle}
                complete={project.status === "COMPLETE"}
                completedAtIso={
                  project.completedAt ? project.completedAt.toISOString() : null
                }
                completedBy={project.completedBy ?? null}
                defaultEndDateKey={
                  project.projectEndDate
                    ? project.projectEndDate.toISOString().slice(0, 10)
                    : null
                }
                openChangeOrders={
                  changeOrders.filter(
                    (co) =>
                      !["COMPLETED", "BILLING", "REJECTED", "VOID"].includes(
                        co.status,
                      ),
                  ).length
                }
              />
              <ProjectDeleteButton
                projectId={project.id}
                jobTitle={project.jobTitle}
              />
            </div>
          )}
        </div>
      </div>

      <DetailTabs tabs={groupProjectTabs(tabs)} />
    </div>
  );
}
