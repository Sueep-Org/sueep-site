/** Pure date helpers for ERP schedule / Gantt (no external deps beyond
 * dates.ts, itself dependency-free). */

import type { DayCheckIn } from "./subCheckIns";

/** Planned assignment chips represent the project on dates where it also has logged work. */
export function projectsWithoutPlannedAssignments<T extends { id: string }>(
  projects: T[],
  assignments: { projectId: string }[],
): T[] {
  const plannedProjectIds = new Set(assignments.map((assignment) => assignment.projectId));
  return projects.filter((project) => !plannedProjectIds.has(project.id));
}

// A plain `text.includes(query)` requires the whole typed phrase to appear
// contiguously and in order, which fails for a very common search pattern:
// "<project name> <unit number>", where the unit number sits at the end of
// a longer descriptive title (e.g. "J Centra Burlington - Building 5000 -
// Unit 5101" doesn't contain "J Centra 5101" as a substring even though
// every word is in there). Splitting the query into words and requiring
// each one to appear somewhere (in any order) fixes that without pulling in
// a fuzzy-search dependency.
export function matchesSearchQuery(text: string, query: string): boolean {
  const haystack = text.toLowerCase();
  const words = query.toLowerCase().trim().split(/\s+/).filter(Boolean);
  return words.every((w) => haystack.includes(w));
}

// UTC, not local — date-only fields (projectDate, requestedDate, workDate,
// etc.) are stored as literal UTC midnight with no real timezone attached
// (see dates.ts). Zeroing via local setHours() depended on the server
// process's ambient timezone and rolled UTC-midnight dates back a day
// whenever that happened to be behind UTC (e.g. Eastern), which is how a CO
// requested for the 20th ended up rendering on the 19th.
export function startOfDay(d: Date): Date {
  const x = new Date(d);
  x.setUTCHours(0, 0, 0, 0);
  return x;
}

// UTC throughout, same reasoning as startOfDay above — this is calendar-day
// arithmetic on values that are (or are anchored to) UTC-midnight day
// labels, so it must never touch local Date methods, which would make the
// result depend on the viewer's own browser timezone instead of being the
// same for everyone.
export function addDays(d: Date, n: number): Date {
  const x = new Date(d);
  x.setUTCDate(x.getUTCDate() + n);
  return x;
}

export function startOfMonth(d: Date): Date {
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1));
}

export function endOfMonth(d: Date): Date {
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0, 23, 59, 59, 999));
}

export function monthMatrix(anchor: Date): Date[][] {
  const first = startOfMonth(anchor);
  const startWeekday = first.getUTCDay();
  const dim = endOfMonth(anchor).getUTCDate();
  const cells: Date[] = [];
  for (let i = 0; i < startWeekday; i++) {
    cells.push(addDays(first, i - startWeekday));
  }
  for (let day = 1; day <= dim; day++) {
    cells.push(new Date(Date.UTC(anchor.getUTCFullYear(), anchor.getUTCMonth(), day)));
  }
  while (cells.length % 7 !== 0) {
    const last = cells[cells.length - 1]!;
    cells.push(addDays(last, 1));
  }
  const rows: Date[][] = [];
  for (let i = 0; i < cells.length; i += 7) {
    rows.push(cells.slice(i, i + 7));
  }
  return rows;
}

const DEFAULT_SPAN_DAYS = 20;

export type ScheduleProject = {
  id: string;
  jobTitle: string;
  /** Set when the job is voided in billing (the reason), so the calendar draws
   * all of its days gray with a VOID tag. Null for a job that isn't voided. */
  voidReason: string | null;
  segment: string;
  status: string;
  projectDate: string | null;
  projectEndDate: string | null;
  createdAt: string;
  percentDone: number;
  supervisorUserId: string | null;
  /** Has a submitted/approved/billing change order (see hasActiveChangeOrder
   * in projectLifecycle.ts), which makes it count as active (WIP) even when
   * its own status still says Upcoming or On hold. */
  hasActiveChangeOrder: boolean;
  /** Each of this project's change orders (not rejected/void) as a day span:
   * start (or requested) date through end date. Lets the Gantt carry the
   * job's bar on through its change-order work. */
  changeOrderSpans: { startKey: string; endKey: string; title: string; complete: boolean }[];
  /** Day keys (YYYY-MM-DD) this project actually has logged labor on. */
  workDayKeys: string[];
  /** Per-day hours/workers breakdown, keyed by the same day keys as workDayKeys — powers the calendar chip tooltip. */
  laborByDay: Record<string, { hours: number; workers: string[] }>;
  /** Per-day individual LaborEntry rows (worker, hours, clock-in, and what
   * scope of work they logged), plus one synthetic row per contractor
   * confirmed that day via a ContractorAssignment (see
   * contractorAssignmentDayKeys) — powers the read-only labor detail card on
   * the calendar. Editing happens on the project's Labor log, not here.
   * sovItemDescriptions is the SOV item(s) that entry's work covers
   * (Post-Construction); taskDescription is the free-text/turnover-scope
   * task otherwise — see ProjectLaborSection for how each gets set.
   * contractorOnly marks the synthetic rows — a contractor engagement
   * confirms the day the same way a LaborEntry does for an employee, it
   * just has no shift-level hours/clock-in to show (hours is always 0),
   * so the card can render it as "Confirmed" instead of a misleading
   * "0 hrs". */
  laborEntriesByDay: Record<
    string,
    {
      workerName: string;
      hours: number;
      clockIn: string | null;
      taskDescription: string | null;
      sovItemDescriptions: string[];
      contractorOnly?: boolean;
    }[]
  >;
  /** Planned (not-yet-logged) worker names per day, from ProjectWorkerDayAssignment. */
  plannedWorkersByDay: Record<string, string[]>;
  /** This project's SOV line items (id/description/completed) — lets the
   * day-assignment modal offer an SOV-item picker for Post-Construction
   * projects. Empty for projects with no SOV. scheduledValueCents is null
   * for roles that can't see financials. */
  sovItems: { id: string; description: string; completed: boolean; scheduledValueCents: number | null }[];
  /** TURNOVER_SCOPE_OPTIONS values actually contracted for this unit (from
   * its TurnoverRequest), restricting the day-assignment scope picker to
   * just what was selected — e.g. only "CLEAN"/"PAINT" if that's all the
   * unit has. Null when there's no linked TurnoverRequest (falls back to
   * offering every category, since there's nothing to restrict against). */
  contractedScopeItems: string[] | null;
  /** What was typed in for this unit's "Other" scope (TurnoverRequest.
   * otherDescription), shown in place of the bare "Other" label. */
  otherScopeDescription: string | null;
  /** Room counts for a turnover unit; null for non-unit projects/common areas. */
  bedrooms: number | null;
  bathrooms: number | null;
  /** Notes the property manager typed on their turnover request (website form or their link) */
  requestNotes: string | null;
  /** Client people who could have asked for a day (portal requesters, project contacts with an email) */
  requesterOptions: { name: string; email: string }[];
  /** Project price, for the day card's half-price hint. Null for roles that can't see financials. */
  contractValueCents: number | null;
  /** Visit pay set on the calendar, by "contractorId:YYYY-MM-DD" for each of
   * the visit's days (see subPay.ts). Empty for roles that can't see financials. */
  subPayByDay: Record<string, number>;
  /** Pay entered in the project's Contractors tab, by contractor id, with the
   * days it covers. The calendar shows it for those days but doesn't change it. */
  subPayTabLines: Record<string, { from: string; to: string; cents: number }[]>;
  /** Subset of contractedScopeItems already marked done (see
   * TurnoverRequest.completedScopeItems). The day-assignment scope picker
   * excludes these, a finished item can't be put back on the calendar. */
  completedScopeItems: string[];
  /** This project's open change orders (id/title) — lets the day-assignment
   * modal offer a CO picker so a scheduled day can be tagged as covering
   * one or more of them. Excludes REJECTED/VOID COs. */
  changeOrders: { id: string; title: string }[];
  /** TurnoverRequest.buildingId, when this project is a turnover unit — lets
   * the month calendar collapse same-building units on a shared day into one
   * expandable chip. Null for anything else (including turnover-segment
   * projects with no linked TurnoverRequest, e.g. a monthly-contract row). */
  buildingId: string | null;
  /** Building.name, denormalized alongside buildingId purely so the calendar
   * doesn't need a separate building lookup to label the grouped chip. */
  buildingName: string | null;
};

/** A ProjectChangeOrder (CO), shown on the month calendar separately from
 * its parent project — automatically on its start day (falling back to its
 * requested date only when startDate isn't set, for COs predating startDate
 * being required) and end day when different, plus any day its own laborers
 * have logged work, plus any day explicitly planned for it via a
 * ProjectDayAssignment (see ScheduleDayAssignment.changeOrderIds) — the same
 * three-tier "auto / planned / logged" model regular projects use. */
export type ScheduleChangeOrder = {
  id: string;
  projectId: string;
  title: string;
  status: string;
  workDayKeys: string[];
  /** Per-day hours/workers breakdown, from ProjectChangeOrderLaborer — powers the calendar chip tooltip. */
  laborByDay: Record<string, { hours: number; workers: string[] }>;
  /** Day key (YYYY-MM-DD) of startDate ?? requestedDate — a plan rather than
   * a fact, so it's draggable on the calendar (moves startDate). Null on the
   * rare CO with neither date set. */
  scheduledDateKey: string | null;
  /** Day key (YYYY-MM-DD) of endDate, when set and different from
   * scheduledDateKey — also draggable (moves endDate). Null if unset or
   * equal to the start day (no separate occurrence in that case). */
  scheduledEndDateKey: string | null;
  /** Weekdays strictly between the start and end day that show only because
   * they're in the range (coRangeDayKeys), not planned or logged. Taking one
   * off leaves a ScheduleDayRemoval so it stays off. */
  rangeDayKeys: string[];
  /** The CO's own current supervisor (ProjectChangeOrder.supervisorUserId),
   * mirroring ScheduleProject.supervisorUserId — drives the "needs a
   * supervisor" warning the same way. */
  supervisorUserId: string | null;
  /** CO price, shown next to the day card's pay box. Null for roles that can't see financials. */
  contractValueCents: number | null;
  /** Same as ScheduleProject.subPayByDay, for the CO's own days. */
  subPayByDay: Record<string, number>;
  /** Same as ScheduleProject.subPayTabLines, from the CO's Contractors tab. */
  subPayTabLines: Record<string, { from: string; to: string; cents: number }[]>;
};

// A CO sitting in BILLING is functionally done — the work itself finished,
// it's just waiting on invoicing — so it should read as complete everywhere
// a plain `=== "COMPLETED"` check would otherwise miss it. Matches
// ChangeOrderDetailEditor.tsx's own "Complete ✓" badge, which already
// treats the two statuses the same way. Shared by SchedulePlanner.tsx (chip
// icon/fade) and CoDayPopover.tsx (read-only vs. still-planning card).
export function coIsComplete(status: string): boolean {
  return status === "COMPLETED" || status === "BILLING";
}

/** Longest start-to-end range filled in; a longer one is likely a typo. */
const CO_RANGE_MAX_DAYS = 62;

/**
 * The days strictly between a change order's start and end day that it
 * should show on: weekdays that aren't company holidays or taken off
 * (removedKeys). A Monday-Friday CO with Thanksgiving inside it shows every
 * day but Thursday. Saturdays are scheduled by hand.
 */
export function coRangeDayKeys(
  startKey: string,
  endKey: string,
  isHoliday: (dayKey: string) => boolean,
  removedKeys: Set<string> = new Set(),
): string[] {
  const start = new Date(`${startKey}T00:00:00.000Z`);
  const end = new Date(`${endKey}T00:00:00.000Z`);
  const span = Math.round((end.getTime() - start.getTime()) / 86_400_000);
  if (!(span > 1) || span > CO_RANGE_MAX_DAYS) return [];
  const keys: string[] = [];
  for (let i = 1; i < span; i++) {
    const d = addDays(start, i);
    const k = d.toISOString().slice(0, 10);
    const weekday = d.getUTCDay();
    if (weekday === 0 || weekday === 6 || isHoliday(k) || removedKeys.has(k)) continue;
    keys.push(k);
  }
  return keys;
}

/** A planned supervisor and/or PM coverage of a ProjectChangeOrder on a
 * specific day (before any labor has actually been logged for it) — same
 * idea as ScheduleDayAssignment, scoped to the CO directly instead of the
 * parent project. No seriesId/sovItemIds/scopeItems, unlike the project
 * version — repeat-scheduling and SOV/scope tagging aren't offered for COs
 * yet. */
export type ScheduleCoDayAssignment = {
  id: string;
  changeOrderId: string;
  /** Day key (YYYY-MM-DD) this assignment is for. */
  dateKey: string;
  supervisorUserId: string | null;
  /** Set when only the PM covers this day, no supervisor. */
  projectManagerUserId: string | null;
  /** Set when an outside Contractor covered this day instead of a
   * supervisor, see ScheduleDayAssignment.supervisorContractorId. */
  supervisorContractorId: string | null;
  /** Optional "HH:MM" (24h) local times — all-day on the calendar invite if either is unset. */
  startTime: string | null;
  endTime: string | null;
  /** Free-text note about this day's coverage. */
  comment: string | null;
  /** Staff-only note, never sent in invites. */
  internalNote: string | null;
  /** Independent Day/External notes; legacy comment is not used as a fallback. */
  dayNote: string | null;
  externalNote: string | null;
  /** The crew the sub running this day said they're bringing (see subCrew.ts) */
  subCrew?: { count: number; names: string[] } | null;
  /** The sub running this day checking in and out from their portal (see subCheckIns.ts) */
  subCheckIn?: DayCheckIn | null;
};

/** A worker (Employee or Contractor) planned onto a change order's work on a
 * future day, same idea as ScheduleWorkerAssignment but scoped to the CO
 * directly. Exactly one of employeeId/contractorId is set. */
export type ScheduleCoWorkerAssignment = {
  id: string;
  changeOrderId: string;
  employeeId: string | null;
  contractorId: string | null;
  /** Day key (YYYY-MM-DD) this assignment is for. */
  dateKey: string;
};

/** A "Schedule SOV Work" request (ProjectSovScheduleRequest) submitted via
 * the public turnover-requests form — shown on the month calendar on its
 * requested date, separately from ProjectChangeOrder (CO) since it isn't
 * extra scope needing pricing/approval, just a scheduling ask against
 * already-contracted SOV work. */
export type ScheduleSovRequest = {
  id: string;
  projectId: string;
  /** SOV line-item description, used as the chip title. */
  title: string;
  requestedBy: string;
  workDayKeys: string[];
};

/** A planned supervisor and/or PM coverage of a project on a future day
 * (before any labor has actually been logged for it). Rarely, only a PM
 * covers a day with no supervisor on site, or an outside Contractor covers
 * it instead of either — one of the three is generally set, but none is
 * enforced (a day can be held on the calendar with none of them yet). */
export type ScheduleDayAssignment = {
  id: string;
  projectId: string;
  /** Day key (YYYY-MM-DD) this assignment is for. */
  dateKey: string;
  supervisorUserId: string | null;
  /** Set when only the PM covers this day, no supervisor. */
  projectManagerUserId: string | null;
  /** Set when an outside Contractor covered this day instead of a
   * supervisor (e.g. a subcontractor running the site solo). */
  supervisorContractorId: string | null;
  /** Optional "HH:MM" (24h) local times — all-day on the calendar invite if either is unset. */
  startTime: string | null;
  endTime: string | null;
  /** Set when generated by a multi-day range or repeat action, see ProjectScheduleSeries. */
  seriesId: string | null;
  /** SOV line items this scheduled day is working on (Post-Construction). */
  sovItemIds: string[];
  /** Janitorial scope categories this scheduled day covers — values from
   * TURNOVER_SCOPE_OPTIONS (src/lib/erp/turnoverScope.ts). */
  scopeItems: string[];
  /** Change order(s) this scheduled day's work is for, if any — lets a CO's
   * chip show up on a day between its start/end that isn't otherwise its
   * scheduled date or a logged-labor day. */
  changeOrderIds: string[];
  /** Free-text note about this day's coverage, mainly used when there are
   * no SOV items yet to pick from. */
  comment: string | null;
  /** Staff-only note, never sent in invites. */
  internalNote: string | null;
  /** Independent Day/External notes; legacy comment is not used as a fallback. */
  dayNote: string | null;
  externalNote: string | null;
  /** A project manager asked for it today or tomorrow: assigning an SOV line or change order adds the surcharge (nextDaySurcharge.ts). */
  nextDayUpcharge?: boolean;
  /** The client who asked for this day, emailed once everyone confirms (see scheduleRequester.ts) */
  requesterName: string | null;
  requesterEmail: string | null;
  /** The crew the sub running this day said they're bringing (see subCrew.ts) */
  subCrew?: { count: number; names: string[] } | null;
  /** The sub running this day checking in and out from their portal (see subCheckIns.ts) */
  subCheckIn?: DayCheckIn | null;
};

/** A worker (Employee or Contractor) planned to be on a project on a future
 * day, same idea as ScheduleDayAssignment but for crew rather than
 * supervisors, and there can be several per project/day. Exactly one of
 * employeeId/contractorId is set. */
export type ScheduleWorkerAssignment = {
  id: string;
  projectId: string;
  dayAssignmentId: string | null;
  employeeId: string | null;
  contractorId: string | null;
  /** Day key (YYYY-MM-DD) this assignment is for. */
  dateKey: string;
  /** Set when generated by a multi-day range or repeat action, see ProjectScheduleSeries. */
  seriesId: string | null;
  /** Which SOV line item (Post-Construction) this worker covers this day,
   * when the day has more than one item picked — see
   * ProjectWorkerDayAssignment.assignedSovItemId. Null when there's nothing
   * to split, or a split hasn't been chosen yet. */
  assignedSovItemId: string | null;
  /** Which turnover scope category (Janitorial) this worker covers this
   * day, when the day has more than one scope picked — see
   * ProjectWorkerDayAssignment.assignedScopeItem. Null when there's nothing
   * to split, or a split hasn't been chosen yet. */
  assignedScopeItem: string | null;
};

export function projectSpanDayKeys(startKey: string, endKey: string | null): string[] {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(startKey)) return [];
  const start = new Date(`${startKey}T00:00:00.000Z`);
  if (Number.isNaN(start.getTime())) return [];

  const effectiveEndKey = endKey && /^\d{4}-\d{2}-\d{2}$/.test(endKey) ? endKey : startKey;
  const end = new Date(`${effectiveEndKey}T00:00:00.000Z`);
  if (Number.isNaN(end.getTime()) || end < start) return [startKey];

  const keys: string[] = [];
  for (let cursor = start; cursor <= end; cursor = addDays(cursor, 1)) {
    keys.push(cursor.toISOString().slice(0, 10));
  }
  return keys;
}

export function projectWindow(p: ScheduleProject): { start: Date; end: Date } {
  const created = new Date(p.createdAt);
  const start = p.projectDate ? new Date(p.projectDate) : startOfDay(created);
  let end: Date;
  if (p.projectEndDate) {
    end = startOfDay(new Date(p.projectEndDate));
    if (end < start) end = start;
  } else {
    end = addDays(start, DEFAULT_SPAN_DAYS);
    // Real logged labor beyond the assumed default window is a stronger
    // signal than the default itself, extend to cover it rather than
    // clipping off work that actually happened.
    const lastLoggedKey = p.workDayKeys.length > 0 ? p.workDayKeys.reduce((a, b) => (a > b ? a : b)) : null;
    if (lastLoggedKey) {
      const lastLogged = new Date(`${lastLoggedKey}T00:00:00.000Z`);
      if (lastLogged > end) end = lastLogged;
    }
  }
  return { start: startOfDay(start), end };
}

export function dayKey(d: Date): string {
  return startOfDay(d).toISOString().slice(0, 10);
}

// UTC-anchored date-label formatters, shared by every schedule surface that
// renders a dateKey/Date to a human-readable string. These used to be
// reimplemented (with small, easy-to-miss drifts) in SchedulePlanner.tsx,
// CoDayPopover.tsx, DayAssignmentModal.tsx, MiniCalendarPicker.tsx, and
// notifyReschedule.ts — consolidated here so a fix or format change only
// needs to happen once. All read dateKey as literal UTC midnight (see
// startOfDay above), never local time.

export function formatHours(hours: number): string {
  const n = Number.isInteger(hours) ? hours : hours.toFixed(1);
  return `${n} hr${hours === 1 ? "" : "s"}`;
}

/** Verbose "Monday, July 21" — for a single day-cell tooltip/header where
 * the day of week matters but the year (almost always the current one) can
 * be left off. */
export function dayCellLabel(dateKey: string): string {
  return new Date(`${dateKey}T00:00:00.000Z`).toLocaleDateString("en-US", {
    weekday: "long",
    month: "long",
    day: "numeric",
    timeZone: "UTC",
  });
}

/** Same as dayCellLabel plus the year — "Monday, July 21, 2026" — for modal
 * headers where the picked day could roll into a different year (e.g.
 * "duplicate to more days"). */
export function dayCellLabelWithYear(dateKey: string): string {
  return new Date(`${dateKey}T00:00:00.000Z`).toLocaleDateString("en-US", {
    weekday: "long",
    month: "long",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  });
}

/** Compact "Jul 21" form, no weekday — for space-constrained copy like an
 * overdue chip's sentence, where a full dayCellLabel doesn't fit. */
export function formatShortDate(dateKey: string): string {
  return new Date(`${dateKey}T00:00:00.000Z`).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });
}

/** Formal "July 21, 2026" form, no weekday — for email/notification copy. */
export function formatLongDate(dateKey: string, locale = "en-US"): string {
  return new Date(`${dateKey}T00:00:00.000Z`).toLocaleDateString(locale, {
    month: "long",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  });
}

/** "July 2026" — month-grid header, shared by the main calendar and the
 * MiniCalendarPicker. */
export function monthLabel(d: Date): string {
  return d.toLocaleString("en-US", { month: "long", year: "numeric", timeZone: "UTC" });
}

const MAX_CONTRACTOR_ASSIGNMENT_SPAN_DAYS = 180;

/**
 * Day keys a single ContractorAssignment / ChangeOrderContractorAssignment
 * row counts as confirmed work for. These tables record a contractor's
 * engagement (role/cost/date range), not hour-by-hour logged time the way
 * LaborEntry does for employees — but it's still a real, already-happened
 * engagement, not a future plan (ScheduleWorkerAssignment /
 * ScheduleDayAssignment already cover "planned"), which is why the calendar
 * should treat it the same as a logged day, not leave contractor-only work
 * invisible or stuck looking like it "needs a supervisor".
 *
 * `assignedDate`, when set, is treated as one specific day. Otherwise
 * startDate..endDate (inclusive) is used, capped at
 * MAX_CONTRACTOR_ASSIGNMENT_SPAN_DAYS so a row with a missing or
 * far-future endDate can't flood the calendar with months of markers. A
 * startDate with no endDate counts as just that one day, not an
 * open-ended range.
 */
export function contractorAssignmentDayKeys(assignedDate: Date | null, startDate: Date | null, endDate: Date | null): string[] {
  if (assignedDate) return [dayKey(assignedDate)];
  if (!startDate) return [];
  const start = startOfDay(startDate);
  const end = endDate ? startOfDay(endDate) : start;
  if (end < start) return [dayKey(start)];
  const keys: string[] = [];
  let cursor = start;
  for (let i = 0; i <= MAX_CONTRACTOR_ASSIGNMENT_SPAN_DAYS && cursor <= end; i++) {
    keys.push(dayKey(cursor));
    cursor = addDays(cursor, 1);
  }
  return keys;
}

/**
 * Days a contractor line counts as worked on the calendar: its own dates, plus
 * for pay typed on the schedule (setOnSchedule, saved with only an end date so
 * payroll pays it once) the calendar days that pay covers, once each has
 * passed. Without the second part every past sub-run day showed "planned,
 * nothing logged". A sub who didn't come: remove the day.
 */
export function contractorWorkedDayKeys(
  ca: { assignedDate: Date | null; startDate: Date | null; endDate: Date | null; setOnSchedule?: boolean; subPayDays?: { date: Date }[] },
  todayKey: string,
): string[] {
  const keys = new Set(contractorAssignmentDayKeys(ca.assignedDate, ca.startDate, ca.endDate));
  if (ca.setOnSchedule) for (const d of ca.subPayDays ?? []) if (dayKey(d.date) <= todayKey) keys.add(dayKey(d.date));
  return [...keys].sort();
}

/** A planned or covering row naming a contractor, keyed by the project or
 * change order it's on (`ownerId`). */
export type SoloCoverageInput = { ownerId: string; dateKey: string; contractorId: string | null };

/**
 * Which projects (or change orders) and which of their days have a sub on
 * them who runs jobs without a supervisor (Contractor.runsWithoutSupervisor).
 * Those never get a "needs a supervisor" alert: the sub is the one in charge
 * on site. Feed it every row that can put a contractor on a job: worker
 * day-assignments and the "Contractor (if no supervisor)" coverage slot.
 */
export function soloSubCoverage(
  rows: SoloCoverageInput[],
  soloContractorIds: ReadonlySet<string>,
): { ownerIds: Set<string>; dayPairs: Set<string> } {
  const ownerIds = new Set<string>();
  const dayPairs = new Set<string>();
  for (const r of rows) {
    if (!r.contractorId || !soloContractorIds.has(r.contractorId)) continue;
    ownerIds.add(r.ownerId);
    dayPairs.add(`${r.ownerId}:${r.dateKey}`);
  }
  return { ownerIds, dayPairs };
}

export type ProjectSpanMarkerKind = "needsSupervisor" | "spanEndpoint";

/** One occurrence of a project's declared start or end date claiming a
 * calendar day, on a day that isn't otherwise represented by logged work or
 * an explicit ScheduleDayAssignment. `kind` is already resolved — the
 * caller doesn't need to re-derive "is this the loud warning or the quiet
 * marker" itself. */
export type ProjectSpanMarker = { project: ScheduleProject; role: "start" | "end"; kind: ProjectSpanMarkerKind };

/**
 * The month calendar has exactly two ways a project's own declared
 * projectDate/projectEndDate can end up needing a marker on that day: as a
 * loud "starting soon, needs a supervisor" alert, or as a quiet "starts/ends
 * here, not otherwise scheduled" note. Both cases only apply when the day
 * isn't already covered by logged labor or a planned day-assignment — this
 * function is the single place that decides that, for both cases at once,
 * from one shared read of `dayAssignments`.
 *
 * Before this, the two cases were computed by two entirely separate passes
 * over `projects`, each rebuilding its own "is this day already covered"
 * check by hand. Keeping those in sync across every future addition (change
 * orders, SOV requests, building-grouping) was easy to get subtly wrong —
 * concretely, this shared check is what a project rendering twice on the
 * same day (once as the alert, once as the plain marker) turned out to be
 * missing. Any future state that also needs to claim a project's
 * span-endpoint day should be added as a branch in here, not as a third
 * parallel pass over `projects`.
 *
 * Classification:
 *  - "needsSupervisor": the project has no supervisor at all (checking
 *    `supervisorOverrides` first, so an assignment made earlier in this same
 *    session clears the alert without a page refresh), no logged work on
 *    any day, no sub who runs jobs without a supervisor planned on it
 *    (`soloCoveredProjectIds`, see soloSubCoverage), and isn't
 *    complete/archived.
 *  - "spanEndpoint": everything else not already excluded above — has a
 *    supervisor, or has logged work on some other day — so the date doesn't
 *    just silently not exist on the calendar.
 *
 * Deliberately not limited to today-or-later: a project whose date already
 * passed with nobody ever assigned and nothing ever logged used to just
 * vanish from the calendar the moment "today" passed it, instead of turning
 * into an overdue warning the way a missed ScheduleDayAssignment already
 * does. The caller renders past occurrences with the same chip, just
 * "missed" copy instead of "starting soon".
 */
export function computeProjectSpanMarkersByDay(
  projects: ScheduleProject[],
  dayAssignments: ScheduleDayAssignment[],
  supervisorOverrides: Record<string, string | null>,
  soloCoveredProjectIds: ReadonlySet<string> = new Set()
): Map<string, ProjectSpanMarker[]> {
  const plannedDayPairs = new Set(dayAssignments.map((a) => `${a.projectId}:${a.dateKey}`));
  const map = new Map<string, ProjectSpanMarker[]>();

  for (const p of projects) {
    if (p.status === "ARCHIVED") continue;
    if (!p.projectDate) continue;

    const supervisorId = (p.id in supervisorOverrides ? supervisorOverrides[p.id] : p.supervisorUserId) ?? "";
    const hasLoggedWork = p.workDayKeys.length > 0;
    const isUnsupervisedAndUnworked = !supervisorId && !hasLoggedWork && !soloCoveredProjectIds.has(p.id);
    // A complete project never needs the loud "needs supervisor" warning —
    // there's nothing left to do — but it still gets a quiet spanEndpoint
    // marker on its start/end day rather than vanishing outright, even when
    // it never had a supervisor or any logged work before being marked done
    // (e.g. via the calendar event popover's own "Mark complete" button —
    // the chip disappearing right after the action that produced this exact
    // state read as broken, not "nothing left to flag").
    const kind: ProjectSpanMarkerKind = isUnsupervisedAndUnworked && p.status !== "COMPLETE" ? "needsSupervisor" : "spanEndpoint";

    // projectDate/projectEndDate are stored as UTC midnight for the intended
    // calendar day (e.g. "2026-07-27T00:00:00.000Z" means July 27, full
    // stop) — slicing the ISO string directly reads that day back out.
    // Routing it through `new Date(...)` + dayKey() instead would
    // re-interpret it in the browser's local timezone, shifting it a day
    // earlier for anyone west of UTC.
    const startK = p.projectDate.slice(0, 10);
    const endK = p.projectEndDate ? p.projectEndDate.slice(0, 10) : null;
    const spanKeys = projectSpanDayKeys(startK, endK);
    const occurrences: { k: string; role: "start" | "end" }[] = spanKeys.map((k) => ({
      k,
      role: k === startK ? "start" : k === endK ? "end" : "start",
    }));

    const workDayKeySet = new Set(p.workDayKeys);
    for (const { k, role } of occurrences) {
      if (workDayKeySet.has(k)) continue; // logged work already represents this day
      if (plannedDayPairs.has(`${p.id}:${k}`)) continue; // a planned day-assignment already represents this day
      const list = map.get(k) ?? [];
      list.push({ project: p, role, kind });
      map.set(k, list);
    }
  }

  return map;
}
