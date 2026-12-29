import type { Metadata } from "next";
import { prisma } from "@/lib/prisma";
import { insuranceWarning } from "@/lib/erp/subCoverage";
import type { ScheduleDayRemovalRow } from "@/lib/erp/scheduleRemovals";
import {
  addDays,
  coIsComplete,
  coRangeDayKeys,
  contractorWorkedDayKeys,
  dayKey,
  type ScheduleChangeOrder,
  type ScheduleCoDayAssignment,
  type ScheduleCoWorkerAssignment,
  type ScheduleDayAssignment,
  type ScheduleProject,
  type ScheduleSovRequest,
  type ScheduleWorkerAssignment,
} from "@/lib/erp/schedule";
import {
  contractedTurnoverScope,
  parseCompletedScopeItems,
} from "@/lib/erp/turnoverScope";
import { createCrewCollector } from "@/lib/erp/crewTimeline";
import { hasActiveChangeOrder } from "@/lib/erp/projectLifecycle";
import { todayEasternAsUtcMidnight } from "@/lib/erp/dates";
import { makeHolidayHelpers } from "@/lib/erp/holidays";
import { normalizeBillingStatus } from "@/lib/erp/billingStatus";
import { loadCompanyHolidays } from "@/lib/erp/holidaysServer";
import {
  canFilterScheduleBySupervisor,
  canManageManagementCalendar,
  canSeeBidCalendar,
  canRescheduleOnTimeline,
  canSeeFinancials,
  getErpAuth,
  canSeeJobCosts,
} from "@/lib/erpAuth";
import { SchedulePlanner } from "./SchedulePlanner";
import { crewOf } from "@/lib/erp/subCrew";
import { isPmLevel } from "@/lib/erpRoles";
import {
  canMarkScheduleDayComplete,
  canAssignSchedule,
  canViewInternalScheduleNotes,
} from "@/lib/erpAuth";
import { loadAllSubScoresCached } from "@/lib/erp/subBidStats";
import type { SubScores } from "@/lib/erp/subScores";
import { SubStaffProvider } from "./SubOfferBox";
import { loadSubPortalSettings } from "@/lib/erp/subPortalSettingsServer";
import { dayCheckInKey, loadDayCheckIns } from "@/lib/erp/subCheckIns";
import { ScheduleCalendarTabs } from "./ScheduleCalendarTabs";
import { JanitorialCalendar } from "./JanitorialCalendar";
import { ManagementCalendar } from "./ManagementCalendar";
import { EmployeeTimeOffRequest } from "./EmployeeTimeOffRequest";
import { ProjectGantt } from "./ProjectGantt";
import { MasterCalendar, type MasterProject } from "./MasterCalendar";
import { statusesByUid } from "@/lib/erp/scheduleConfirmations";
import { answerUid, type Answers } from "@/lib/erp/scheduleAnswerUids";
import { parseRequester } from "@/lib/erp/scheduleRequester";

export const metadata: Metadata = {
  title: "Schedule",
};

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// Change orders in these statuses never happened (or won't) — keep them off the calendar.
const CO_STATUS_EXCLUDED = ["REJECTED", "VOID"];

type PageProps = {
  searchParams: Promise<{ calendar?: string; contract?: string }>;
};

export default async function SchedulePage({ searchParams }: PageProps) {
  const { calendar, contract } = await searchParams;
  const auth = await getErpAuth();
  // Sales and Estimation see the tab too, read-only with only the Bids category.
  const showManagement = canSeeBidCalendar(auth?.role ?? "EMPLOYEE");
  const selfServiceEmployee = auth
    ? await prisma.employee.findFirst({
          where: { email: { equals: auth.email, mode: "insensitive" } },
          select: {
            id: true,
            status: true,
            timeOff: {
              orderBy: { startDate: "desc" },
              select: {
                id: true,
                startDate: true,
                endDate: true,
                type: true,
                notes: true,
                status: true,
              },
            },
          },
        })
    : null;
  const timeOffRequestPanel = auth && (auth.role === "EMPLOYEE" || selfServiceEmployee) ? (
    <EmployeeTimeOffRequest
      employeeId={selfServiceEmployee?.id ?? null}
      profileActive={selfServiceEmployee?.status === "ACTIVE"}
      initialEntries={(selfServiceEmployee?.timeOff ?? []).map((entry) => ({
        ...entry,
        startDate: entry.startDate.toISOString(),
        endDate: entry.endDate.toISOString(),
      }))}
    />
  ) : null;
  const managementReadOnly = !canManageManagementCalendar(
    auth?.role ?? "EMPLOYEE",
  );

  // Each calendar tab loads only its own data: the Janitorial tab fetches
  // from /api/erp/janitorial/schedule client-side, so none of the project
  // queries below run for it.
  // Admin, PM, BM (everything) and Sales, Estimation (Bids only); anyone else lands on the Projects calendar.
  if (calendar === "management" && showManagement) {
    return (
      <div className="space-y-6">
        <h1 className="text-2xl font-semibold text-gray-900">Schedule</h1>
        <ScheduleCalendarTabs active="management" showManagement />
        {timeOffRequestPanel}
        <ManagementCalendar readOnly={managementReadOnly} />
      </div>
    );
  }

  if (calendar === "janitorial") {
    return (
      <div className="space-y-6">
        <h1 className="text-2xl font-semibold text-gray-900">Schedule</h1>
        <ScheduleCalendarTabs
          active="janitorial"
          showManagement={showManagement}
        />
        {timeOffRequestPanel}
        <JanitorialCalendar initialContractId={contract ?? ""} />
      </div>
    );
  }

  const canFilterBySupervisor = canFilterScheduleBySupervisor(
    auth?.role ?? "EMPLOYEE",
  );
  const showSovPrices = canSeeJobCosts(auth?.role ?? "EMPLOYEE");
  const canSetSubPay = canSeeFinancials(auth?.role ?? "EMPLOYEE");
  const dayCheckInsLoad = loadDayCheckIns();
  // Offer picker sorts subs by Overall score; only for roles that see sub pay (scores include pricing)
  const subPortalSettingsLoad = loadSubPortalSettings();
  const subScoresLoad = canSetSubPay
    ? loadAllSubScoresCached()
    : Promise.resolve(new Map<string, SubScores>());

  const [
    projectRows,
    supervisorUsers,
    projectManagerUsers,
    laborEntryRows,
    changeOrderRows,
    coLaborerRows,
    sovRequestRows,
    dayAssignmentRows,
    workerAssignmentRows,
    employeeRows,
    contractorRows,
    coDayAssignmentRows,
    coWorkerAssignmentRows,
    contractorAssignmentRows,
    coContractorAssignmentRows,
    dayRemovalRows,
    dayCompletionRows,
    requestNoteRows,
    supervisorSelf,
  ] = await Promise.all([
    prisma.project.findMany({
      // Excludes a recurring contract's own billing placeholder — it has
      // recurringContractPeriodId set with turnoverRequestId null (see the
      // doc comment on Project.recurringContractPeriodId), spans the whole
      // month, and never legitimately gets a supervisor or logged labor, so
      // it has no business on a day-by-day calendar. Its per-unit child
      // projects (both fields set) are real schedulable work and stay.
      where: {
        NOT: {
          recurringContractPeriodId: { not: null },
          turnoverRequestId: null,
        },
      },
      orderBy: [{ projectDate: "asc" }, { createdAt: "asc" }],
      select: {
        id: true,
        jobTitle: true,
        segment: true,
        status: true,
        projectDate: true,
        projectEndDate: true,
        createdAt: true,
        percentDone: true,
        supervisorUserId: true,
        contractValueCents: true,
        billingStatus: true,
        voidReason: true,
        sov: {
          select: {
            items: {
              select: {
                id: true,
                description: true,
                completed: true,
                scheduledValueCents: true,
              },
            },
          },
        },
        turnoverRequest: {
          select: {
            fullClean: true,
            fullPaint: true,
            touchUpPaint: true,
            carpetCleaning: true,
            ceilingPaint: true,
            materialsAdditional: true,
            compounding: true,
            otherWork: true,
            otherDescription: true,
            completedScopeItems: true,
            buildingId: true,
            bedrooms: true,
            bathrooms: true,
            building: { select: { name: true } },
          },
        },
      },
    }),
    prisma.erpUser.findMany({
      where: { role: "SUPERVISOR" },
      select: { id: true, email: true },
      orderBy: { email: "asc" },
    }),
    // PMs, for the rare "no supervisor, only PM" day assignment, same shape
    // as supervisorUsers, resolved to display names the same way below. Only
    // the PROJECT_MANAGER role can be picked (Business Manager can't), but
    // anyone already on a day as PM is loaded so their name still shows.
    prisma.erpUser.findMany({
      where: {
        OR: [
          { role: "PROJECT_MANAGER" },
          { dayAssignmentsAsPM: { some: {} } },
          { coDayAssignmentsAsPM: { some: {} } },
        ],
      },
      select: { id: true, email: true, role: true },
      orderBy: { email: "asc" },
    }),
    prisma.laborEntry.findMany({
      select: {
        projectId: true,
        workDate: true,
        workerName: true,
        hours: true,
        employeeId: true,
        clockIn: true,
        taskDescription: true,
        sovItems: { select: { id: true, description: true } },
      },
    }),
    prisma.projectChangeOrder.findMany({
      where: { status: { notIn: CO_STATUS_EXCLUDED } },
      select: {
        id: true,
        projectId: true,
        title: true,
        status: true,
        startDate: true,
        endDate: true,
        requestedDate: true,
        supervisorUserId: true,
        contractValueCents: true,
      },
    }),
    prisma.projectChangeOrderLaborer.findMany({
      select: { changeOrderId: true, workDate: true, name: true, hours: true },
    }),
    prisma.projectSovScheduleRequest.findMany({
      select: {
        id: true,
        projectId: true,
        requestedBy: true,
        requestedDate: true,
        sovItem: { select: { description: true } },
      },
    }),
    prisma.projectDayAssignment.findMany({
      select: {
        id: true,
        projectId: true,
        date: true,
        supervisorUserId: true,
        projectManagerUserId: true,
        supervisorContractorId: true,
        startTime: true,
        endTime: true,
        seriesId: true,
        scopeItems: true,
        sovItems: { select: { id: true } },
        changeOrders: { select: { id: true } },
        comment: true,
        dayNote: true,
        internalNote: true,
        externalNote: true,
        nextDayUpcharge: true,
        requesterName: true,
        requesterEmail: true,
        subPayAssignment: { select: { contractorId: true, costCents: true } },
        subCrewContractorId: true,
        subCrewCount: true,
        subCrewNames: true,
      },
    }),
    prisma.projectWorkerDayAssignment.findMany({
      select: {
        id: true,
        projectId: true,
        dayAssignmentId: true,
        employeeId: true,
        contractorId: true,
        date: true,
        seriesId: true,
        assignedSovItemId: true,
        assignedScopeItem: true,
      },
    }),
    prisma.employee.findMany({
      where: { status: { not: "INACTIVE" } },
      select: { id: true, firstName: true, lastName: true, email: true },
      orderBy: [{ firstName: "asc" }, { lastName: "asc" }],
    }),
    prisma.contractor.findMany({
      where: { status: { not: "INACTIVE" } },
      select: {
        id: true,
        name: true,
        email: true,
        hasInsurance: true,
        glExpiresAt: true,
        autoExpiresAt: true,
        umbrellaExpiresAt: true,
        workersCompExpiresAt: true,
        workersCompExempt: true,
        runsWithoutSupervisor: true,
      },
      orderBy: { name: "asc" },
    }),
    prisma.changeOrderDayAssignment.findMany({
      select: {
        id: true,
        changeOrderId: true,
        date: true,
        supervisorUserId: true,
        projectManagerUserId: true,
        supervisorContractorId: true,
        startTime: true,
        endTime: true,
        comment: true,
        dayNote: true,
        internalNote: true,
        externalNote: true,
        subPayAssignment: { select: { contractorId: true, costCents: true } },
        subCrewContractorId: true,
        subCrewCount: true,
        subCrewNames: true,
      },
    }),
    prisma.changeOrderWorkerDayAssignment.findMany({
      select: {
        id: true,
        changeOrderId: true,
        employeeId: true,
        contractorId: true,
        date: true,
      },
    }),
    // Contractor engagements count toward "confirmed" work on the calendar
    // the same way LaborEntry does for employees — see
    // contractorAssignmentDayKeys's doc comment for why. Building-only rows
    // (projectId null) aren't schedulable here, hence the filter.
    prisma.contractorAssignment.findMany({
      where: { projectId: { not: null } },
      orderBy: { createdAt: "asc" },
      select: {
        projectId: true,
        contractorId: true,
        assignedDate: true,
        startDate: true,
        endDate: true,
        costCents: true,
        setOnSchedule: true,
        subPayDays: { select: { date: true } },
      },
    }),
    prisma.changeOrderContractorAssignment.findMany({
      select: {
        changeOrderId: true,
        contractorId: true,
        assignedDate: true,
        startDate: true,
        endDate: true,
        costCents: true,
        setOnSchedule: true,
        subPayDays: { select: { date: true } },
      },
    }),
    prisma.scheduleDayRemoval.findMany({
      orderBy: { createdAt: "asc" },
      include: { changeOrder: { select: { title: true } } },
    }),
    // Days marked complete on the schedule; the last year is plenty for any month on screen.
    prisma.scheduleDayCompletion.findMany({
      where: { date: { gte: new Date(Date.now() - 366 * 86_400_000) } },
      select: {
        key: true,
        projectId: true,
        completedByName: true,
        createdAt: true,
      },
    }),
    // Notes a property manager typed on their turnover request, shown on the unit's chip and card.
    prisma.propertyManagerRequest
      .findMany({
        where: { projectId: { not: null }, notes: { not: null } },
        select: { projectId: true, notes: true },
      })
      .catch(() => []),
    // A supervisor only sees their own work. auth.uid is the Firebase UID (from
    // the session token), not the ErpUser.id that Project.supervisorUserId /
    // ProjectDayAssignment.supervisorUserId actually reference, so it's
    // resolved here, alongside everything else.
    auth?.role === "SUPERVISOR"
      ? Promise.all([
          auth.uid
            ? prisma.erpUser.findUnique({
                where: { firebaseUid: auth.uid },
                select: { id: true },
              })
            : null,
          prisma.employee.findFirst({
            where: { email: { equals: auth.email, mode: "insensitive" } },
            select: { id: true, firstName: true, lastName: true },
          }),
        ])
      : Promise.resolve(null),
  ]);

  // Every day taken off a CO, so its start-to-end range skips them. A
  // MISTAKE removal of a range day is saved only for this; it isn't shown.
  const removedDaysByChangeOrder = new Map<string, Set<string>>();
  for (const r of dayRemovalRows) {
    if (!r.changeOrderId) continue;
    const set =
      removedDaysByChangeOrder.get(r.changeOrderId) ?? new Set<string>();
    set.add(dayKey(r.date));
    removedDaysByChangeOrder.set(r.changeOrderId, set);
  }
  const holidays = makeHolidayHelpers(await loadCompanyHolidays());

  const dayRemovals: ScheduleDayRemovalRow[] = dayRemovalRows
    .filter((r) => r.reason !== "MISTAKE")
    .map((r) => ({
      id: r.id,
      projectId: r.projectId,
      changeOrderId: r.changeOrderId,
      changeOrderTitle: r.changeOrder?.title ?? null,
      dateKey: dayKey(r.date),
      reason: r.reason,
      note: r.note,
      coveredBy: r.coveredBy,
      removedByName: r.removedByName,
      removedAt: r.createdAt.toISOString(),
      dayComment: r.dayComment,
      dayNote: r.dayNote,
      dayInternalNote: r.dayInternalNote,
      dayExternalNote: r.dayExternalNote,
    }));

  const workerAssignments: ScheduleWorkerAssignment[] =
    workerAssignmentRows.map((a) => ({
      id: a.id,
      projectId: a.projectId,
      dayAssignmentId: a.dayAssignmentId,
      employeeId: a.employeeId,
      contractorId: a.contractorId,
      dateKey: dayKey(a.date),
      seriesId: a.seriesId,
      assignedSovItemId: a.assignedSovItemId,
      assignedScopeItem: a.assignedScopeItem,
    }));

  const employees = employeeRows.map((e) => ({
    id: e.id,
    displayName: `${e.firstName} ${e.lastName}`.trim(),
    email: e.email,
  }));
  const employeeNameById = new Map(employees.map((e) => [e.id, e.displayName]));

  // Pickers show an insurance warning next to the name, and adding them
  // asks for a confirm (warning only; scheduling isn't blocked). Calendar
  // labels keep the plain name.
  const [subScores, subPortalSettings] = await Promise.all([
    subScoresLoad,
    subPortalSettingsLoad,
  ]);
  const contractors = contractorRows.map((c) => {
    const w = insuranceWarning(c);
    return {
      id: c.id,
      displayName: w ? `${c.name} · ${w.short}` : c.name,
      email: c.email,
      runsSolo: c.runsWithoutSupervisor,
      insuranceWarning: w ? `${c.name}: ${w.detail}.` : null,
      score: subScores.get(c.id)?.overall ?? null,
    };
  });
  const contractorNameById = new Map(contractorRows.map((c) => [c.id, c.name]));

  // Planned (not-yet-logged) worker names per project/day — surfaced in the
  // chip tooltip alongside actual logged hours/workers when a chip already
  // exists for that day (confirmed or planned-supervisor).
  const plannedWorkersByProject = new Map<string, Map<string, string[]>>();
  for (const a of workerAssignmentRows) {
    const byDay =
      plannedWorkersByProject.get(a.projectId) ?? new Map<string, string[]>();
    const list = byDay.get(dayKey(a.date)) ?? [];
    const name = a.employeeId
      ? employeeNameById.get(a.employeeId)
      : a.contractorId
        ? contractorNameById.get(a.contractorId)
        : null;
    if (name) list.push(name);
    byDay.set(dayKey(a.date), list);
    plannedWorkersByProject.set(a.projectId, byDay);
  }

  const dayCheckIns = await dayCheckInsLoad;
  const dayAssignments: ScheduleDayAssignment[] = dayAssignmentRows.map(
    (a) => ({
      id: a.id,
      projectId: a.projectId,
      dateKey: dayKey(a.date),
      supervisorUserId: a.supervisorUserId,
      projectManagerUserId: a.projectManagerUserId,
      supervisorContractorId: a.supervisorContractorId,
      startTime: a.startTime,
      endTime: a.endTime,
      seriesId: a.seriesId,
      sovItemIds: a.sovItems.map((s) => s.id),
      scopeItems: a.scopeItems,
      changeOrderIds: a.changeOrders.map((co) => co.id),
      comment: a.comment,
      dayNote: a.dayNote,
      internalNote: a.internalNote,
      externalNote: a.externalNote,
      nextDayUpcharge: a.nextDayUpcharge,
      requesterName: a.requesterName,
      requesterEmail: a.requesterEmail,
      subCrew: crewOf(a),
      subCheckIn: a.supervisorContractorId
        ? (dayCheckIns.get(
            dayCheckInKey(
              `p:${a.projectId}`,
              dayKey(a.date),
              a.supervisorContractorId,
            ),
          ) ?? null)
        : null,
    }),
  );

  // Calendar day cells are driven by actual logged work, not a project's full
  // start/end span — a project spanning two weeks isn't worked every day.
  const workDayKeysByProject = new Map<string, Set<string>>();
  // Per-project, per-day breakdown of hours/workers — powers the richer
  // tooltip on confirmed calendar chips.
  const laborSummaryByProject = new Map<
    string,
    Map<string, { hours: number; workers: Set<string> }>
  >();
  // Per-project, per-day list of individual LaborEntry rows (worker, hours,
  // clock-in, and what scope of work they logged) — powers the read-only
  // labor detail card. Kept separate from the aggregate above since a
  // calendar day can have several workers each with their own hours/
  // clock-in/scope, not just a combined total. Scope is whatever's actually
  // on the LaborEntry itself: sovItems for Post-Construction work,
  // taskDescription for everything else (on a turnover job this is picked
  // from the same TURNOVER_SCOPE_OPTIONS vocabulary, see ProjectLaborSection).
  // A contractor engagement (below) also lands here, as a synthetic 0-hour
  // "contractorOnly" row — the detail card is supposed to be the click-
  // through counterpart of the aggregate tooltip above, and the aggregate
  // already folds a confirmed contractor into its worker list, so leaving
  // them out here just because there's no shift-level hours to show made
  // the two disagree (tooltip says "Nelson", detail card shows nothing).
  type LaborDetailEntry = {
    workerName: string;
    hours: number;
    clockIn: string | null;
    taskDescription: string | null;
    sovItemDescriptions: string[];
    contractorOnly?: boolean;
  };
  const laborEntriesByProject = new Map<
    string,
    Map<string, LaborDetailEntry[]>
  >();
  for (const le of laborEntryRows) {
    const k = dayKey(le.workDate);
    const set = workDayKeysByProject.get(le.projectId) ?? new Set<string>();
    set.add(k);
    workDayKeysByProject.set(le.projectId, set);

    const byDay =
      laborSummaryByProject.get(le.projectId) ??
      new Map<string, { hours: number; workers: Set<string> }>();
    const entry = byDay.get(k) ?? { hours: 0, workers: new Set<string>() };
    entry.hours += le.hours;
    if (le.workerName) entry.workers.add(le.workerName);
    byDay.set(k, entry);
    laborSummaryByProject.set(le.projectId, byDay);

    const entriesByDay =
      laborEntriesByProject.get(le.projectId) ??
      new Map<string, LaborDetailEntry[]>();
    const entries = entriesByDay.get(k) ?? [];
    entries.push({
      workerName: le.workerName,
      hours: le.hours,
      clockIn: le.clockIn,
      taskDescription: le.taskDescription,
      sovItemDescriptions: le.sovItems.map((s) => s.description),
    });
    entriesByDay.set(k, entries);
    laborEntriesByProject.set(le.projectId, entriesByDay);
  }

  // Contractor engagements confirm a day the same way LaborEntry does for
  // employees, just without per-day hours to add — see
  // contractorAssignmentDayKeys's doc comment.
  // A sub's schedule-paid days count as worked once they've passed (contractorWorkedDayKeys).
  const workedThroughKey = dayKey(todayEasternAsUtcMidnight());
  for (const ca of contractorAssignmentRows) {
    if (!ca.projectId) continue;
    const contractorName = contractorNameById.get(ca.contractorId);
    for (const k of contractorWorkedDayKeys(ca, workedThroughKey)) {
      const set = workDayKeysByProject.get(ca.projectId) ?? new Set<string>();
      set.add(k);
      workDayKeysByProject.set(ca.projectId, set);

      if (!contractorName) continue;
      const byDay =
        laborSummaryByProject.get(ca.projectId) ??
        new Map<string, { hours: number; workers: Set<string> }>();
      const entry = byDay.get(k) ?? { hours: 0, workers: new Set<string>() };
      entry.workers.add(contractorName);
      byDay.set(k, entry);
      laborSummaryByProject.set(ca.projectId, byDay);

      const entriesByDay =
        laborEntriesByProject.get(ca.projectId) ??
        new Map<string, LaborDetailEntry[]>();
      const entries = entriesByDay.get(k) ?? [];
      entries.push({
        workerName: contractorName,
        hours: 0,
        clockIn: null,
        taskDescription: null,
        sovItemDescriptions: [],
        contractorOnly: true,
      });
      entriesByDay.set(k, entries);
      laborEntriesByProject.set(ca.projectId, entriesByDay);
    }
  }

  const workDayKeysByChangeOrder = new Map<string, Set<string>>();
  // Per-change-order, per-day breakdown of hours/workers — same tooltip data
  // as projects, sourced from ProjectChangeOrderLaborer instead of LaborEntry.
  const laborSummaryByChangeOrder = new Map<
    string,
    Map<string, { hours: number; workers: Set<string> }>
  >();
  for (const cl of coLaborerRows) {
    const k = dayKey(cl.workDate);
    const set =
      workDayKeysByChangeOrder.get(cl.changeOrderId) ?? new Set<string>();
    set.add(k);
    workDayKeysByChangeOrder.set(cl.changeOrderId, set);

    const byDay =
      laborSummaryByChangeOrder.get(cl.changeOrderId) ??
      new Map<string, { hours: number; workers: Set<string> }>();
    const entry = byDay.get(k) ?? { hours: 0, workers: new Set<string>() };
    entry.hours += cl.hours;
    if (cl.name) entry.workers.add(cl.name);
    byDay.set(k, entry);
    laborSummaryByChangeOrder.set(cl.changeOrderId, byDay);
  }

  // Same as the project-level contractorAssignmentRows merge above, for a
  // contractor engaged directly on a change order.
  for (const ca of coContractorAssignmentRows) {
    const contractorName = contractorNameById.get(ca.contractorId);
    for (const k of contractorWorkedDayKeys(ca, workedThroughKey)) {
      const set =
        workDayKeysByChangeOrder.get(ca.changeOrderId) ?? new Set<string>();
      set.add(k);
      workDayKeysByChangeOrder.set(ca.changeOrderId, set);

      if (!contractorName) continue;
      const byDay =
        laborSummaryByChangeOrder.get(ca.changeOrderId) ??
        new Map<string, { hours: number; workers: Set<string> }>();
      const entry = byDay.get(k) ?? { hours: 0, workers: new Set<string>() };
      entry.workers.add(contractorName);
      byDay.set(k, entry);
      laborSummaryByChangeOrder.set(ca.changeOrderId, byDay);
    }
  }

  // Days explicitly planned for a CO via a ProjectDayAssignment (see
  // ProjectDayAssignment.changeOrders) — lets it show up on days between its
  // start and end that aren't otherwise its scheduled date or a logged day.
  const plannedDaysByChangeOrder = new Map<string, Set<string>>();
  for (const a of dayAssignmentRows) {
    const k = dayKey(a.date);
    for (const co of a.changeOrders) {
      const set = plannedDaysByChangeOrder.get(co.id) ?? new Set<string>();
      set.add(k);
      plannedDaysByChangeOrder.set(co.id, set);
    }
  }

  // Days explicitly planned for a CO via its own ChangeOrderDayAssignment
  // (a supervisor/PM assigned directly to the CO, not just tagged onto a
  // project day) — same idea as plannedDaysByChangeOrder above, different
  // source table.
  const ownPlannedDaysByChangeOrder = new Map<string, Set<string>>();
  for (const a of coDayAssignmentRows) {
    const k = dayKey(a.date);
    const set =
      ownPlannedDaysByChangeOrder.get(a.changeOrderId) ?? new Set<string>();
    set.add(k);
    ownPlannedDaysByChangeOrder.set(a.changeOrderId, set);
  }

  // Statuses of each project's (non rejected/void) COs, for the same
  // "active change order means WIP" rule the rest of the ERP uses.
  const coStatusesByProject = new Map<string, { status: string }[]>();
  // Each CO's scheduled day span, so the Gantt bar can continue through it.
  const coSpansByProject = new Map<
    string,
    ScheduleProject["changeOrderSpans"]
  >();
  for (const co of changeOrderRows) {
    const list = coStatusesByProject.get(co.projectId) ?? [];
    list.push({ status: co.status });
    coStatusesByProject.set(co.projectId, list);
    const start = co.startDate ?? co.requestedDate;
    if (!start) continue;
    const startKey = dayKey(start);
    const endKey =
      co.endDate && dayKey(co.endDate) > startKey
        ? dayKey(co.endDate)
        : startKey;
    const spans = coSpansByProject.get(co.projectId) ?? [];
    spans.push({
      startKey,
      endKey,
      title: co.title,
      complete: coIsComplete(co.status),
    });
    coSpansByProject.set(co.projectId, spans);
  }

  // Open COs per project, for the day-assignment modal's CO picker.
  const changeOrdersByProject = new Map<
    string,
    { id: string; title: string }[]
  >();
  for (const co of changeOrderRows) {
    const list = changeOrdersByProject.get(co.projectId) ?? [];
    list.push({ id: co.id, title: co.title });
    changeOrdersByProject.set(co.projectId, list);
  }

  // The same visit pay and Contractors tab pay as projects get below, for a CO's own days.
  const coSubPayByCo = new Map<string, Record<string, number>>();
  const coSubPayTabLinesByCo = new Map<
    string,
    Record<string, { from: string; to: string; cents: number }[]>
  >();
  if (showSovPrices) {
    for (const a of coDayAssignmentRows) {
      const line = a.subPayAssignment;
      if (
        !line ||
        line.costCents == null ||
        line.contractorId !== a.supervisorContractorId
      )
        continue;
      coSubPayByCo.set(a.changeOrderId, {
        ...coSubPayByCo.get(a.changeOrderId),
        [`${line.contractorId}:${dayKey(a.date)}`]: line.costCents,
      });
    }
    for (const ca of coContractorAssignmentRows) {
      if (ca.costCents == null || ca.setOnSchedule) continue;
      const from = ca.startDate ?? ca.assignedDate ?? ca.endDate;
      if (!from) continue;
      const prev = coSubPayTabLinesByCo.get(ca.changeOrderId) ?? {};
      const span = {
        from: dayKey(from),
        to: dayKey(ca.endDate ?? from),
        cents: ca.costCents,
      };
      coSubPayTabLinesByCo.set(ca.changeOrderId, {
        ...prev,
        [ca.contractorId]: [...(prev[ca.contractorId] ?? []), span],
      });
    }
  }

  const changeOrders: ScheduleChangeOrder[] = changeOrderRows
    .map((co) => {
      const days = workDayKeysByChangeOrder.get(co.id) ?? new Set<string>();
      // startDate is the real scheduled date once set; requestedDate is only
      // a placeholder fallback for COs from before startDate was required.
      const scheduledDate = co.startDate ?? co.requestedDate;
      if (scheduledDate) days.add(dayKey(scheduledDate));
      const scheduledDateKey = scheduledDate ? dayKey(scheduledDate) : null;
      const scheduledEndDateKey = co.endDate ? dayKey(co.endDate) : null;
      if (co.endDate) days.add(dayKey(co.endDate));
      for (const k of plannedDaysByChangeOrder.get(co.id) ?? []) days.add(k);
      for (const k of ownPlannedDaysByChangeOrder.get(co.id) ?? []) days.add(k);
      // Weekdays between start and end show too (not holidays or days taken
      // off), so a Tue-Fri CO isn't just its first and last day. Not for
      // finished COs: their days are what was actually worked.
      const rangeDayKeys =
        scheduledDateKey && scheduledEndDateKey && !coIsComplete(co.status)
          ? coRangeDayKeys(
              scheduledDateKey,
              scheduledEndDateKey,
              (k) => !!holidays.holidayOn(k),
              removedDaysByChangeOrder.get(co.id),
            ).filter((k) => !days.has(k))
          : [];
      for (const k of rangeDayKeys) days.add(k);
      const laborByDay: Record<string, { hours: number; workers: string[] }> =
        {};
      for (const [k, entry] of laborSummaryByChangeOrder.get(co.id) ?? []) {
        laborByDay[k] = {
          hours: entry.hours,
          workers: Array.from(entry.workers),
        };
      }
      return {
        id: co.id,
        projectId: co.projectId,
        title: co.title,
        status: co.status,
        workDayKeys: Array.from(days),
        laborByDay,
        scheduledDateKey,
        scheduledEndDateKey:
          scheduledEndDateKey !== scheduledDateKey ? scheduledEndDateKey : null,
        rangeDayKeys,
        supervisorUserId: co.supervisorUserId,
        contractValueCents: showSovPrices ? co.contractValueCents : null,
        subPayByDay: coSubPayByCo.get(co.id) ?? {},
        subPayTabLines: coSubPayTabLinesByCo.get(co.id) ?? {},
      };
    })
    .filter((co) => co.workDayKeys.length > 0);

  const coDayAssignments: ScheduleCoDayAssignment[] = coDayAssignmentRows.map(
    (a) => ({
      id: a.id,
      changeOrderId: a.changeOrderId,
      dateKey: dayKey(a.date),
      supervisorUserId: a.supervisorUserId,
      projectManagerUserId: a.projectManagerUserId,
      supervisorContractorId: a.supervisorContractorId,
      startTime: a.startTime,
      endTime: a.endTime,
      comment: a.comment,
      dayNote: a.dayNote,
      internalNote: a.internalNote,
      externalNote: a.externalNote,
      subCrew: crewOf(a),
      subCheckIn: a.supervisorContractorId
        ? (dayCheckIns.get(
            dayCheckInKey(
              `co:${a.changeOrderId}`,
              dayKey(a.date),
              a.supervisorContractorId,
            ),
          ) ?? null)
        : null,
    }),
  );

  const coWorkerAssignments: ScheduleCoWorkerAssignment[] =
    coWorkerAssignmentRows.map((a) => ({
      id: a.id,
      changeOrderId: a.changeOrderId,
      employeeId: a.employeeId,
      contractorId: a.contractorId,
      dateKey: dayKey(a.date),
    }));

  const sovRequests: ScheduleSovRequest[] = sovRequestRows.map((r) => ({
    id: r.id,
    projectId: r.projectId,
    title: r.sovItem.description,
    requestedBy: r.requestedBy,
    workDayKeys: [dayKey(r.requestedDate)],
  }));

  // Resolve display names for ERP supervisors and PMs from employee records,
  // same as the per-project setup editor does.
  // Who could have asked for a day, for the day card's Requested by picker:
  // anyone already set on a day, portal change order requesters, and contacts
  // with an email. Loaded together with the names above.
  const scheduleErpEmails = [...supervisorUsers, ...projectManagerUsers].map(
    (u) => u.email,
  );
  const projectIds = projectRows.map((r) => r.id);
  const [scheduleEmployees, contactRows, coRequesterRows] = await Promise.all([
    prisma.employee.findMany({
      where: { email: { in: scheduleErpEmails, mode: "insensitive" } },
      select: { id: true, email: true, firstName: true, lastName: true },
    }),
    prisma.projectContact.findMany({
      where: { projectId: { in: projectIds }, email: { not: null } },
      select: { projectId: true, fullName: true, email: true },
    }),
    prisma.projectChangeOrder.findMany({
      where: { projectId: { in: projectIds }, requestedBy: { contains: "@" } },
      select: { projectId: true, requestedBy: true },
    }),
  ]);
  const employeeNameByEmail = new Map(
    scheduleEmployees
      .filter((e): e is typeof e & { email: string } => e.email != null)
      .map((e) => [
        e.email.toLowerCase(),
        `${e.firstName} ${e.lastName}`.trim(),
      ]),
  );
  const supervisors = supervisorUsers.map((u) => ({
    id: u.id,
    displayName:
      employeeNameByEmail.get(u.email.toLowerCase()) || u.email.split("@")[0]!,
  }));
  const projectManagers = projectManagerUsers.map((u) => ({
    id: u.id,
    displayName:
      employeeNameByEmail.get(u.email.toLowerCase()) || u.email.split("@")[0]!,
    pickable: u.role === "PROJECT_MANAGER",
  }));

  const requestNotesByProject = new Map(
    requestNoteRows.map((r) => [r.projectId!, r.notes!.trim()]),
  );

  const requesterOptionsByProject = new Map<
    string,
    Map<string, { name: string; email: string }>
  >();
  const addRequesterOption = (
    projectId: string,
    name: string | null,
    email: string | null,
  ) => {
    const r = email
      ? parseRequester(
          name && !email.includes("<") ? `${name} <${email}>` : email,
        )
      : null;
    if (!r) return;
    const m = requesterOptionsByProject.get(projectId) ?? new Map();
    if (!m.has(r.email.toLowerCase())) m.set(r.email.toLowerCase(), r);
    requesterOptionsByProject.set(projectId, m);
  };
  for (const a of dayAssignmentRows)
    addRequesterOption(a.projectId, a.requesterName, a.requesterEmail);
  for (const c of coRequesterRows)
    addRequesterOption(c.projectId, null, c.requestedBy);
  for (const c of contactRows)
    addRequesterOption(c.projectId, c.fullName, c.email);

  // Visit pay set on the calendar, per day of the visit, and pay entered in
  // the Contractors tab with the days it covers (see subPay.ts). Prices-only roles.
  const subPayByProject = new Map<string, Record<string, number>>();
  const subPayTabLinesByProject = new Map<
    string,
    Record<string, { from: string; to: string; cents: number }[]>
  >();
  if (showSovPrices) {
    for (const a of dayAssignmentRows) {
      const line = a.subPayAssignment;
      if (
        !line ||
        line.costCents == null ||
        line.contractorId !== a.supervisorContractorId
      )
        continue;
      subPayByProject.set(a.projectId, {
        ...subPayByProject.get(a.projectId),
        [`${line.contractorId}:${dayKey(a.date)}`]: line.costCents,
      });
    }
    for (const ca of contractorAssignmentRows) {
      if (!ca.projectId || ca.costCents == null || ca.setOnSchedule) continue;
      const from = ca.startDate ?? ca.assignedDate ?? ca.endDate;
      if (!from) continue;
      const prev = subPayTabLinesByProject.get(ca.projectId) ?? {};
      const span = {
        from: dayKey(from),
        to: dayKey(ca.endDate ?? from),
        cents: ca.costCents,
      };
      subPayTabLinesByProject.set(ca.projectId, {
        ...prev,
        [ca.contractorId]: [...(prev[ca.contractorId] ?? []), span],
      });
    }
  }

  const projects: ScheduleProject[] = projectRows.map((r) => {
    const laborByDay: Record<string, { hours: number; workers: string[] }> = {};
    for (const [k, entry] of laborSummaryByProject.get(r.id) ?? []) {
      laborByDay[k] = {
        hours: entry.hours,
        workers: Array.from(entry.workers),
      };
    }
    const laborEntriesByDay: Record<
      string,
      {
        workerName: string;
        hours: number;
        clockIn: string | null;
        taskDescription: string | null;
        sovItemDescriptions: string[];
      }[]
    > = {};
    for (const [k, entries] of laborEntriesByProject.get(r.id) ?? []) {
      laborEntriesByDay[k] = entries;
    }
    const plannedWorkersByDay: Record<string, string[]> = {};
    for (const [k, names] of plannedWorkersByProject.get(r.id) ?? []) {
      plannedWorkersByDay[k] = names;
    }
    return {
      id: r.id,
      jobTitle: r.jobTitle,
      segment: r.segment,
      status: r.status,
      projectDate: r.projectDate ? r.projectDate.toISOString() : null,
      projectEndDate: r.projectEndDate ? r.projectEndDate.toISOString() : null,
      createdAt: r.createdAt.toISOString(),
      percentDone: r.percentDone,
      supervisorUserId: r.supervisorUserId,
      hasActiveChangeOrder: hasActiveChangeOrder(
        coStatusesByProject.get(r.id) ?? [],
      ),
      changeOrderSpans: coSpansByProject.get(r.id) ?? [],
      workDayKeys: Array.from(workDayKeysByProject.get(r.id) ?? []),
      laborByDay,
      laborEntriesByDay,
      plannedWorkersByDay,
      // Price only for roles that can see financials, so supervisors
      // never get contract values in the page payload.
      sovItems: (r.sov?.items ?? []).map((s) => ({
        id: s.id,
        description: s.description,
        completed: s.completed,
        scheduledValueCents: showSovPrices ? s.scheduledValueCents : null,
      })),
      contractedScopeItems: r.turnoverRequest
        ? contractedTurnoverScope(r.turnoverRequest)
        : null,
      otherScopeDescription: r.turnoverRequest?.otherDescription ?? null,
      bedrooms: r.turnoverRequest?.bedrooms ?? null,
      bathrooms: r.turnoverRequest?.bathrooms ?? null,
      requestNotes: requestNotesByProject.get(r.id) || null,
      requesterOptions: [
        ...(requesterOptionsByProject.get(r.id)?.values() ?? []),
      ],
      contractValueCents: showSovPrices ? r.contractValueCents : null,
      subPayByDay: subPayByProject.get(r.id) ?? {},
      subPayTabLines: subPayTabLinesByProject.get(r.id) ?? {},
      completedScopeItems: r.turnoverRequest
        ? parseCompletedScopeItems(r.turnoverRequest.completedScopeItems)
        : [],
      changeOrders: changeOrdersByProject.get(r.id) ?? [],
      buildingId: r.turnoverRequest?.buildingId ?? null,
      buildingName: r.turnoverRequest?.building?.name ?? null,
      // Voided in billing: every day of it is drawn gray with a VOID tag
      voidReason:
        normalizeBillingStatus(r.billingStatus) === "VOIDED"
          ? r.voidReason || "No reason given"
          : null,
    };
  });

  // Supervisors only see projects they're assigned to (project-level or a
  // specific day) or have personally logged labor on — everyone else (PM,
  // admin, etc.) sees the full calendar.
  let visibleProjects = projects;
  let visibleChangeOrders = changeOrders;
  let visibleSovRequests = sovRequests;
  let visibleDayAssignments = dayAssignments;
  let visibleWorkerAssignments = workerAssignments;
  let visibleCoDayAssignments = coDayAssignments;
  let visibleCoWorkerAssignments = coWorkerAssignments;
  if (auth?.role === "SUPERVISOR" && supervisorSelf) {
    // Looked up with the main batch above.
    const [supervisorErpUser, supervisorEmployee] = supervisorSelf;
    const supervisorFullName = supervisorEmployee
      ? `${supervisorEmployee.firstName} ${supervisorEmployee.lastName}`
          .trim()
          .toLowerCase()
      : null;

    const allowedProjectIds = new Set<string>();
    if (supervisorErpUser) {
      for (const p of projects) {
        if (p.supervisorUserId === supervisorErpUser.id)
          allowedProjectIds.add(p.id);
      }
      for (const a of dayAssignments) {
        if (a.supervisorUserId === supervisorErpUser.id)
          allowedProjectIds.add(a.projectId);
      }
      // Same rule for a CO's own day assignment — being assigned to just
      // the CO (not the parent project) still surfaces that project on the
      // supervisor's calendar.
      const projectIdByChangeOrderId = new Map(
        changeOrders.map((co) => [co.id, co.projectId]),
      );
      for (const a of coDayAssignments) {
        if (a.supervisorUserId !== supervisorErpUser.id) continue;
        const pid = projectIdByChangeOrderId.get(a.changeOrderId);
        if (pid) allowedProjectIds.add(pid);
      }
    }
    for (const le of laborEntryRows) {
      const matchesEmployee =
        supervisorEmployee != null && le.employeeId === supervisorEmployee.id;
      const matchesName =
        supervisorFullName != null &&
        le.workerName.trim().toLowerCase() === supervisorFullName;
      if (matchesEmployee || matchesName) allowedProjectIds.add(le.projectId);
    }

    visibleProjects = projects.filter((p) => allowedProjectIds.has(p.id));
    visibleChangeOrders = changeOrders.filter((co) =>
      allowedProjectIds.has(co.projectId),
    );
    visibleSovRequests = sovRequests.filter((r) =>
      allowedProjectIds.has(r.projectId),
    );
    visibleDayAssignments = dayAssignments.filter((a) =>
      allowedProjectIds.has(a.projectId),
    );
    visibleWorkerAssignments = workerAssignments.filter((a) =>
      allowedProjectIds.has(a.projectId),
    );
    const visibleChangeOrderIds = new Set(
      visibleChangeOrders.map((co) => co.id),
    );
    visibleCoDayAssignments = coDayAssignments.filter((a) =>
      visibleChangeOrderIds.has(a.changeOrderId),
    );
    visibleCoWorkerAssignments = coWorkerAssignments.filter((a) =>
      visibleChangeOrderIds.has(a.changeOrderId),
    );
  }

  if (calendar === "master") {
    // Planned = any day with a supervisor/PM or crew assigned.
    const plannedDaysByProject = new Map<string, Set<string>>();
    for (const a of [...visibleDayAssignments, ...visibleWorkerAssignments]) {
      const set = plannedDaysByProject.get(a.projectId) ?? new Set<string>();
      set.add(a.dateKey);
      plannedDaysByProject.set(a.projectId, set);
    }
    const masterProjects: MasterProject[] = visibleProjects
      .filter((p) => p.status !== "ARCHIVED")
      .map((p) => ({
        id: p.id,
        jobTitle: p.jobTitle,
        segment: p.segment,
        status: p.status,
        loggedDayKeys: p.workDayKeys,
        plannedDayKeys: Array.from(plannedDaysByProject.get(p.id) ?? []),
        startKey: p.projectDate ? p.projectDate.slice(0, 10) : null,
        endKey: p.projectEndDate ? p.projectEndDate.slice(0, 10) : null,
        buildingId: p.buildingId,
        buildingName: p.buildingName,
      }));
    return (
      <div className="space-y-6">
        <h1 className="text-2xl font-semibold text-gray-900">Schedule</h1>
        <ScheduleCalendarTabs active="master" showManagement={showManagement} />
        {timeOffRequestPanel}
        <MasterCalendar
          projects={masterProjects}
          showManagement={showManagement}
        />
      </div>
    );
  }

  // "By crew" rows: every person-day from the last four weeks onward, from
  // logged labor, sub engagements, planned crew, and planned coverage, on
  // any project this viewer can see (turnovers too, a worker on a
  // turnover isn't free). Same person matched across sources by employee
  // record, then by name.
  const crewFromKey = dayKey(addDays(todayEasternAsUtcMidnight(), -28));
  const visibleProjectIds = new Set(visibleProjects.map((p) => p.id));
  const projectIdByChangeOrder = new Map(
    changeOrderRows.map((co) => [co.id, co.projectId]),
  );
  const crew = createCrewCollector();
  const employeeIdByEmail = new Map(
    scheduleEmployees
      .filter((e) => e.email)
      .map((e) => [e.email!.toLowerCase(), e.id]),
  );
  const supervisorKeyByUserId = new Map<string, string>();
  for (const e of employees)
    crew.person(`e:${e.id}`, e.displayName, "EMPLOYEE");
  for (const c of contractorRows)
    crew.person(`c:${c.id}`, c.name, "CONTRACTOR");
  for (const u of supervisorUsers) {
    const empId = employeeIdByEmail.get(u.email.toLowerCase());
    const key = empId ? `e:${empId}` : `u:${u.id}`;
    supervisorKeyByUserId.set(u.id, key);
    crew.person(
      key,
      supervisors.find((s) => s.id === u.id)?.displayName ?? u.email,
      "SUPERVISOR",
    );
  }
  const addDay = (
    key: string | null | undefined,
    projectId: string | null | undefined,
    k: string,
    logged: boolean,
  ) => {
    if (
      !key ||
      !projectId ||
      k < crewFromKey ||
      !visibleProjectIds.has(projectId)
    )
      return;
    crew.add(key, projectId, k, logged);
  };
  for (const le of laborEntryRows) {
    let key: string | null = le.employeeId ? `e:${le.employeeId}` : null;
    if (key && !crew.has(key)) crew.person(key, le.workerName, "EMPLOYEE");
    key ??= crew.keyForName(le.workerName);
    addDay(key, le.projectId, dayKey(le.workDate), true);
  }
  for (const ca of contractorAssignmentRows) {
    for (const k of contractorWorkedDayKeys(ca, workedThroughKey))
      addDay(`c:${ca.contractorId}`, ca.projectId, k, true);
  }
  for (const ca of coContractorAssignmentRows) {
    const pid = projectIdByChangeOrder.get(ca.changeOrderId);
    for (const k of contractorWorkedDayKeys(ca, workedThroughKey))
      addDay(`c:${ca.contractorId}`, pid, k, true);
  }
  for (const cl of coLaborerRows)
    addDay(
      crew.keyForName(cl.name),
      projectIdByChangeOrder.get(cl.changeOrderId),
      dayKey(cl.workDate),
      true,
    );
  for (const a of workerAssignmentRows) {
    addDay(
      a.employeeId
        ? `e:${a.employeeId}`
        : a.contractorId
          ? `c:${a.contractorId}`
          : null,
      a.projectId,
      dayKey(a.date),
      false,
    );
  }
  for (const a of coWorkerAssignmentRows) {
    const pid = projectIdByChangeOrder.get(a.changeOrderId);
    addDay(
      a.employeeId
        ? `e:${a.employeeId}`
        : a.contractorId
          ? `c:${a.contractorId}`
          : null,
      pid,
      dayKey(a.date),
      false,
    );
  }
  for (const a of dayAssignmentRows) {
    if (a.supervisorUserId)
      addDay(
        supervisorKeyByUserId.get(a.supervisorUserId),
        a.projectId,
        dayKey(a.date),
        false,
      );
    if (a.supervisorContractorId)
      addDay(
        `c:${a.supervisorContractorId}`,
        a.projectId,
        dayKey(a.date),
        false,
      );
  }
  for (const a of coDayAssignmentRows) {
    const pid = projectIdByChangeOrder.get(a.changeOrderId);
    if (a.supervisorUserId)
      addDay(
        supervisorKeyByUserId.get(a.supervisorUserId),
        pid,
        dayKey(a.date),
        false,
      );
    if (a.supervisorContractorId)
      addDay(`c:${a.supervisorContractorId}`, pid, dayKey(a.date), false);
  }

  if (!canViewInternalScheduleNotes(auth?.role ?? "EMPLOYEE")) {
    visibleDayAssignments = visibleDayAssignments.map((assignment) => ({
      ...assignment,
      internalNote: null,
    }));
    visibleCoDayAssignments = visibleCoDayAssignments.map((assignment) => ({
      ...assignment,
      internalNote: null,
    }));
  }

  // Confirm / Can't make it answers for everyone on the visible days (scheduleConfirmations.ts).
  const answerUids = [
    ...visibleDayAssignments.flatMap((a) => [
      ...(a.supervisorUserId ? [answerUid.day(a.id)] : []),
      ...(a.supervisorContractorId
        ? [answerUid.daySub(a.id, a.supervisorContractorId)]
        : []),
    ]),
    ...visibleWorkerAssignments.map((w) => answerUid.worker(w.id)),
    ...visibleCoDayAssignments.flatMap((a) => [
      ...(a.supervisorUserId ? [answerUid.coDay(a.id)] : []),
      ...(a.supervisorContractorId
        ? [answerUid.coDaySub(a.id, a.supervisorContractorId)]
        : []),
    ]),
    ...visibleCoWorkerAssignments.map((w) => answerUid.coWorker(w.id)),
  ];
  const answers: Answers = Object.fromEntries(
    await statusesByUid(answerUids).catch(() => new Map()),
  );

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold text-gray-900">Schedule</h1>
        </div>
      </div>

      <ScheduleCalendarTabs active="projects" showManagement={showManagement} />

      {timeOffRequestPanel}

      {/* Project Schedule */}
      <SubStaffProvider
        canWaivePhotos={isPmLevel(auth?.role)}
        offerAnswerHours={subPortalSettings.offerAnswerHours}
      >
        <SchedulePlanner
          answers={answers}
          projects={visibleProjects}
          supervisors={supervisors}
          projectManagers={projectManagers}
          changeOrders={visibleChangeOrders}
          sovRequests={visibleSovRequests}
          initialDayAssignments={visibleDayAssignments}
          canFilterBySupervisor={canFilterBySupervisor}
          employees={employees}
          contractors={contractors}
          initialWorkerAssignments={visibleWorkerAssignments}
          initialCoDayAssignments={visibleCoDayAssignments}
          initialCoWorkerAssignments={visibleCoWorkerAssignments}
          canSetSubPay={canSetSubPay}
          initialDayRemovals={dayRemovals.filter((r) =>
            visibleProjects.some((p) => p.id === r.projectId),
          )}
          initialDayCompletions={dayCompletionRows
            .filter((c) => visibleProjects.some((p) => p.id === c.projectId))
            .map((c) => ({
              key: c.key,
              completedByName: c.completedByName,
              completedAt: c.createdAt.toISOString(),
            }))}
          canMarkDayComplete={canMarkScheduleDayComplete(
            auth?.role ?? "EMPLOYEE",
          )}
          canAssign={canAssignSchedule(auth?.role ?? "EMPLOYEE")}
          canViewInternalNotes={canViewInternalScheduleNotes(
            auth?.role ?? "EMPLOYEE",
          )}
        />
      </SubStaffProvider>

      <ProjectGantt
        projects={visibleProjects}
        dayAssignments={visibleDayAssignments}
        workerAssignments={visibleWorkerAssignments}
        supervisors={supervisors}
        contractors={contractorRows.map((c) => ({
          id: c.id,
          displayName: c.name,
        }))}
        crew={crew.result()}
        canReschedule={canRescheduleOnTimeline(auth?.role ?? "EMPLOYEE")}
      />
    </div>
  );
}
