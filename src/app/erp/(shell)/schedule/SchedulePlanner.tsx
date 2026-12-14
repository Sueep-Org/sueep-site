"use client";

import Link from "next/link";
import { useAppLists } from "@/app/components/AppListsProvider";
import { useRouter, useSearchParams } from "next/navigation";
import { changedScheduleNoteValues } from "@/lib/erp/scheduleNoteChanges";
import {
  Fragment,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import { createPortal } from "react-dom";
import { CollapsibleSection } from "./CollapsibleSection";
import { CoDayPopover } from "./CoDayPopover";
import { DayAssignmentModal } from "./DayAssignmentModal";
import { MiniCalendarPicker, dayAfter } from "./MiniCalendarPicker";
import { SearchableSelect } from "@/app/erp/components/SearchableSelect";
import { useFloatingMenu } from "@/app/erp/components/useFloatingMenu";
import { InfoTip, useConfirm, useToast } from "@/app/erp/components/ui";
import { useHolidays } from "@/app/components/HolidaysProvider";
import { RequestToChangeOrder } from "./RequestToChangeOrder";
import { NextDayToggle } from "./NextDayToggle";
import { usePricingSettings } from "@/app/components/PricingSettingsProvider";
import { useInsuranceCheck } from "@/app/erp/components/useInsuranceCheck";
import {
  coIsComplete,
  computeProjectSpanMarkersByDay,
  soloSubCoverage,
  dayCellLabel,
  dayKey,
  formatHours,
  formatShortDate,
  matchesSearchQuery,
  monthLabel,
  monthMatrix,
  startOfMonth,
  type ScheduleChangeOrder,
  type ScheduleCoDayAssignment,
  type ScheduleCoWorkerAssignment,
  type ScheduleDayAssignment,
  type ScheduleProject,
  type ScheduleSovRequest,
  type ScheduleWorkerAssignment,
} from "@/lib/erp/schedule";
import { todayEasternAsUtcMidnight } from "@/lib/erp/dates";
import {
  calendarSegmentGroup,
  hasCalendarSubPay,
  type CalendarSegmentGroup,
} from "@/lib/erp/projectSegments";
import {
  TURNOVER_SCOPE_OPTIONS,
  turnoverScopeDisplayLabel,
} from "@/lib/erp/turnoverScope";
import {
  SOVMultiCombobox,
  SOVPriceSummary,
} from "@/app/erp/components/SOVCombobox";
import { centsToDollars } from "@/lib/erp/money";
import { addDaysKey, daysBetween } from "@/lib/erp/managementCalendar";
import {
  AnswerMark,
  CoverageAnswer,
  answerUid,
  answersSummary,
  type Answers,
} from "./AnswerMark";
import { RemoveDayModal } from "./RemoveDayModal";
import {
  SubOfferBox,
  SubCrewLine,
  SubCheckInLine,
  checkInChipText,
} from "./SubOfferBox";
import {
  JOB_VOIDED_REMOVAL,
  removalReasonLabel,
  type ScheduleDayRemovalRow,
  type ScheduleRemovalReason,
} from "@/lib/erp/scheduleRemovals";

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

const CALENDAR_GROUP_LABEL: Record<CalendarSegmentGroup, string> = {
  POST_CONSTRUCTION: "Post-construction",
  JANITORIAL_TURNOVER_REQUESTS: "Unit turnovers",
  REAL_ESTATE: "Real estate",
  OTHER: "Other",
};

const CHANGE_ORDER_CHIP_CLASS = "bg-blue-100 text-blue-800 hover:bg-blue-200";
const CHANGE_ORDER_SWATCH_CLASS = "bg-blue-100";
const CHANGE_ORDER_LABEL = "Change order (CO)";

const SOV_REQUEST_LABEL = "SOV schedule request";

// Dashed border marks a chip as "planned" (a supervisor was assigned ahead
// of time via ProjectDayAssignment) as opposed to "confirmed" (an actual
// LaborEntry was logged for that project on that day). Red instead of gray
// once that day has passed with no log — it's a missed assignment, not just
// an upcoming plan.
const PLANNED_CHIP_EXTRA_CLASS = "border border-dashed border-gray-500";
const OVERDUE_PLANNED_CHIP_EXTRA_CLASS =
  "border-2 border-dashed border-red-500";
// Whole-chip yellow, same as NEEDS_SUPERVISOR_CHIP_CLASS below, just dashed
// instead of solid-bordered since this is still a "planned, not logged"
// chip. Replaces the project-type background entirely (rather than layering
// on top of it) so it reads as unmistakably yellow, not fighting the
// segment color for which utility class wins.
const NO_SUPERVISOR_PLANNED_CHIP_CLASS =
  "border-2 border-dashed border-amber-600 bg-amber-400 text-amber-950 hover:bg-amber-300";

// A "Schedule SOV Work" portal request has no supervisorUserId field at
// all, so it's always in a "needs a supervisor assigned" state, same as a
// no-supervisor planned chip above — but it used to share that chip's exact
// amber color too, which made an unassigned portal request look identical
// to an unassigned planned project on the calendar (both amber, both
// dashed). Cyan instead of amber keeps the same "planned, not logged" dashed
// border, but makes it unmistakable at a glance which one you're looking
// at, without having to open it.
const SOV_REQUEST_CHIP_CLASS =
  "border-2 border-dashed border-cyan-600 bg-cyan-200 text-cyan-950 hover:bg-cyan-300";
const SOV_REQUEST_SWATCH_CLASS = "border-2 border-cyan-600 bg-cyan-200";

// A project with a future (or today's) start date that has never had a
// supervisor assigned and has no logged work at all — solid, loud, and
// rendered above everything else in the cell so it can't be missed or
// buried behind "+N more" the way a low-priority item could be.
const NEEDS_SUPERVISOR_CHIP_CLASS =
  "flex items-center gap-1 truncate rounded border-2 border-amber-600 bg-amber-400 px-1.5 py-0.5 text-[10px] font-bold text-amber-950 shadow transition-colors hover:bg-amber-300";

// WIP-vs-complete marker shown on every calendar chip for a project or change
// order, regardless of which day/occurrence it's rendered on — a project (or
// CO) scheduled both Monday and Wednesday reads its status off the same live
// record either day, so marking it complete updates every chip for it at
// once, not just the day it was completed on. Complete chips also fade
// slightly (a glance at a busy day tells done from still-in-progress at a
// glance). Takes a plain boolean rather than the raw status string since
// Project uses "COMPLETE" and ProjectChangeOrder uses "COMPLETED" — callers
// normalize their own enum before passing this down.
function CompletionStatusIcon({
  complete,
  dayComplete = false,
}: {
  complete: boolean;
  dayComplete?: boolean;
}) {
  // Whole job (or change order) complete: a solid green badge. A day marked
  // complete: a plain check. Both fade the chip (completionChipClass).
  if (complete) {
    return (
      <span
        aria-hidden
        title="Whole job complete"
        className="inline-flex h-3 w-3 shrink-0 items-center justify-center rounded-full bg-emerald-600 text-[8px] font-bold leading-none text-white"
      >
        ✓
      </span>
    );
  }
  return dayComplete ? (
    <span
      aria-hidden
      title="Day complete"
      className="shrink-0 font-bold text-emerald-700"
    >
      ✓
    </span>
  ) : (
    // Gear — a plain text glyph (not an emoji-presentation character like
    // 🔧), so no color of its own: it just inherits whichever text color
    // the chip it's sitting in already uses.
    <span aria-hidden title="In progress" className="shrink-0">
      ⚙
    </span>
  );
}

/** Schedule day completions by key: "p:<projectId>:<YYYY-MM-DD>" or "co:<changeOrderId>:<YYYY-MM-DD>". */
export type ScheduleDayCompletionRow = {
  key: string;
  completedByName: string | null;
  completedAt: string;
};

function completionChipClass(complete: boolean): string {
  return complete ? "opacity-60" : "";
}

// A job voided in billing: every chip of it is gray with a VOID tag (over
// its usual colors), and it never gets the overdue or needs-supervisor
// warnings. A removed day keeps its own dashed, struck-through look.
function voidedChipClass(
  p: { voidReason: string | null } | null | undefined,
): string {
  return p?.voidReason
    ? "border-gray-300! bg-gray-200! text-gray-500! hover:bg-gray-200! shadow-none!"
    : "";
}
function VoidTag({ show }: { show: boolean }) {
  return show ? (
    <span className="shrink-0 rounded bg-gray-500 px-1 text-[9px] font-bold text-white">
      VOID
    </span>
  ) : null;
}
function VoidedLine({ reason }: { reason: string | null | undefined }) {
  return reason ? (
    <div className="mt-1 line-clamp-3 font-medium text-gray-200">
      Voided: {reason}
    </div>
  ) : null;
}

// Muted, pastel-ish colors keyed by calendar group — used for the
// month-calendar chips, which need to read as a scannable legend rather than
// compete for attention the way the status-colored Gantt bars do.
const CALENDAR_GROUP_CHIP_CLASS: Record<CalendarSegmentGroup, string> = {
  POST_CONSTRUCTION: "bg-purple-200 text-purple-900 hover:bg-purple-300",
  JANITORIAL_TURNOVER_REQUESTS:
    "bg-green-200 text-green-900 hover:bg-green-300",
  REAL_ESTATE: "bg-pink-200 text-pink-900 hover:bg-pink-300",
  OTHER: "bg-gray-200 text-gray-800 hover:bg-gray-300",
};

const CALENDAR_GROUP_SWATCH_CLASS: Record<CalendarSegmentGroup, string> = {
  POST_CONSTRUCTION: "bg-purple-200",
  JANITORIAL_TURNOVER_REQUESTS: "bg-green-200",
  REAL_ESTATE: "bg-pink-200",
  OTHER: "bg-gray-200",
};

// Restricts the scope picker to what was actually contracted for the unit
// (e.g. only "Clean"/"Paint" if that's all it has), then drops anything
// already marked complete, a finished item can't go back on the calendar.
// Falls back to every category when there's no linked TurnoverRequest to
// restrict against.
function availableScopeOptionsFor(p: ScheduleProject) {
  return (
    p.contractedScopeItems
      ? TURNOVER_SCOPE_OPTIONS.filter((opt) =>
          p.contractedScopeItems!.includes(opt.value),
        )
      : TURNOVER_SCOPE_OPTIONS
  )
    .filter((opt) => !p.completedScopeItems.includes(opt.value))
    .map((opt) => ({
      ...opt,
      label: turnoverScopeDisplayLabel(opt.value, p.otherScopeDescription),
    }));
}

/** The specific things a single crew member on this day could be split
 * onto — an SOV item for Post-Construction, a turnover scope category for
 * Janitorial — mirroring whichever picks are currently set for the day
 * itself (eventSovPicks/eventScopePicks). Empty when the day has zero or
 * one thing picked: nothing to split a crew across yet, so callers use
 * this to decide whether a per-worker picker is worth showing at all —
 * with only one scope on the day, everyone added is on it by default. */
function dayScopeSplitOptions(
  p: ScheduleProject,
  sovPicks: string[],
  scopePicks: string[],
): { id: string; label: string }[] {
  const group = calendarSegmentGroup(p.segment);
  if (group === "POST_CONSTRUCTION") {
    return sovPicks
      .map((id) => p.sovItems.find((s) => s.id === id))
      .filter((s): s is ScheduleProject["sovItems"][number] => !!s)
      .map((s) => ({ id: s.id, label: s.description }));
  }
  if (group === "JANITORIAL_TURNOVER_REQUESTS") {
    return scopePicks.map((v) => ({
      id: v,
      label: turnoverScopeDisplayLabel(v, p.otherScopeDescription),
    }));
  }
  return [];
}

// Same-building turnover units sharing a calendar day collapse into one
// expandable chip (see the building-group rendering in SchedulePlanner)
// instead of stacking one chip per unit. Only turnover-segment projects with
// a linked TurnoverRequest (and therefore a buildingId) are ever groupable —
// legacy turnover rows with no TurnoverRequest (e.g. a monthly-contract
// project) always render as their own ungrouped chip.
function isGroupableTurnoverProject(p: ScheduleProject): boolean {
  return p.segment === "JANITORIAL_TURNOVER_REQUESTS" && !!p.buildingId;
}

/** "Building Name - Unit 204" → "Unit 204" — every turnover unit's jobTitle
 * follows that "{building} - {unit}" convention (see createProject.ts /
 * recurringContracts.ts), so once a building-group chip already headlines
 * the building name, repeating it on every nested unit chip is redundant.
 * Falls back to the full jobTitle for anything that doesn't match (legacy
 * rows, a building name that's since changed, etc.) rather than mangling it. */
function unitLabelForGroupedChip(p: ScheduleProject): string {
  if (p.buildingName && p.jobTitle.startsWith(`${p.buildingName} - `)) {
    return p.jobTitle.slice(p.buildingName.length + 3);
  }
  return p.jobTitle;
}

function unitRoomSummary(p: Pick<ScheduleProject, "bedrooms" | "bathrooms">) {
  const rooms = [
    p.bedrooms == null
      ? null
      : `${p.bedrooms} bedroom${p.bedrooms === 1 ? "" : "s"}`,
    p.bathrooms == null
      ? null
      : `${p.bathrooms} bathroom${p.bathrooms === 1 ? "" : "s"}`,
  ].filter((value): value is string => value !== null);
  return rooms.length > 0 ? rooms.join(" · ") : null;
}

/** One turnover unit's chip state for a single calendar day, tagged with
 * whichever of the four existing chip "buckets" it belongs to (plus that
 * bucket's own extras, e.g. role/assignment) — used only to group same-
 * building units together; actual rendering still goes through the same
 * render*Chip functions used for ungrouped chips, so a unit looks and
 * behaves identically whether or not its building happens to collapse. */
type TurnoverEntry =
  | { kind: "needsSupervisor"; project: ScheduleProject; role: "start" | "end" }
  | { kind: "spanEndpoint"; project: ScheduleProject; role: "start" | "end" }
  | { kind: "confirmed"; project: ScheduleProject }
  | {
      kind: "planned";
      assignment: ScheduleDayAssignment;
      project: ScheduleProject;
    }
  /// A unit with no chip of its own today (see orphanedJanitorialUnits),
  /// only a change order scheduled this day — still counts toward its
  /// building's group so the CO shows up under the building dropdown even
  /// when the unit itself isn't otherwise on the schedule.
  | { kind: "coOnly"; project: ScheduleProject };

/** A project's own chip on one day, drawn as one piece of a bar that runs
 * across back-to-back days in the same calendar week (like the Gantt). */
type BuildingGroup = {
  buildingId: string;
  buildingName: string;
  entries: TurnoverEntry[];
};
type LaneEntry =
  | TurnoverEntry
  /// A building's grouped turnover chip on back-to-back days. Opening any
  /// day of it opens every day, and its units are drawn as rows below it.
  | {
      kind: "buildingGroup";
      group: BuildingGroup;
      runKeys: string[];
      unitCount: number;
      expanded: boolean;
    }
  /// A change order in the rows right under its project's bar (or its unit's
  /// row in an open building bar), so it never drifts under another group.
  | { kind: "changeOrder"; co: ScheduleChangeOrder };
type LaneSegment = {
  entry: LaneEntry;
  continuesLeft: boolean;
  continuesRight: boolean;
  /** Days the bar covers from here, set only on its first day in the week
   * (where the title is drawn across the whole bar). 0 everywhere else. */
  labelSpanDays: number;
  /** Left inset in px, for a unit row nested under an open building bar. */
  indent: number;
};

/** Fixed lane height so every day in the week lines its bars up. */
const LANE_HEIGHT_PX = 20;

/** What a planned day is for: its SOV items, scope, change orders and note. Same value means the same work. */
function plannedWork(
  a: Pick<
    ScheduleDayAssignment,
    "sovItemIds" | "scopeItems" | "changeOrderIds" | "comment"
  >,
): string {
  return JSON.stringify([
    [...a.sovItemIds].sort(),
    [...a.scopeItems].sort(),
    [...a.changeOrderIds].sort(),
    (a.comment ?? "").trim(),
  ]);
}

/** Two notes on one day: the second added under the first unless it's already there. */
function mergeNotes(base: string | null, extra: string | null): string | null {
  const b = (base ?? "").trim();
  const e = (extra ?? "").trim();
  if (!e || b.includes(e)) return b || null;
  return b ? `${b}\n${e}` : e;
}

function laneEntryKey(e: LaneEntry): string {
  switch (e.kind) {
    case "buildingGroup":
      return `bldg:${e.group.buildingId}`;
    case "changeOrder":
      return `co:${e.co.id}`;
    case "planned":
      return `planned:${e.assignment.id}`;
    case "confirmed":
    case "coOnly":
      return `${e.kind}:${e.project.id}`;
    default:
      return `${e.kind}:${e.project.id}:${e.role}`;
  }
}

// Day cells have 6px padding and a 1px grid gap, so a joined piece reaches
// 6px right (its own padding) and 7px left (padding + gap). Only the later
// day reaches over the gap, since a later cell paints over an earlier one.
function laneLiStyle(seg: LaneSegment): CSSProperties {
  return {
    height: LANE_HEIGHT_PX,
    marginLeft: seg.continuesLeft ? -7 : seg.indent || undefined,
    marginRight: seg.continuesRight ? -6 : undefined,
  };
}

function laneButtonStyle(seg: LaneSegment): CSSProperties {
  return {
    height: "100%",
    boxShadow: "none",
    ...(seg.continuesLeft
      ? {
          borderTopLeftRadius: 0,
          borderBottomLeftRadius: 0,
          borderLeftWidth: 0,
        }
      : {}),
    ...(seg.continuesRight
      ? {
          borderTopRightRadius: 0,
          borderBottomRightRadius: 0,
          borderRightWidth: 0,
        }
      : {}),
  };
}

function groupTextClass(group: CalendarSegmentGroup): string {
  return CALENDAR_GROUP_CHIP_CLASS[group]
    .split(" ")
    .filter((c) => c.startsWith("text-"))
    .join(" ");
}

// The title (and status icons) for a bar, drawn once on its first day and
// stretched over the whole bar. Width is n cells + (n-1) gaps - both outer
// paddings - indent, written relative to the first piece, which is
// cell width - 12px padding + 6px if it reaches right - indent.
function laneLabelOverlay(
  seg: LaneSegment,
  content: React.ReactNode,
  textClass: string,
  complete: boolean,
) {
  const n = seg.labelSpanDays;
  if (n === 0) return null;
  const reachRight = seg.continuesRight ? 6 : 0;
  return (
    <span
      aria-hidden
      className={`pointer-events-none absolute inset-y-0 left-0 z-10 flex items-center gap-1 overflow-hidden whitespace-nowrap pl-1.5 pr-4 text-[10px] font-medium ${textClass} ${completionChipClass(complete)}`}
      style={{
        width: `calc(${n} * (100% + ${12 - reachRight + seg.indent}px) + ${n - 13 - seg.indent}px)`,
      }}
    >
      {content}
    </span>
  );
}

function formatClockTime(time: string): string {
  const [h, m] = time.split(":").map(Number);
  const period = h! >= 12 ? "PM" : "AM";
  const hour12 = h! % 12 === 0 ? 12 : h! % 12;
  return `${hour12}:${String(m).padStart(2, "0")} ${period}`;
}

// "CO" (ProjectChangeOrder, blue) and "SOV" (ProjectSovScheduleRequest, amber,
// same as any other no-supervisor-assigned chip) aren't project segments,
// they're layered on top as their own filterable types alongside the
// segment-based groups.
type ProjectTypeFilter = CalendarSegmentGroup | "CO" | "SOV";

const PROJECT_TYPE_FILTER_OPTIONS: {
  value: ProjectTypeFilter;
  label: string;
  swatch: string;
}[] = [
  {
    value: "POST_CONSTRUCTION",
    label: CALENDAR_GROUP_LABEL.POST_CONSTRUCTION,
    swatch: CALENDAR_GROUP_SWATCH_CLASS.POST_CONSTRUCTION,
  },
  { value: "CO", label: CHANGE_ORDER_LABEL, swatch: CHANGE_ORDER_SWATCH_CLASS },
  { value: "SOV", label: SOV_REQUEST_LABEL, swatch: SOV_REQUEST_SWATCH_CLASS },
  {
    value: "JANITORIAL_TURNOVER_REQUESTS",
    label: CALENDAR_GROUP_LABEL.JANITORIAL_TURNOVER_REQUESTS,
    swatch: CALENDAR_GROUP_SWATCH_CLASS.JANITORIAL_TURNOVER_REQUESTS,
  },
  {
    value: "REAL_ESTATE",
    label: CALENDAR_GROUP_LABEL.REAL_ESTATE,
    swatch: CALENDAR_GROUP_SWATCH_CLASS.REAL_ESTATE,
  },
  {
    value: "OTHER",
    label: CALENDAR_GROUP_LABEL.OTHER,
    swatch: CALENDAR_GROUP_SWATCH_CLASS.OTHER,
  },
];

const ALL_PROJECT_TYPE_FILTERS = PROJECT_TYPE_FILTER_OPTIONS.map(
  (o) => o.value,
);

/** pickable false: shown by name where already assigned, but not offered in pickers. */
type Person = { id: string; displayName: string; pickable?: boolean };
/** Employees/contractors specifically — unlike a supervisor/PM (always an
 * ErpUser, always has an email), a crew member's email is optional, and
 * that's the one thing that gates whether they get a schedule invite at
 * all. Null surfaces a "no email on file" note wherever they're picked. */
type WorkerPerson = Person & {
  email: string | null;
  runsSolo?: boolean;
  insuranceWarning?: string | null;
};

/** Duplicates a calendar card (or a logged-labor day) onto whichever other
 * days get picked on the mini calendar — they don't need to be consecutive
 * or follow a weekly pattern, each click just toggles that day in or out of
 * the batch. One POST to the same day-assignments endpoint the "Assign to
 * day" modal uses, passing the exact picked dates. For a labor card
 * specifically, this is the only thing it writes: it never touches
 * LaborEntry, so the logged hours it's opened from are never duplicated or
 * altered, only future coverage is scheduled. */
function DuplicateToMoreDaysSection({
  projectId,
  fromDateKey,
  supervisorUserId,
  projectManagerUserId,
  supervisorContractorId,
  sovItemIds,
  scopeItems,
  changeOrderIds,
  comment,
  dayNote,
  internalNote,
  externalNote,
  requesterName,
  requesterEmail,
  startTime,
  endTime,
  supervisors,
  projectEndDateKey,
  onCreated,
}: {
  projectId: string;
  fromDateKey: string;
  supervisorUserId: string;
  projectManagerUserId: string;
  supervisorContractorId: string;
  sovItemIds: string[];
  scopeItems: string[];
  changeOrderIds: string[];
  comment: string;
  dayNote: string;
  internalNote: string;
  externalNote: string;
  requesterName: string | null;
  requesterEmail: string | null;
  startTime: string | null;
  endTime: string | null;
  supervisors: Person[];
  /** The project's current declared end date (YYYY-MM-DD), if any — when a
   * duplicate lands on a day after this, the project's end date gets pushed
   * out to match, so it stays a true reflection of the last scheduled day
   * rather than going stale the moment you schedule past it. */
  projectEndDateKey: string | null;
  onCreated: (assignments: ScheduleDayAssignment[]) => void;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [fallbackSupervisorId, setFallbackSupervisorId] = useState("");
  // Starts the day AFTER the card that's open — that day already has
  // whatever this card represents, duplicating onto it would just re-upsert
  // the same row.
  const startFromKey = dayAfter(fromDateKey);
  const [pickedKeys, setPickedKeys] = useState<Set<string>>(new Set());
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  const effectiveSupervisorId = supervisorUserId || fallbackSupervisorId;
  const hasCoverage =
    !!effectiveSupervisorId ||
    !!projectManagerUserId ||
    !!supervisorContractorId ||
    comment.trim().length > 0 ||
    dayNote.trim().length > 0 ||
    internalNote.trim().length > 0 ||
    externalNote.trim().length > 0 ||
    sovItemIds.length > 0 ||
    scopeItems.length > 0 ||
    changeOrderIds.length > 0;
  const { holidayOn } = useHolidays();
  const confirm = useConfirm();
  const sortedKeys = [...pickedKeys].sort();

  function togglePicked(k: string) {
    setPickedKeys((prev) => {
      const next = new Set(prev);
      if (next.has(k)) next.delete(k);
      else next.add(k);
      return next;
    });
  }

  async function handleSave() {
    setError("");
    if (sortedKeys.length === 0) {
      setError("Pick at least one day on the calendar");
      return;
    }
    if (!hasCoverage) {
      setError("Pick a supervisor to duplicate with");
      return;
    }
    const holidays = sortedKeys.filter((k) => holidayOn(k));
    if (holidays.length > 0) {
      const ok = await confirm({
        title:
          holidays.length === 1
            ? `${holidays[0]} is ${holidayOn(holidays[0])}`
            : `${holidays.length} of these days are company holidays`,
        message: `${holidays.map((k) => `${k}: ${holidayOn(k)}`).join(", ")}. Nobody should be working then. Duplicate onto ${holidays.length === 1 ? "it" : "them"} anyway?`,
        confirmLabel: "Duplicate anyway",
        danger: false,
      });
      if (!ok) return;
    }
    const isBatch = sortedKeys.length > 1;
    setSaving(true);
    try {
      const res = await fetch("/api/erp/schedule/day-assignments", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          projectId,
          date: sortedKeys[0],
          supervisorUserId: effectiveSupervisorId || undefined,
          projectManagerUserId: projectManagerUserId || undefined,
          supervisorContractorId: supervisorContractorId || undefined,
          startTime: startTime || undefined,
          endTime: endTime || undefined,
          sovItemIds: sovItemIds.length > 0 ? sovItemIds : undefined,
          scopeItems: scopeItems.length > 0 ? scopeItems : undefined,
          changeOrderIds:
            changeOrderIds.length > 0 ? changeOrderIds : undefined,
          comment: comment.trim() || undefined,
          dayNote: dayNote.trim() || undefined,
          internalNote: internalNote.trim(),
          externalNote: externalNote.trim() || undefined,
          requesterName: requesterName ?? "",
          requesterEmail: requesterEmail ?? "",
          ...(isBatch ? { dates: sortedKeys } : {}),
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        id?: string;
        seriesId?: string;
        assignments?: { id: string }[];
        error?: string;
      };
      if (!res.ok) throw new Error(data.error || "Failed to duplicate");
      const created: ScheduleDayAssignment[] = isBatch
        ? (data.assignments ?? []).map((a, i) => ({
            id: a.id,
            projectId,
            dateKey: sortedKeys[i]!,
            supervisorUserId: effectiveSupervisorId || null,
            projectManagerUserId: projectManagerUserId || null,
            supervisorContractorId: supervisorContractorId || null,
            startTime: startTime || null,
            endTime: endTime || null,
            seriesId: data.seriesId ?? null,
            sovItemIds,
            scopeItems,
            changeOrderIds,
            comment: comment.trim() || null,
            dayNote: dayNote.trim() || null,
            internalNote: internalNote.trim() || null,
            externalNote: externalNote.trim() || null,
            requesterName,
            requesterEmail,
          }))
        : data.id
          ? [
              {
                id: data.id,
                projectId,
                dateKey: sortedKeys[0]!,
                supervisorUserId: effectiveSupervisorId || null,
                projectManagerUserId: projectManagerUserId || null,
                supervisorContractorId: supervisorContractorId || null,
                startTime: startTime || null,
                endTime: endTime || null,
                seriesId: null,
                sovItemIds,
                scopeItems,
                changeOrderIds,
                comment: comment.trim() || null,
                dayNote: dayNote.trim() || null,
                internalNote: internalNote.trim() || null,
                externalNote: externalNote.trim() || null,
                requesterName,
                requesterEmail,
              },
            ]
          : [];
      onCreated(created);
      setOpen(false);
      setPickedKeys(new Set());
      // Duplicated past the project's declared end date — push it out to the
      // latest day just scheduled, best-effort (the duplicate itself already
      // succeeded above regardless of whether this follow-up does).
      const latestKey = sortedKeys[sortedKeys.length - 1]!;
      if (!projectEndDateKey || latestKey > projectEndDateKey) {
        try {
          const patchRes = await fetch(`/api/erp/projects/${projectId}`, {
            method: "PATCH",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ projectEndDate: latestKey }),
          });
          if (patchRes.ok) router.refresh();
        } catch {
          // leave the project's end date as-is; the duplicated days are
          // already saved, this just skips the follow-up date bump
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to duplicate");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="mt-2 border-t border-gray-100 pt-2">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="text-[10px] font-medium text-pink-600 hover:underline"
      >
        {open ? "Cancel duplicate" : "Duplicate this to more days"}
      </button>
      {open ? (
        <div className="mt-1.5 space-y-1.5">
          <MiniCalendarPicker
            selectedKeys={pickedKeys}
            onToggle={togglePicked}
            minDateKey={startFromKey}
            initialMonthAnchor={startFromKey}
          />
          <p className="text-[9px] text-gray-400">
            {sortedKeys.length === 0
              ? "Tap the days to duplicate to - they don't need to be in a row."
              : `${sortedKeys.length} day${sortedKeys.length === 1 ? "" : "s"} picked: ${sortedKeys.join(", ")}`}
          </p>
          {!hasCoverage ? (
            <div className="text-[9px] text-gray-400">
              Supervisor (needed to duplicate)
              <SearchableSelect
                value={fallbackSupervisorId}
                onChange={setFallbackSupervisorId}
                options={supervisors.map((s) => ({
                  value: s.id,
                  label: s.displayName,
                }))}
                placeholder="Search…"
                allLabel="- None -"
                className="mt-0.5"
              />
            </div>
          ) : null}
          {error ? <p className="text-[10px] text-red-500">{error}</p> : null}
          <button
            type="button"
            onClick={handleSave}
            disabled={saving || sortedKeys.length === 0}
            className="rounded bg-pink-600 px-2 py-1 text-[10px] font-medium text-white hover:bg-pink-500 disabled:opacity-50"
          >
            {saving
              ? "Duplicating…"
              : `Duplicate to ${sortedKeys.length || ""} day${sortedKeys.length === 1 ? "" : "s"}`}
          </button>
        </div>
      ) : null}
    </div>
  );
}

export function SchedulePlanner({
  projects,
  supervisors,
  projectManagers,
  changeOrders,
  sovRequests,
  initialDayAssignments,
  canFilterBySupervisor,
  employees,
  contractors,
  initialWorkerAssignments,
  initialCoDayAssignments,
  initialCoWorkerAssignments,
  answers = {},
  canSetSubPay = false,
  initialDayRemovals = [],
  initialDayCompletions = [],
  canMarkDayComplete = false,
  canAssign = false,
  canViewInternalNotes = false,
}: {
  projects: ScheduleProject[];
  supervisors: Person[];
  projectManagers: Person[];
  changeOrders: ScheduleChangeOrder[];
  sovRequests: ScheduleSovRequest[];
  initialDayAssignments: ScheduleDayAssignment[];
  canFilterBySupervisor: boolean;
  employees: WorkerPerson[];
  contractors: WorkerPerson[];
  initialWorkerAssignments: ScheduleWorkerAssignment[];
  initialCoDayAssignments: ScheduleCoDayAssignment[];
  initialCoWorkerAssignments: ScheduleCoWorkerAssignment[];
  /** Confirm / Can't make it answers by invite uid (AnswerMark.tsx), loaded with the page */
  answers?: Answers;
  /** Roles that see prices can type a sub's pay on a turnover or post-con day (see subPay.ts) */
  canSetSubPay?: boolean;
  /** Planned days removed for a real reason, drawn grayed out (see scheduleRemovals.ts) */
  initialDayRemovals?: ScheduleDayRemovalRow[];
  /** Days marked complete on the schedule (only a record of the day; whole jobs are completed on the project page) */
  initialDayCompletions?: ScheduleDayCompletionRow[];
  /** Admin, PM, Business Manager, Sales and Supervisors (canMarkScheduleDayComplete) */
  canMarkDayComplete?: boolean;
  /** Admin, PM, Business Manager and Sales (canAssignSchedule): assign, move and remove days. Everyone else sees the schedule read-only. */
  canAssign?: boolean;
  /** Internal schedule notes are hidden from employee/finance/external views. */
  canViewInternalNotes?: boolean;
}) {
  const removalReasons = useAppLists().removalReasons;
  // Anchors the whole calendar (which month/day is "today") to Eastern time,
  // not the viewer's own device timezone — otherwise a viewer far enough
  // ahead of Eastern sees the month grid's "today" land on the wrong cell
  // (confirmed: someone 6 hours ahead saw Tuesday highlighted as Wednesday).
  const todayDate = todayEasternAsUtcMidnight();
  const [cursor, setCursor] = useState(() => startOfMonth(todayDate));
  const [selectedSupervisorId, setSelectedSupervisorId] = useState("");
  const [selectedTypes, setSelectedTypes] = useState<Set<ProjectTypeFilter>>(
    () => new Set(ALL_PROJECT_TYPE_FILTERS),
  );
  const [filterOpen, setFilterOpen] = useState(false);
  const filterRef = useRef<HTMLDivElement>(null);
  const filtersActive =
    selectedSupervisorId !== "" ||
    selectedTypes.size < ALL_PROJECT_TYPE_FILTERS.length;

  useEffect(() => {
    if (!filterOpen) return;
    function onMouseDown(e: MouseEvent) {
      if (filterRef.current && !filterRef.current.contains(e.target as Node)) {
        setFilterOpen(false);
      }
    }
    document.addEventListener("mousedown", onMouseDown);
    return () => document.removeEventListener("mousedown", onMouseDown);
  }, [filterOpen]);

  function toggleType(t: ProjectTypeFilter) {
    setSelectedTypes((prev) => {
      const next = new Set(prev);
      if (next.has(t)) next.delete(t);
      else next.add(t);
      return next;
    });
  }

  // Planned (future) supervisor assignments — click a day to add one. Local
  // state so create/delete reflect immediately without a full page reload.
  const [dayAssignments, setDayAssignments] = useState(initialDayAssignments);
  const [openDayKey, setOpenDayKey] = useState<string | null>(null);
  const [openDayInitialProjectId, setOpenDayInitialProjectId] = useState<
    string | null
  >(null);
  const [deletingAssignmentId, setDeletingAssignmentId] = useState<
    string | null
  >(null);
  const [clearingSpanDateKey, setClearingSpanDateKey] = useState<string | null>(
    null,
  );
  const projectById = useMemo(
    () => new Map(projects.map((p) => [p.id, p])),
    [projects],
  );

  // Flattened CO list for the "+" day-assignment modal's change-order picker
  // — title plus its parent project's name, since two COs on different jobs
  // can easily share a title like "Change order 1".
  const changeOrderOptions = useMemo(
    () =>
      changeOrders.map((co) => ({
        id: co.id,
        title: co.title,
        projectId: co.projectId,
        projectTitle: projectById.get(co.projectId)?.jobTitle ?? "",
      })),
    [changeOrders, projectById],
  );

  // Deep link from elsewhere (e.g. each project in the unscheduled-projects
  // email) — ?scheduleProjectId=<id> opens today's assign-a-supervisor modal
  // pre-filled with that project, instead of landing on the bare calendar.
  const router = useRouter();
  const { nextDayPct } = usePricingSettings();
  const { holidayConfirm, holidayOn } = useHolidays();
  const confirm = useConfirm();
  const toast = useToast();
  const checkInsurance = useInsuranceCheck(contractors);
  const searchParams = useSearchParams();
  useEffect(() => {
    const projectId = searchParams.get("scheduleProjectId");
    if (!projectId || !projectById.has(projectId)) return;
    setOpenDayKey(dayKey(todayDate));
    setOpenDayInitialProjectId(projectId);
    router.replace("/erp/schedule");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchParams]);

  // Planned worker (crew) assignments — same local-state pattern as supervisor
  // day assignments, but no invite email is sent for these.
  const [workerAssignments, setWorkerAssignments] = useState(
    initialWorkerAssignments,
  );

  // Same two local-state pairs as above, but scoped directly to change
  // orders (ChangeOrderDayAssignment / ChangeOrderWorkerDayAssignment)
  // instead of the parent project — lets a CO be planned and staffed on its
  // own, see CoDayPopover.
  const [coDayAssignments, setCoDayAssignments] = useState(
    initialCoDayAssignments,
  );
  const [coWorkerAssignments, setCoWorkerAssignments] = useState(
    initialCoWorkerAssignments,
  );

  // Legacy ProjectSovScheduleRequest chips. The portal's "Schedule SOV Work"
  // flow now creates a real ProjectDayAssignment instead (see the API route),
  // so this only ever holds rows from before that change. Local state so
  // deleting one of these leftovers reflects immediately.
  const [sovRequestRows, setSovRequestRows] = useState(sovRequests);
  const [deletingSovRequestId, setDeletingSovRequestId] = useState<
    string | null
  >(null);

  async function handleDeleteSovRequest(id: string) {
    setDeletingSovRequestId(id);
    const previous = sovRequestRows;
    setSovRequestRows((prev) => prev.filter((r) => r.id !== id));
    try {
      const res = await fetch(`/api/erp/schedule/sov-requests/${id}`, {
        method: "DELETE",
      });
      if (!res.ok) throw new Error("Failed to remove");
    } catch {
      setSovRequestRows(previous);
    } finally {
      setDeletingSovRequestId(null);
    }
  }

  // Deletes a planned (ProjectDayAssignment) entry directly from its chip —
  // works on any day, including past ones where the "+" button is hidden, so
  // stale planned entries that never got a real labor log can still be
  // cleared. Never touches confirmed (labor-log-based) calendar entries.
  // The chip's × asks why first (RemoveDayModal). Anything but "placed by
  // mistake" leaves a grayed-out removed chip on that day with the reason.
  const [dayRemovals, setDayRemovals] = useState(initialDayRemovals);
  const [dayCompletions, setDayCompletions] = useState(
    () => new Map(initialDayCompletions.map((c) => [c.key, c])),
  );
  const [dayCompleteSaving, setDayCompleteSaving] = useState<string | null>(
    null,
  );
  const isDayDone = (key: string) => dayCompletions.has(key);
  /** Every day a bar's title covers (from its first day k) is marked complete, so the title fades too. */
  const barDaysDone = (
    prefix: "p" | "co",
    id: string,
    k: string,
    seg: LaneSegment,
  ) =>
    Array.from({ length: Math.max(1, seg.labelSpanDays) }, (_, i) =>
      addDaysKey(k, i),
    ).every((d) => dayCompletions.has(`${prefix}:${id}:${d}`));
  /** Mark (or undo) one day of a job or change order complete. Never touches the job's own status. */
  // Open on a job's day card when the day has SOV lines still open: tick which to also mark complete.
  const [sovPicker, setSovPicker] = useState<{
    key: string;
    picks: string[];
  } | null>(null);
  async function toggleDayComplete(target: {
    projectId: string;
    changeOrderId?: string | null;
    dateKey: string;
    completeSovItemIds?: string[];
    completeScopeItems?: string[];
  }) {
    const key = target.changeOrderId
      ? `co:${target.changeOrderId}:${target.dateKey}`
      : `p:${target.projectId}:${target.dateKey}`;
    const undo = dayCompletions.has(key);
    setDayCompleteSaving(key);
    try {
      const res = await fetch("/api/erp/schedule/day-completions", {
        method: undo ? "DELETE" : "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          projectId: target.projectId,
          changeOrderId: target.changeOrderId ?? null,
          date: target.dateKey,
          completeSovItemIds: target.completeSovItemIds ?? [],
          completeScopeItems: target.completeScopeItems ?? [],
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        error?: string;
        completedByName?: string | null;
        completedAt?: string;
      };
      if (!res.ok) {
        setEventError(data.error || "Could not save.");
        return;
      }
      setDayCompletions((prev) => {
        const next = new Map(prev);
        if (undo) next.delete(key);
        else
          next.set(key, {
            key,
            completedByName: data.completedByName ?? null,
            completedAt: data.completedAt ?? new Date().toISOString(),
          });
        return next;
      });
      setSovPicker(null);
      // SOV lines or turn scope changed on the job: reload so their ✓ and the job's percent done show.
      if (
        target.completeSovItemIds?.length ||
        target.completeScopeItems?.length
      )
        router.refresh();
    } finally {
      setDayCompleteSaving(null);
    }
  }
  /** Unit turns only: finish the whole turn from the calendar (other jobs are finished on the project page).
   * Same request as the project page's Mark job complete; the API still requires the unit's checklist. */
  async function handleMarkTurnComplete(p: ScheduleProject, k: string) {
    if (
      !(await confirm({
        message: `Mark the whole turn "${p.jobTitle}" complete, with an end date of ${formatShortDate(k)}? This finishes the unit, not just this day.`,
        danger: false,
        confirmLabel: "Mark whole turn complete",
      }))
    )
      return;
    setEventSaving(true);
    setEventError("");
    try {
      const res = await fetch(`/api/erp/projects/${p.id}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ status: "COMPLETE", projectEndDate: k }),
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        setEventError(data.error || "Could not mark the turn complete.");
        return;
      }
      router.refresh();
    } catch {
      setEventError("Could not mark the turn complete.");
    } finally {
      setEventSaving(false);
    }
  }

  /** The day-complete control on a project's day cards, plus where the whole job gets finished. */
  function renderDayCompleteControl(p: ScheduleProject, k: string) {
    const isTurn = p.segment === "JANITORIAL_TURNOVER_REQUESTS";
    const key = `p:${p.id}:${k}`;
    const done = dayCompletions.get(key);
    // A whole job that's complete counts as every one of its days complete.
    const jobDone = p.status === "COMPLETE";
    // What could be finished with the day: SOV lines (post-construction) this day was scheduled for, or a
    // turn's scope items (the day's picks, else everything contracted). Picks are "sov:<id>" / "scope:<value>".
    const dayRows = dayAssignments.filter(
      (a) => a.projectId === p.id && a.dateKey === k,
    );
    const daySovIds = new Set(dayRows.flatMap((a) => a.sovItemIds));
    const dayScope = [...new Set(dayRows.flatMap((a) => a.scopeItems))];
    const openOptions = [
      ...p.sovItems
        .filter((i) => daySovIds.has(i.id) && !i.completed)
        .map((i) => ({ pick: `sov:${i.id}`, label: i.description })),
      ...(dayScope.length ? dayScope : (p.contractedScopeItems ?? []))
        .filter((v) => !p.completedScopeItems.includes(v))
        .map((v) => ({
          pick: `scope:${v}`,
          label: turnoverScopeDisplayLabel(v, p.otherScopeDescription),
        })),
    ];
    const listsScope = openOptions.some((o) => o.pick.startsWith("scope:"));
    const picker = sovPicker?.key === key ? sovPicker : null;
    const pickedSov = (picker?.picks ?? [])
      .filter((x) => x.startsWith("sov:"))
      .map((x) => x.slice(4));
    const pickedScope = (picker?.picks ?? [])
      .filter((x) => x.startsWith("scope:"))
      .map((x) => x.slice(6));
    return (
      <div className="mt-2 space-y-1">
        {picker ? (
          <div className="rounded-md border border-sky-200 bg-sky-50 p-2">
            <p className="text-[10px] font-semibold text-sky-900">
              {listsScope
                ? "Also mark finished scope items done? (optional)"
                : "Also mark this day's SOV lines complete? (optional)"}
            </p>
            <div className="mt-1 space-y-0.5">
              {openOptions.map((o) => (
                <label
                  key={o.pick}
                  className="flex cursor-pointer items-center gap-1.5 text-[10px] text-gray-700"
                >
                  <input
                    type="checkbox"
                    checked={picker.picks.includes(o.pick)}
                    onChange={(e) =>
                      setSovPicker({
                        key,
                        picks: e.target.checked
                          ? [...picker.picks, o.pick]
                          : picker.picks.filter((x) => x !== o.pick),
                      })
                    }
                    className="h-3 w-3 rounded border-gray-300 text-sky-600"
                  />
                  <span className="truncate">{o.label}</span>
                </label>
              ))}
            </div>
            <p className="mt-1 text-[9px] text-gray-500">
              {listsScope
                ? "Ticked items are marked done on the unit (Checklist tab, Work scope). The unit itself is still finished on its project page. Undoing the day doesn't untick them."
                : `Ticked lines are marked complete on ${formatShortDate(k)} and become ready to bill. Undoing the day doesn't untick them.`}
            </p>
            <div className="mt-1.5 flex gap-1.5">
              <button
                type="button"
                onClick={() =>
                  void toggleDayComplete({
                    projectId: p.id,
                    dateKey: k,
                    completeSovItemIds: pickedSov,
                    completeScopeItems: pickedScope,
                  })
                }
                disabled={dayCompleteSaving === key}
                className="rounded bg-sky-600 px-2 py-1 text-[10px] font-medium text-white hover:bg-sky-500 disabled:opacity-50"
              >
                {dayCompleteSaving === key
                  ? "Saving…"
                  : picker.picks.length
                    ? `Mark day and ${picker.picks.length} ${listsScope ? "item" : "line"}${picker.picks.length === 1 ? "" : "s"} complete`
                    : "Mark day complete"}
              </button>
              <button
                type="button"
                onClick={() => setSovPicker(null)}
                className="rounded border border-gray-200 px-2 py-1 text-[10px] text-gray-600 hover:bg-gray-50"
              >
                Cancel
              </button>
            </div>
          </div>
        ) : null}
        <div className="flex flex-wrap items-center gap-1.5">
          {jobDone ? (
            <span className="rounded bg-emerald-50 px-2 py-1 text-[10px] font-semibold text-emerald-700">
              ✓ Day complete (the whole {isTurn ? "turn" : "job"} is complete)
            </span>
          ) : done ? (
            <span className="rounded bg-emerald-50 px-2 py-1 text-[10px] font-semibold text-emerald-700">
              ✓ Day complete
              {done.completedByName ? ` · ${done.completedByName}` : ""}
            </span>
          ) : null}
          {canMarkDayComplete && !picker && !jobDone ? (
            <button
              type="button"
              onClick={() =>
                !done && openOptions.length > 0
                  ? setSovPicker({ key, picks: [] })
                  : void toggleDayComplete({ projectId: p.id, dateKey: k })
              }
              disabled={dayCompleteSaving === key}
              className={
                done
                  ? "rounded border border-gray-200 px-2 py-1 text-[10px] font-medium text-gray-600 hover:bg-gray-50 disabled:opacity-50"
                  : "rounded border border-sky-600 px-2 py-1 text-[10px] font-medium text-sky-700 hover:bg-sky-50 disabled:opacity-50"
              }
            >
              {dayCompleteSaving === key
                ? "Saving…"
                : done
                  ? "Undo"
                  : "Mark day complete"}
            </button>
          ) : null}
        </div>
        {p.status !== "COMPLETE" && isTurn ? (
          canMarkDayComplete ? (
            <button
              type="button"
              onClick={() => void handleMarkTurnComplete(p, k)}
              disabled={eventSaving}
              className="rounded border border-emerald-600 px-2 py-1 text-[10px] font-medium text-emerald-700 hover:bg-emerald-50 disabled:opacity-50"
            >
              {eventSaving ? "Saving…" : "Mark whole turn complete"}
            </button>
          ) : null
        ) : p.status !== "COMPLETE" ? (
          <p className="text-[10px] text-gray-500">
            Finished the whole job? Use{" "}
            <span className="font-medium">Mark job complete</span> on the{" "}
            <Link
              href={`/erp/projects/${p.id}`}
              className="text-pink-600 hover:underline"
            >
              project page
            </Link>
            .
          </p>
        ) : null}
      </div>
    );
  }
  const [pendingRemoval, setPendingRemoval] = useState<{
    assignmentId: string;
    title: string;
    dateKey: string;
  } | null>(null);
  const [dismissingRemovalId, setDismissingRemovalId] = useState<string | null>(
    null,
  );
  // A gray removed day being put back: the day modal opens on its job and
  // date, and once that day is saved the gray day is cleared.
  const [restoringRemoval, setRestoringRemoval] =
    useState<ScheduleDayRemovalRow | null>(null);
  const [undoingVoidId, setUndoingVoidId] = useState<string | null>(null);

  // Undoes a void (DELETE projects/[id]/void): back to Not billed. Days the
  // void took off the calendar stay gray with their notes.
  async function handleUndoVoid(projectId: string) {
    if (
      !(await confirm({
        title: "Undo void?",
        message:
          "The job goes back to Not billed. Days already taken off the calendar stay gray with their notes; use Restore on any you need back.",
        confirmLabel: "Undo void",
      }))
    )
      return;
    setUndoingVoidId(projectId);
    try {
      const res = await fetch(`/api/erp/projects/${projectId}/void`, {
        method: "DELETE",
      });
      const data = (await res.json().catch(() => ({}))) as {
        error?: string;
        message?: string;
      };
      if (!res.ok) {
        toast(data.error || "Couldn't undo the void", "error");
        return;
      }
      toast(data.message ?? "Void undone", "success");
      router.refresh();
    } catch {
      toast("Couldn't undo the void", "error");
    } finally {
      setUndoingVoidId(null);
    }
  }

  // A restored day keeps its old staff note plus a line saying why it was
  // removed, so the history isn't lost when the gray day comes off.
  function restoredInternalNote(r: ScheduleDayRemovalRow): string {
    const when = new Date(r.removedAt).toLocaleDateString("en-US", {
      month: "numeric",
      day: "numeric",
    });
    const removedLine = `Removed ${when}${r.removedByName ? ` by ${r.removedByName}` : ""} (${removalReasonLabel(removalReasons, r.reason)})${r.note ? `: ${r.note}` : ""}`;
    return [r.dayInternalNote, removedLine].filter(Boolean).join("\n");
  }

  function startRestoreRemoval(r: ScheduleDayRemovalRow) {
    setRestoringRemoval(r);
    setOpenDayKey(r.dateKey);
    setOpenDayInitialProjectId(r.projectId);
  }

  // Clicking a gray removed day (or its ↺): a voided job offers Undo void
  // first, otherwise it asks to restore the day.
  async function restoreRemovalClicked(
    r: ScheduleDayRemovalRow,
    title: string,
    jobVoided: boolean,
    projectId: string,
  ) {
    if (jobVoided) {
      await handleUndoVoid(projectId);
      return;
    }
    if (
      !(await confirm({
        title: "Restore this day?",
        message: `Puts ${title} back on ${dayCellLabel(r.dateKey)} with its old notes, plus a staff note saying why it was removed. Pick who's covering it and save, and the gray day goes away.`,
        confirmLabel: "Restore",
      }))
    )
      return;
    startRestoreRemoval(r);
  }

  // The restored day was saved: its gray removed day comes off.
  async function finishRestoreRemoval(saved: {
    projectId?: string;
    changeOrderId?: string;
    dateKey: string;
  }) {
    const r = restoringRemoval;
    if (!r || saved.dateKey !== r.dateKey) return;
    if (
      r.changeOrderId
        ? saved.changeOrderId !== r.changeOrderId
        : saved.projectId !== r.projectId
    )
      return;
    setRestoringRemoval(null);
    setDayRemovals((prev) => prev.filter((x) => x.id !== r.id));
    await fetch(`/api/erp/schedule/day-removals/${r.id}`, {
      method: "DELETE",
    }).catch(() => undefined);
  }

  // Voids the whole job from the Remove dialog (projects/[id]/void): its days
  // turn gray with a VOID tag, days after today are cancelled with invites.
  async function handleVoidJob(projectId: string, reason: string) {
    try {
      const res = await fetch(`/api/erp/projects/${projectId}/void`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ reason }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        error?: string;
        message?: string;
        cancelledDays?: number;
      };
      if (!res.ok) {
        toast(data.error || "Couldn't void the job", "error");
        return;
      }
      const days = data.cancelledDays ?? 0;
      toast(
        `${data.message ?? "Job voided"}${days ? `. ${days} upcoming day${days === 1 ? "" : "s"} cancelled.` : ""}`,
        "success",
      );
      router.refresh();
    } catch {
      toast("Couldn't void the job", "error");
    }
  }

  async function handleDeleteAssignment(
    id: string,
    reason: ScheduleRemovalReason,
    note: string,
  ) {
    const assignment = dayAssignments.find((a) => a.id === id);
    setDeletingAssignmentId(id);
    const previous = dayAssignments;
    setDayAssignments((prev) => prev.filter((a) => a.id !== id));
    try {
      const res = await fetch(`/api/erp/schedule/day-assignments/${id}`, {
        method: "DELETE",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ reason, note }),
      });
      if (!res.ok) throw new Error("Failed to remove");
      const data = (await res.json()) as {
        removal: {
          id: string;
          coveredBy: string | null;
          removedByName: string | null;
          note: string | null;
        } | null;
      };
      if (data.removal && assignment) {
        const r = data.removal;
        setDayRemovals((prev) => [
          ...prev,
          {
            id: r.id,
            projectId: assignment.projectId,
            changeOrderId: null,
            changeOrderTitle: null,
            dateKey: assignment.dateKey,
            reason,
            note: r.note,
            coveredBy: r.coveredBy,
            removedByName: r.removedByName,
            removedAt: new Date().toISOString(),
            dayComment: assignment.comment,
            dayNote: assignment.dayNote,
            dayInternalNote: assignment.internalNote,
            dayExternalNote: assignment.externalNote,
          },
        ]);
      }
    } catch {
      setDayAssignments(previous);
    } finally {
      setDeletingAssignmentId(null);
    }
  }

  async function handleDismissRemoval(id: string) {
    if (
      !(await confirm({
        title: "Clear removed day?",
        message: "Takes this grayed-out day and its reason off the calendar.",
        confirmLabel: "Clear",
      }))
    )
      return;
    setDismissingRemovalId(id);
    const previous = dayRemovals;
    setDayRemovals((prev) => prev.filter((r) => r.id !== id));
    try {
      const res = await fetch(`/api/erp/schedule/day-removals/${id}`, {
        method: "DELETE",
      });
      if (!res.ok) throw new Error("Failed to clear");
    } catch {
      setDayRemovals(previous);
    } finally {
      setDismissingRemovalId(null);
    }
  }

  // Clears a project's own start or end date straight from its calendar
  // marker's × — the marker isn't backed by its own row (see
  // computeProjectSpanMarkersByDay in lib/erp/schedule.ts), it's just
  // projectDate/projectEndDate
  // itself, so "deleting" it means nulling out that field, same field the
  // marker's drag-to-reschedule already writes to. Dates are re-derived
  // server-side, so router.refresh() picks up the change the same way
  // handleEventDatesSave below does.
  async function handleClearProjectSpanDate(
    projectId: string,
    role: "start" | "end",
  ) {
    setClearingSpanDateKey(`${projectId}:${role}`);
    try {
      const res = await fetch(`/api/erp/projects/${projectId}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(
          role === "end" ? { projectEndDate: null } : { projectDate: null },
        ),
      });
      if (!res.ok) throw new Error("Failed to clear");
      router.refresh();
    } catch {
      setDragError("Couldn't clear that date - try again");
    } finally {
      setClearingSpanDateKey(null);
    }
  }

  // Event card — click any project chip on the month calendar to preview it
  // and adjust its date/coverage/workers without leaving the calendar, plus
  // a link through to the full project page. Rendered centered on screen
  // (same modal shell as the "+" day-assignment modal below), via a portal
  // to document.body — a dimmed (out-of-month) day cell is rendered at
  // opacity-40, and CSS opacity applies to the whole subtree as a unit, so a
  // card left nested inside that cell would be faded too regardless of its
  // own bg-white.
  const [eventPopoverKey, setEventPopoverKey] = useState<string | null>(null);
  // "project" chips (needs-supervisor / confirmed logged-work) edit the
  // project's own start/end date. A "planned" chip (dashed border) is a
  // single ProjectDayAssignment — editing its date means moving that planned
  // day somewhere else on the calendar, not touching the project's overall
  // start/end date, which is a different, project-wide field.
  const [eventKind, setEventKind] = useState<"project" | "planned">("project");
  // Only meaningful for eventKind "project" — which of the project's own
  // start/end dates this particular occurrence is, so the card can say so
  // explicitly instead of just showing two blank-looking date fields. Null
  // for a "planned" card (a single day doesn't have a start/end role) or
  // when opened some other way with no role context.
  const [eventRole, setEventRole] = useState<"start" | "end" | null>(null);
  const [eventAssignmentId, setEventAssignmentId] = useState<string | null>(
    null,
  );
  // A planned card edits the whole run of back-to-back planned days it's part of, first to last day.
  const [eventPlannedDate, setEventPlannedDate] = useState("");
  const [eventPlannedEndDate, setEventPlannedEndDate] = useState("");
  const [eventStartDate, setEventStartDate] = useState("");
  const [eventEndDate, setEventEndDate] = useState("");
  const [eventSaving, setEventSaving] = useState(false);
  const [eventError, setEventError] = useState("");

  // Day-specific coverage (ProjectDayAssignment) for the popover's project —
  // separate from Project.supervisorUserId, since a day can be covered by a
  // PM only, with no supervisor at all (see the day-assignments API comment).
  const [eventDaySupervisorId, setEventDaySupervisorId] = useState("");
  const [eventDayPmId, setEventDayPmId] = useState("");
  // Same idea, but an outside Contractor covered the day instead of a
  // supervisor (e.g. a subcontractor running the site solo).
  const [eventDaySupervisorContractorId, setEventDaySupervisorContractorId] =
    useState("");
  const [eventDaySaving, setEventDaySaving] = useState(false);
  const [eventDayError, setEventDayError] = useState("");
  // SOV item(s) / janitorial scope for this specific day's coverage — same
  // fields as the day-assignment modal, editable here too so a card doesn't
  // have to be deleted and recreated via the modal just to set them.
  const [eventSovPicks, setEventSovPicks] = useState<string[]>([]);
  const [eventScopePicks, setEventScopePicks] = useState<string[]>([]);
  // Change order(s) this day's coverage is for, if any.
  const [eventCoPicks, setEventCoPicks] = useState<string[]>([]);
  // Free-text note, mainly for when there are no SOV items yet to pick from.
  const [eventComment, setEventComment] = useState("");
  const [eventDayNote, setEventDayNote] = useState("");
  const [eventExternalNote, setEventExternalNote] = useState("");
  // Staff-only note, never sent in invites.
  const [eventInternalNote, setEventInternalNote] = useState("");
  // Sub pay for a visit, in dollars as typed. Saved pay this session, by "projectId:contractorId:dateKey".
  const [eventSubPay, setEventSubPay] = useState("");
  const [subPayOverrides, setSubPayOverrides] = useState<
    Record<string, number | null>
  >({});
  /** The days of the visit holding day k: days in a row with this sub on the job share one pay (see subPay.ts). */
  function subPayVisitKeys(
    p: ScheduleProject,
    contractorId: string,
    k: string,
  ): string[] {
    const has = (d: string) =>
      dayAssignments.some(
        (a) =>
          a.projectId === p.id &&
          a.dateKey === d &&
          a.supervisorContractorId === contractorId,
      );
    let first = k;
    let last = k;
    while (has(addDaysKey(first, -1))) first = addDaysKey(first, -1);
    while (has(addDaysKey(last, 1))) last = addDaysKey(last, 1);
    return Array.from({ length: daysBetween(first, last) + 1 }, (_, i) =>
      addDaysKey(first, i),
    );
  }
  function savedSubPayCents(
    p: ScheduleProject,
    contractorId: string,
    k: string,
  ): number | null {
    if (!contractorId) return null;
    const keys = subPayVisitKeys(p, contractorId, k);
    const typed = keys
      .map((d) => `${p.id}:${contractorId}:${d}`)
      .find((o) => o in subPayOverrides);
    if (typed) return subPayOverrides[typed]!;
    return (
      keys
        .map((d) => p.subPayByDay[`${contractorId}:${d}`])
        .find((v) => v != null) ?? null
    );
  }
  const centsToInput = (c: number | null) =>
    c == null ? "" : (c / 100).toFixed(2).replace(/\.00$/, "");
  const showSubPay = (p: ScheduleProject, contractorId: string) =>
    canSetSubPay && !!contractorId && hasCalendarSubPay(p.segment);
  /** Pay entered in the project's Contractors tab for this visit's days, when the calendar has none of its own. Shown, not editable, so it isn't paid twice. */
  function subPaySetElsewhere(
    p: ScheduleProject,
    contractorId: string,
    k: string,
  ): number | null {
    if (!contractorId || savedSubPayCents(p, contractorId, k) != null)
      return null;
    const keys = subPayVisitKeys(p, contractorId, k);
    return (
      (p.subPayTabLines[contractorId] ?? []).find((l) =>
        keys.some((d) => d >= l.from && d <= l.to),
      )?.cents ?? null
    );
  }
  // The client emailed once everyone on the day confirms; "other" types someone not in the list.
  const [eventRequesterEmail, setEventRequesterEmail] = useState("");
  const [eventRequesterName, setEventRequesterName] = useState("");
  const [eventRequesterOther, setEventRequesterOther] = useState(false);

  // Worker add/remove for the specific (day, project) the popover is open
  // for — separate from the day-assignment modal's worker picker, which
  // isn't scoped to one project up front.
  const [eventWorkerType, setEventWorkerType] = useState<
    "employee" | "contractor"
  >("employee");
  const [eventWorkerQuery, setEventWorkerQuery] = useState("");
  const [eventWorkerId, setEventWorkerId] = useState("");
  // The worker search's matches float over the card so its bottom edge can't cut them off.
  const eventWorkerInputRef = useRef<HTMLInputElement>(null);
  const eventWorkerMenuRef = useRef<HTMLDivElement>(null);
  const eventWorkerMenuStyle = useFloatingMenu(
    !!eventPopoverKey && !!eventWorkerQuery && !eventWorkerId,
    eventWorkerInputRef,
    eventWorkerMenuRef,
    eventWorkerQuery.length,
    0,
  );
  // Which scope this next worker covers, when the day has more than one
  // (see dayScopeSplitOptions) — a required pick in that case, ignored
  // otherwise (everyone's on the day's one-and-only scope by default).
  const [eventWorkerScopePick, setEventWorkerScopePick] = useState("");
  const [eventAddingWorker, setEventAddingWorker] = useState(false);
  const [eventWorkerError, setEventWorkerError] = useState("");
  // A worker legitimately can split a day across two jobs, so this is a
  // soft warning shown before the request fires, not a hard block.
  const [eventWorkerWarning, setEventWorkerWarning] = useState<string | null>(
    null,
  );
  const [deletingEventWorkerId, setDeletingEventWorkerId] = useState<
    string | null
  >(null);
  // A worker's scope reassignment (via the dropdown next to their name in
  // the crew list) in flight, so its own row can show a "saving" state.
  const [reassigningWorkerId, setReassigningWorkerId] = useState<string | null>(
    null,
  );
  // "Apply crew to other units in this building" bulk action — in flight +
  // its own result message, separate from eventWorkerError since it isn't
  // about the single-worker add form right below it.
  const [applyingCrewToBuilding, setApplyingCrewToBuilding] = useState(false);
  const [applyCrewResult, setApplyCrewResult] = useState<{
    ok: boolean;
    msg: string;
  } | null>(null);

  function openEventPopover(
    k: string,
    p: ScheduleProject,
    assignment?: ScheduleDayAssignment,
    role?: "start" | "end",
  ) {
    setEventPopoverKey(`${k}:${p.id}`);
    setEventRole(role ?? null);
    if (assignment) {
      setEventKind("planned");
      setEventAssignmentId(assignment.id);
      const run = plannedRunKeys(assignment.projectId, assignment.dateKey);
      setEventPlannedDate(run[0]!);
      setEventPlannedEndDate(run[run.length - 1]!);
    } else {
      setEventKind("project");
      setEventAssignmentId(null);
      setEventPlannedDate("");
      setEventPlannedEndDate("");
    }
    setEventStartDate(p.projectDate ? p.projectDate.slice(0, 10) : "");
    setEventEndDate(p.projectEndDate ? p.projectEndDate.slice(0, 10) : "");
    setEventError("");
    const da =
      assignment ??
      dayAssignments.find((a) => a.dateKey === k && a.projectId === p.id);
    setEventDaySupervisorId(da?.supervisorUserId ?? currentSupervisorId(p));
    setEventDayPmId(da?.projectManagerUserId ?? "");
    setEventDaySupervisorContractorId(da?.supervisorContractorId ?? "");
    setEventSubPay(
      centsToInput(savedSubPayCents(p, da?.supervisorContractorId ?? "", k)),
    );
    setEventDayError("");
    setEventSovPicks(da?.sovItemIds ?? []);
    setEventScopePicks(da?.scopeItems ?? []);
    setEventCoPicks(da?.changeOrderIds ?? []);
    setEventComment(da?.comment ?? "");
    setEventDayNote(da?.dayNote ?? "");
    setEventInternalNote(da?.internalNote ?? "");
    setEventExternalNote(da?.externalNote ?? "");
    setEventRequesterEmail(da?.requesterEmail ?? "");
    setEventRequesterName(da?.requesterName ?? "");
    setEventRequesterOther(false);
    setEventWorkerType("employee");
    setEventWorkerQuery("");
    setEventWorkerId("");
    setEventWorkerScopePick("");
    setEventWorkerError("");
    setEventWorkerWarning(null);
    setApplyCrewResult(null);
  }

  // Moves and/or retimes a planned (ProjectDayAssignment), shared by the
  // event card's "Save planned date" button and drag-and-drop on the month
  // calendar. Supervisor/PM carry over unchanged. Day-assignments POST is an
  // upsert keyed by (projectId, date), so when the date is unchanged this
  // just updates the same row's time in place; only an actual date change
  // needs the create-on-new-date + migrate-workers + delete-old-row dance.
  async function movePlannedAssignment(
    projectId: string,
    assignmentId: string,
    fromK: string,
    toK: string,
    startTime: string | null,
    endTime: string | null,
    /** Defaults to carrying over the assignment's current values (e.g. a
     * plain drag-and-drop move) — pass explicit picks when saving from the
     * event card, whose SOV/scope pickers may have just been edited. */
    sovItemIds?: string[],
    scopeItems?: string[],
    changeOrderIds?: string[],
    /** The row as just saved, when state hasn't caught up yet (the card's Save). */
    base?: ScheduleDayAssignment,
  ): Promise<{ ok: boolean; error?: string }> {
    const existingAssignment =
      base ?? dayAssignments.find((a) => a.id === assignmentId);
    if (!existingAssignment)
      return { ok: false, error: "Assignment not found" };
    const finalSovItemIds = sovItemIds ?? existingAssignment.sovItemIds;
    const finalScopeItems = scopeItems ?? existingAssignment.scopeItems;
    const finalChangeOrderIds =
      changeOrderIds ?? existingAssignment.changeOrderIds;
    try {
      const dayRes = await fetch("/api/erp/schedule/day-assignments", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          projectId,
          date: toK,
          supervisorUserId: existingAssignment.supervisorUserId || undefined,
          projectManagerUserId:
            existingAssignment.projectManagerUserId || undefined,
          supervisorContractorId:
            existingAssignment.supervisorContractorId || undefined,
          startTime: startTime || undefined,
          endTime: endTime || undefined,
          sovItemIds: finalSovItemIds.length > 0 ? finalSovItemIds : undefined,
          scopeItems: finalScopeItems.length > 0 ? finalScopeItems : undefined,
          changeOrderIds:
            finalChangeOrderIds.length > 0 ? finalChangeOrderIds : undefined,
          comment: existingAssignment.comment || undefined,
          dayNote: existingAssignment.dayNote || undefined,
          internalNote: existingAssignment.internalNote ?? "",
          externalNote: existingAssignment.externalNote || undefined,
          requesterName: existingAssignment.requesterName ?? "",
          requesterEmail: existingAssignment.requesterEmail ?? "",
          // Keeps the pay of the visit it's moving out of (see subPay.ts)
          moveFromId: toK !== fromK ? assignmentId : undefined,
        }),
      });
      const dayData = (await dayRes.json().catch(() => ({}))) as {
        id?: string;
        error?: string;
      };
      if (!dayRes.ok || !dayData.id)
        return { ok: false, error: dayData.error || "Failed to save" };

      const dateChanged = toK !== fromK;
      const newWorkers: ScheduleWorkerAssignment[] = [];
      if (dateChanged) {
        const oldWorkers = workerAssignments.filter(
          (w) => w.dateKey === fromK && w.projectId === projectId,
        );
        for (const w of oldWorkers) {
          const wRes = await fetch("/api/erp/schedule/worker-assignments", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              projectId,
              employeeId: w.employeeId || undefined,
              contractorId: w.contractorId || undefined,
              date: toK,
              assignedSovItemId: w.assignedSovItemId,
              assignedScopeItem: w.assignedScopeItem,
            }),
          });
          const wData = (await wRes.json().catch(() => ({}))) as {
            id?: string;
          };
          if (wRes.ok && wData.id) {
            newWorkers.push({
              id: wData.id,
              projectId,
              employeeId: w.employeeId,
              contractorId: w.contractorId,
              dateKey: toK,
              seriesId: null,
              assignedSovItemId: w.assignedSovItemId,
              assignedScopeItem: w.assignedScopeItem,
            });
          }
        }

        // Deletes the old-date row and (per that route) clears worker
        // assignments still dated to the old day — safe to run after the
        // above since the carried-over workers now live on toK instead.
        await fetch(`/api/erp/schedule/day-assignments/${assignmentId}`, {
          method: "DELETE",
        });
      }

      setDayAssignments((prev) => [
        ...prev.filter(
          (a) =>
            a.id !== assignmentId &&
            a.id !== dayData.id &&
            !(a.projectId === projectId && a.dateKey === toK),
        ),
        {
          id: dayData.id!,
          projectId,
          dateKey: toK,
          supervisorUserId: existingAssignment.supervisorUserId,
          projectManagerUserId: existingAssignment.projectManagerUserId,
          supervisorContractorId: existingAssignment.supervisorContractorId,
          startTime,
          endTime,
          seriesId: dateChanged ? null : existingAssignment.seriesId,
          sovItemIds: finalSovItemIds,
          scopeItems: finalScopeItems,
          changeOrderIds: finalChangeOrderIds,
          comment: existingAssignment.comment,
          dayNote: existingAssignment.dayNote,
          internalNote: existingAssignment.internalNote,
          externalNote: existingAssignment.externalNote,
          requesterName: existingAssignment.requesterName,
          requesterEmail: existingAssignment.requesterEmail,
        },
      ]);
      if (dateChanged) {
        setWorkerAssignments((prev) => [
          ...prev.filter(
            (w) => !(w.dateKey === fromK && w.projectId === projectId),
          ),
          ...newWorkers,
        ]);
        // Notify the supervisor/PM this was moved — same rule as a plain
        // project-date reschedule (see PATCH /api/erp/projects/[id]), just
        // triggered from here since this path never touches that route.
        fetch("/api/erp/schedule/notify-reschedule", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            projectId,
            oldDateKey: fromK,
            newDateKey: toK,
            supervisorUserId: existingAssignment.supervisorUserId,
            projectManagerUserId: existingAssignment.projectManagerUserId,
          }),
        }).catch(() => {});
      }
      return { ok: true };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : "Failed to save",
      };
    }
  }

  // Same idea as movePlannedAssignment above, but for a CO's own planned
  // day (ChangeOrderDayAssignment) — drag-and-drop on a mid-span day that
  // isn't the CO's start/end date (those move ProjectChangeOrder.startDate/
  // endDate instead, see handleDropOnDay's "changeOrder" branch).
  async function moveCoPlannedAssignment(
    changeOrderId: string,
    assignmentId: string,
    fromK: string,
    toK: string,
  ): Promise<{ ok: boolean; error?: string }> {
    const existingAssignment = coDayAssignments.find(
      (a) => a.id === assignmentId,
    );
    if (!existingAssignment)
      return { ok: false, error: "Assignment not found" };
    try {
      const dayRes = await fetch("/api/erp/schedule/co-day-assignments", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          changeOrderId,
          date: toK,
          supervisorUserId: existingAssignment.supervisorUserId || undefined,
          projectManagerUserId:
            existingAssignment.projectManagerUserId || undefined,
          supervisorContractorId:
            existingAssignment.supervisorContractorId || undefined,
          startTime: existingAssignment.startTime || undefined,
          endTime: existingAssignment.endTime || undefined,
          comment: existingAssignment.comment || undefined,
          dayNote: existingAssignment.dayNote || undefined,
          internalNote: existingAssignment.internalNote ?? "",
          externalNote: existingAssignment.externalNote || undefined,
          moveFromId: assignmentId,
        }),
      });
      const dayData = (await dayRes.json().catch(() => ({}))) as {
        id?: string;
        error?: string;
      };
      if (!dayRes.ok || !dayData.id)
        return { ok: false, error: dayData.error || "Failed to save" };

      // Carry any planned workers on the old day over to the new one, same
      // migrate-then-delete-old-row dance movePlannedAssignment does.
      const oldWorkers = coWorkerAssignments.filter(
        (w) => w.dateKey === fromK && w.changeOrderId === changeOrderId,
      );
      const newWorkers: ScheduleCoWorkerAssignment[] = [];
      for (const w of oldWorkers) {
        const wRes = await fetch("/api/erp/schedule/co-worker-assignments", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            changeOrderId,
            employeeId: w.employeeId || undefined,
            contractorId: w.contractorId || undefined,
            date: toK,
          }),
        });
        const wData = (await wRes.json().catch(() => ({}))) as { id?: string };
        if (wRes.ok && wData.id) {
          newWorkers.push({
            id: wData.id,
            changeOrderId,
            employeeId: w.employeeId,
            contractorId: w.contractorId,
            dateKey: toK,
          });
        }
      }
      await fetch(`/api/erp/schedule/co-day-assignments/${assignmentId}`, {
        method: "DELETE",
      });

      setCoDayAssignments((prev) => [
        ...prev.filter((a) => a.id !== assignmentId && a.id !== dayData.id),
        {
          id: dayData.id!,
          changeOrderId,
          dateKey: toK,
          supervisorUserId: existingAssignment.supervisorUserId,
          projectManagerUserId: existingAssignment.projectManagerUserId,
          supervisorContractorId: existingAssignment.supervisorContractorId,
          startTime: existingAssignment.startTime,
          endTime: existingAssignment.endTime,
          comment: existingAssignment.comment,
          dayNote: existingAssignment.dayNote,
          internalNote: existingAssignment.internalNote,
          externalNote: existingAssignment.externalNote,
        },
      ]);
      setCoWorkerAssignments((prev) => [
        ...prev.filter(
          (w) => !(w.dateKey === fromK && w.changeOrderId === changeOrderId),
        ),
        ...newWorkers,
      ]);
      // The moved day's visit pay comes from the server, so the card doesn't show it blank.
      if (existingAssignment.supervisorContractorId) router.refresh();
      return { ok: true };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : "Failed to save",
      };
    }
  }

  /**
   * The back-to-back days around `k` (k included) planned for the same work
   * as `k` (plannedWork), in order. The calendar still draws back-to-back
   * days as one bar; this is what the card's date range edits.
   */
  function plannedRunKeys(
    projectId: string,
    k: string,
    work?: string,
  ): string[] {
    const own =
      work ??
      dayAssignments.find((a) => a.projectId === projectId && a.dateKey === k);
    const sig = typeof own === "string" ? own : own ? plannedWork(own) : null;
    const planned = new Set(
      dayAssignments
        .filter(
          (a) =>
            a.projectId === projectId &&
            (sig === null || plannedWork(a) === sig),
        )
        .map((a) => a.dateKey),
    );
    let first = k;
    let last = k;
    while (planned.has(addDaysKey(first, -1))) first = addDaysKey(first, -1);
    while (planned.has(addDaysKey(last, 1))) last = addDaysKey(last, 1);
    return Array.from({ length: daysBetween(first, last) + 1 }, (_, i) =>
      addDaysKey(first, i),
    );
  }

  // Saves a planned card's date range, for this day's work only. One empty
  // day to another is a plain move (movePlannedAssignment). Otherwise an
  // empty day added to the range gets a copy of the clicked day (coverage,
  // SOV/scope, note, crew); a day that already has other work keeps it and
  // gets this work's SOV/scope, change orders, note and crew added. Days
  // dropped from the range are removed with their crew. Times are kept.
  async function saveEventPlannedRange(
    oldK: string,
    projectId: string,
    a: ScheduleDayAssignment,
  ): Promise<boolean> {
    const from = eventPlannedDate;
    const to = eventPlannedEndDate || from;
    const runKeys = plannedRunKeys(projectId, oldK, plannedWork(a));
    const targetKeys = Array.from(
      { length: daysBetween(from, to) + 1 },
      (_, i) => addDaysKey(from, i),
    );
    if (runKeys.join() === targetKeys.join()) return true;
    const otherWorkOn = (k: string) =>
      dayAssignments.find(
        (x) =>
          x.projectId === projectId &&
          x.dateKey === k &&
          x.id !== a.id &&
          !runKeys.includes(k),
      );

    if (runKeys.length === 1 && targetKeys.length === 1 && !otherWorkOn(from)) {
      const result = await movePlannedAssignment(
        projectId,
        a.id,
        oldK,
        from,
        a.startTime,
        a.endTime,
        a.sovItemIds,
        a.scopeItems,
        a.changeOrderIds,
        a,
      );
      if (!result.ok) setEventError(result.error ?? "Failed to save");
      return result.ok;
    }

    try {
      const crew = workerAssignments.filter(
        (w) => w.projectId === projectId && w.dateKey === oldK,
      );
      const createdDays: ScheduleDayAssignment[] = [];
      const createdCrew: ScheduleWorkerAssignment[] = [];
      const mergedDays: ScheduleDayAssignment[] = [];
      for (const k of targetKeys.filter((k) => !runKeys.includes(k))) {
        const other = otherWorkOn(k);
        if (other) {
          // Different work already on this day: add this work to it, keep its coverage and times.
          const union = (x: string[], y: string[]) => [
            ...new Set([...x, ...y]),
          ];
          const merged: ScheduleDayAssignment = {
            ...other,
            sovItemIds: union(other.sovItemIds, a.sovItemIds),
            scopeItems: union(other.scopeItems, a.scopeItems),
            changeOrderIds: union(other.changeOrderIds, a.changeOrderIds),
            comment: mergeNotes(other.comment, a.comment),
            dayNote: mergeNotes(other.dayNote, a.dayNote),
            internalNote: mergeNotes(other.internalNote, a.internalNote),
            externalNote: mergeNotes(other.externalNote, a.externalNote),
            requesterName: other.requesterEmail
              ? other.requesterName
              : a.requesterName,
            requesterEmail: other.requesterEmail || a.requesterEmail,
          };
          const res = await fetch("/api/erp/schedule/day-assignments", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              projectId,
              date: k,
              supervisorUserId: other.supervisorUserId || undefined,
              projectManagerUserId: other.projectManagerUserId || undefined,
              supervisorContractorId: other.supervisorContractorId || undefined,
              startTime: other.startTime || undefined,
              endTime: other.endTime || undefined,
              sovItemIds:
                merged.sovItemIds.length > 0 ? merged.sovItemIds : undefined,
              scopeItems:
                merged.scopeItems.length > 0 ? merged.scopeItems : undefined,
              changeOrderIds:
                merged.changeOrderIds.length > 0
                  ? merged.changeOrderIds
                  : undefined,
              comment: merged.comment || undefined,
              dayNote: merged.dayNote || undefined,
              internalNote: merged.internalNote ?? "",
              externalNote: merged.externalNote || undefined,
              requesterName: merged.requesterName ?? "",
              requesterEmail: merged.requesterEmail ?? "",
            }),
          });
          const data = (await res.json().catch(() => ({}))) as {
            id?: string;
            error?: string;
          };
          if (!res.ok)
            throw new Error(data.error || "Failed to add the work to a day");
          mergedDays.push({ ...merged, id: data.id ?? other.id });
          // This work's crew joins that day too, skipping anyone already on it.
          const there = workerAssignments.filter(
            (w) => w.projectId === projectId && w.dateKey === k,
          );
          for (const w of crew) {
            if (
              there.some(
                (t) =>
                  (w.employeeId && t.employeeId === w.employeeId) ||
                  (w.contractorId && t.contractorId === w.contractorId),
              )
            )
              continue;
            const wRes = await fetch("/api/erp/schedule/worker-assignments", {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({
                projectId,
                employeeId: w.employeeId || undefined,
                contractorId: w.contractorId || undefined,
                date: k,
                assignedSovItemId: w.assignedSovItemId,
                assignedScopeItem: w.assignedScopeItem,
              }),
            });
            const wData = (await wRes.json().catch(() => ({}))) as {
              id?: string;
            };
            if (wRes.ok && wData.id)
              createdCrew.push({
                ...w,
                id: wData.id,
                dateKey: k,
                seriesId: null,
              });
          }
          continue;
        }
        const res = await fetch("/api/erp/schedule/day-assignments", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            projectId,
            date: k,
            supervisorUserId: a.supervisorUserId || undefined,
            projectManagerUserId: a.projectManagerUserId || undefined,
            supervisorContractorId: a.supervisorContractorId || undefined,
            startTime: a.startTime || undefined,
            endTime: a.endTime || undefined,
            sovItemIds: a.sovItemIds.length > 0 ? a.sovItemIds : undefined,
            scopeItems: a.scopeItems.length > 0 ? a.scopeItems : undefined,
            changeOrderIds:
              a.changeOrderIds.length > 0 ? a.changeOrderIds : undefined,
            comment: a.comment || undefined,
            dayNote: a.dayNote || undefined,
            internalNote: a.internalNote ?? "",
            externalNote: a.externalNote || undefined,
            requesterName: a.requesterName ?? "",
            requesterEmail: a.requesterEmail ?? "",
          }),
        });
        const data = (await res.json().catch(() => ({}))) as {
          id?: string;
          error?: string;
        };
        if (!res.ok || !data.id)
          throw new Error(data.error || "Failed to add a day");
        createdDays.push({ ...a, id: data.id, dateKey: k, seriesId: null });
        for (const w of crew) {
          const wRes = await fetch("/api/erp/schedule/worker-assignments", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              projectId,
              employeeId: w.employeeId || undefined,
              contractorId: w.contractorId || undefined,
              date: k,
              assignedSovItemId: w.assignedSovItemId,
              assignedScopeItem: w.assignedScopeItem,
            }),
          });
          const wData = (await wRes.json().catch(() => ({}))) as {
            id?: string;
          };
          if (wRes.ok && wData.id)
            createdCrew.push({
              ...w,
              id: wData.id,
              dateKey: k,
              seriesId: null,
            });
        }
      }
      setDayAssignments((prev) => [
        ...prev.filter(
          (x) =>
            !mergedDays.some(
              (m) => m.projectId === x.projectId && m.dateKey === x.dateKey,
            ),
        ),
        ...mergedDays,
        ...createdDays,
      ]);
      setWorkerAssignments((prev) => [...prev, ...createdCrew]);

      // Days dropped from the range (the route clears their crew too).
      const removed = runKeys.filter((k) => !targetKeys.includes(k));
      for (const k of removed) {
        const row = dayAssignments.find(
          (x) => x.projectId === projectId && x.dateKey === k,
        );
        if (!row) continue;
        const res = await fetch(`/api/erp/schedule/day-assignments/${row.id}`, {
          method: "DELETE",
        });
        if (!res.ok) throw new Error("Failed to remove a day");
        setDayAssignments((prev) => prev.filter((x) => x.id !== row.id));
        setWorkerAssignments((prev) =>
          prev.filter((w) => !(w.projectId === projectId && w.dateKey === k)),
        );
      }
      return true;
    } catch (err) {
      setEventError(err instanceof Error ? err.message : "Failed to save");
      return false;
    }
  }

  /**
   * The card's one Save: coverage, SOV/scope, change orders and the note for
   * this day, then the dates (a planned card's range, or the project's own
   * start and end). Adding or removing a worker still saves right away.
   */
  async function handleEventCardSave(k: string, p: ScheduleProject) {
    setEventError("");
    setEventDayError("");
    const planned = eventKind === "planned" && !!eventAssignmentId;
    if (planned) {
      const from = eventPlannedDate;
      const to = eventPlannedEndDate || from;
      if (!from) return setEventError("Pick a date");
      if (to < from)
        return setEventError("The end date can't be before the start");
      if (daysBetween(from, to) > 61)
        return setEventError("Pick a range of 62 days or fewer");
    }
    setEventSaving(true);
    try {
      const saved = await handleEventDayAssignmentSave(k, p.id);
      if (!saved.ok) return;
      if (planned) {
        // Everything was cleared, so the day itself is gone; nothing left to move.
        if (!saved.row) return setEventPopoverKey(null);
        if (!(await saveEventPlannedRange(k, p.id, saved.row))) return;
      } else {
        const startNow = p.projectDate ? p.projectDate.slice(0, 10) : "";
        const endNow = p.projectEndDate ? p.projectEndDate.slice(0, 10) : "";
        if (eventStartDate !== startNow || eventEndDate !== endNow) {
          if (!(await handleEventDatesSave(p.id))) return;
        }
      }
      setEventPopoverKey(null);
    } finally {
      setEventSaving(false);
    }
  }

  // Drag-and-drop rescheduling on the month calendar, Google-Calendar style.
  // Only chips backed by a date the app controls are draggable: the amber
  // "needs supervisor" chip (moves Project.projectDate/projectEndDate), the
  // dashed "planned" chip (moves its ProjectDayAssignment, workers
  // included), and a change-order chip on its scheduledDateKey/
  // scheduledEndDateKey occurrence (moves ProjectChangeOrder.startDate or
  // .endDate). A confirmed chip — or a CO chip on a day that's only there
  // because labor was logged or it was explicitly planned via a day
  // assignment, not because it's the start/end date — is backed by a fact
  // or an existing assignment (not this project-level "date" plan) and is
  // deliberately never made draggable — see the chip render sites below.
  const [draggingChip, setDraggingChip] = useState<
    | {
        kind: "needsSupervisor";
        projectId: string;
        fromKey: string;
        jobTitle: string;
        role: "start" | "end";
      }
    | {
        kind: "planned";
        projectId: string;
        assignmentId: string;
        fromKey: string;
        jobTitle: string;
      }
    | {
        kind: "changeOrder";
        projectId: string;
        changeOrderId: string;
        fromKey: string;
        jobTitle: string;
        role: "start" | "end";
      }
    | {
        kind: "coPlanned";
        changeOrderId: string;
        assignmentId: string;
        fromKey: string;
        jobTitle: string;
      }
    | null
  >(null);
  const [dragOverDayKey, setDragOverDayKey] = useState<string | null>(null);
  const [dragError, setDragError] = useState<string | null>(null);

  // Same-building turnover units sharing a day collapse into one expandable
  // chip (see building-group rendering below) — keyed `${dayKey}:${buildingId}`
  // so each day/building's expand state is independent and resets on
  // navigation/reload like every other calendar interaction here.
  const [expandedBuildingGroups, setExpandedBuildingGroups] = useState<
    Set<string>
  >(new Set());
  function toggleBuildingGroup(groupKey: string) {
    setExpandedBuildingGroups((prev) => {
      const next = new Set(prev);
      if (next.has(groupKey)) next.delete(groupKey);
      else next.add(groupKey);
      return next;
    });
  }

  function setBuildingGroupRunExpanded(
    dayKeys: string[],
    buildingId: string,
    expanded: boolean,
  ) {
    setExpandedBuildingGroups((prev) => {
      const next = new Set(prev);
      for (const dk of dayKeys) {
        if (expanded) next.add(`${dk}:${buildingId}`);
        else next.delete(`${dk}:${buildingId}`);
      }
      return next;
    });
  }

  async function handleDropOnDay(toKey: string) {
    const chip = draggingChip;
    setDraggingChip(null);
    setDragOverDayKey(null);
    if (!chip || toKey === chip.fromKey) return;
    // Moving work onto a company holiday asks first.
    const holiday = holidayConfirm(toKey);
    if (holiday && !(await confirm(holiday))) return;
    setDragError(null);
    if (chip.kind === "needsSupervisor") {
      try {
        const res = await fetch(`/api/erp/projects/${chip.projectId}`, {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(
            chip.role === "end"
              ? { projectEndDate: toKey }
              : { projectDate: toKey },
          ),
        });
        if (!res.ok) throw new Error("Failed to reschedule");
        router.refresh();
      } catch {
        setDragError(`Couldn't move "${chip.jobTitle}" - try again`);
      }
      return;
    }
    if (chip.kind === "changeOrder") {
      try {
        const res = await fetch(
          `/api/erp/projects/${chip.projectId}/change-orders/${chip.changeOrderId}`,
          {
            method: "PATCH",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(
              chip.role === "end" ? { endDate: toKey } : { startDate: toKey },
            ),
          },
        );
        if (!res.ok) throw new Error("Failed to reschedule");
        router.refresh();
      } catch {
        setDragError(`Couldn't move "${chip.jobTitle}" - try again`);
      }
      return;
    }
    if (chip.kind === "coPlanned") {
      const result = await moveCoPlannedAssignment(
        chip.changeOrderId,
        chip.assignmentId,
        chip.fromKey,
        toKey,
      );
      if (!result.ok)
        setDragError(
          `Couldn't move "${chip.jobTitle}" - ${result.error ?? "try again"}`,
        );
      // dayAssignments/coDayAssignments update optimistically above, but a
      // change order attached to a project's own planned day (see
      // ProjectDayAssignment.changeOrders in page.tsx) is keyed off the
      // `changeOrders` prop's workDayKeys, which is server-computed and
      // never touched by local state — without this, a CO nested under a
      // moved unit went stale (still shown on the old day, or missing
      // entirely from the new one) until the next full reload.
      else router.refresh();
      return;
    }
    const existingAssignment = dayAssignments.find(
      (a) => a.id === chip.assignmentId,
    );
    const result = await movePlannedAssignment(
      chip.projectId,
      chip.assignmentId,
      chip.fromKey,
      toKey,
      existingAssignment?.startTime ?? null,
      existingAssignment?.endTime ?? null,
    );
    if (!result.ok)
      setDragError(
        `Couldn't move "${chip.jobTitle}" - ${result.error ?? "try again"}`,
      );
    // Same reason as the coPlanned branch above — resyncs `changeOrders` so
    // any CO attached to this unit's day (via its changeOrderIds) reflects
    // the new day instead of the one it just left.
    else router.refresh();
  }

  // Read-only labor detail card — a "confirmed" chip is backed by actual
  // logged LaborEntry rows, a fact rather than a plan, so unlike the event
  // card above this one has no editable fields at all. Correcting a logged
  // entry (wrong hours, wrong worker, etc.) has to happen on the project's
  // own Labor log, which is the one place that write actually belongs.
  const [laborPopoverKey, setLaborPopoverKey] = useState<string | null>(null);

  function openLaborPopover(k: string, p: ScheduleProject) {
    setLaborPopoverKey(`${k}:${p.id}`);
  }

  function renderLaborPopover(k: string, p: ScheduleProject) {
    if (laborPopoverKey !== `${k}:${p.id}`) return null;
    const entries = p.laborEntriesByDay[k] ?? [];
    const totalHours = entries.reduce((sum, e) => sum + e.hours, 0);
    // What was actually worked on this day, straight off the labor log
    // itself rather than what was planned — the union of every entry's SOV
    // items (Post-Construction) and/or task description (everything else,
    // including turnover scope categories, see ProjectLaborSection).
    const loggedScopes = [
      ...new Set(
        entries.flatMap((e) => [
          ...e.sovItemDescriptions,
          ...(e.taskDescription ? [e.taskDescription] : []),
        ]),
      ),
    ];
    // Coverage to carry forward when repeating this day — from an explicit
    // day-assignment recorded alongside the logged labor if one exists,
    // otherwise just the project's current supervisor.
    const existingAssignment = dayAssignments.find(
      (a) => a.dateKey === k && a.projectId === p.id,
    );

    return createPortal(
      <div
        className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
        onClick={() => setLaborPopoverKey(null)}
      >
        <div
          onClick={(e) => e.stopPropagation()}
          className="max-h-[85vh] w-full max-w-sm overflow-y-auto rounded-lg border border-gray-200 bg-white p-4 text-left shadow-xl"
        >
          <div className="flex items-start justify-between gap-2">
            <p className="text-xs font-semibold text-gray-800">{p.jobTitle}</p>
            <button
              type="button"
              onClick={() => setLaborPopoverKey(null)}
              aria-label="Close"
              className="shrink-0 text-gray-400 hover:text-gray-600"
            >
              ×
            </button>
          </div>
          <p className="mt-0.5 text-[10px] text-gray-400">
            {CALENDAR_GROUP_LABEL[calendarSegmentGroup(p.segment)]} ·{" "}
            {dayCellLabel(k)}
          </p>
          {unitRoomSummary(p) ? (
            <p className="mt-0.5 text-[10px] text-gray-500">
              {unitRoomSummary(p)}
            </p>
          ) : null}

          {/* Notes stay readable after labor is logged or the job is complete;
              this card replaces the editable one once a day has labor. */}
          {existingAssignment?.comment ||
          existingAssignment?.dayNote ||
          existingAssignment?.externalNote ||
          (canViewInternalNotes && existingAssignment?.internalNote) ||
          p.requestNotes ? (
            <div className="mt-3 space-y-1.5 border-t border-gray-100 pt-2.5 text-[11px]">
              {existingAssignment?.comment ? (
                <div>
                  <label className="block text-[10px] font-medium text-gray-500">
                    Legacy schedule comment
                  </label>
                  <p className="mt-0.5 whitespace-pre-line text-gray-700">
                    {existingAssignment.comment}
                  </p>
                </div>
              ) : null}
              {existingAssignment?.dayNote ? (
                <div>
                  <label className="block text-[10px] font-medium text-gray-500">
                    Day note
                  </label>
                  <p className="mt-0.5 whitespace-pre-line text-gray-700">
                    {existingAssignment.dayNote}
                  </p>
                </div>
              ) : null}
              {existingAssignment?.externalNote ? (
                <div>
                  <label className="block text-[10px] font-medium text-gray-500">
                    External note
                  </label>
                  <p className="mt-0.5 whitespace-pre-line text-gray-700">
                    {existingAssignment.externalNote}
                  </p>
                </div>
              ) : null}
              {canViewInternalNotes && existingAssignment?.internalNote ? (
                <div>
                  <label className="block text-[10px] font-medium text-amber-700">
                    Internal note
                  </label>
                  <p className="mt-0.5 whitespace-pre-line text-gray-700">
                    {existingAssignment.internalNote}
                  </p>
                </div>
              ) : null}
              {p.requestNotes ? (
                <div>
                  <label className="block text-[10px] font-medium text-gray-500">
                    Property manager notes
                  </label>
                  <p className="mt-0.5 whitespace-pre-line text-gray-700">
                    {p.requestNotes}
                  </p>
                </div>
              ) : null}
            </div>
          ) : null}

          {loggedScopes.length > 0 ? (
            <div className="mt-3 border-t border-gray-100 pt-2.5">
              <label className="block text-[10px] font-medium text-gray-500">
                Scope worked (from the labor log)
              </label>
              <div className="mt-1 flex flex-wrap gap-1">
                {loggedScopes.map((s) => (
                  <span
                    key={s}
                    className="rounded-full bg-pink-100 px-2 py-0.5 text-[10px] font-medium text-pink-700"
                  >
                    {s}
                  </span>
                ))}
              </div>
            </div>
          ) : null}

          <div className="mt-3 border-t border-gray-100 pt-2.5">
            <div className="flex items-center justify-between">
              <label className="block text-[10px] font-medium text-gray-500">
                Logged labor
              </label>
              <span className="text-[10px] font-semibold text-gray-700">
                {formatHours(totalHours)} total
              </span>
            </div>
            {entries.length > 0 ? (
              <ul className="mt-1.5 space-y-1">
                {entries.map((e, i) => {
                  // Labor logs store the task as its label ("Other"), so swap in
                  // what was typed for the unit, same as the scope pickers.
                  const task =
                    e.taskDescription === "Other" && p.otherScopeDescription
                      ? p.otherScopeDescription
                      : e.taskDescription;
                  const scopeLabel =
                    e.sovItemDescriptions.length > 0
                      ? e.sovItemDescriptions.join(", ")
                      : task;
                  return (
                    <li
                      key={`${e.workerName}-${i}`}
                      className="rounded border border-gray-200 bg-gray-50 px-2 py-1 text-[11px] text-gray-700"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate font-medium">
                          {e.workerName}
                        </span>
                        <span className="shrink-0 text-gray-500">
                          {e.contractorOnly ? (
                            <span title="Contractor engagement - no shift-level hours logged">
                              Confirmed
                            </span>
                          ) : (
                            <>
                              {formatHours(e.hours)}
                              {e.clockIn ? (
                                <span className="text-gray-400">
                                  {" "}
                                  · started {formatClockTime(e.clockIn)}
                                </span>
                              ) : null}
                            </>
                          )}
                        </span>
                      </div>
                      {scopeLabel ? (
                        <div className="mt-0.5 truncate text-gray-500">
                          {scopeLabel}
                        </div>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            ) : (
              <p className="mt-1.5 text-[10px] text-gray-400">
                No labor entries found for this day.
              </p>
            )}
          </div>

          {canAssign ? (
            <DuplicateToMoreDaysSection
              projectId={p.id}
              fromDateKey={k}
              supervisorUserId={
                existingAssignment?.supervisorUserId ?? currentSupervisorId(p)
              }
              projectManagerUserId={
                existingAssignment?.projectManagerUserId ?? ""
              }
              supervisorContractorId={
                existingAssignment?.supervisorContractorId ?? ""
              }
              sovItemIds={existingAssignment?.sovItemIds ?? []}
              scopeItems={existingAssignment?.scopeItems ?? []}
              changeOrderIds={existingAssignment?.changeOrderIds ?? []}
              comment={existingAssignment?.comment ?? ""}
              dayNote={existingAssignment?.dayNote ?? ""}
              internalNote={existingAssignment?.internalNote ?? ""}
              externalNote={existingAssignment?.externalNote ?? ""}
              requesterName={existingAssignment?.requesterName ?? null}
              requesterEmail={existingAssignment?.requesterEmail ?? null}
              startTime={existingAssignment?.startTime ?? null}
              endTime={existingAssignment?.endTime ?? null}
              supervisors={supervisors}
              projectEndDateKey={
                p.projectEndDate ? p.projectEndDate.slice(0, 10) : null
              }
              onCreated={(created) =>
                setDayAssignments((prev) => [
                  ...prev.filter((a) => !created.some((c) => c.id === a.id)),
                  ...created,
                ])
              }
            />
          ) : null}

          {eventError ? (
            <p className="mt-1.5 text-[10px] text-red-500">{eventError}</p>
          ) : null}

          <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
            <Link
              href={`/erp/projects/${p.id}#labor-log`}
              className="rounded bg-pink-600 px-2 py-1 text-[10px] font-medium text-white hover:bg-pink-500"
            >
              Go to labor log
            </Link>
            <Link
              href={`/erp/projects/${p.id}`}
              className="rounded border border-gray-200 px-2 py-1 text-[10px] font-medium text-gray-600 hover:border-pink-300 hover:text-pink-600"
            >
              View project
            </Link>
          </div>
          {renderDayCompleteControl(p, k)}
        </div>
      </div>,
      document.body,
    );
  }

  // Change-order detail card — like the read-only labor card above, but
  // editable: a CO can be planned (supervisor/PM/time/comment + crew)
  // directly against itself here, same capability the project event
  // popover has. See CoDayPopover.
  const [coPopoverKey, setCoPopoverKey] = useState<string | null>(null);

  function openCoPopover(k: string, co: ScheduleChangeOrder) {
    setCoPopoverKey(`${k}:${co.id}`);
  }

  function renderCoPopover(k: string, co: ScheduleChangeOrder) {
    if (coPopoverKey !== `${k}:${co.id}`) return null;
    const parentProject = projectById.get(co.projectId);
    const assignment = coDayAssignments.find(
      (a) => a.dateKey === k && a.changeOrderId === co.id,
    );
    const workersForDay = coWorkerAssignments.filter(
      (w) => w.dateKey === k && w.changeOrderId === co.id,
    );
    return (
      <CoDayPopover
        co={co}
        dateKey={k}
        canAssign={canAssign}
        dayComplete={{
          // A completed change order counts as every one of its days complete.
          done: coIsComplete(co.status) || isDayDone(`co:${co.id}:${k}`),
          completedByName:
            dayCompletions.get(`co:${co.id}:${k}`)?.completedByName ?? null,
          saving: dayCompleteSaving === `co:${co.id}:${k}`,
          onToggle:
            canMarkDayComplete && !coIsComplete(co.status)
              ? () =>
                  void toggleDayComplete({
                    projectId: co.projectId,
                    changeOrderId: co.id,
                    dateKey: k,
                  })
              : null,
        }}
        parentProjectTitle={parentProject?.jobTitle}
        parentProjectRoomSummary={
          parentProject ? unitRoomSummary(parentProject) : null
        }
        assignment={assignment}
        coDays={coDayAssignments.filter((a) => a.changeOrderId === co.id)}
        canSetSubPay={canSetSubPay}
        workersForDay={workersForDay}
        supervisors={supervisors}
        projectManagers={projectManagers}
        employees={employees}
        contractors={contractors}
        answers={answers}
        onClose={() => setCoPopoverKey(null)}
        onAssignmentSaved={(a) => {
          setCoDayAssignments((prev) => [
            ...prev.filter((x) => x.id !== a.id),
            a,
          ]);
          if (a.supervisorUserId)
            setCoSupervisorOverrides((o) => ({
              ...o,
              [a.changeOrderId]: a.supervisorUserId,
            }));
        }}
        onAssignmentDeleted={(id) => {
          setCoDayAssignments((prev) => prev.filter((a) => a.id !== id));
          setCoSupervisorOverrides((o) => ({ ...o, [co.id]: null }));
        }}
        onWorkerCreated={(w) =>
          setCoWorkerAssignments((prev) => [
            ...prev.filter((x) => x.id !== w.id),
            w,
          ])
        }
        onWorkerDeleted={(id) =>
          setCoWorkerAssignments((prev) => prev.filter((w) => w.id !== id))
        }
        onDayRemoved={(r) => setDayRemovals((prev) => [...prev, r])}
        canViewInternalNotes={canViewInternalNotes}
      />
    );
  }

  async function handleEventDayAssignmentSave(
    k: string,
    projectId: string,
  ): Promise<{ ok: boolean; row: ScheduleDayAssignment | null }> {
    setEventDayError("");
    const existing = dayAssignments.find(
      (a) => a.dateKey === k && a.projectId === projectId,
    );
    const same = (x: string[], y: string[]) =>
      [...x].sort().join() === [...y].sort().join();
    const proj = projects.find((x) => x.id === projectId);
    const sendPay =
      !!proj &&
      showSubPay(proj, eventDaySupervisorContractorId) &&
      subPaySetElsewhere(proj, eventDaySupervisorContractorId, k) == null;
    const payCents = eventSubPay.trim()
      ? Math.round(Number(eventSubPay.replace(/[$,\s]/g, "")) * 100)
      : null;
    if (
      sendPay &&
      payCents != null &&
      (!Number.isFinite(payCents) || payCents < 0)
    ) {
      setEventDayError("Contractor pay needs to be a dollar amount");
      return { ok: false, row: null };
    }
    const payChanged =
      sendPay &&
      payCents !== savedSubPayCents(proj!, eventDaySupervisorContractorId, k);
    // Nothing on the card changed for this day, so there's nothing to send (and no invites re-sent).
    if (
      existing &&
      (existing.supervisorUserId ?? "") === eventDaySupervisorId &&
      (existing.projectManagerUserId ?? "") === eventDayPmId &&
      (existing.supervisorContractorId ?? "") ===
        eventDaySupervisorContractorId &&
      same(existing.sovItemIds, eventSovPicks) &&
      same(existing.scopeItems, eventScopePicks) &&
      same(existing.changeOrderIds, eventCoPicks) &&
      (existing.comment ?? "") === eventComment.trim() &&
      (existing.dayNote ?? "") === eventDayNote.trim() &&
      (existing.internalNote ?? "") === eventInternalNote.trim() &&
      (existing.externalNote ?? "") === eventExternalNote.trim() &&
      (existing.requesterEmail ?? "") === eventRequesterEmail.trim() &&
      (existing.requesterName ?? "") === eventRequesterName.trim() &&
      !payChanged
    )
      return { ok: true, row: existing };
    // A supervisor/PM isn't required to keep an assignment around — SOV
    // picks, scope picks, change-order picks, or a comment are each enough
    // coverage on their own. Only clear the row when literally nothing is set.
    const hasCoverage =
      eventSovPicks.length > 0 ||
      eventScopePicks.length > 0 ||
      eventCoPicks.length > 0 ||
      eventComment.trim().length > 0 ||
      eventDayNote.trim().length > 0 ||
      eventInternalNote.trim().length > 0 ||
      eventExternalNote.trim().length > 0;
    if (
      !eventDaySupervisorId &&
      !eventDayPmId &&
      !eventDaySupervisorContractorId &&
      !hasCoverage
    ) {
      if (!existing) return { ok: true, row: null };
      setEventDaySaving(true);
      try {
        const res = await fetch(
          `/api/erp/schedule/day-assignments/${existing.id}`,
          { method: "DELETE" },
        );
        if (!res.ok) throw new Error("Failed to clear");
        setDayAssignments((prev) => prev.filter((a) => a.id !== existing.id));
        return { ok: true, row: null };
      } catch {
        setEventDayError("Failed to clear");
        return { ok: false, row: null };
      } finally {
        setEventDaySaving(false);
      }
    }
    if (
      eventRequesterEmail.trim() &&
      !/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(eventRequesterEmail.trim())
    ) {
      setEventDayError("Requested by needs a valid email");
      return { ok: false, row: null };
    }
    if (
      !(await checkInsurance(
        eventDaySupervisorContractorId,
        existing?.supervisorContractorId,
      ))
    )
      return { ok: false, row: null };
    setEventDaySaving(true);
    try {
      const res = await fetch("/api/erp/schedule/day-assignments", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          projectId,
          date: k,
          supervisorUserId: eventDaySupervisorId || undefined,
          projectManagerUserId: eventDayPmId || undefined,
          supervisorContractorId: eventDaySupervisorContractorId || undefined,
          sovItemIds: eventSovPicks.length > 0 ? eventSovPicks : undefined,
          scopeItems: eventScopePicks.length > 0 ? eventScopePicks : undefined,
          changeOrderIds: eventCoPicks.length > 0 ? eventCoPicks : undefined,
          comment: eventComment.trim() || undefined,
          ...changedScheduleNoteValues(
            {
              dayNote: eventDayNote.trim() || null,
              internalNote: eventInternalNote.trim() || null,
              externalNote: eventExternalNote.trim() || null,
            },
            existing,
          ),
          requesterName: eventRequesterName.trim(),
          requesterEmail: eventRequesterEmail.trim(),
          ...(sendPay ? { subPayCents: payCents } : {}),
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        id?: string;
        error?: string;
        requesterName?: string | null;
        requesterEmail?: string | null;
        subPay?: string | null;
      };
      if (!res.ok) throw new Error(data.error || "Failed to save");
      if (sendPay && data.subPay !== "set-elsewhere")
        setSubPayOverrides((o) => ({
          ...o,
          [`${projectId}:${eventDaySupervisorContractorId}:${k}`]: payCents,
        }));
      // The visit's other days, and pay entered in the Contractors tab meanwhile, come from the server.
      if (payChanged || data.subPay === "set-elsewhere") router.refresh();
      let row: ScheduleDayAssignment | null = null;
      if (data.id) {
        row = {
          id: data.id,
          projectId,
          dateKey: k,
          supervisorUserId: eventDaySupervisorId || null,
          projectManagerUserId: eventDayPmId || null,
          supervisorContractorId: eventDaySupervisorContractorId || null,
          startTime: existing?.startTime ?? null,
          endTime: existing?.endTime ?? null,
          seriesId: existing?.seriesId ?? null,
          sovItemIds: eventSovPicks,
          scopeItems: eventScopePicks,
          changeOrderIds: eventCoPicks,
          comment: eventComment.trim() || null,
          dayNote: eventDayNote.trim() || null,
          internalNote: eventInternalNote.trim() || null,
          externalNote: eventExternalNote.trim() || null,
          requesterName: data.requesterName ?? null,
          requesterEmail: data.requesterEmail ?? null,
        };
        const saved = row;
        setDayAssignments((prev) => [
          ...prev.filter(
            (a) => !(a.dateKey === k && a.projectId === projectId),
          ),
          saved,
        ]);
      }
      // Assigning a supervisor here also sets it as the project's overall
      // supervisor server-side (see the day-assignments route) — mirror that
      // in the local supervisor overrides right away, same as the
      // day-assignment modal does.
      if (eventDaySupervisorId)
        setSupervisorOverrides((o) => ({
          ...o,
          [projectId]: eventDaySupervisorId,
        }));
      return { ok: true, row };
    } catch (err) {
      setEventDayError(err instanceof Error ? err.message : "Failed to save");
      return { ok: false, row: null };
    } finally {
      setEventDaySaving(false);
    }
  }

  function findWorkerConflicts(
    k: string,
    projectId: string,
    type: "employee" | "contractor",
    workerId: string,
  ) {
    return workerAssignments.filter((a) => {
      if (a.dateKey !== k || a.projectId === projectId) return false;
      return type === "employee"
        ? a.employeeId === workerId
        : a.contractorId === workerId;
    });
  }

  // Other turnover units in the same building that have anything scheduled
  // on day k — i.e. would show their own chip that day, reconstructed
  // directly from the underlying data rather than the day-cell's own
  // categorized lists (those are scoped to that render closure, not
  // reachable from here). Backs "Apply crew to other units in [Building]".
  function siblingTurnoverUnitIds(
    k: string,
    source: ScheduleProject,
  ): string[] {
    if (!source.buildingId) return [];
    return projects
      .filter(
        (p) =>
          p.id !== source.id &&
          p.buildingId === source.buildingId &&
          isGroupableTurnoverProject(p),
      )
      .filter((p) => {
        const hasDayAssignment = dayAssignments.some(
          (a) => a.projectId === p.id && a.dateKey === k,
        );
        const hasWorker = workerAssignments.some(
          (w) => w.projectId === p.id && w.dateKey === k,
        );
        const hasLoggedWork = p.workDayKeys.includes(k);
        const isSpanDay =
          p.projectDate?.slice(0, 10) === k ||
          p.projectEndDate?.slice(0, 10) === k;
        return hasDayAssignment || hasWorker || hasLoggedWork || isSpanDay;
      })
      .map((p) => p.id);
  }

  // Copies this unit's own crew (and supervisor/PM, if set) onto every
  // other turnover unit in the same building scheduled the same day — the
  // normal janitorial-turnover reality of one crew working across several
  // units in one building in one day, not a mistake to warn about, so this
  // deliberately skips findWorkerConflicts' "already scheduled elsewhere"
  // prompt. Each per-unit write is its own request; one unit failing (e.g.
  // a worker's PTO conflict) doesn't stop the rest — the result message
  // below reports how many actually went through.
  async function handleApplyCrewToBuilding(k: string, sourceProjectId: string) {
    const source = projectById.get(sourceProjectId);
    if (!source) return;
    const targetIds = siblingTurnoverUnitIds(k, source);
    if (targetIds.length === 0) return;

    setApplyCrewResult(null);
    setApplyingCrewToBuilding(true);
    try {
      const sourceDay = dayAssignments.find(
        (a) => a.dateKey === k && a.projectId === sourceProjectId,
      );
      const sourceWorkers = workerAssignments.filter(
        (w) => w.dateKey === k && w.projectId === sourceProjectId,
      );

      const results = await Promise.allSettled(
        targetIds.map(async (targetId) => {
          // Supervisor/PM — preserve whatever the target unit's day already
          // has (time/scope/SOV/comment), only overriding who's covering
          // it, so this can't silently wipe out that unit's own coverage
          // details the way a bare upsert with missing fields would.
          if (sourceDay?.supervisorUserId || sourceDay?.projectManagerUserId) {
            const targetDay = dayAssignments.find(
              (a) => a.dateKey === k && a.projectId === targetId,
            );
            const res = await fetch("/api/erp/schedule/day-assignments", {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({
                projectId: targetId,
                date: k,
                supervisorUserId: sourceDay.supervisorUserId || undefined,
                projectManagerUserId:
                  sourceDay.projectManagerUserId || undefined,
                startTime: targetDay?.startTime || undefined,
                endTime: targetDay?.endTime || undefined,
                sovItemIds: targetDay?.sovItemIds ?? [],
                scopeItems: targetDay?.scopeItems ?? [],
                changeOrderIds: targetDay?.changeOrderIds ?? [],
                comment: targetDay?.comment || undefined,
              }),
            });
            if (!res.ok) throw new Error("supervisor");
          }
          // Crew — same worker-assignments POST the single "Add worker" form
          // uses, one per person; already-there-on-this-unit is a no-op
          // upsert, not a duplicate.
          const workerResults = await Promise.allSettled(
            sourceWorkers.map((w) =>
              fetch("/api/erp/schedule/worker-assignments", {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({
                  projectId: targetId,
                  employeeId: w.employeeId || undefined,
                  contractorId: w.contractorId || undefined,
                  date: k,
                }),
              }).then((res) => {
                if (!res.ok) throw new Error("worker");
              }),
            ),
          );
          if (workerResults.some((r) => r.status === "rejected"))
            throw new Error("worker");
        }),
      );

      const failed = results.filter((r) => r.status === "rejected").length;
      const succeeded = targetIds.length - failed;
      setApplyCrewResult(
        failed === 0
          ? {
              ok: true,
              msg: `Applied to ${succeeded} other unit${succeeded === 1 ? "" : "s"}.`,
            }
          : {
              ok: false,
              msg: `Applied to ${succeeded} of ${targetIds.length} units - ${failed} had a conflict (e.g. time off) and were skipped.`,
            },
      );
      router.refresh();
    } catch {
      setApplyCrewResult({
        ok: false,
        msg: "Failed to apply crew to other units.",
      });
    } finally {
      setApplyingCrewToBuilding(false);
    }
  }

  async function handleEventAddWorker(
    k: string,
    projectId: string,
    force = false,
  ) {
    setEventWorkerError("");
    if (!eventWorkerId) {
      setEventWorkerError(
        eventWorkerType === "employee" ? "Pick a worker" : "Pick a contractor",
      );
      return;
    }
    // With 2+ scopes on the day (e.g. painting and cleaning both scheduled),
    // each worker needs to be tagged with which one they're covering — with
    // only one (or none), everyone added lands on it automatically, no pick
    // needed. See dayScopeSplitOptions.
    const p = projectById.get(projectId);
    const splitOptions = p
      ? dayScopeSplitOptions(p, eventSovPicks, eventScopePicks)
      : [];
    if (splitOptions.length > 1 && !eventWorkerScopePick) {
      setEventWorkerError(
        "Pick which of today's scopes this worker is covering",
      );
      return;
    }
    const soleOption = splitOptions.length === 1 ? splitOptions[0]!.id : null;
    const scopePick =
      splitOptions.length > 1 ? eventWorkerScopePick : soleOption;
    const group = p ? calendarSegmentGroup(p.segment) : null;
    if (
      eventWorkerType === "contractor" &&
      !(await checkInsurance(eventWorkerId))
    )
      return;
    if (!force) {
      const conflicts = findWorkerConflicts(
        k,
        projectId,
        eventWorkerType,
        eventWorkerId,
      );
      if (conflicts.length > 0) {
        const names = conflicts
          .map(
            (c) => projectById.get(c.projectId)?.jobTitle ?? "another project",
          )
          .join(", ");
        setEventWorkerWarning(
          `Already scheduled on ${names} this day - add anyway?`,
        );
        return;
      }
    }
    setEventWorkerWarning(null);
    setEventAddingWorker(true);
    try {
      const res = await fetch("/api/erp/schedule/worker-assignments", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          projectId,
          employeeId:
            eventWorkerType === "employee" ? eventWorkerId : undefined,
          contractorId:
            eventWorkerType === "contractor" ? eventWorkerId : undefined,
          date: k,
          assignedSovItemId: group === "POST_CONSTRUCTION" ? scopePick : null,
          assignedScopeItem:
            group === "JANITORIAL_TURNOVER_REQUESTS" ? scopePick : null,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        id?: string;
        error?: string;
      };
      if (!res.ok) throw new Error(data.error || "Failed to add worker");
      if (data.id) {
        setWorkerAssignments((prev) => [
          ...prev,
          {
            id: data.id!,
            projectId,
            employeeId: eventWorkerType === "employee" ? eventWorkerId : null,
            contractorId:
              eventWorkerType === "contractor" ? eventWorkerId : null,
            dateKey: k,
            seriesId: null,
            assignedSovItemId: group === "POST_CONSTRUCTION" ? scopePick : null,
            assignedScopeItem:
              group === "JANITORIAL_TURNOVER_REQUESTS" ? scopePick : null,
          },
        ]);
      }
      setEventWorkerQuery("");
      setEventWorkerId("");
      setEventWorkerScopePick("");
    } catch (err) {
      setEventWorkerError(
        err instanceof Error ? err.message : "Failed to add worker",
      );
    } finally {
      setEventAddingWorker(false);
    }
  }

  // Reassigns which scope an already-added worker covers, via the dropdown
  // next to their name in the crew list — e.g. the day's scope was split
  // after the crew was already added.
  async function handleEventReassignWorkerScope(
    id: string,
    group: CalendarSegmentGroup | null,
    scopeId: string | null,
  ) {
    setReassigningWorkerId(id);
    const previous = workerAssignments;
    setWorkerAssignments((prev) =>
      prev.map((a) =>
        a.id === id
          ? {
              ...a,
              assignedSovItemId:
                group === "POST_CONSTRUCTION" ? scopeId : a.assignedSovItemId,
              assignedScopeItem:
                group === "JANITORIAL_TURNOVER_REQUESTS"
                  ? scopeId
                  : a.assignedScopeItem,
            }
          : a,
      ),
    );
    try {
      const res = await fetch(`/api/erp/schedule/worker-assignments/${id}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          ...(group === "POST_CONSTRUCTION"
            ? { assignedSovItemId: scopeId }
            : {}),
          ...(group === "JANITORIAL_TURNOVER_REQUESTS"
            ? { assignedScopeItem: scopeId }
            : {}),
        }),
      });
      if (!res.ok) throw new Error("Failed to reassign");
    } catch {
      setWorkerAssignments(previous);
    } finally {
      setReassigningWorkerId(null);
    }
  }

  async function handleEventDeleteWorker(id: string) {
    setDeletingEventWorkerId(id);
    const previous = workerAssignments;
    setWorkerAssignments((prev) => prev.filter((a) => a.id !== id));
    try {
      const res = await fetch(`/api/erp/schedule/worker-assignments/${id}`, {
        method: "DELETE",
      });
      if (!res.ok) throw new Error("Failed to remove");
    } catch {
      setWorkerAssignments(previous);
    } finally {
      setDeletingEventWorkerId(null);
    }
  }

  // Dates are re-derived server-side (Gantt windows, "needs supervisor"
  // bucket, work-day placement all key off them), so a plain router.refresh()
  // after the PATCH is simpler and safer than trying to patch every derived
  // map locally.
  async function handleEventDatesSave(projectId: string): Promise<boolean> {
    try {
      const res = await fetch(`/api/erp/projects/${projectId}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          projectDate: eventStartDate || null,
          projectEndDate: eventEndDate || null,
        }),
      });
      if (!res.ok) throw new Error("Update failed");
      router.refresh();
      return true;
    } catch {
      setEventError("Failed to save dates");
      return false;
    }
  }

  function renderEventPopover(k: string, p: ScheduleProject) {
    if (eventPopoverKey !== `${k}:${p.id}`) return null;

    const dayWorkers = workerAssignments.filter(
      (a) => a.dateKey === k && a.projectId === p.id,
    );
    const isTurnover =
      calendarSegmentGroup(p.segment) === "JANITORIAL_TURNOVER_REQUESTS";
    // Only offered for turnover units with sibling units actually scheduled
    // this same day — see siblingTurnoverUnitIds/handleApplyCrewToBuilding.
    const siblingUnitIds = isGroupableTurnoverProject(p)
      ? siblingTurnoverUnitIds(k, p)
      : [];
    // Same day-specific supervisor handleApplyCrewToBuilding itself reads
    // (not currentSupervisorId(p), which is the project's own default —
    // this is the actual per-day override, if any).
    const eventDayAssignment = dayAssignments.find(
      (a) => a.dateKey === k && a.projectId === p.id,
    );
    const hasSupervisorThisDay = !!(
      eventDayAssignment?.supervisorUserId ??
      eventDayAssignment?.projectManagerUserId ??
      eventDayAssignment?.supervisorContractorId
    );
    const workerOptions =
      eventWorkerType === "employee" ? employees : contractors;
    const filteredWorkerOptions = eventWorkerQuery.trim()
      ? workerOptions.filter((w) =>
          matchesSearchQuery(w.displayName, eventWorkerQuery),
        )
      : workerOptions;
    // What each crew member on this day can be split onto (SOV item or
    // turnover scope) — only meaningful once 2+ are picked for the day
    // itself, see dayScopeSplitOptions.
    const eventSplitGroup = calendarSegmentGroup(p.segment);
    const eventSplitOptions = dayScopeSplitOptions(
      p,
      eventSovPicks,
      eventScopePicks,
    );

    return createPortal(
      <div
        className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
        onClick={() => setEventPopoverKey(null)}
      >
        <div
          onClick={(e) => e.stopPropagation()}
          className="max-h-[85vh] w-full max-w-sm overflow-y-auto rounded-lg border border-gray-200 bg-white p-4 text-left shadow-xl"
        >
          <div className="flex items-start justify-between gap-2">
            <p className="text-xs font-semibold text-gray-800">{p.jobTitle}</p>
            <button
              type="button"
              onClick={() => setEventPopoverKey(null)}
              aria-label="Close"
              className="shrink-0 text-gray-400 hover:text-gray-600"
            >
              ×
            </button>
          </div>
          <p className="mt-0.5 text-[10px] text-gray-400">
            {CALENDAR_GROUP_LABEL[calendarSegmentGroup(p.segment)]}
          </p>
          {unitRoomSummary(p) ? (
            <p className="mt-0.5 text-[10px] text-gray-500">
              {unitRoomSummary(p)}
            </p>
          ) : null}
          {p.voidReason ? (
            <div className="mt-2 flex items-center justify-between gap-2 rounded border border-gray-200 bg-gray-50 px-2 py-1.5 text-[10px] text-gray-600">
              <span className="min-w-0">Voided: {p.voidReason}</span>
              {canAssign ? (
                <button
                  type="button"
                  onClick={() => void handleUndoVoid(p.id)}
                  disabled={undoingVoidId === p.id}
                  className="shrink-0 font-semibold text-pink-600 hover:underline disabled:opacity-50"
                >
                  {undoingVoidId === p.id ? "Undoing…" : "Undo void"}
                </button>
              ) : null}
            </div>
          ) : null}

          {/* Disabled (view only) for roles that can't change the schedule; Mark day complete and links stay outside. */}
          <fieldset disabled={!canAssign} className="min-w-0">
            {eventKind === "planned" && eventAssignmentId ? (
              <div className="mt-2 space-y-1.5">
                <div className="text-[10px] font-medium text-gray-500">
                  Planned dates
                  <div className="mt-0.5 flex items-center gap-1.5">
                    <input
                      type="date"
                      aria-label="First day"
                      value={eventPlannedDate}
                      onChange={(e) => {
                        const v = e.target.value;
                        setEventPlannedDate(v);
                        if (
                          v &&
                          (!eventPlannedEndDate || eventPlannedEndDate < v)
                        )
                          setEventPlannedEndDate(v);
                      }}
                      className="w-full rounded border border-gray-300 px-1.5 py-1 text-xs text-gray-800 focus:border-pink-400 focus:outline-none"
                    />
                    <span className="text-[10px] text-gray-400">to</span>
                    <input
                      type="date"
                      aria-label="Last day"
                      value={eventPlannedEndDate}
                      min={eventPlannedDate || undefined}
                      onChange={(e) => setEventPlannedEndDate(e.target.value)}
                      className="w-full rounded border border-gray-300 px-1.5 py-1 text-xs text-gray-800 focus:border-pink-400 focus:outline-none"
                    />
                  </div>
                </div>
                <DuplicateToMoreDaysSection
                  projectId={p.id}
                  fromDateKey={k}
                  supervisorUserId={eventDaySupervisorId}
                  projectManagerUserId={eventDayPmId}
                  supervisorContractorId={eventDaySupervisorContractorId}
                  sovItemIds={eventSovPicks}
                  scopeItems={eventScopePicks}
                  changeOrderIds={eventCoPicks}
                  comment={eventComment}
                  dayNote={eventDayNote}
                  internalNote={eventInternalNote}
                  externalNote={eventExternalNote}
                  requesterName={eventRequesterName.trim() || null}
                  requesterEmail={eventRequesterEmail.trim() || null}
                  startTime={
                    dayAssignments.find((x) => x.id === eventAssignmentId)
                      ?.startTime ?? null
                  }
                  endTime={
                    dayAssignments.find((x) => x.id === eventAssignmentId)
                      ?.endTime ?? null
                  }
                  supervisors={supervisors}
                  projectEndDateKey={
                    p.projectEndDate ? p.projectEndDate.slice(0, 10) : null
                  }
                  onCreated={(created) =>
                    setDayAssignments((prev) => [
                      ...prev.filter(
                        (a) => !created.some((c) => c.id === a.id),
                      ),
                      ...created,
                    ])
                  }
                />
              </div>
            ) : (
              <div className="mt-2 space-y-1.5">
                {eventRole ? (
                  <p className="rounded bg-amber-50 px-1.5 py-1 text-[10px] font-medium text-amber-800">
                    {eventRole === "end"
                      ? "This is the project's scheduled end date."
                      : "This is the project's scheduled start date."}
                  </p>
                ) : null}
                <label className="block text-[10px] font-medium text-gray-500">
                  Start date
                  <input
                    type="date"
                    value={eventStartDate}
                    onChange={(e) => setEventStartDate(e.target.value)}
                    className="mt-0.5 w-full rounded border border-gray-300 px-1.5 py-1 text-xs text-gray-800 focus:border-pink-400 focus:outline-none"
                  />
                </label>
                <label className="block text-[10px] font-medium text-gray-500">
                  End date
                  <input
                    type="date"
                    value={eventEndDate}
                    onChange={(e) => setEventEndDate(e.target.value)}
                    className="mt-0.5 w-full rounded border border-gray-300 px-1.5 py-1 text-xs text-gray-800 focus:border-pink-400 focus:outline-none"
                  />
                </label>
                <DuplicateToMoreDaysSection
                  projectId={p.id}
                  fromDateKey={k}
                  supervisorUserId={eventDaySupervisorId}
                  projectManagerUserId={eventDayPmId}
                  supervisorContractorId={eventDaySupervisorContractorId}
                  sovItemIds={eventSovPicks}
                  scopeItems={eventScopePicks}
                  changeOrderIds={eventCoPicks}
                  comment={eventComment}
                  dayNote={eventDayNote}
                  internalNote={eventInternalNote}
                  externalNote={eventExternalNote}
                  requesterName={eventRequesterName.trim() || null}
                  requesterEmail={eventRequesterEmail.trim() || null}
                  startTime={null}
                  endTime={null}
                  supervisors={supervisors}
                  projectEndDateKey={
                    p.projectEndDate ? p.projectEndDate.slice(0, 10) : null
                  }
                  onCreated={(created) =>
                    setDayAssignments((prev) => [
                      ...prev.filter(
                        (a) => !created.some((c) => c.id === a.id),
                      ),
                      ...created,
                    ])
                  }
                />
              </div>
            )}
          </fieldset>
          {renderDayCompleteControl(p, k)}
          <div className="mt-2 flex items-center gap-1.5">
            <Link
              href={`/erp/projects/${p.id}`}
              className="rounded border border-gray-200 px-2 py-1 text-[10px] font-medium text-gray-600 hover:border-pink-300 hover:text-pink-600"
            >
              View project
            </Link>
          </div>

          <fieldset disabled={!canAssign} className="min-w-0">
            <div className="mt-3 border-t border-gray-100 pt-2.5">
              <label className="block text-[10px] font-medium text-gray-500">
                Coverage for this day
              </label>
              <div className="mt-0.5 grid grid-cols-3 gap-1.5">
                <div>
                  <label className="block text-[9px] text-gray-400">
                    Supervisor
                  </label>
                  <SearchableSelect
                    value={eventDaySupervisorId}
                    onChange={setEventDaySupervisorId}
                    options={supervisors.map((s) => ({
                      value: s.id,
                      label: s.displayName,
                    }))}
                    placeholder="Search…"
                    allLabel="- None -"
                    className="mt-0.5"
                  />
                </div>
                <div>
                  <label className="block text-[9px] text-gray-400">
                    PM (if no supervisor)
                  </label>
                  <SearchableSelect
                    value={eventDayPmId}
                    onChange={setEventDayPmId}
                    options={projectManagers
                      .filter(
                        (pm) => pm.pickable !== false || pm.id === eventDayPmId,
                      )
                      .map((pm) => ({ value: pm.id, label: pm.displayName }))}
                    placeholder="Search…"
                    allLabel="- None -"
                    className="mt-0.5"
                  />
                </div>
                <div>
                  <label className="block text-[9px] text-gray-400">
                    Contractor (if no supervisor)
                  </label>
                  <SearchableSelect
                    value={eventDaySupervisorContractorId}
                    onChange={(v) => {
                      setEventDaySupervisorContractorId(v);
                      setEventSubPay(centsToInput(savedSubPayCents(p, v, k)));
                    }}
                    options={contractors.map((c) => ({
                      value: c.id,
                      label: c.displayName,
                    }))}
                    placeholder="Search…"
                    allLabel="- None -"
                    className="mt-0.5"
                  />
                </div>
              </div>
              {eventDayAssignment?.supervisorUserId ? (
                <CoverageAnswer
                  name={
                    supervisors.find(
                      (s) => s.id === eventDayAssignment.supervisorUserId,
                    )?.displayName
                  }
                  status={answers[answerUid.day(eventDayAssignment.id)]}
                />
              ) : null}
              {eventDayAssignment?.supervisorContractorId ? (
                <CoverageAnswer
                  name={
                    contractors.find(
                      (c) => c.id === eventDayAssignment.supervisorContractorId,
                    )?.displayName
                  }
                  status={
                    answers[
                      answerUid.daySub(
                        eventDayAssignment.id,
                        eventDayAssignment.supervisorContractorId,
                      )
                    ]
                  }
                />
              ) : null}
              {eventDayAssignment?.supervisorContractorId ? (
                <SubCrewLine crew={eventDayAssignment.subCrew ?? null} />
              ) : null}
              {eventDayAssignment?.supervisorContractorId ? (
                <SubCheckInLine
                  checkIn={eventDayAssignment.subCheckIn ?? null}
                  dateKey={eventDayAssignment.dateKey}
                  plannedCrew={eventDayAssignment.subCrew?.count ?? null}
                />
              ) : null}
              {showSubPay(p, eventDaySupervisorContractorId) &&
              subPaySetElsewhere(p, eventDaySupervisorContractorId, k) !=
                null ? (
                <div className="mt-1.5 flex items-center gap-1 text-[10px] text-gray-500">
                  Contractor pay{" "}
                  {centsToDollars(
                    subPaySetElsewhere(p, eventDaySupervisorContractorId, k)!,
                  )}
                  , set in the project&apos;s Contractors tab
                  <InfoTip text="Change it there. The calendar doesn't add its own pay on top, so the contractor isn't paid twice." />
                </div>
              ) : showSubPay(p, eventDaySupervisorContractorId) ? (
                <div className="mt-1.5">
                  <div className="flex items-center gap-1 text-[9px] text-gray-400">
                    {isTurnover
                      ? "Contractor pay"
                      : "Contractor pay (this visit)"}
                    <InfoTip
                      text={
                        isTurnover
                          ? "Their pay for this visit (the days in a row they run here), not per day. Shows on the contractor's invite and saves as their cost on the project, paid on the visit's last day. Leave blank to keep pay off the invite."
                          : "Their pay for this visit (the days in a row they run here), not per day. Shows on the invites for those days and saves as their cost on the project, paid on the visit's last day. A later visit gets its own pay. Leave blank to keep pay off the invite."
                      }
                    />
                  </div>
                  <div className="mt-0.5 flex items-center gap-1.5">
                    <div className="relative w-28">
                      <span className="pointer-events-none absolute left-1.5 top-1/2 -translate-y-1/2 text-xs text-gray-400">
                        $
                      </span>
                      <input
                        inputMode="decimal"
                        value={eventSubPay}
                        onChange={(e) => setEventSubPay(e.target.value)}
                        placeholder="0"
                        className="w-full rounded border border-gray-300 bg-white py-1 pl-4 pr-1.5 text-xs text-gray-800 focus:border-pink-400 focus:outline-none"
                      />
                    </div>
                    {p.contractValueCents && !isTurnover ? (
                      <span className="text-[10px] text-gray-500">
                        Job price {centsToDollars(p.contractValueCents)}
                      </span>
                    ) : p.contractValueCents ? (
                      <span className="text-[10px] text-gray-500">
                        50% of {centsToDollars(p.contractValueCents)} is{" "}
                        <button
                          type="button"
                          onClick={() =>
                            setEventSubPay(
                              centsToInput(
                                Math.round(p.contractValueCents! / 2),
                              ),
                            )
                          }
                          className="font-medium text-pink-600 hover:underline"
                          title="Use this amount"
                        >
                          {centsToDollars(Math.round(p.contractValueCents / 2))}
                        </button>
                      </span>
                    ) : (
                      <span className="text-[10px] text-gray-400">
                        No price on this project
                      </span>
                    )}
                  </div>
                </div>
              ) : null}

              {canSetSubPay &&
              eventKind === "planned" &&
              hasCalendarSubPay(p.segment) ? (
                <SubOfferBox
                  key={`${p.id}:${k}:${eventDayAssignment?.id ?? ""}`}
                  kind="day"
                  ownerId={p.id}
                  dayId={eventDayAssignment?.id ?? null}
                  dateKey={k}
                  hasSub={!!eventDayAssignment?.supervisorContractorId}
                  contractors={contractors}
                  suggestedPayCents={
                    p.contractValueCents && isTurnover
                      ? Math.round(p.contractValueCents / 2)
                      : null
                  }
                />
              ) : null}

              {calendarSegmentGroup(p.segment) === "POST_CONSTRUCTION" ||
              p.sovItems.length > 0 ? (
                <div className="mt-1.5">
                  <label className="block text-[9px] text-gray-400">
                    SOV item(s) being worked on
                  </label>
                  <div className="mt-0.5">
                    {p.sovItems.length > 0 ? (
                      <>
                        <SOVMultiCombobox
                          sovItems={p.sovItems}
                          selectedIds={eventSovPicks}
                          onChange={setEventSovPicks}
                          hideCompleted
                        />
                        <SOVPriceSummary
                          sovItems={p.sovItems}
                          selectedIds={eventSovPicks}
                        />
                      </>
                    ) : (
                      <p className="text-[10px] text-gray-400">
                        No SOV items on this project yet. Describe the work in
                        the note below.
                      </p>
                    )}
                  </div>
                </div>
              ) : null}

              {calendarSegmentGroup(p.segment) ===
                "JANITORIAL_TURNOVER_REQUESTS" &&
              availableScopeOptionsFor(p).length > 0 ? (
                <div className="mt-1.5">
                  <label className="block text-[9px] text-gray-400">
                    Scope covered this day
                  </label>
                  <div className="mt-0.5 flex flex-wrap gap-1">
                    {availableScopeOptionsFor(p).map((opt) => {
                      const active = eventScopePicks.includes(opt.value);
                      return (
                        <button
                          key={opt.value}
                          type="button"
                          onClick={() =>
                            setEventScopePicks((prev) =>
                              prev.includes(opt.value)
                                ? prev.filter((v) => v !== opt.value)
                                : [...prev, opt.value],
                            )
                          }
                          className={`rounded-full px-2 py-0.5 text-[10px] font-medium ${
                            active
                              ? "bg-pink-600 text-white"
                              : "border border-gray-300 text-gray-600 hover:border-pink-400"
                          }`}
                        >
                          {opt.label}
                        </button>
                      );
                    })}
                  </div>
                </div>
              ) : null}

              {p.changeOrders.length > 0 ? (
                <div className="mt-1.5">
                  <label className="block text-[9px] text-gray-400">
                    Change order(s) covered this day
                  </label>
                  <div className="mt-0.5 flex flex-wrap gap-1">
                    {p.changeOrders.map((co) => {
                      const active = eventCoPicks.includes(co.id);
                      return (
                        <button
                          key={co.id}
                          type="button"
                          onClick={() =>
                            setEventCoPicks((prev) =>
                              prev.includes(co.id)
                                ? prev.filter((v) => v !== co.id)
                                : [...prev, co.id],
                            )
                          }
                          className={`rounded-full px-2 py-0.5 text-[10px] font-medium ${
                            active
                              ? "bg-blue-600 text-white"
                              : "border border-gray-300 text-gray-600 hover:border-blue-400"
                          }`}
                        >
                          {co.title}
                        </button>
                      );
                    })}
                  </div>
                </div>
              ) : null}

              {eventDayAssignment?.comment ? (
                <div className="mt-1.5 rounded bg-gray-50 px-1.5 py-1 text-[10px] text-gray-600">
                  <span className="font-medium text-gray-700">
                    Legacy schedule comment:
                  </span>{" "}
                  {eventDayAssignment.comment}
                </div>
              ) : null}
              <label className="mt-1.5 block text-[9px] text-gray-400">
                Day note
                <textarea
                  value={eventDayNote}
                  onChange={(e) => setEventDayNote(e.target.value)}
                  placeholder="What's happening on this day..."
                  rows={2}
                  className="mt-0.5 w-full rounded border border-gray-300 bg-white px-1.5 py-1 text-xs text-gray-800 focus:border-pink-400 focus:outline-none"
                />
              </label>
              <label className="mt-1.5 block text-[9px] text-gray-400">
                External note (authorized property users)
                <textarea
                  value={eventExternalNote}
                  onChange={(e) => setEventExternalNote(e.target.value)}
                  placeholder="Information for authorized external users..."
                  rows={2}
                  className="mt-0.5 w-full rounded border border-gray-300 bg-white px-1.5 py-1 text-xs text-gray-800 focus:border-pink-400 focus:outline-none"
                />
              </label>
              {canViewInternalNotes ? (
                <label className="mt-1.5 block text-[9px] text-gray-400">
                  Internal note (staff only, never sent)
                  <textarea
                    value={eventInternalNote}
                    onChange={(e) => setEventInternalNote(e.target.value)}
                    placeholder="Pricing, client issues, reminders for the office..."
                    rows={2}
                    className="mt-0.5 w-full rounded border border-amber-200 bg-amber-50 px-1.5 py-1 text-xs text-gray-800 focus:border-amber-400 focus:outline-none"
                  />
                </label>
              ) : null}
              {p.requestNotes ? (
                <div className="mt-1 rounded bg-gray-50 px-1.5 py-1 text-[10px] text-gray-600">
                  <span className="font-medium text-gray-700">
                    From the property manager:
                  </span>{" "}
                  <span className="whitespace-pre-line">{p.requestNotes}</span>
                </div>
              ) : null}
              <div className="mt-1.5">
                <div className="flex items-center gap-1 text-[9px] text-gray-400">
                  Requested by
                  <InfoTip text="Gets one email once everyone on this day has clicked Confirm. Filled in when the client asks through the project portal." />
                </div>
                {eventRequesterOther ? (
                  <div className="mt-0.5 flex gap-1">
                    <input
                      value={eventRequesterName}
                      onChange={(e) => setEventRequesterName(e.target.value)}
                      placeholder="Name"
                      className="w-1/3 rounded border border-gray-300 bg-white px-1.5 py-1 text-xs text-gray-800 focus:border-pink-400 focus:outline-none"
                    />
                    <input
                      type="email"
                      value={eventRequesterEmail}
                      onChange={(e) => setEventRequesterEmail(e.target.value)}
                      placeholder="Email"
                      className="min-w-0 flex-1 rounded border border-gray-300 bg-white px-1.5 py-1 text-xs text-gray-800 focus:border-pink-400 focus:outline-none"
                    />
                    <button
                      type="button"
                      onClick={() => {
                        setEventRequesterOther(false);
                        setEventRequesterEmail("");
                        setEventRequesterName("");
                      }}
                      className="text-[10px] text-gray-500 hover:text-gray-700"
                    >
                      List
                    </button>
                  </div>
                ) : (
                  <SearchableSelect
                    value={eventRequesterEmail}
                    onChange={(v) => {
                      if (v === "__other") {
                        setEventRequesterOther(true);
                        setEventRequesterEmail("");
                        setEventRequesterName("");
                        return;
                      }
                      const picked = p.requesterOptions.find(
                        (o) => o.email === v,
                      );
                      setEventRequesterEmail(v);
                      setEventRequesterName(
                        picked?.name ??
                          (v === eventRequesterEmail ? eventRequesterName : ""),
                      );
                    }}
                    options={[
                      ...p.requesterOptions.map((o) => ({
                        value: o.email,
                        label:
                          o.name === o.email
                            ? o.email
                            : `${o.name} (${o.email})`,
                      })),
                      ...(eventRequesterEmail &&
                      !p.requesterOptions.some(
                        (o) => o.email === eventRequesterEmail,
                      )
                        ? [
                            {
                              value: eventRequesterEmail,
                              label: eventRequesterName
                                ? `${eventRequesterName} (${eventRequesterEmail})`
                                : eventRequesterEmail,
                            },
                          ]
                        : []),
                      { value: "__other", label: "Someone else..." },
                    ]}
                    allLabel="Nobody"
                    placeholder="Nobody"
                    className="mt-0.5"
                  />
                )}
                {eventDayAssignment && canSetSubPay ? (
                  <NextDayToggle
                    key={`nd-${eventDayAssignment.id}`}
                    dayAssignmentId={eventDayAssignment.id}
                    on={!!eventDayAssignment.nextDayUpcharge}
                    pct={nextDayPct}
                    onChanged={(on) =>
                      setDayAssignments((prev) =>
                        prev.map((a) =>
                          a.id === eventDayAssignment.id
                            ? { ...a, nextDayUpcharge: on }
                            : a,
                        ),
                      )
                    }
                  />
                ) : null}
                {eventDayAssignment && canSetSubPay ? (
                  <RequestToChangeOrder
                    key={eventDayAssignment.id}
                    dayAssignmentId={eventDayAssignment.id}
                    requestNotes={eventDayAssignment.comment}
                    requesterName={eventDayAssignment.requesterName}
                    requesterEmail={eventDayAssignment.requesterEmail}
                    nextDay={!!eventDayAssignment.nextDayUpcharge}
                    nextDayPct={nextDayPct}
                  />
                ) : null}
              </div>
            </div>

            <div className="mt-3 border-t border-gray-100 pt-2.5">
              <label className="block text-[10px] font-medium text-gray-500">
                Workers scheduled this day
              </label>
              {eventSplitOptions.length > 1 ? (
                <p className="mt-0.5 text-[9px] text-gray-400">
                  {eventSplitOptions.length} scopes on this day - tag each
                  worker with which one they&apos;re covering.
                </p>
              ) : null}
              {dayWorkers.length > 0 ? (
                <ul className="mt-1 space-y-1">
                  {dayWorkers.map((w) => {
                    const worker = w.employeeId
                      ? employees.find((e) => e.id === w.employeeId)
                      : contractors.find((c) => c.id === w.contractorId);
                    const assignedId =
                      eventSplitGroup === "POST_CONSTRUCTION"
                        ? w.assignedSovItemId
                        : eventSplitGroup === "JANITORIAL_TURNOVER_REQUESTS"
                          ? w.assignedScopeItem
                          : null;
                    const assignedLabel =
                      eventSplitOptions.find((o) => o.id === assignedId)
                        ?.label ?? null;
                    return (
                      <li
                        key={w.id}
                        className="flex items-center justify-between gap-1.5 rounded border border-gray-200 bg-gray-50 px-1.5 py-1 text-[11px] text-gray-700"
                      >
                        <span className="flex min-w-0 items-center gap-1.5 truncate">
                          <span className="truncate">
                            {worker?.displayName ?? "Unknown worker"}
                          </span>
                          <AnswerMark
                            status={answers[answerUid.worker(w.id)]}
                          />
                          {worker && !worker.email ? (
                            <span
                              className="shrink-0 text-gray-400"
                              title="No email on file - didn't get a schedule invite"
                            >
                              (no email)
                            </span>
                          ) : null}
                        </span>
                        <span className="flex shrink-0 items-center gap-1">
                          {eventSplitOptions.length > 1 ? (
                            <select
                              value={assignedId ?? ""}
                              onChange={(e) =>
                                handleEventReassignWorkerScope(
                                  w.id,
                                  eventSplitGroup,
                                  e.target.value || null,
                                )
                              }
                              disabled={reassigningWorkerId === w.id}
                              title="Which scope this worker is covering"
                              className="max-w-[100px] rounded border border-gray-300 bg-white px-1 py-0.5 text-[9px] text-gray-700 focus:border-pink-400 focus:outline-none"
                            >
                              <option value="">- unassigned -</option>
                              {eventSplitOptions.map((o) => (
                                <option key={o.id} value={o.id}>
                                  {o.label}
                                </option>
                              ))}
                            </select>
                          ) : assignedLabel ? (
                            <span className="truncate rounded-full bg-pink-100 px-1.5 py-0.5 text-[9px] font-medium text-pink-700">
                              {assignedLabel}
                            </span>
                          ) : null}
                          <button
                            type="button"
                            onClick={() => handleEventDeleteWorker(w.id)}
                            disabled={deletingEventWorkerId === w.id}
                            className="shrink-0 text-gray-400 hover:text-red-500 disabled:opacity-40"
                          >
                            ×
                          </button>
                        </span>
                      </li>
                    );
                  })}
                </ul>
              ) : (
                <p className="mt-1 text-[10px] text-gray-400">
                  None scheduled yet.
                </p>
              )}

              {siblingUnitIds.length > 0 ? (
                <div className="mt-1.5">
                  <button
                    type="button"
                    onClick={() => void handleApplyCrewToBuilding(k, p.id)}
                    disabled={
                      applyingCrewToBuilding ||
                      (dayWorkers.length === 0 && !hasSupervisorThisDay)
                    }
                    title={
                      dayWorkers.length === 0 && !hasSupervisorThisDay
                        ? "Add a supervisor or crew to this unit first"
                        : undefined
                    }
                    className="rounded border border-pink-300 px-2 py-1 text-[10px] font-medium text-pink-700 hover:bg-pink-50 disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    {applyingCrewToBuilding
                      ? "Applying…"
                      : `Apply crew to ${siblingUnitIds.length} other unit${siblingUnitIds.length === 1 ? "" : "s"} in ${p.buildingName ?? "this building"} today`}
                  </button>
                  {applyCrewResult ? (
                    <p
                      className={`mt-1 text-[10px] ${applyCrewResult.ok ? "text-emerald-600" : "text-red-500"}`}
                    >
                      {applyCrewResult.msg}
                    </p>
                  ) : null}
                </div>
              ) : null}

              <div className="mt-1.5 flex gap-1">
                <button
                  type="button"
                  onClick={() => {
                    setEventWorkerType("employee");
                    setEventWorkerQuery("");
                    setEventWorkerId("");
                    setEventWorkerWarning(null);
                  }}
                  className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${
                    eventWorkerType === "employee"
                      ? "bg-gray-700 text-white"
                      : "border border-gray-300 text-gray-600 hover:border-gray-400"
                  }`}
                >
                  Employee
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setEventWorkerType("contractor");
                    setEventWorkerQuery("");
                    setEventWorkerId("");
                    setEventWorkerWarning(null);
                  }}
                  className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${
                    eventWorkerType === "contractor"
                      ? "bg-gray-700 text-white"
                      : "border border-gray-300 text-gray-600 hover:border-gray-400"
                  }`}
                >
                  Contractor
                </button>
              </div>

              {eventSplitOptions.length > 1 ? (
                <select
                  value={eventWorkerScopePick}
                  onChange={(e) => setEventWorkerScopePick(e.target.value)}
                  className="mt-1.5 w-full rounded border border-gray-300 bg-white px-1.5 py-1 text-xs text-gray-900 focus:border-pink-400 focus:outline-none"
                >
                  <option value="">Covering which scope?</option>
                  {eventSplitOptions.map((o) => (
                    <option key={o.id} value={o.id}>
                      {o.label}
                    </option>
                  ))}
                </select>
              ) : null}

              <div className="relative mt-1.5">
                <div className="flex gap-1.5">
                  <input
                    ref={eventWorkerInputRef}
                    type="text"
                    value={
                      eventWorkerId
                        ? (workerOptions.find((w) => w.id === eventWorkerId)
                            ?.displayName ?? "")
                        : eventWorkerQuery
                    }
                    onChange={(e) => {
                      setEventWorkerQuery(e.target.value);
                      setEventWorkerId("");
                      setEventWorkerWarning(null);
                    }}
                    placeholder={
                      eventWorkerType === "employee"
                        ? "Search workers..."
                        : "Search contractors..."
                    }
                    className="w-full rounded border border-gray-300 bg-white px-1.5 py-1 text-xs text-gray-900 placeholder-gray-400 focus:border-pink-400 focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => handleEventAddWorker(k, p.id)}
                    disabled={eventAddingWorker}
                    className="shrink-0 rounded bg-gray-700 px-2 py-1 text-[10px] font-medium text-white hover:bg-gray-600 disabled:opacity-50"
                  >
                    {eventAddingWorker ? "Adding…" : "Add"}
                  </button>
                </div>
                {eventWorkerQuery && !eventWorkerId ? (
                  <div
                    ref={eventWorkerMenuRef}
                    style={eventWorkerMenuStyle}
                    className="overflow-auto rounded border border-gray-200 bg-white shadow-lg"
                  >
                    {filteredWorkerOptions.slice(0, 8).map((w) => (
                      <button
                        key={w.id}
                        type="button"
                        onClick={() => {
                          setEventWorkerId(w.id);
                          setEventWorkerQuery(w.displayName);
                          setEventWorkerWarning(null);
                        }}
                        className="block w-full truncate px-1.5 py-1 text-left text-[11px] text-gray-700 hover:bg-pink-50"
                      >
                        {w.displayName}
                        {!w.email ? (
                          <span className="text-gray-400"> (no email)</span>
                        ) : null}
                      </button>
                    ))}
                    {filteredWorkerOptions.length === 0 ? (
                      <div className="px-1.5 py-1 text-[11px] text-gray-400">
                        No matches
                      </div>
                    ) : null}
                  </div>
                ) : null}
              </div>

              {eventWorkerWarning ? (
                <div className="mt-1.5 rounded border border-amber-300 bg-amber-50 p-1.5 text-[10px] text-amber-800">
                  <p>⚠ {eventWorkerWarning}</p>
                  <button
                    type="button"
                    onClick={() => handleEventAddWorker(k, p.id, true)}
                    className="mt-1 font-semibold underline hover:no-underline"
                  >
                    Add anyway
                  </button>
                </div>
              ) : null}
              {eventWorkerError ? (
                <p className="mt-1 text-[10px] text-red-500">
                  {eventWorkerError}
                </p>
              ) : null}
            </div>
          </fieldset>

          <div className="sticky -bottom-4 -mx-4 mt-3 border-t border-gray-100 bg-white px-4 py-2">
            {eventError || eventDayError ? (
              <p className="mb-1 text-[10px] text-red-500">
                {eventError || eventDayError}
              </p>
            ) : null}
            {canAssign ? (
              <button
                type="button"
                onClick={() => void handleEventCardSave(k, p)}
                disabled={eventSaving || eventDaySaving}
                className="w-full rounded bg-pink-600 px-2 py-1.5 text-[11px] font-medium text-white hover:bg-pink-500 disabled:opacity-50"
              >
                {eventSaving || eventDaySaving ? "Saving…" : "Save"}
              </button>
            ) : (
              <p className="text-center text-[10px] text-gray-500">
                View only. An Admin, Project Manager, Business Manager or Sales
                can change who&apos;s on this day.
              </p>
            )}
          </div>
        </div>
      </div>,
      document.body,
    );
  }

  // Local overrides so assigning a supervisor from a day shows up right
  // away, without waiting on a full server round-trip / router.refresh().
  const [supervisorOverrides, setSupervisorOverrides] = useState<
    Record<string, string | null>
  >({});

  function currentSupervisorId(p: ScheduleProject): string {
    return (
      (p.id in supervisorOverrides
        ? supervisorOverrides[p.id]
        : p.supervisorUserId) ?? ""
    );
  }

  // Same override pattern as supervisorOverrides above, scoped to change
  // orders — lets CoDayPopover's "needs a supervisor" alert disappear the
  // moment coverage is saved, instead of waiting on a full page refresh.
  const [coSupervisorOverrides, setCoSupervisorOverrides] = useState<
    Record<string, string | null>
  >({});

  function currentCoSupervisorId(co: ScheduleChangeOrder): string {
    return (
      (co.id in coSupervisorOverrides
        ? coSupervisorOverrides[co.id]
        : co.supervisorUserId) ?? ""
    );
  }

  const matrix = useMemo(() => monthMatrix(cursor), [cursor]);

  const presentGroups = useMemo(() => {
    const seen = new Set<CalendarSegmentGroup>();
    for (const p of projects) seen.add(calendarSegmentGroup(p.segment));
    return Array.from(seen);
  }, [projects]);

  // Day cells are driven by actual logged work (workDayKeys), not the
  // project's full start/end span — a two-week project isn't worked every
  // day, so it shouldn't claim every day on the calendar.
  const projectsByDay = useMemo(() => {
    const map = new Map<string, ScheduleProject[]>();
    for (const p of projects) {
      for (const k of p.workDayKeys) {
        const list = map.get(k) ?? [];
        list.push(p);
        map.set(k, list);
      }
    }
    return map;
  }, [projects]);

  const changeOrdersByDay = useMemo(() => {
    const map = new Map<string, ScheduleChangeOrder[]>();
    for (const co of changeOrders) {
      for (const k of co.workDayKeys) {
        const list = map.get(k) ?? [];
        list.push(co);
        map.set(k, list);
      }
    }
    return map;
  }, [changeOrders]);

  const sovRequestsByDay = useMemo(() => {
    const map = new Map<string, ScheduleSovRequest[]>();
    for (const r of sovRequestRows) {
      for (const k of r.workDayKeys) {
        const list = map.get(k) ?? [];
        list.push(r);
        map.set(k, list);
      }
    }
    return map;
  }, [sovRequestRows]);

  // A project's declared start/end date, on a day not otherwise covered by
  // logged work or a planned day-assignment, resolved to either a loud
  // "needs a supervisor" alert or a quiet "not otherwise scheduled" marker —
  // see computeProjectSpanMarkersByDay's own doc comment for why this is one
  // computation instead of two. Split into the two chip types below by
  // `kind`, purely so the render code and legend conditions below don't need
  // to change shape.
  // Jobs and days with a sub who runs jobs without a supervisor on them
  // (Contractor.runsWithoutSupervisor) never get a "needs a supervisor"
  // alert, the sub is in charge on site.
  const projectSoloCoverage = useMemo(() => {
    const soloIds = new Set(
      contractors.filter((c) => c.runsSolo).map((c) => c.id),
    );
    return soloSubCoverage(
      [
        ...workerAssignments.map((a) => ({
          ownerId: a.projectId,
          dateKey: a.dateKey,
          contractorId: a.contractorId,
        })),
        ...dayAssignments.map((a) => ({
          ownerId: a.projectId,
          dateKey: a.dateKey,
          contractorId: a.supervisorContractorId,
        })),
      ],
      soloIds,
    );
  }, [contractors, workerAssignments, dayAssignments]);
  const coSoloCoverage = useMemo(() => {
    const soloIds = new Set(
      contractors.filter((c) => c.runsSolo).map((c) => c.id),
    );
    return soloSubCoverage(
      [
        ...coWorkerAssignments.map((a) => ({
          ownerId: a.changeOrderId,
          dateKey: a.dateKey,
          contractorId: a.contractorId,
        })),
        ...coDayAssignments.map((a) => ({
          ownerId: a.changeOrderId,
          dateKey: a.dateKey,
          contractorId: a.supervisorContractorId,
        })),
      ],
      soloIds,
    );
  }, [contractors, coWorkerAssignments, coDayAssignments]);

  // A day removed for a real reason already shows as its grayed-out chip,
  // so the project's own start/end marker is dropped there instead of
  // drawing the same day a second time as a "needs supervisor" alert.
  const projectSpanMarkersByDay = useMemo(() => {
    const markers = computeProjectSpanMarkersByDay(
      projects,
      dayAssignments,
      supervisorOverrides,
      projectSoloCoverage.ownerIds,
    );
    const projectRemovals = dayRemovals.filter((r) => !r.changeOrderId);
    if (projectRemovals.length === 0) return markers;
    const removed = new Set(
      projectRemovals.map((r) => `${r.projectId}|${r.dateKey}`),
    );
    for (const [k, list] of markers) {
      const kept = list.filter((e) => !removed.has(`${e.project.id}|${k}`));
      if (kept.length === 0) markers.delete(k);
      else if (kept.length !== list.length) markers.set(k, kept);
    }
    return markers;
  }, [
    projects,
    dayAssignments,
    supervisorOverrides,
    projectSoloCoverage,
    dayRemovals,
  ]);
  const hasNeedsSupervisorMarkers = useMemo(
    () =>
      Array.from(projectSpanMarkersByDay.values()).some((list) =>
        list.some((e) => e.kind === "needsSupervisor"),
      ),
    [projectSpanMarkersByDay],
  );

  // Same alert as projectSpanMarkersByDay's "needsSupervisor" kind above, but for change orders — a CO
  // with a start (or end) date, no logged labor, and no supervisor of its
  // own (ChangeOrderDayAssignment / supervisorUserId) yet, past or future.
  // Anchored to the CO's own scheduledDateKey/scheduledEndDateKey since
  // there's no other marker to place it by until one's assigned.
  const coNeedsSupervisorByDay = useMemo(() => {
    const plannedDayPairs = new Set(
      coDayAssignments.map((a) => `${a.changeOrderId}:${a.dateKey}`),
    );
    const map = new Map<
      string,
      { co: ScheduleChangeOrder; role: "start" | "end" }[]
    >();
    for (const co of changeOrders) {
      const supervisorId = currentCoSupervisorId(co);
      if (supervisorId) continue;
      if (coSoloCoverage.ownerIds.has(co.id)) continue;
      if (Object.keys(co.laborByDay).length > 0) continue;
      if (coIsComplete(co.status)) continue;
      if (!co.scheduledDateKey) continue;
      const occurrences: { k: string; role: "start" | "end" }[] =
        co.scheduledEndDateKey
          ? [
              { k: co.scheduledDateKey, role: "start" },
              { k: co.scheduledEndDateKey, role: "end" },
            ]
          : [{ k: co.scheduledDateKey, role: "start" }];
      for (const { k, role } of occurrences) {
        if (plannedDayPairs.has(`${co.id}:${k}`)) continue;
        const list = map.get(k) ?? [];
        list.push({ co, role });
        map.set(k, list);
      }
    }
    return map;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [changeOrders, coDayAssignments, coSupervisorOverrides, coSoloCoverage]);

  const plannedByDay = useMemo(() => {
    const map = new Map<string, ScheduleDayAssignment[]>();
    for (const a of dayAssignments) {
      const list = map.get(a.dateKey) ?? [];
      list.push(a);
      map.set(a.dateKey, list);
    }
    return map;
  }, [dayAssignments]);

  // Which supervisor covers a project on a given day, for the supervisor
  // filter — prefers that day's specific planned assignment, falling back to
  // the project's overall supervisor when no day-level assignment exists.
  function projectSupervisorOnDay(projectId: string, k: string): string {
    const dayAssignment = (plannedByDay.get(k) ?? []).find(
      (a) => a.projectId === projectId,
    );
    if (dayAssignment) return dayAssignment.supervisorUserId ?? "";
    const project = projectById.get(projectId);
    return project ? currentSupervisorId(project) : "";
  }

  function prevMonth() {
    setCursor(
      (c) => new Date(Date.UTC(c.getUTCFullYear(), c.getUTCMonth() - 1, 1)),
    );
  }
  function nextMonth() {
    setCursor(
      (c) => new Date(Date.UTC(c.getUTCFullYear(), c.getUTCMonth() + 1, 1)),
    );
  }

  const sameMonth = (a: Date, b: Date) =>
    a.getUTCMonth() === b.getUTCMonth() &&
    a.getUTCFullYear() === b.getUTCFullYear();
  const todayKey = dayKey(todayDate);

  const calendarNav = (
    <div className="flex flex-wrap items-center gap-3">
      <div className="flex items-center gap-1">
        <button
          type="button"
          onClick={prevMonth}
          aria-label="Previous month"
          className="flex h-7 w-7 items-center justify-center rounded text-gray-400 transition-colors hover:bg-gray-100 hover:text-gray-800"
        >
          <svg
            xmlns="http://www.w3.org/2000/svg"
            className="h-4 w-4"
            fill="none"
            viewBox="0 0 24 24"
            stroke="currentColor"
            strokeWidth={2}
          >
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              d="M15 19l-7-7 7-7"
            />
          </svg>
        </button>
        <span className="min-w-[120px] text-center text-sm font-semibold text-gray-800">
          {monthLabel(cursor)}
        </span>
        <button
          type="button"
          onClick={nextMonth}
          aria-label="Next month"
          className="flex h-7 w-7 items-center justify-center rounded text-gray-400 transition-colors hover:bg-gray-100 hover:text-gray-800"
        >
          <svg
            xmlns="http://www.w3.org/2000/svg"
            className="h-4 w-4"
            fill="none"
            viewBox="0 0 24 24"
            stroke="currentColor"
            strokeWidth={2}
          >
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              d="M9 5l7 7-7 7"
            />
          </svg>
        </button>
      </div>
      <div className="relative" ref={filterRef}>
        <button
          type="button"
          onClick={() => setFilterOpen((v) => !v)}
          aria-label="Filter calendar"
          className={`flex h-8 w-8 items-center justify-center rounded border transition-colors ${
            filtersActive
              ? "border-pink-300 bg-pink-50 text-pink-600"
              : "border-gray-200 bg-white text-gray-500 hover:border-gray-300"
          }`}
        >
          <svg
            xmlns="http://www.w3.org/2000/svg"
            className="h-4 w-4"
            fill="none"
            viewBox="0 0 24 24"
            stroke="currentColor"
            strokeWidth={2}
          >
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              d="M3 4.5h18M6.75 12h10.5M10.5 19.5h3"
            />
          </svg>
        </button>
        {filterOpen ? (
          <div className="absolute right-0 z-20 mt-2 w-60 rounded-lg border border-gray-200 bg-white p-3 shadow-lg">
            {canFilterBySupervisor ? (
              <div>
                <p className="text-[10px] font-semibold uppercase tracking-wide text-gray-400">
                  Supervisor
                </p>
                <div className="mt-1.5 max-h-36 space-y-1 overflow-y-auto">
                  <label className="flex items-center gap-2 text-xs text-gray-700">
                    <input
                      type="radio"
                      name="supervisor-filter"
                      checked={selectedSupervisorId === ""}
                      onChange={() => setSelectedSupervisorId("")}
                      className="h-3.5 w-3.5 border-gray-300 text-pink-600 focus:ring-pink-400"
                    />
                    All supervisors
                  </label>
                  {supervisors.map((s) => (
                    <label
                      key={s.id}
                      className="flex items-center gap-2 text-xs text-gray-700"
                    >
                      <input
                        type="radio"
                        name="supervisor-filter"
                        checked={selectedSupervisorId === s.id}
                        onChange={() => setSelectedSupervisorId(s.id)}
                        className="h-3.5 w-3.5 border-gray-300 text-pink-600 focus:ring-pink-400"
                      />
                      {s.displayName}
                    </label>
                  ))}
                </div>
                <div className="my-3 border-t border-gray-100" />
              </div>
            ) : null}

            <p className="text-[10px] font-semibold uppercase tracking-wide text-gray-400">
              Project type
            </p>
            <div className="mt-1.5 space-y-1">
              {PROJECT_TYPE_FILTER_OPTIONS.map((opt) => (
                <label
                  key={opt.value}
                  className="flex items-center gap-2 text-xs text-gray-700"
                >
                  <input
                    type="checkbox"
                    checked={selectedTypes.has(opt.value)}
                    onChange={() => toggleType(opt.value)}
                    className="h-3.5 w-3.5 rounded border-gray-300 text-pink-600 focus:ring-pink-400"
                  />
                  <span
                    className={`h-2.5 w-2.5 shrink-0 rounded-sm ${opt.swatch}`}
                  />
                  {opt.label}
                </label>
              ))}
            </div>

            {filtersActive ? (
              <button
                type="button"
                onClick={() => {
                  setSelectedSupervisorId("");
                  setSelectedTypes(new Set(ALL_PROJECT_TYPE_FILTERS));
                }}
                className="mt-3 w-full rounded border border-gray-200 py-1 text-[11px] font-medium text-gray-500 hover:bg-gray-50"
              >
                Clear filters
              </button>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  );

  // Which rows of the "How to read this" key below have anything to show —
  // each row only appears once its own state actually exists somewhere on
  // the visible calendar, same rule every individual legend entry already
  // followed; grouped here so the three rows (Type / Status / Icons) and
  // the overall show/hide can share one source of truth instead of each
  // re-deriving its own condition inline.
  const legendShowsOverdue =
    dayAssignments.some((a) => a.dateKey < todayKey) ||
    coDayAssignments.some((a) => a.dateKey < todayKey);
  const legendShowsNeedsSupervisor =
    hasNeedsSupervisorMarkers || coNeedsSupervisorByDay.size > 0;
  const legendShowsNoSupervisorPlanned = dayAssignments.some(
    (a) =>
      !a.supervisorUserId &&
      !a.projectManagerUserId &&
      !a.supervisorContractorId &&
      !projectSoloCoverage.dayPairs.has(`${a.projectId}:${a.dateKey}`),
  );
  const legendShowsType =
    presentGroups.length > 0 ||
    changeOrders.length > 0 ||
    sovRequestRows.length > 0;
  const legendShowsStatus =
    presentGroups.length > 0 ||
    dayAssignments.length > 0 ||
    legendShowsOverdue ||
    legendShowsNeedsSupervisor ||
    legendShowsNoSupervisorPlanned;
  const legendShowsIcons = presentGroups.length > 0;
  const legendShowsGroupingTip = presentGroups.includes(
    "JANITORIAL_TURNOVER_REQUESTS",
  );
  const showLegend =
    legendShowsType ||
    legendShowsStatus ||
    legendShowsIcons ||
    legendShowsGroupingTip;

  const dayRemovalsByKey = useMemo(() => {
    const map = new Map<string, ScheduleDayRemovalRow[]>();
    for (const r of dayRemovals)
      map.set(r.dateKey, [...(map.get(r.dateKey) ?? []), r]);
    return map;
  }, [dayRemovals]);

  // Every visible day's chip lists, worked out before drawing any cell so
  // a project on back-to-back days can be drawn as one bar (see
  // laneSegmentsByDay below).
  function computeDayLists(k: string) {
    let dayProjects = projectsByDay.get(k) ?? [];
    let dayPlannedRaw = plannedByDay.get(k) ?? [];
    let dayChangeOrders = changeOrdersByDay.get(k) ?? [];
    let daySovRequests = sovRequestsByDay.get(k) ?? [];
    const daySpanMarkers = projectSpanMarkersByDay.get(k) ?? [];
    // Unassigned by definition, so a supervisor filter can never
    // match one — hide rather than show under the wrong supervisor.
    // A voided job needs no supervisor: its start/end markers are drawn as
    // plain (gray) span endpoints instead.
    let dayNeedsSupervisor = selectedSupervisorId
      ? []
      : daySpanMarkers.filter(
          (e) => e.kind === "needsSupervisor" && !e.project.voidReason,
        );
    let dayCoNeedsSupervisor = (
      selectedSupervisorId ? [] : (coNeedsSupervisorByDay.get(k) ?? [])
    ).filter((x) => !projectById.get(x.co.projectId)?.voidReason);
    let dayProjectSpanEndpoints = daySpanMarkers
      .filter(
        (e) =>
          e.kind === "spanEndpoint" ||
          (e.kind === "needsSupervisor" && e.project.voidReason),
      )
      .map((e) => ({ ...e, kind: "spanEndpoint" as const }));

    if (selectedSupervisorId) {
      dayProjects = dayProjects.filter(
        (p) => projectSupervisorOnDay(p.id, k) === selectedSupervisorId,
      );
      dayPlannedRaw = dayPlannedRaw.filter(
        (a) => a.supervisorUserId === selectedSupervisorId,
      );
      dayChangeOrders = dayChangeOrders.filter(
        (co) =>
          projectSupervisorOnDay(co.projectId, k) === selectedSupervisorId,
      );
      daySovRequests = daySovRequests.filter(
        (r) => projectSupervisorOnDay(r.projectId, k) === selectedSupervisorId,
      );
      dayProjectSpanEndpoints = dayProjectSpanEndpoints.filter(
        (x) => projectSupervisorOnDay(x.project.id, k) === selectedSupervisorId,
      );
    }

    dayProjects = dayProjects.filter((p) =>
      selectedTypes.has(calendarSegmentGroup(p.segment)),
    );
    dayChangeOrders = selectedTypes.has("CO") ? dayChangeOrders : [];
    daySovRequests = selectedTypes.has("SOV") ? daySovRequests : [];
    dayPlannedRaw = dayPlannedRaw.filter((a) => {
      const project = projectById.get(a.projectId);
      return project
        ? selectedTypes.has(calendarSegmentGroup(project.segment))
        : false;
    });
    dayNeedsSupervisor = dayNeedsSupervisor.filter((x) =>
      selectedTypes.has(calendarSegmentGroup(x.project.segment)),
    );
    dayCoNeedsSupervisor = selectedTypes.has("CO") ? dayCoNeedsSupervisor : [];
    // Full set (turnover + everything else) — renderCoChip uses
    // this to still show the amber "needs a supervisor" warning
    // on a turnover CO even though it's nested under its unit
    // now, not floating separately (see the split below).
    const coNeedsSupervisorIds = new Set(
      dayCoNeedsSupervisor.map((x) => x.co.id),
    );
    // Any CO with a parent project stays nested under that
    // project's own chip (and, for turnover, that unit's building
    // dropdown) even while it needs a supervisor — same as any
    // other CO on that project — rather than popping out to float
    // separately just because it isn't staffed yet. Only a CO
    // whose project can't be resolved at all (see looseChangeOrders
    // below) keeps the standalone amber chip, since there's
    // nowhere to nest it under.
    dayCoNeedsSupervisor = dayCoNeedsSupervisor.filter(
      (x) => !projectById.has(x.co.projectId),
    );
    if (dayCoNeedsSupervisor.length > 0) {
      const flagged = new Set(dayCoNeedsSupervisor.map((x) => x.co.id));
      dayChangeOrders = dayChangeOrders.filter((co) => !flagged.has(co.id));
    }
    dayProjectSpanEndpoints = dayProjectSpanEndpoints.filter((x) =>
      selectedTypes.has(calendarSegmentGroup(x.project.segment)),
    );

    const confirmedProjectIds = new Set(dayProjects.map((p) => p.id));
    // Planned assignments are only shown when there's no confirmed
    // labor log yet for that project/day — once real work is
    // logged, the confirmed chip takes over.
    const dayPlanned = dayPlannedRaw
      .filter((a) => !confirmedProjectIds.has(a.projectId))
      .map((a) => ({ assignment: a, project: projectById.get(a.projectId) }))
      .filter(
        (
          x,
        ): x is {
          assignment: ScheduleDayAssignment;
          project: ScheduleProject;
        } => !!x.project,
      );

    // A project's change order(s) hang directly below that
    // project's own chip instead of sitting in a flat, unrelated
    // CO list, so the two read as one unit — a Post-Construction
    // project's CO with logged labor used to render as a totally
    // separate "loose" chip on the same day with no visual link
    // to that project's own confirmed/planned chip, same as a
    // turnover unit's CO always has. Only a CO whose project
    // can't be resolved at all falls back to the flat list, since
    // there's nothing to nest it under.
    const coByProjectId = new Map<string, ScheduleChangeOrder[]>();
    const looseChangeOrders: ScheduleChangeOrder[] = [];
    for (const co of dayChangeOrders) {
      const parent = projectById.get(co.projectId);
      if (parent) {
        const list = coByProjectId.get(co.projectId) ?? [];
        list.push(co);
        coByProjectId.set(co.projectId, list);
      } else {
        looseChangeOrders.push(co);
      }
    }
    // A project's own chip today comes from one of the four
    // buckets below — but a CO's scheduled day doesn't have to
    // land on a day its project is otherwise on the calendar
    // (e.g. extra work scheduled well after the base job already
    // finished). Without this, that CO would never get a home to
    // nest under and would just silently not render at all
    // (still named "...JanitorialUnits" below — predates this
    // covering every segment, not just turnover). Any such
    // orphaned project gets a minimal chip of its own instead,
    // purely so the CO always renders "under" it and the two
    // stay visually linked, same as everywhere else.
    const projectIdsWithOwnChipToday = new Set<string>([
      ...dayNeedsSupervisor.map(({ project }) => project.id),
      ...dayProjectSpanEndpoints.map(({ project }) => project.id),
      ...dayProjects.map((p) => p.id),
      ...dayPlanned.map(({ project }) => project.id),
    ]);
    const orphanedJanitorialUnits = Array.from(coByProjectId.keys())
      .filter((id) => !projectIdsWithOwnChipToday.has(id))
      .map((id) => projectById.get(id))
      .filter((p): p is ScheduleProject => !!p);

    // Same-building turnover units sharing this day, pulled out
    // of the four buckets above (not duplicated — each entry
    // still remembers which bucket/extras it came from) so they
    // can collapse into one expandable chip. Grouping happens
    // purely at render time; it doesn't change what's "planned"
    // vs. "confirmed" for any other logic on this day.
    const turnoverEntries: TurnoverEntry[] = [
      ...dayNeedsSupervisor
        .filter(({ project }) => isGroupableTurnoverProject(project))
        .map(({ project, role }) => ({
          kind: "needsSupervisor" as const,
          project,
          role,
        })),
      ...dayProjectSpanEndpoints
        .filter(({ project }) => isGroupableTurnoverProject(project))
        .map(({ project, role }) => ({
          kind: "spanEndpoint" as const,
          project,
          role,
        })),
      ...dayProjects
        .filter(isGroupableTurnoverProject)
        .map((project) => ({ kind: "confirmed" as const, project })),
      ...dayPlanned
        .filter(({ project }) => isGroupableTurnoverProject(project))
        .map(({ assignment, project }) => ({
          kind: "planned" as const,
          assignment,
          project,
        })),
      // Counts toward its building's group even though it has no
      // chip of its own today — see orphanedJanitorialUnits.
      ...orphanedJanitorialUnits
        .filter(isGroupableTurnoverProject)
        .map((project) => ({ kind: "coOnly" as const, project })),
    ];
    const turnoverEntriesByBuilding = new Map<string, TurnoverEntry[]>();
    for (const entry of turnoverEntries) {
      const buildingId = entry.project.buildingId!;
      const list = turnoverEntriesByBuilding.get(buildingId) ?? [];
      list.push(entry);
      turnoverEntriesByBuilding.set(buildingId, list);
    }
    // Collapsing one unit into "1 unit, click to expand" saves
    // nothing over just showing it, so only buildings with 2+
    // turnover entries this day actually group.
    const buildingGroups = Array.from(turnoverEntriesByBuilding.entries())
      .filter(([, entries]) => entries.length >= 2)
      .map(([buildingId, entries]) => ({
        buildingId,
        buildingName: entries[0]!.project.buildingName ?? "Building",
        entries,
      }))
      .sort((a, b) => a.buildingName.localeCompare(b.buildingName));
    const groupedBuildingIds = new Set(buildingGroups.map((g) => g.buildingId));
    const isGroupedOut = (p: ScheduleProject) =>
      !!p.buildingId && groupedBuildingIds.has(p.buildingId);
    const dayNeedsSupervisorUngrouped = dayNeedsSupervisor.filter(
      ({ project }) => !isGroupedOut(project),
    );
    const dayProjectSpanEndpointsUngrouped = dayProjectSpanEndpoints.filter(
      ({ project }) => !isGroupedOut(project),
    );
    const dayProjectsUngrouped = dayProjects.filter((p) => !isGroupedOut(p));
    const dayPlannedUngrouped = dayPlanned.filter(
      ({ project }) => !isGroupedOut(project),
    );
    const orphanedJanitorialUnitsUngrouped = orphanedJanitorialUnits.filter(
      (p) => !isGroupedOut(p),
    );
    return {
      dayCoNeedsSupervisor,
      coNeedsSupervisorIds,
      coByProjectId,
      looseChangeOrders,
      daySovRequests,
      buildingGroups,
      dayNeedsSupervisorUngrouped,
      dayProjectSpanEndpointsUngrouped,
      dayProjectsUngrouped,
      dayPlannedUngrouped,
      orphanedJanitorialUnitsUngrouped,
    };
  }
  const dayListsByKey = new Map(
    matrix
      .flat()
      .map((cell) => [dayKey(cell), computeDayLists(dayKey(cell))] as const),
  );

  // A project's chips on 2+ back-to-back days in the same week become one
  // bar, and so does a building's grouped turnover chip. Each bar gets rows
  // at the top of its days (an open building bar also gets one row per unit
  // line under it), reused once free, so every piece of a bar sits at the
  // same height across the week.
  const laneSegmentsByDay = new Map<string, (LaneSegment | null)[]>();
  function runsOf<T>(
    byDay: Map<string, T>[],
    from: number,
    to: number,
    minDays: number,
  ) {
    const runs: { start: number; end: number; id: string }[] = [];
    const ids = new Set(
      byDay.slice(from, to + 1).flatMap((m) => [...m.keys()]),
    );
    for (const id of ids) {
      let d = from;
      while (d <= to) {
        if (!byDay[d]!.has(id)) {
          d++;
          continue;
        }
        let end = d;
        while (end + 1 <= to && byDay[end + 1]!.has(id)) end++;
        if (end - d + 1 >= minDays) runs.push({ start: d, end, id });
        d = end + 1;
      }
    }
    return runs.sort(
      (a, b) =>
        a.start - b.start ||
        b.end - b.start - (a.end - a.start) ||
        a.id.localeCompare(b.id),
    );
  }
  // Whether a chip shows a ⚠ on day k. Mirrors the icons each render*Chip
  // draws: needs a supervisor, overdue (planned or span day passed with
  // nothing logged), planned with no one assigned, and a building group's
  // worst-unit severity (buildingGroupSeverity).
  function laneEntryWarns(e: LaneEntry, k: string): boolean {
    const overdue = k < todayKey;
    const unassigned = (a: ScheduleDayAssignment) =>
      !a.supervisorUserId &&
      !a.projectManagerUserId &&
      !a.supervisorContractorId;
    switch (e.kind) {
      case "needsSupervisor":
        return true;
      case "spanEndpoint":
        return overdue;
      case "planned":
        return (
          overdue ||
          (unassigned(e.assignment) &&
            !projectSoloCoverage.dayPairs.has(`${e.project.id}:${k}`))
        );
      case "changeOrder":
        return (
          dayListsByKey.get(k)!.coNeedsSupervisorIds.has(e.co.id) ||
          (overdue &&
            !e.co.laborByDay[k] &&
            coDayAssignments.some(
              (a) => a.dateKey === k && a.changeOrderId === e.co.id,
            ))
        );
      case "buildingGroup":
        return e.group.entries.some(
          (u) =>
            u.kind === "needsSupervisor" ||
            (u.kind === "planned" && (overdue || unassigned(u.assignment))),
        );
      default:
        return false;
    }
  }
  function laneSegment(
    entry: LaneEntry,
    d: number,
    run: { start: number; end: number },
    indent: number,
  ): LaneSegment {
    return {
      entry,
      continuesLeft: d > run.start,
      continuesRight: d < run.end,
      labelSpanDays: d === run.start ? run.end - run.start + 1 : 0,
      indent,
    };
  }
  for (const week of matrix) {
    const keys = week.map((cell) => dayKey(cell));
    const lastDay = keys.length - 1;
    // One chip per project per day: the first of its own chips that day.
    const projectChipsByDay = keys.map((k) => {
      const lists = dayListsByKey.get(k)!;
      const byProject = new Map<string, LaneEntry>();
      const add = (e: TurnoverEntry) => {
        if (!byProject.has(e.project.id)) byProject.set(e.project.id, e);
      };
      lists.dayNeedsSupervisorUngrouped.forEach(({ project, role }) =>
        add({ kind: "needsSupervisor", project, role }),
      );
      lists.dayProjectSpanEndpointsUngrouped.forEach(({ project, role }) =>
        add({ kind: "spanEndpoint", project, role }),
      );
      lists.dayProjectsUngrouped.forEach((project) =>
        add({ kind: "confirmed", project }),
      );
      lists.dayPlannedUngrouped.forEach(({ assignment, project }) =>
        add({ kind: "planned", assignment, project }),
      );
      // A day with only the project's change order still joins its bar; that
      // piece keeps the dashed "not otherwise scheduled" look.
      lists.orphanedJanitorialUnitsUngrouped.forEach((project) =>
        add({ kind: "coOnly", project }),
      );
      return byProject;
    });
    const groupsByDay = keys.map(
      (k) =>
        new Map(
          dayListsByKey
            .get(k)!
            .buildingGroups.map((g) => [g.buildingId, g] as const),
        ),
    );

    type Put = (row: number, d: number, seg: LaneSegment) => void;
    type Block = {
      start: number;
      end: number;
      height: number;
      fill: (row: number, put: Put) => void;
    };
    // Stacks blocks into the lowest rows free across all of their days.
    function pack(blocks: Block[]) {
      const taken = new Set<string>();
      const placed: { block: Block; row: number }[] = [];
      let height = 0;
      const sorted = [...blocks].sort(
        (a, b) => a.start - b.start || b.end - b.start - (a.end - a.start),
      );
      for (const block of sorted) {
        const fits = (r: number) => {
          for (let h = 0; h < block.height; h++) {
            for (let d = block.start; d <= block.end; d++)
              if (taken.has(`${r + h}:${d}`)) return false;
          }
          return true;
        };
        let row = 0;
        while (!fits(row)) row++;
        for (let h = 0; h < block.height; h++) {
          for (let d = block.start; d <= block.end; d++)
            taken.add(`${row + h}:${d}`);
        }
        placed.push({ block, row });
        height = Math.max(height, row + block.height);
      }
      return { placed, height };
    }
    // A chip line plus its change orders in the rows right below it. The
    // rows are reserved on every day of the line, blank where there's no
    // CO that day, so the next group never shifts up under this one.
    function withChangeOrders(
      line: Block,
      projectId: string,
      indent: number,
    ): Block {
      const cosByDay = keys.map((k, d) =>
        d < line.start || d > line.end
          ? new Map<string, ScheduleChangeOrder>()
          : new Map(
              (dayListsByKey.get(k)!.coByProjectId.get(projectId) ?? []).map(
                (co) => [co.id, co] as const,
              ),
            ),
      );
      const cos = pack(
        runsOf(cosByDay, line.start, line.end, 1).map((coRun) => ({
          start: coRun.start,
          end: coRun.end,
          height: 1,
          fill: (row: number, put: Put) => {
            for (let d = coRun.start; d <= coRun.end; d++) {
              put(
                row,
                d,
                laneSegment(
                  { kind: "changeOrder", co: cosByDay[d]!.get(coRun.id)! },
                  d,
                  coRun,
                  indent + 12,
                ),
              );
            }
          },
        })),
      );
      return {
        start: line.start,
        end: line.end,
        height: 1 + cos.height,
        fill: (row, put) => {
          line.fill(row, put);
          for (const c of cos.placed) c.block.fill(row + 1 + c.row, put);
        },
      };
    }

    const blocks: Block[] = [];
    for (const run of runsOf(projectChipsByDay, 0, lastDay, 2)) {
      const line: Block = {
        start: run.start,
        end: run.end,
        height: 1,
        fill: (row, put) => {
          for (let d = run.start; d <= run.end; d++)
            put(
              row,
              d,
              laneSegment(projectChipsByDay[d]!.get(run.id)!, d, run, 0),
            );
        },
      };
      blocks.push(withChangeOrders(line, run.id, 0));
    }
    for (const run of runsOf(groupsByDay, 0, lastDay, 2)) {
      const runKeys = keys.slice(run.start, run.end + 1);
      const expanded = runKeys.some((k) =>
        expandedBuildingGroups.has(`${k}:${run.id}`),
      );
      const unitsByDay = keys.map((_, d) => {
        const byProject = new Map<string, TurnoverEntry>();
        for (const e of groupsByDay[d]!.get(run.id)?.entries ?? []) {
          if (!byProject.has(e.project.id)) byProject.set(e.project.id, e);
        }
        return byProject;
      });
      const unitCount = new Set(unitsByDay.flatMap((m) => [...m.keys()])).size;
      // Unit lines under an open bar: a unit on back-to-back days as its own
      // bar, a one-day unit as a plain chip, each with its COs right below.
      const units = pack(
        expanded
          ? runsOf(unitsByDay, run.start, run.end, 1).map((unitRun) =>
              withChangeOrders(
                {
                  start: unitRun.start,
                  end: unitRun.end,
                  height: 1,
                  fill: (row, put) => {
                    for (let d = unitRun.start; d <= unitRun.end; d++) {
                      put(
                        row,
                        d,
                        laneSegment(
                          unitsByDay[d]!.get(unitRun.id)!,
                          d,
                          unitRun,
                          12,
                        ),
                      );
                    }
                  },
                },
                unitRun.id,
                12,
              ),
            )
          : [],
      );
      blocks.push({
        start: run.start,
        end: run.end,
        height: 1 + units.height,
        fill: (row, put) => {
          for (let d = run.start; d <= run.end; d++) {
            const group = groupsByDay[d]!.get(run.id)!;
            put(
              row,
              d,
              laneSegment(
                { kind: "buildingGroup", group, runKeys, unitCount, expanded },
                d,
                run,
                0,
              ),
            );
          }
          for (const u of units.placed) u.block.fill(row + 1 + u.row, put);
        },
      });
    }

    const rowsByDay = keys.map(() => [] as (LaneSegment | null)[]);
    const put: Put = (row, d, seg) => {
      rowsByDay[d]![row] = seg;
    };
    for (const { block, row } of pack(blocks).placed) {
      for (let d = block.start; d <= block.end; d++) {
        const rows = rowsByDay[d]!;
        while (rows.length < row + block.height) rows.push(null);
      }
      block.fill(row, put);
    }
    // Warnings stay per day: a later day with its own ⚠ shows it in its
    // piece of the bar, so the title stops short of that day.
    rowsByDay.forEach((rows, d) =>
      rows.forEach((seg, row) => {
        if (!seg || seg.labelSpanDays < 2) return;
        for (let j = 1; j < seg.labelSpanDays; j++) {
          const later = rowsByDay[d + j]![row];
          if (later && laneEntryWarns(later.entry, keys[d + j]!)) {
            seg.labelSpanDays = j;
            break;
          }
        }
      }),
    );
    keys.forEach((k, d) => laneSegmentsByDay.set(k, rowsByDay[d]!));
  }

  return (
    <div className="space-y-6">
      <CollapsibleSection title="Calendar" headerExtra={calendarNav}>
        {dragError ? (
          <div className="mb-2 flex items-center justify-between gap-2 rounded border border-red-300 bg-red-50 px-2.5 py-1.5 text-xs text-red-600">
            <span>{dragError}</span>
            <button
              type="button"
              onClick={() => setDragError(null)}
              className="shrink-0 font-semibold hover:underline"
            >
              Dismiss
            </button>
          </div>
        ) : null}
        <div className="overflow-x-auto">
          <div className="min-w-[720px]">
            <div className="grid grid-cols-7 gap-px rounded-lg border border-gray-200 bg-gray-200 text-center text-[10px] font-medium uppercase text-gray-500">
              {WEEKDAYS.map((d) => (
                <div key={d} className="bg-gray-50 py-2">
                  {d}
                </div>
              ))}
            </div>
            <div className="grid grid-cols-7 gap-px border border-t-0 border-gray-200 bg-gray-200">
              {matrix.flat().map((cell, i) => {
                const k = dayKey(cell);
                const inMonth = sameMonth(cell, cursor);
                const isToday = k === todayKey;
                const isFutureOrToday = k >= todayKey;
                const holiday = holidayOn(k);
                // The grid sits in an overflow-x-auto wrapper, which per the
                // CSS spec also clips overflow on both axes — so a tooltip
                // that opens downward off the last row, or rightward off a
                // column too close to the right edge, gets cut off. Flip
                // direction near those edges. Tooltip is up to 220px wide and
                // each of the 7 columns is only ~103px (720px grid), so it
                // needs ~2.2 columns of room — the last TWO columns (not just
                // Saturday) have to open leftward instead.
                const isLastRow = Math.floor(i / 7) === matrix.length - 1;
                const isNearRightEdge = i % 7 >= 5;
                const tooltipPositionClass = `${isLastRow ? "bottom-full mb-1" : "top-full mt-1"} ${
                  isNearRightEdge ? "right-0" : "left-0"
                }`;

                const {
                  dayCoNeedsSupervisor,
                  coNeedsSupervisorIds,
                  coByProjectId,
                  looseChangeOrders,
                  daySovRequests,
                  buildingGroups: buildingGroupsAll,
                  dayNeedsSupervisorUngrouped: dayNeedsSupervisorAll,
                  dayProjectSpanEndpointsUngrouped: dayProjectSpanEndpointsAll,
                  dayProjectsUngrouped: dayProjectsAll,
                  dayPlannedUngrouped: dayPlannedAll,
                  orphanedJanitorialUnitsUngrouped: orphanedJanitorialUnitsAll,
                } = dayListsByKey.get(k)!;
                // Chips drawn as part of a multi-day bar (top of the cell,
                // fixed lane) come out of the regular lists below.
                const laneSegments = laneSegmentsByDay.get(k) ?? [];
                const laneKeys = new Set(
                  laneSegments.flatMap((seg) =>
                    seg ? [laneEntryKey(seg.entry)] : [],
                  ),
                );
                const dayNeedsSupervisorUngrouped =
                  dayNeedsSupervisorAll.filter(
                    ({ project, role }) =>
                      !laneKeys.has(
                        laneEntryKey({
                          kind: "needsSupervisor",
                          project,
                          role,
                        }),
                      ),
                  );
                const dayProjectSpanEndpointsUngrouped =
                  dayProjectSpanEndpointsAll.filter(
                    ({ project, role }) =>
                      !laneKeys.has(
                        laneEntryKey({ kind: "spanEndpoint", project, role }),
                      ),
                  );
                const dayProjectsUngrouped = dayProjectsAll.filter(
                  (project) =>
                    !laneKeys.has(laneEntryKey({ kind: "confirmed", project })),
                );
                const dayPlannedUngrouped = dayPlannedAll.filter(
                  ({ assignment, project }) =>
                    !laneKeys.has(
                      laneEntryKey({ kind: "planned", assignment, project }),
                    ),
                );
                const orphanedJanitorialUnitsUngrouped =
                  orphanedJanitorialUnitsAll.filter(
                    (project) =>
                      !laneKeys.has(laneEntryKey({ kind: "coOnly", project })),
                  );
                const buildingGroups = buildingGroupsAll.filter(
                  (g) => !laneKeys.has(`bldg:${g.buildingId}`),
                );

                function renderCoChip(
                  co: ScheduleChangeOrder,
                  nested: boolean,
                  seg?: LaneSegment,
                ) {
                  const summary = co.laborByDay[k];
                  const parentProject = projectById.get(co.projectId);
                  const role: "start" | "end" | null =
                    k === co.scheduledDateKey
                      ? "start"
                      : k === co.scheduledEndDateKey
                        ? "end"
                        : null;
                  // A day covered by the CO's own ChangeOrderDayAssignment
                  // (a supervisor/PM was actually assigned) with no logged
                  // labor yet is a plan, not a fact — dashed border, same
                  // "planned" treatment a project's own dashed chip gets.
                  // Applies whether or not this is also the CO's start/end
                  // day (isPlannedOnly is a misnomer carried over from before
                  // this covered start/end days too — kept the name to avoid
                  // a churn-y rename).
                  const coAssignment = coDayAssignments.find(
                    (a) => a.dateKey === k && a.changeOrderId === co.id,
                  );
                  const isPlannedOnly = !summary && !!coAssignment;
                  // Same rule as a project's own dayPlanned chip: a planned
                  // day whose date has already passed with nothing logged is
                  // a missed assignment, not just an upcoming plan — flagged
                  // red instead of gray.
                  // Not flagged once the day (or the whole change order) is marked complete.
                  const coVoided = !!parentProject?.voidReason;
                  const isOverdue =
                    isPlannedOnly &&
                    !isFutureOrToday &&
                    !coIsComplete(co.status) &&
                    !isDayDone(`co:${co.id}:${k}`) &&
                    !coVoided;
                  // A day with logged work never gets dragged, even when
                  // it's also the CO's own scheduled start/end day — real
                  // work already happened there, same rule a project's own
                  // confirmed chip already follows (never draggable at
                  // all). Previously this only checked `role`, so a CO
                  // whose logged labor happened to fall on its scheduled
                  // start/end day stayed draggable and could get its date
                  // dragged out from under already-logged work.
                  const draggableHere =
                    !summary &&
                    (role !== null || (isPlannedOnly && role === null));
                  const coSupervisor = coAssignment?.supervisorUserId
                    ? supervisors.find(
                        (s) => s.id === coAssignment.supervisorUserId,
                      )
                    : null;
                  const coPm =
                    !coSupervisor && coAssignment?.projectManagerUserId
                      ? projectManagers.find(
                          (p) => p.id === coAssignment.projectManagerUserId,
                        )
                      : null;
                  const coContractor =
                    !coSupervisor &&
                    !coPm &&
                    coAssignment?.supervisorContractorId
                      ? contractors.find(
                          (c) => c.id === coAssignment.supervisorContractorId,
                        )
                      : null;
                  // Still flagged even though it's nested under its unit now
                  // instead of floating separately — see the
                  // coNeedsSupervisorIds split above.
                  const needsSupervisor =
                    coNeedsSupervisorIds.has(co.id) && !coVoided;
                  const warningIcons = (
                    <>
                      {needsSupervisor ? <span aria-hidden>⚠</span> : null}
                      {isOverdue ? (
                        <span
                          aria-hidden
                          className="shrink-0 text-sm font-bold text-red-600"
                        >
                          ⚠
                        </span>
                      ) : null}
                    </>
                  );
                  const chipContent = (
                    <>
                      {warningIcons}
                      <CompletionStatusIcon
                        complete={coIsComplete(co.status)}
                        dayComplete={
                          seg
                            ? barDaysDone("co", co.id, k, seg)
                            : isDayDone(`co:${co.id}:${k}`)
                        }
                      />
                      <VoidTag show={coVoided} />
                      <span className="truncate">{co.title}</span>
                    </>
                  );
                  return (
                    <li
                      key={`co-${co.id}`}
                      className={`${inMonth ? "group relative" : "relative"} ${nested ? "ml-3 border-l-2 border-blue-200 pl-1.5" : ""}`}
                      style={seg ? laneLiStyle(seg) : undefined}
                    >
                      <button
                        type="button"
                        draggable={canAssign && draggableHere}
                        onDragStart={
                          draggableHere
                            ? (e) => {
                                e.dataTransfer.setData("text/plain", co.id);
                                e.dataTransfer.effectAllowed = "move";
                                setDraggingChip(
                                  role !== null
                                    ? {
                                        kind: "changeOrder",
                                        projectId: co.projectId,
                                        changeOrderId: co.id,
                                        fromKey: k,
                                        jobTitle: co.title,
                                        role,
                                      }
                                    : {
                                        kind: "coPlanned",
                                        changeOrderId: co.id,
                                        assignmentId: coAssignment!.id,
                                        fromKey: k,
                                        jobTitle: co.title,
                                      },
                                );
                              }
                            : undefined
                        }
                        onDragEnd={
                          draggableHere
                            ? () => {
                                setDraggingChip(null);
                                setDragOverDayKey(null);
                              }
                            : undefined
                        }
                        onClick={() => openCoPopover(k, co)}
                        className={`flex w-full items-center gap-1 truncate rounded px-1.5 py-0.5 text-[10px] font-medium shadow-sm transition-colors ${draggableHere ? "cursor-grab active:cursor-grabbing" : ""} ${isPlannedOnly ? (isOverdue ? OVERDUE_PLANNED_CHIP_EXTRA_CLASS : PLANNED_CHIP_EXTRA_CLASS) : ""} ${needsSupervisor ? "border-2 border-amber-600 bg-amber-400 font-bold text-amber-950 hover:bg-amber-300" : CHANGE_ORDER_CHIP_CLASS} ${completionChipClass(coIsComplete(co.status) || isDayDone(`co:${co.id}:${k}`))} ${voidedChipClass(parentProject)}`}
                        style={seg ? laneButtonStyle(seg) : undefined}
                      >
                        {seg
                          ? seg.labelSpanDays
                            ? null
                            : warningIcons
                          : chipContent}
                      </button>
                      {seg
                        ? laneLabelOverlay(
                            seg,
                            chipContent,
                            needsSupervisor
                              ? "font-bold text-amber-950"
                              : "text-blue-800",
                            coIsComplete(co.status) ||
                              barDaysDone("co", co.id, k, seg),
                          )
                        : null}
                      {renderCoPopover(k, co)}
                      {inMonth ? (
                        <div
                          className={`pointer-events-none absolute z-30 hidden w-max max-w-[220px] rounded-lg bg-gray-900 px-2.5 py-1.5 text-[10px] leading-snug text-white shadow-lg group-hover:block ${tooltipPositionClass}`}
                        >
                          <div className="font-semibold">{co.title}</div>
                          <div className="text-gray-300">
                            {CHANGE_ORDER_LABEL}
                          </div>
                          {parentProject ? (
                            <div className="text-gray-300">
                              Project: {parentProject.jobTitle}
                            </div>
                          ) : null}
                          <VoidedLine reason={parentProject?.voidReason} />
                          {summary ? (
                            <>
                              <div className="mt-1">
                                {formatHours(summary.hours)} logged
                              </div>
                              {summary.workers.length > 0 ? (
                                <div className="text-gray-300">
                                  Workers: {summary.workers.join(", ")}
                                </div>
                              ) : null}
                            </>
                          ) : coSupervisor ? (
                            <div className="mt-1 text-gray-300">
                              Supervisor: {coSupervisor.displayName}
                              {coAssignment ? (
                                <AnswerMark
                                  dark
                                  status={
                                    answers[answerUid.coDay(coAssignment.id)]
                                  }
                                />
                              ) : null}
                            </div>
                          ) : coPm ? (
                            <div className="mt-1 text-gray-300">
                              PM: {coPm.displayName}
                            </div>
                          ) : coContractor ? (
                            <div className="mt-1 text-gray-300">
                              Contractor: {coContractor.displayName}
                              {coAssignment?.subCrew
                                ? ` · crew of ${coAssignment.subCrew.count}`
                                : ""}
                              {checkInChipText(coAssignment?.subCheckIn)}
                              {coAssignment?.supervisorContractorId ? (
                                <AnswerMark
                                  dark
                                  status={
                                    answers[
                                      answerUid.coDaySub(
                                        coAssignment.id,
                                        coAssignment.supervisorContractorId,
                                      )
                                    ]
                                  }
                                />
                              ) : null}
                            </div>
                          ) : needsSupervisor ? (
                            <div className="mt-1 text-amber-300">
                              No supervisor assigned yet - click to assign one
                            </div>
                          ) : null}
                          {isOverdue ? (
                            <div className="mt-1 text-red-400">
                              Scheduled but never logged
                            </div>
                          ) : null}
                          {summary ? (
                            <div className="mt-1 text-gray-300">
                              Logged for this day, not draggable
                            </div>
                          ) : role === "start" ? (
                            <div className="mt-1 text-gray-300">
                              Starts this day - drag to reschedule
                            </div>
                          ) : role === "end" ? (
                            <div className="mt-1 text-gray-300">
                              Ends this day - drag to reschedule
                            </div>
                          ) : isPlannedOnly ? (
                            <div className="mt-1 text-gray-300">
                              Planned, not yet logged - drag to reschedule
                            </div>
                          ) : (
                            <div className="mt-1 text-gray-300">
                              Logged for this day, not draggable
                            </div>
                          )}
                        </div>
                      ) : null}
                    </li>
                  );
                }

                // A unit with no chip of its own today (see
                // orphanedJanitorialUnits) but with a change order scheduled
                // this day — a minimal, non-draggable label just so the
                // CO(s) below still nest under something identifying their
                // unit, instead of never rendering at all. This label is
                // just a placeholder holding the unit's title for its CO(s)
                // to nest under, not a read on the unit itself — the unit
                // can easily still be ongoing (no ✓ here, unlike every other
                // own-chip renderer that checks p.status) while the CO(s)
                // scheduled under it today are done. So it fades along with
                // its nested CO(s) instead: transparent once every CO
                // nested under it is complete, same "worst wins" rule
                // buildingGroupSeverity's allComplete uses for a group.
                function renderOrphanedUnitChip(
                  p: ScheduleProject,
                  compactLabel?: string,
                  seg?: LaneSegment,
                ) {
                  const nestedCos = coByProjectId.get(p.id) ?? [];
                  const allNestedCosComplete =
                    nestedCos.length > 0 &&
                    nestedCos.every((co) => coIsComplete(co.status));
                  const chipContent = (
                    <>
                      <VoidTag show={!!p.voidReason} />
                      <span className="truncate">
                        {compactLabel ?? p.jobTitle}
                      </span>
                    </>
                  );
                  return (
                    <Fragment key={`co-only-${p.id}`}>
                      <li
                        className={inMonth ? "group relative" : "relative"}
                        style={seg ? laneLiStyle(seg) : undefined}
                      >
                        <Link
                          href={`/erp/projects/${p.id}`}
                          className={`flex w-full items-center gap-1 truncate rounded border border-dashed px-1.5 py-0.5 text-[10px] font-medium transition-colors ${CALENDAR_GROUP_CHIP_CLASS[calendarSegmentGroup(p.segment)]} ${completionChipClass(allNestedCosComplete)} ${voidedChipClass(p)}`}
                          style={seg ? laneButtonStyle(seg) : undefined}
                        >
                          {seg ? null : chipContent}
                        </Link>
                        {seg
                          ? laneLabelOverlay(
                              seg,
                              chipContent,
                              groupTextClass(calendarSegmentGroup(p.segment)),
                              allNestedCosComplete,
                            )
                          : null}
                        {inMonth ? (
                          <div
                            className={`pointer-events-none absolute z-30 hidden w-max max-w-[220px] rounded-lg bg-gray-900 px-2.5 py-1.5 text-[10px] leading-snug text-white shadow-lg group-hover:block ${tooltipPositionClass}`}
                          >
                            <div className="font-semibold">{p.jobTitle}</div>
                            {p.requestNotes ? (
                              <div className="line-clamp-3 text-gray-300">
                                PM notes: {p.requestNotes}
                              </div>
                            ) : null}
                            <div className="text-gray-300">
                              Not otherwise scheduled this day - shown for its
                              change order below
                            </div>
                            <VoidedLine reason={p.voidReason} />
                          </div>
                        ) : null}
                      </li>
                      {seg
                        ? null
                        : nestedCos.map((co) => renderCoChip(co, true))}
                    </Fragment>
                  );
                }

                function renderNeedsSupervisorChip(
                  p: ScheduleProject,
                  role: "start" | "end",
                  compactLabel?: string,
                  seg?: LaneSegment,
                ) {
                  const chipContent = (
                    <>
                      <span aria-hidden>⚠</span>
                      <CompletionStatusIcon
                        complete={p.status === "COMPLETE"}
                        dayComplete={
                          seg
                            ? barDaysDone("p", p.id, k, seg)
                            : isDayDone(`p:${p.id}:${k}`)
                        }
                      />
                      <span className="truncate" title={p.jobTitle}>
                        {compactLabel ?? p.jobTitle}
                      </span>
                    </>
                  );
                  return (
                    <Fragment key={`needs-${p.id}-${role}`}>
                      <li
                        className={inMonth ? "group relative" : "relative"}
                        style={seg ? laneLiStyle(seg) : undefined}
                      >
                        <button
                          type="button"
                          draggable={canAssign}
                          onDragStart={(e) => {
                            e.dataTransfer.setData("text/plain", p.id);
                            e.dataTransfer.effectAllowed = "move";
                            setDraggingChip({
                              kind: "needsSupervisor",
                              projectId: p.id,
                              fromKey: k,
                              jobTitle: p.jobTitle,
                              role,
                            });
                          }}
                          onDragEnd={() => {
                            setDraggingChip(null);
                            setDragOverDayKey(null);
                          }}
                          onClick={() =>
                            openEventPopover(k, p, undefined, role)
                          }
                          className={`w-full cursor-grab active:cursor-grabbing ${NEEDS_SUPERVISOR_CHIP_CLASS} ${completionChipClass(p.status === "COMPLETE" || isDayDone(`p:${p.id}:${k}`))}`}
                          style={seg ? laneButtonStyle(seg) : undefined}
                        >
                          {seg ? (
                            seg.labelSpanDays ? null : (
                              <>{<span aria-hidden>⚠</span>}</>
                            )
                          ) : (
                            chipContent
                          )}
                        </button>
                        {seg
                          ? laneLabelOverlay(
                              seg,
                              chipContent,
                              "font-bold text-amber-950",
                              p.status === "COMPLETE" ||
                                barDaysDone("p", p.id, k, seg),
                            )
                          : null}
                        {inMonth ? (
                          <div
                            className={`pointer-events-none absolute z-30 hidden w-max max-w-[220px] rounded-lg bg-gray-900 px-2.5 py-1.5 text-[10px] leading-snug text-white shadow-lg group-hover:block ${tooltipPositionClass}`}
                          >
                            <div className="font-semibold">{p.jobTitle}</div>
                            {p.requestNotes ? (
                              <div className="line-clamp-3 text-gray-300">
                                PM notes: {p.requestNotes}
                              </div>
                            ) : null}
                            <div className="text-amber-300">
                              {isFutureOrToday
                                ? `${role === "end" ? (isToday ? "Ends today" : "Ends this day") : isToday ? "Starts today" : "Starts this day"} - no supervisor assigned yet`
                                : `${role === "end" ? "Ended" : "Started"} ${formatShortDate(k)} - never logged, no supervisor assigned`}
                            </div>
                            <div className="mt-1 text-gray-300">
                              Click to view or assign one
                            </div>
                          </div>
                        ) : null}
                        {renderEventPopover(k, p)}
                      </li>
                      {seg
                        ? null
                        : (coByProjectId.get(p.id) ?? []).map((co) =>
                            renderCoChip(co, true),
                          )}
                    </Fragment>
                  );
                }

                function renderSpanEndpointChip(
                  p: ScheduleProject,
                  role: "start" | "end",
                  compactLabel?: string,
                  seg?: LaneSegment,
                ) {
                  // Same escalation renderPlannedChip already applies to a
                  // real ProjectDayAssignment once its day passes unlogged —
                  // this chip covers the case where there wasn't even an
                  // assignment to escalate, so without this it just kept
                  // rendering as a calm "planned" dash forever (or, before
                  // the todayK filter was removed from
                  // computeProjectSpanMarkersByDay, didn't render at all past
                  // its own date).
                  // Not flagged once the day (or the whole job) is marked complete.
                  const isOverdue =
                    !isFutureOrToday &&
                    p.status !== "COMPLETE" &&
                    !isDayDone(`p:${p.id}:${k}`) &&
                    !p.voidReason;
                  const chipContent = (
                    <>
                      {isOverdue ? (
                        <span
                          aria-hidden
                          className="shrink-0 text-sm font-bold text-red-600"
                        >
                          ⚠
                        </span>
                      ) : null}
                      <CompletionStatusIcon
                        complete={p.status === "COMPLETE"}
                        dayComplete={
                          seg
                            ? barDaysDone("p", p.id, k, seg)
                            : isDayDone(`p:${p.id}:${k}`)
                        }
                      />
                      <VoidTag show={!!p.voidReason} />
                      <span className="truncate">
                        {compactLabel ?? p.jobTitle}
                      </span>
                    </>
                  );
                  return (
                    <Fragment key={`span-${p.id}-${role}`}>
                      <li
                        className={inMonth ? "group relative" : "relative"}
                        style={seg ? laneLiStyle(seg) : undefined}
                      >
                        <button
                          type="button"
                          draggable={canAssign}
                          onDragStart={(e) => {
                            e.dataTransfer.setData("text/plain", p.id);
                            e.dataTransfer.effectAllowed = "move";
                            setDraggingChip({
                              kind: "needsSupervisor",
                              projectId: p.id,
                              fromKey: k,
                              jobTitle: p.jobTitle,
                              role,
                            });
                          }}
                          onDragEnd={() => {
                            setDraggingChip(null);
                            setDragOverDayKey(null);
                          }}
                          onClick={() =>
                            openEventPopover(k, p, undefined, role)
                          }
                          className={`flex w-full cursor-grab items-center gap-1 truncate rounded py-0.5 pl-1.5 pr-4 text-[10px] font-medium shadow-sm transition-colors active:cursor-grabbing ${CALENDAR_GROUP_CHIP_CLASS[calendarSegmentGroup(p.segment)]} ${isOverdue ? OVERDUE_PLANNED_CHIP_EXTRA_CLASS : PLANNED_CHIP_EXTRA_CLASS} ${completionChipClass(p.status === "COMPLETE" || isDayDone(`p:${p.id}:${k}`))} ${voidedChipClass(p)}`}
                          style={seg ? laneButtonStyle(seg) : undefined}
                        >
                          {seg ? (
                            seg.labelSpanDays ? null : (
                              <>
                                {isOverdue ? (
                                  <span
                                    aria-hidden
                                    className="shrink-0 text-sm font-bold text-red-600"
                                  >
                                    ⚠
                                  </span>
                                ) : null}
                              </>
                            )
                          ) : (
                            chipContent
                          )}
                        </button>
                        {seg
                          ? laneLabelOverlay(
                              seg,
                              chipContent,
                              groupTextClass(calendarSegmentGroup(p.segment)),
                              p.status === "COMPLETE" ||
                                barDaysDone("p", p.id, k, seg),
                            )
                          : null}
                        <button
                          type="button"
                          onClick={(e) => {
                            e.preventDefault();
                            handleClearProjectSpanDate(p.id, role);
                          }}
                          disabled={clearingSpanDateKey === `${p.id}:${role}`}
                          title={
                            role === "end"
                              ? "Clear this project's end date"
                              : "Clear this project's start date"
                          }
                          className={`absolute right-0.5 top-1/2 -translate-y-1/2 z-20 px-0.5 text-[11px] font-bold leading-none disabled:opacity-30 ${seg && inMonth ? "opacity-0 group-hover:opacity-100" : "opacity-60 hover:opacity-100"}`}
                        >
                          ×
                        </button>
                        {inMonth ? (
                          <div
                            className={`pointer-events-none absolute z-30 hidden w-max max-w-[220px] rounded-lg bg-gray-900 px-2.5 py-1.5 text-[10px] leading-snug text-white shadow-lg group-hover:block ${tooltipPositionClass}`}
                          >
                            <div className="font-semibold">{p.jobTitle}</div>
                            {p.requestNotes ? (
                              <div className="line-clamp-3 text-gray-300">
                                PM notes: {p.requestNotes}
                              </div>
                            ) : null}
                            <div
                              className={
                                isOverdue ? "text-red-400" : "text-gray-300"
                              }
                            >
                              {isOverdue
                                ? `${role === "end" ? "Ended" : "Started"} ${formatShortDate(k)} - nothing ever logged`
                                : `${role === "end" ? "Ends on this day" : "Starts on this day"} - not otherwise scheduled`}
                            </div>
                            <VoidedLine reason={p.voidReason} />
                            <div className="mt-1 text-gray-300">
                              Click to view or schedule it
                            </div>
                          </div>
                        ) : null}
                        {renderEventPopover(k, p)}
                      </li>
                      {seg
                        ? null
                        : (coByProjectId.get(p.id) ?? []).map((co) =>
                            renderCoChip(co, true),
                          )}
                    </Fragment>
                  );
                }

                function renderConfirmedChip(
                  p: ScheduleProject,
                  compactLabel?: string,
                  seg?: LaneSegment,
                ) {
                  const summary = p.laborByDay[k];
                  const loggedWorkers = new Set(summary?.workers ?? []);
                  const plannedWorkers = (
                    p.plannedWorkersByDay[k] ?? []
                  ).filter((w) => !loggedWorkers.has(w));
                  // What was actually worked on, straight off the labor log —
                  // same union renderLaborPopover shows, just surfaced in the
                  // hover tooltip too so it's visible without opening it.
                  const loggedScopes = [
                    ...new Set(
                      (p.laborEntriesByDay[k] ?? []).flatMap((e) => [
                        ...e.sovItemDescriptions,
                        ...(e.taskDescription ? [e.taskDescription] : []),
                      ]),
                    ),
                  ];
                  const chipContent = (
                    <>
                      <CompletionStatusIcon
                        complete={p.status === "COMPLETE"}
                        dayComplete={
                          seg
                            ? barDaysDone("p", p.id, k, seg)
                            : isDayDone(`p:${p.id}:${k}`)
                        }
                      />
                      <VoidTag show={!!p.voidReason} />
                      <span className="truncate">
                        {compactLabel ?? p.jobTitle}
                      </span>
                    </>
                  );
                  return (
                    <Fragment key={`p-${p.id}`}>
                      <li
                        className={inMonth ? "group relative" : "relative"}
                        style={seg ? laneLiStyle(seg) : undefined}
                      >
                        <button
                          type="button"
                          onClick={() => openLaborPopover(k, p)}
                          className={`flex w-full items-center gap-1 truncate rounded px-1.5 py-0.5 text-[10px] font-medium shadow-sm transition-colors ${CALENDAR_GROUP_CHIP_CLASS[calendarSegmentGroup(p.segment)]} ${completionChipClass(p.status === "COMPLETE" || isDayDone(`p:${p.id}:${k}`))} ${voidedChipClass(p)}`}
                          style={seg ? laneButtonStyle(seg) : undefined}
                        >
                          {seg ? null : chipContent}
                        </button>
                        {seg
                          ? laneLabelOverlay(
                              seg,
                              chipContent,
                              groupTextClass(calendarSegmentGroup(p.segment)),
                              p.status === "COMPLETE" ||
                                barDaysDone("p", p.id, k, seg),
                            )
                          : null}
                        {renderLaborPopover(k, p)}
                        {inMonth ? (
                          <div
                            className={`pointer-events-none absolute z-30 hidden w-max max-w-[220px] rounded-lg bg-gray-900 px-2.5 py-1.5 text-[10px] leading-snug text-white shadow-lg group-hover:block ${tooltipPositionClass}`}
                          >
                            <div className="font-semibold">{p.jobTitle}</div>
                            {p.requestNotes ? (
                              <div className="line-clamp-3 text-gray-300">
                                PM notes: {p.requestNotes}
                              </div>
                            ) : null}
                            <div className="text-gray-300">
                              {
                                CALENDAR_GROUP_LABEL[
                                  calendarSegmentGroup(p.segment)
                                ]
                              }
                            </div>
                            <VoidedLine reason={p.voidReason} />
                            {summary ? (
                              <>
                                <div className="mt-1">
                                  {formatHours(summary.hours)} logged
                                </div>
                                {summary.workers.length > 0 ? (
                                  <div className="text-gray-300">
                                    Workers: {summary.workers.join(", ")}
                                  </div>
                                ) : null}
                              </>
                            ) : null}
                            {loggedScopes.length > 0 ? (
                              <div className="text-gray-300">
                                Scope: {loggedScopes.join(", ")}
                              </div>
                            ) : null}
                            {plannedWorkers.length > 0 ? (
                              <div className="mt-1 text-gray-300">
                                Planned: {plannedWorkers.join(", ")}
                              </div>
                            ) : null}
                          </div>
                        ) : null}
                      </li>
                      {seg
                        ? null
                        : (coByProjectId.get(p.id) ?? []).map((co) =>
                            renderCoChip(co, true),
                          )}
                    </Fragment>
                  );
                }

                function renderPlannedChip(
                  assignment: ScheduleDayAssignment,
                  project: ScheduleProject,
                  compactLabel?: string,
                  seg?: LaneSegment,
                ) {
                  // Not flagged once the day (or the whole job) is marked complete.
                  const isOverdue =
                    !isFutureOrToday &&
                    project.status !== "COMPLETE" &&
                    !isDayDone(`p:${project.id}:${k}`) &&
                    !project.voidReason;
                  const plannedWorkers = project.plannedWorkersByDay[k] ?? [];
                  const supervisor = assignment.supervisorUserId
                    ? supervisors.find(
                        (s) => s.id === assignment.supervisorUserId,
                      )
                    : null;
                  const pm =
                    !supervisor && assignment.projectManagerUserId
                      ? projectManagers.find(
                          (p) => p.id === assignment.projectManagerUserId,
                        )
                      : null;
                  const contractor =
                    !supervisor && !pm && assignment.supervisorContractorId
                      ? contractors.find(
                          (c) => c.id === assignment.supervisorContractorId,
                        )
                      : null;
                  // Price after each line when the viewer can see financials.
                  const assignmentSovItems = assignment.sovItemIds
                    .map((sovId) =>
                      project.sovItems.find((s) => s.id === sovId),
                    )
                    .filter(
                      (s): s is ScheduleProject["sovItems"][number] => !!s,
                    );
                  const assignmentSovDescriptions = assignmentSovItems.map(
                    (s) =>
                      s.scheduledValueCents != null
                        ? `${s.description} (${centsToDollars(s.scheduledValueCents)})`
                        : s.description,
                  );
                  const pricedSovItems = assignmentSovItems.filter(
                    (s) => s.scheduledValueCents != null,
                  );
                  const assignmentSovTotalCents =
                    pricedSovItems.length > 0
                      ? pricedSovItems.reduce(
                          (sum, s) => sum + (s.scheduledValueCents ?? 0),
                          0,
                        )
                      : null;
                  const assignmentScopeLabels = assignment.scopeItems.map((v) =>
                    turnoverScopeDisplayLabel(v, project.otherScopeDescription),
                  );
                  const noSupervisor =
                    !isOverdue &&
                    !project.voidReason &&
                    !supervisor &&
                    !pm &&
                    !contractor &&
                    !projectSoloCoverage.dayPairs.has(`${project.id}:${k}`);
                  const chipContent = (
                    <>
                      {isOverdue ? (
                        <span
                          aria-hidden
                          className="shrink-0 text-sm font-bold text-red-600"
                        >
                          ⚠
                        </span>
                      ) : noSupervisor ? (
                        <span
                          aria-hidden
                          title="No supervisor assigned"
                          className="shrink-0 text-amber-950"
                        >
                          ⚠
                        </span>
                      ) : null}
                      <CompletionStatusIcon
                        complete={project.status === "COMPLETE"}
                        dayComplete={
                          seg
                            ? barDaysDone("p", project.id, k, seg)
                            : isDayDone(`p:${project.id}:${k}`)
                        }
                      />
                      <VoidTag show={!!project.voidReason} />
                      {assignment.nextDayUpcharge ? (
                        <span
                          className="shrink-0 rounded bg-amber-200 px-1 text-[9px] font-bold text-amber-900"
                          title="Asked for next day by the project manager. Assigning an SOV line or change order adds the next day surcharge."
                        >
                          Next day
                        </span>
                      ) : null}
                      <span className="truncate">
                        {compactLabel ?? project.jobTitle}
                      </span>
                    </>
                  );
                  return (
                    <Fragment key={`plan-${assignment.id}`}>
                      <li
                        className={inMonth ? "group relative" : "relative"}
                        style={seg ? laneLiStyle(seg) : undefined}
                      >
                        <button
                          type="button"
                          draggable={canAssign}
                          onDragStart={(e) => {
                            e.dataTransfer.setData("text/plain", assignment.id);
                            e.dataTransfer.effectAllowed = "move";
                            setDraggingChip({
                              kind: "planned",
                              projectId: project.id,
                              assignmentId: assignment.id,
                              fromKey: k,
                              jobTitle: project.jobTitle,
                            });
                          }}
                          onDragEnd={() => {
                            setDraggingChip(null);
                            setDragOverDayKey(null);
                          }}
                          onClick={() =>
                            openEventPopover(k, project, assignment)
                          }
                          className={`flex w-full cursor-grab items-center gap-1 truncate rounded py-0.5 pl-1.5 pr-4 text-[10px] font-medium shadow-sm transition-colors active:cursor-grabbing ${
                            noSupervisor
                              ? NO_SUPERVISOR_PLANNED_CHIP_CLASS
                              : `${CALENDAR_GROUP_CHIP_CLASS[calendarSegmentGroup(project.segment)]} ${isOverdue ? OVERDUE_PLANNED_CHIP_EXTRA_CLASS : PLANNED_CHIP_EXTRA_CLASS}`
                          } ${completionChipClass(project.status === "COMPLETE" || isDayDone(`p:${project.id}:${k}`))} ${voidedChipClass(project)}`}
                          style={seg ? laneButtonStyle(seg) : undefined}
                        >
                          {seg ? (
                            seg.labelSpanDays ? null : (
                              <>
                                {isOverdue ? (
                                  <span
                                    aria-hidden
                                    className="shrink-0 text-sm font-bold text-red-600"
                                  >
                                    ⚠
                                  </span>
                                ) : noSupervisor ? (
                                  <span
                                    aria-hidden
                                    title="No supervisor assigned"
                                    className="shrink-0 text-amber-950"
                                  >
                                    ⚠
                                  </span>
                                ) : null}
                              </>
                            )
                          ) : (
                            chipContent
                          )}
                        </button>
                        {seg
                          ? laneLabelOverlay(
                              seg,
                              chipContent,
                              noSupervisor
                                ? "text-amber-950"
                                : groupTextClass(
                                    calendarSegmentGroup(project.segment),
                                  ),
                              project.status === "COMPLETE" ||
                                barDaysDone("p", project.id, k, seg),
                            )
                          : null}
                        {renderEventPopover(k, project)}
                        <button
                          type="button"
                          onClick={(e) => {
                            e.preventDefault();
                            setPendingRemoval({
                              assignmentId: assignment.id,
                              title: project.jobTitle,
                              dateKey: k,
                            });
                          }}
                          disabled={deletingAssignmentId === assignment.id}
                          title="Remove this scheduled assignment"
                          className={`absolute right-0.5 top-1/2 -translate-y-1/2 z-20 px-0.5 text-[11px] font-bold leading-none disabled:opacity-30 ${seg && inMonth ? "opacity-0 group-hover:opacity-100" : "opacity-60 hover:opacity-100"}`}
                        >
                          ×
                        </button>
                        {inMonth ? (
                          <div
                            className={`pointer-events-none absolute z-30 hidden w-max max-w-[220px] rounded-lg bg-gray-900 px-2.5 py-1.5 text-[10px] leading-snug text-white shadow-lg group-hover:block ${tooltipPositionClass}`}
                          >
                            <div className="font-semibold">
                              {project.jobTitle}
                            </div>
                            {project.requestNotes ? (
                              <div className="line-clamp-3 text-gray-300">
                                PM notes: {project.requestNotes}
                              </div>
                            ) : null}
                            <div className="text-gray-300">
                              {project.voidReason
                                ? "Planned before the job was voided"
                                : isOverdue
                                  ? "Scheduled but never logged"
                                  : "Planned, not yet logged"}
                            </div>
                            <VoidedLine reason={project.voidReason} />
                            {supervisor ? (
                              <div className="flex items-center gap-1 text-gray-300">
                                Supervisor: {supervisor.displayName}
                                <AnswerMark
                                  dark
                                  status={answers[answerUid.day(assignment.id)]}
                                />
                              </div>
                            ) : pm ? (
                              <div className="text-gray-300">
                                PM: {pm.displayName}
                              </div>
                            ) : contractor ? (
                              <div className="text-gray-300">
                                Contractor: {contractor.displayName}
                                {assignment.subCrew
                                  ? ` · crew of ${assignment.subCrew.count}`
                                  : ""}
                                {checkInChipText(assignment.subCheckIn)}
                                {assignment.supervisorContractorId ? (
                                  <AnswerMark
                                    dark
                                    status={
                                      answers[
                                        answerUid.daySub(
                                          assignment.id,
                                          assignment.supervisorContractorId,
                                        )
                                      ]
                                    }
                                  />
                                ) : null}
                              </div>
                            ) : (
                              <div className="text-amber-400">
                                No supervisor assigned yet
                              </div>
                            )}
                            {plannedWorkers.length > 0 ? (
                              <div className="mt-1 text-gray-300">
                                Planned workers: {plannedWorkers.join(", ")}
                              </div>
                            ) : null}
                            {(() => {
                              // Crew answers to their invites for this project and day.
                              const crew = answersSummary(
                                workerAssignments
                                  .filter(
                                    (w) =>
                                      w.projectId === project.id &&
                                      w.dateKey === k,
                                  )
                                  .map((w) => answers[answerUid.worker(w.id)]),
                              );
                              return crew ? (
                                <div className="text-gray-300">
                                  Crew: {crew}
                                </div>
                              ) : null;
                            })()}
                            {assignmentSovDescriptions.length > 0 ? (
                              <div className="mt-1 text-gray-300">
                                SOV: {assignmentSovDescriptions.join(", ")}
                              </div>
                            ) : null}
                            {assignmentSovTotalCents != null ? (
                              <div className="font-medium text-white">
                                SOV total:{" "}
                                {centsToDollars(assignmentSovTotalCents)}
                              </div>
                            ) : null}
                            {assignmentScopeLabels.length > 0 ? (
                              <div className="mt-1 text-gray-300">
                                Scope: {assignmentScopeLabels.join(", ")}
                              </div>
                            ) : null}
                            {assignment.comment ? (
                              <div className="mt-1 whitespace-pre-line text-gray-300">
                                Note: {assignment.comment}
                              </div>
                            ) : null}
                            {assignment.internalNote ? (
                              <div className="mt-1 whitespace-pre-line text-amber-300">
                                Internal: {assignment.internalNote}
                              </div>
                            ) : null}
                          </div>
                        ) : null}
                      </li>
                      {seg
                        ? null
                        : (coByProjectId.get(project.id) ?? []).map((co) =>
                            renderCoChip(co, true),
                          )}
                    </Fragment>
                  );
                }

                // Worst-state-wins, using the exact same severity levels the
                // ungrouped chips already use — a group is only as "healthy"
                // as its least-done unit, so nothing bad hides behind the
                // collapse.
                function buildingGroupSeverity(
                  entries: TurnoverEntry[],
                ): "needsSupervisor" | "overdue" | "planned" | "confirmed" {
                  const dayIsOverdue = !isFutureOrToday;
                  const needsSupervisor = entries.some(
                    (e) =>
                      e.kind === "needsSupervisor" ||
                      (e.kind === "planned" &&
                        !dayIsOverdue &&
                        !e.project.voidReason &&
                        !e.assignment.supervisorUserId &&
                        !e.assignment.projectManagerUserId &&
                        !e.assignment.supervisorContractorId),
                  );
                  if (needsSupervisor) return "needsSupervisor";
                  if (dayIsOverdue && entries.some((e) => e.kind === "planned"))
                    return "overdue";
                  if (
                    entries.some(
                      (e) => e.kind === "planned" || e.kind === "spanEndpoint",
                    )
                  )
                    return "planned";
                  return "confirmed";
                }

                function renderBuildingGroupChip(
                  group: BuildingGroup,
                  seg?: LaneSegment,
                ) {
                  const { buildingId, buildingName, entries } = group;
                  const severity = buildingGroupSeverity(entries);
                  const groupKey = `${k}:${buildingId}`;
                  const run =
                    seg?.entry.kind === "buildingGroup" ? seg.entry : null;
                  const isExpanded = run
                    ? run.expanded
                    : expandedBuildingGroups.has(groupKey);
                  // Same "worst/least-done unit wins" rule severity already
                  // follows, just inverted: the heading only reads complete
                  // once every single unit in the group does.
                  const allComplete = entries.every(
                    (e) => e.project.status === "COMPLETE",
                  );
                  const severityClass =
                    severity === "needsSupervisor"
                      ? NEEDS_SUPERVISOR_CHIP_CLASS
                      : severity === "overdue"
                        ? `${CALENDAR_GROUP_CHIP_CLASS.JANITORIAL_TURNOVER_REQUESTS} ${OVERDUE_PLANNED_CHIP_EXTRA_CLASS}`
                        : severity === "planned"
                          ? `${CALENDAR_GROUP_CHIP_CLASS.JANITORIAL_TURNOVER_REQUESTS} ${PLANNED_CHIP_EXTRA_CLASS}`
                          : CALENDAR_GROUP_CHIP_CLASS.JANITORIAL_TURNOVER_REQUESTS;
                  const chipContent = (
                    <>
                      {severity === "needsSupervisor" ? (
                        <span aria-hidden>⚠</span>
                      ) : null}
                      {severity === "overdue" ? (
                        <span
                          aria-hidden
                          className="shrink-0 text-sm font-bold text-red-600"
                        >
                          ⚠
                        </span>
                      ) : null}
                      <CompletionStatusIcon complete={allComplete} />
                      <span className="truncate">{buildingName}</span>
                      <span className="pointer-events-none absolute right-1 top-1/2 flex -translate-y-1/2 items-center gap-0.5 whitespace-nowrap text-[9px] font-normal opacity-80">
                        {run ? run.unitCount : entries.length}
                        <svg
                          xmlns="http://www.w3.org/2000/svg"
                          className={`h-3 w-3 shrink-0 transition-transform ${isExpanded ? "rotate-180" : ""}`}
                          fill="none"
                          viewBox="0 0 24 24"
                          stroke="currentColor"
                          strokeWidth={2.5}
                        >
                          <path
                            strokeLinecap="round"
                            strokeLinejoin="round"
                            d="M19 9l-7 7-7-7"
                          />
                        </svg>
                      </span>
                    </>
                  );
                  return (
                    <Fragment key={`bldg-${buildingId}`}>
                      <li
                        className={inMonth ? "group relative" : "relative"}
                        style={seg ? laneLiStyle(seg) : undefined}
                      >
                        <button
                          type="button"
                          onClick={() =>
                            run
                              ? setBuildingGroupRunExpanded(
                                  run.runKeys,
                                  buildingId,
                                  !run.expanded,
                                )
                              : toggleBuildingGroup(groupKey)
                          }
                          title={buildingName}
                          // The unit count + chevron used to sit in this same
                          // flex row as the name (ml-auto pushing them right),
                          // which in a ~100px-wide day-cell chip left almost no
                          // room for the name itself — often just 1-2 visible
                          // characters. They're pulled out to an absolutely
                          // positioned badge below instead, reserving a fixed
                          // pr-8 gutter so the name gets the rest of the width.
                          className={`relative flex w-full items-center gap-1 truncate rounded py-0.5 pl-1.5 pr-8 text-[10px] font-medium shadow-sm transition-colors ${severityClass} ${completionChipClass(allComplete)}`}
                          style={seg ? laneButtonStyle(seg) : undefined}
                        >
                          {seg ? (
                            seg.labelSpanDays ? null : (
                              <>
                                {severity === "needsSupervisor" ? (
                                  <span aria-hidden>⚠</span>
                                ) : severity === "overdue" ? (
                                  <span
                                    aria-hidden
                                    className="shrink-0 text-sm font-bold text-red-600"
                                  >
                                    ⚠
                                  </span>
                                ) : null}
                              </>
                            )
                          ) : (
                            chipContent
                          )}
                        </button>
                        {seg
                          ? laneLabelOverlay(
                              seg,
                              chipContent,
                              severity === "needsSupervisor"
                                ? "font-bold text-amber-950"
                                : groupTextClass(
                                    "JANITORIAL_TURNOVER_REQUESTS",
                                  ),
                              allComplete,
                            )
                          : null}
                        {inMonth ? (
                          <div
                            className={`pointer-events-none absolute z-30 hidden w-max max-w-[220px] rounded-lg bg-gray-900 px-2.5 py-1.5 text-[10px] leading-snug text-white shadow-lg group-hover:block ${tooltipPositionClass}`}
                          >
                            <div className="font-semibold">{buildingName}</div>
                            <div className="text-gray-300">
                              {entries.length} turnover units this day
                              {allComplete ? " - all complete" : ""}
                            </div>
                            <ul className="mt-1 space-y-0.5">
                              {entries.map((e) => (
                                <li
                                  key={e.project.id}
                                  className="flex items-center gap-1 text-gray-300"
                                >
                                  <span aria-hidden>
                                    {e.project.status === "COMPLETE"
                                      ? "✓"
                                      : e.kind === "needsSupervisor"
                                        ? "⚠"
                                        : "⋯"}
                                  </span>
                                  <span className="truncate">
                                    {unitLabelForGroupedChip(e.project)}
                                  </span>
                                </li>
                              ))}
                            </ul>
                            <div className="mt-1 text-gray-300">
                              Click to {isExpanded ? "collapse" : "expand"}
                            </div>
                          </div>
                        ) : null}
                      </li>
                      {!seg && isExpanded ? (
                        <ul className="ml-3 space-y-1 border-l-2 border-gray-200 pl-1.5">
                          {entries.map((e) => {
                            const compactLabel = unitLabelForGroupedChip(
                              e.project,
                            );
                            switch (e.kind) {
                              case "needsSupervisor":
                                return renderNeedsSupervisorChip(
                                  e.project,
                                  e.role,
                                  compactLabel,
                                );
                              case "spanEndpoint":
                                return renderSpanEndpointChip(
                                  e.project,
                                  e.role,
                                  compactLabel,
                                );
                              case "confirmed":
                                return renderConfirmedChip(
                                  e.project,
                                  compactLabel,
                                );
                              case "planned":
                                return renderPlannedChip(
                                  e.assignment,
                                  e.project,
                                  compactLabel,
                                );
                              case "coOnly":
                                return renderOrphanedUnitChip(
                                  e.project,
                                  compactLabel,
                                );
                            }
                          })}
                        </ul>
                      ) : null}
                    </Fragment>
                  );
                }

                return (
                  <div
                    key={`${k}-${i}`}
                    onDragOver={(e) => {
                      if (!draggingChip) return;
                      e.preventDefault();
                      e.dataTransfer.dropEffect = "move";
                      if (dragOverDayKey !== k) setDragOverDayKey(k);
                    }}
                    onDragLeave={() => {
                      if (dragOverDayKey === k) setDragOverDayKey(null);
                    }}
                    onDrop={(e) => {
                      e.preventDefault();
                      if (!canAssign) return;
                      handleDropOnDay(k);
                    }}
                    className={`relative min-h-[92px] p-1.5 text-left ${holiday ? "bg-slate-100" : "bg-white"} ${isToday ? "ring-1 ring-inset ring-pink-400 bg-pink-50/40" : ""} ${dragOverDayKey === k ? "ring-2 ring-inset ring-pink-500 bg-pink-50" : ""}`}
                  >
                    <div className={inMonth ? "" : "opacity-40"}>
                      {/* Fixed height: past days have no + button, and a shorter
                        header there would knock multi-day bars out of line. */}
                      <div className="flex h-6 items-center justify-between">
                        <div
                          className={`flex h-5 w-5 items-center justify-center rounded-full text-xs font-medium ${
                            isToday ? "bg-pink-600 text-white" : "text-gray-500"
                          }`}
                        >
                          {cell.getUTCDate()}
                        </div>
                        {holiday ? (
                          <span
                            className="min-w-0 flex-1 truncate px-1 text-[10px] font-semibold text-slate-600"
                            title={`${holiday}, company holiday`}
                          >
                            {holiday}
                          </span>
                        ) : null}
                        {isFutureOrToday && canAssign ? (
                          <button
                            type="button"
                            onClick={async () => {
                              const ask = holidayConfirm(k);
                              if (ask && !(await confirm(ask))) return;
                              setOpenDayKey(k);
                              setOpenDayInitialProjectId(null);
                            }}
                            title="Assign a supervisor to a project on this day"
                            className="flex h-6 w-6 items-center justify-center rounded-full border border-dashed border-gray-300 text-base font-bold leading-none text-gray-400 hover:border-pink-400 hover:bg-pink-50 hover:text-pink-500"
                          >
                            +
                          </button>
                        ) : null}
                      </div>
                      {laneSegments.length > 0 ? (
                        <ul className="mt-1 space-y-1">
                          {laneSegments.map((seg, lane) => {
                            if (!seg)
                              return (
                                <li
                                  key={`lane-gap-${lane}`}
                                  aria-hidden
                                  style={{ height: LANE_HEIGHT_PX }}
                                />
                              );
                            const e = seg.entry;
                            if (e.kind === "buildingGroup")
                              return renderBuildingGroupChip(e.group, seg);
                            if (e.kind === "changeOrder")
                              return renderCoChip(e.co, false, seg);
                            // Unit rows under an open building bar use the short "Unit 204" label.
                            const label = seg.indent
                              ? unitLabelForGroupedChip(e.project)
                              : undefined;
                            switch (e.kind) {
                              case "needsSupervisor":
                                return renderNeedsSupervisorChip(
                                  e.project,
                                  e.role,
                                  label,
                                  seg,
                                );
                              case "spanEndpoint":
                                return renderSpanEndpointChip(
                                  e.project,
                                  e.role,
                                  label,
                                  seg,
                                );
                              case "confirmed":
                                return renderConfirmedChip(
                                  e.project,
                                  label,
                                  seg,
                                );
                              case "planned":
                                return renderPlannedChip(
                                  e.assignment,
                                  e.project,
                                  label,
                                  seg,
                                );
                              case "coOnly":
                                return renderOrphanedUnitChip(
                                  e.project,
                                  label,
                                  seg,
                                );
                            }
                          })}
                        </ul>
                      ) : null}
                      {dayNeedsSupervisorUngrouped.length > 0 ? (
                        <ul className="mt-1 space-y-1">
                          {dayNeedsSupervisorUngrouped.map(
                            ({ project: p, role }) =>
                              renderNeedsSupervisorChip(p, role),
                          )}
                        </ul>
                      ) : null}
                      {dayCoNeedsSupervisor.length > 0 ? (
                        <ul className="mt-1 space-y-1">
                          {dayCoNeedsSupervisor.map(({ co, role }) => (
                            <li
                              key={`co-needs-${co.id}-${role}`}
                              className={
                                inMonth ? "group relative" : "relative"
                              }
                            >
                              <button
                                type="button"
                                draggable={canAssign}
                                onDragStart={(e) => {
                                  e.dataTransfer.setData("text/plain", co.id);
                                  e.dataTransfer.effectAllowed = "move";
                                  setDraggingChip({
                                    kind: "changeOrder",
                                    projectId: co.projectId,
                                    changeOrderId: co.id,
                                    fromKey: k,
                                    jobTitle: co.title,
                                    role,
                                  });
                                }}
                                onDragEnd={() => {
                                  setDraggingChip(null);
                                  setDragOverDayKey(null);
                                }}
                                onClick={() => openCoPopover(k, co)}
                                className={`w-full cursor-grab active:cursor-grabbing ${NEEDS_SUPERVISOR_CHIP_CLASS}`}
                              >
                                <span aria-hidden>⚠</span>
                                <span className="truncate" title={co.title}>
                                  {co.title}
                                </span>
                              </button>
                              {inMonth ? (
                                <div
                                  className={`pointer-events-none absolute z-30 hidden w-max max-w-[220px] rounded-lg bg-gray-900 px-2.5 py-1.5 text-[10px] leading-snug text-white shadow-lg group-hover:block ${tooltipPositionClass}`}
                                >
                                  <div className="font-semibold">
                                    {co.title}
                                  </div>
                                  <div className="text-gray-300">
                                    {CHANGE_ORDER_LABEL}
                                  </div>
                                  <div className="text-amber-300">
                                    {isFutureOrToday
                                      ? `${role === "end" ? (isToday ? "Ends today" : "Ends this day") : isToday ? "Starts today" : "Starts this day"} - no supervisor assigned yet`
                                      : `${role === "end" ? "Ended" : "Started"} ${formatShortDate(k)} - never logged, no supervisor assigned`}
                                  </div>
                                  <div className="mt-1 text-gray-300">
                                    Click to view or assign one
                                  </div>
                                </div>
                              ) : null}
                              {renderCoPopover(k, co)}
                            </li>
                          ))}
                        </ul>
                      ) : null}
                      {buildingGroups.length > 0 ? (
                        <ul className="mt-1 space-y-1">
                          {buildingGroups.map((group) =>
                            renderBuildingGroupChip(group),
                          )}
                        </ul>
                      ) : null}
                      <ul className="mt-1 space-y-1">
                        {dayProjectSpanEndpointsUngrouped.map(
                          ({ project: p, role }) =>
                            renderSpanEndpointChip(p, role),
                        )}
                        {dayProjectsUngrouped.map((p) =>
                          renderConfirmedChip(p),
                        )}
                        {dayPlannedUngrouped.map(({ assignment, project }) =>
                          renderPlannedChip(assignment, project),
                        )}
                        {orphanedJanitorialUnitsUngrouped.map((p) =>
                          renderOrphanedUnitChip(p),
                        )}
                        {looseChangeOrders.map((co) => renderCoChip(co, false))}
                        {daySovRequests.map((r) => {
                          const parentProject = projectById.get(r.projectId);
                          return (
                            <li
                              key={`sov-${r.id}`}
                              className={
                                inMonth ? "group relative" : "relative"
                              }
                            >
                              <Link
                                href={`/erp/projects/${r.projectId}`}
                                className={`flex items-center gap-1 truncate rounded py-0.5 pl-1.5 pr-4 text-[10px] font-medium shadow-sm transition-colors ${SOV_REQUEST_CHIP_CLASS}`}
                              >
                                <span
                                  aria-hidden
                                  title="No supervisor assigned"
                                  className="shrink-0"
                                >
                                  ⚠
                                </span>
                                <span className="truncate">{r.title}</span>
                              </Link>
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.preventDefault();
                                  handleDeleteSovRequest(r.id);
                                }}
                                disabled={deletingSovRequestId === r.id}
                                title="Remove this request"
                                className="absolute right-0.5 top-1/2 -translate-y-1/2 z-20 px-0.5 text-[11px] font-bold leading-none opacity-60 hover:opacity-100 disabled:opacity-30"
                              >
                                ×
                              </button>
                              {inMonth ? (
                                <div
                                  className={`pointer-events-none absolute z-30 hidden w-max max-w-[220px] rounded-lg bg-gray-900 px-2.5 py-1.5 text-[10px] leading-snug text-white shadow-lg group-hover:block ${tooltipPositionClass}`}
                                >
                                  <div className="font-semibold">{r.title}</div>
                                  <div className="text-gray-300">
                                    {SOV_REQUEST_LABEL}
                                  </div>
                                  {parentProject ? (
                                    <div className="text-gray-300">
                                      Project: {parentProject.jobTitle}
                                    </div>
                                  ) : null}
                                  <div className="text-gray-300">
                                    Requested by: {r.requestedBy}
                                  </div>
                                  <div className="text-amber-400">
                                    No supervisor assigned yet
                                  </div>
                                </div>
                              ) : null}
                            </li>
                          );
                        })}
                        {selectedSupervisorId
                          ? null
                          : (dayRemovalsByKey.get(k) ?? []).map((r) => {
                              const project = projectById.get(r.projectId);
                              if (!project) return null;
                              if (
                                r.changeOrderId
                                  ? !selectedTypes.has("CO")
                                  : !selectedTypes.has(
                                      calendarSegmentGroup(project.segment),
                                    )
                              )
                                return null;
                              const removedTitle = r.changeOrderId
                                ? (r.changeOrderTitle ?? CHANGE_ORDER_LABEL)
                                : project.jobTitle;
                              // Cancelled when the job was voided, or a removed day of a job voided since
                              const removedVoided =
                                r.reason === JOB_VOIDED_REMOVAL ||
                                !!project.voidReason;
                              return (
                                <li
                                  key={`removed-${r.id}`}
                                  className={
                                    inMonth ? "group relative" : "relative"
                                  }
                                >
                                  <button
                                    type="button"
                                    disabled={!canAssign}
                                    onClick={() =>
                                      restoreRemovalClicked(
                                        r,
                                        removedTitle,
                                        !!project.voidReason,
                                        project.id,
                                      )
                                    }
                                    className={`flex w-full items-center gap-1 truncate rounded border border-dashed border-gray-300 bg-gray-100 py-0.5 pl-1.5 text-left text-[10px] font-medium text-gray-400 enabled:cursor-pointer enabled:hover:bg-gray-200 ${canAssign ? "pr-8" : "pr-4"}`}
                                  >
                                    <VoidTag show={removedVoided} />
                                    <span className="truncate line-through">
                                      {removedTitle}
                                    </span>
                                  </button>
                                  {canAssign ? (
                                    <button
                                      type="button"
                                      onClick={() =>
                                        restoreRemovalClicked(
                                          r,
                                          removedTitle,
                                          !!project.voidReason,
                                          project.id,
                                        )
                                      }
                                      title={
                                        project.voidReason
                                          ? "Undo the void first to restore this day"
                                          : "Restore this day to the calendar"
                                      }
                                      className="absolute right-4 top-1/2 -translate-y-1/2 z-20 px-0.5 text-[11px] font-bold leading-none text-gray-400 opacity-60 hover:opacity-100"
                                    >
                                      ↺
                                    </button>
                                  ) : null}
                                  <button
                                    type="button"
                                    onClick={() => handleDismissRemoval(r.id)}
                                    disabled={dismissingRemovalId === r.id}
                                    title="Clear this removed day"
                                    className="absolute right-0.5 top-1/2 -translate-y-1/2 z-20 px-0.5 text-[11px] font-bold leading-none text-gray-400 opacity-60 hover:opacity-100 disabled:opacity-30"
                                  >
                                    ×
                                  </button>
                                  {inMonth ? (
                                    <div
                                      className={`pointer-events-none absolute z-30 hidden w-max max-w-[220px] rounded-lg bg-gray-900 px-2.5 py-1.5 text-[10px] leading-snug text-white shadow-lg group-hover:block ${tooltipPositionClass}`}
                                    >
                                      <div className="font-semibold">
                                        {removedTitle}
                                      </div>
                                      {r.changeOrderId ? (
                                        <div className="text-gray-300">
                                          {CHANGE_ORDER_LABEL} · Project:{" "}
                                          {project.jobTitle}
                                        </div>
                                      ) : null}
                                      <div className="text-gray-300">
                                        Removed:{" "}
                                        {removalReasonLabel(
                                          removalReasons,
                                          r.reason,
                                        )}
                                      </div>
                                      {r.note &&
                                      r.reason !== JOB_VOIDED_REMOVAL ? (
                                        <div className="line-clamp-3 text-gray-300">
                                          Note: {r.note}
                                        </div>
                                      ) : null}
                                      {r.dayComment ? (
                                        <div className="line-clamp-3 text-gray-300">
                                          Day notes: {r.dayComment}
                                        </div>
                                      ) : null}
                                      {r.dayInternalNote ? (
                                        <div className="line-clamp-3 text-gray-300">
                                          Staff note: {r.dayInternalNote}
                                        </div>
                                      ) : null}
                                      <VoidedLine
                                        reason={
                                          project.voidReason ??
                                          (r.reason === JOB_VOIDED_REMOVAL
                                            ? r.note
                                            : null)
                                        }
                                      />
                                      {r.coveredBy ? (
                                        <div className="text-gray-300">
                                          Was covered by: {r.coveredBy}
                                        </div>
                                      ) : null}
                                      <div className="text-gray-400">
                                        {r.removedByName
                                          ? `By ${r.removedByName}, `
                                          : ""}
                                        {new Date(
                                          r.removedAt,
                                        ).toLocaleDateString("en-US", {
                                          month: "short",
                                          day: "numeric",
                                        })}
                                      </div>
                                    </div>
                                  ) : null}
                                </li>
                              );
                            })}
                      </ul>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
        {showLegend ? (
          <div className="mt-3 space-y-2 border-t border-gray-100 pt-3">
            {legendShowsType ? (
              <div>
                <p className="text-[10px] font-semibold uppercase tracking-wide text-gray-400">
                  Type
                </p>
                <div className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-1.5">
                  {presentGroups.map((group) => (
                    <div
                      key={group}
                      className="flex items-center gap-1.5 text-[11px] text-gray-600"
                    >
                      <span
                        className={`h-2.5 w-2.5 shrink-0 rounded-sm ${CALENDAR_GROUP_SWATCH_CLASS[group]}`}
                      />
                      {CALENDAR_GROUP_LABEL[group]}
                    </div>
                  ))}
                  {changeOrders.length > 0 ? (
                    <div className="flex items-center gap-1.5 text-[11px] text-gray-600">
                      <span
                        className={`h-2.5 w-2.5 shrink-0 rounded-sm ${CHANGE_ORDER_SWATCH_CLASS}`}
                      />
                      {CHANGE_ORDER_LABEL}
                    </div>
                  ) : null}
                  {sovRequestRows.length > 0 ? (
                    <div className="flex items-center gap-1.5 text-[11px] text-gray-600">
                      <span
                        className={`h-2.5 w-2.5 shrink-0 rounded-sm ${SOV_REQUEST_SWATCH_CLASS}`}
                      />
                      {SOV_REQUEST_LABEL}
                    </div>
                  ) : null}
                </div>
              </div>
            ) : null}

            {legendShowsStatus ? (
              <div>
                <p className="text-[10px] font-semibold uppercase tracking-wide text-gray-400">
                  Status
                </p>
                <div className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-1.5">
                  {presentGroups.length > 0 ? (
                    <div className="flex items-center gap-1.5 text-[11px] text-gray-600">
                      <span className="h-2.5 w-2.5 shrink-0 rounded-sm bg-gray-300" />
                      Solid = work actually logged that day
                    </div>
                  ) : null}
                  {dayAssignments.length > 0 ? (
                    <div className="flex items-center gap-1.5 text-[11px] text-gray-600">
                      <span
                        className={`h-2.5 w-2.5 shrink-0 rounded-sm bg-white ${PLANNED_CHIP_EXTRA_CLASS}`}
                      />
                      Dashed = planned, not yet logged
                    </div>
                  ) : null}
                  {legendShowsOverdue ? (
                    <div className="flex items-center gap-1.5 text-[11px] text-gray-600">
                      <span
                        className={`h-2.5 w-2.5 shrink-0 rounded-sm bg-white ${OVERDUE_PLANNED_CHIP_EXTRA_CLASS}`}
                      />
                      <span aria-hidden className="text-red-600">
                        ⚠
                      </span>{" "}
                      = scheduled but never logged
                    </div>
                  ) : null}
                  {legendShowsNeedsSupervisor ? (
                    <div className="flex items-center gap-1.5 text-[11px] text-gray-600">
                      <span className="h-2.5 w-2.5 shrink-0 rounded-sm border-2 border-amber-600 bg-amber-400" />
                      ⚠ = starting soon, needs a supervisor
                    </div>
                  ) : null}
                  {legendShowsNoSupervisorPlanned ? (
                    <div className="flex items-center gap-1.5 text-[11px] text-gray-600">
                      <span
                        className={`h-2.5 w-2.5 shrink-0 rounded-sm ${NO_SUPERVISOR_PLANNED_CHIP_CLASS}`}
                      />
                      <span aria-hidden className="text-amber-950">
                        ⚠
                      </span>{" "}
                      = planned, no supervisor assigned yet
                    </div>
                  ) : null}
                </div>
              </div>
            ) : null}

            {legendShowsIcons ? (
              <div>
                <p className="text-[10px] font-semibold uppercase tracking-wide text-gray-400">
                  Icons
                </p>
                <div className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-1.5">
                  <div className="flex items-center gap-1.5 text-[11px] text-gray-600">
                    <span aria-hidden>⚙</span>= in progress
                  </div>
                  <div className="flex items-center gap-1.5 text-[11px] text-gray-600">
                    <span aria-hidden className="font-bold text-emerald-700">
                      ✓
                    </span>
                    = day complete (faded)
                  </div>
                  <div className="flex items-center gap-1.5 text-[11px] text-gray-600">
                    <span
                      aria-hidden
                      className="inline-flex h-3 w-3 items-center justify-center rounded-full bg-emerald-600 text-[8px] font-bold leading-none text-white"
                    >
                      ✓
                    </span>
                    = whole job complete, every day done (faded)
                  </div>
                </div>
              </div>
            ) : null}

            {legendShowsGroupingTip ? (
              <p className="flex items-center gap-1.5 text-[11px] text-gray-400">
                <span
                  className={`h-2.5 w-2.5 shrink-0 rounded-sm ${CALENDAR_GROUP_SWATCH_CLASS.JANITORIAL_TURNOVER_REQUESTS}`}
                />
                Tip: same-building turnover units on a shared day group into one
                chip - click to expand.
              </p>
            ) : null}
          </div>
        ) : null}
      </CollapsibleSection>

      {openDayKey ? (
        <DayAssignmentModal
          dateKey={openDayKey}
          projects={projects}
          changeOrderOptions={changeOrderOptions}
          supervisors={supervisors}
          projectManagers={projectManagers}
          employees={employees}
          contractors={contractors}
          answers={answers}
          existingWorkers={workerAssignments.filter(
            (a) => a.dateKey === openDayKey,
          )}
          existingCoWorkers={coWorkerAssignments.filter(
            (a) => a.dateKey === openDayKey,
          )}
          initialProjectId={openDayInitialProjectId ?? undefined}
          initialChangeOrderId={restoringRemoval?.changeOrderId ?? undefined}
          initialComment={restoringRemoval?.dayComment ?? undefined}
          initialDayNote={restoringRemoval?.dayNote ?? undefined}
          initialInternalNote={
            restoringRemoval
              ? restoredInternalNote(restoringRemoval)
              : undefined
          }
          initialExternalNote={
            restoringRemoval?.dayExternalNote ?? undefined
          }
          onClose={() => {
            setOpenDayKey(null);
            setOpenDayInitialProjectId(null);
            setRestoringRemoval(null);
          }}
          onCreated={(a) => {
            void finishRestoreRemoval({
              projectId: a.projectId,
              dateKey: a.dateKey,
            });
            setDayAssignments((prev) => [
              ...prev.filter((x) => x.id !== a.id),
              a,
            ]);
            // Assigning a supervisor here also sets the project's supervisor
            // server-side, mirror that in the local supervisor overrides right
            // away. Skipped for a PM-only assignment, that never touches the
            // project's supervisor field (see the day-assignments route).
            if (a.supervisorUserId)
              setSupervisorOverrides((o) => ({
                ...o,
                [a.projectId]: a.supervisorUserId,
              }));
          }}
          onSeriesCreated={(created) => {
            for (const a of created)
              void finishRestoreRemoval({
                projectId: a.projectId,
                dateKey: a.dateKey,
              });
            setDayAssignments((prev) => [
              ...prev.filter((x) => !created.some((a) => a.id === x.id)),
              ...created,
            ]);
            const last = created[created.length - 1];
            if (last?.supervisorUserId)
              setSupervisorOverrides((o) => ({
                ...o,
                [last.projectId]: last.supervisorUserId,
              }));
          }}
          onSeriesDeleted={(seriesId) => {
            setDayAssignments((prev) =>
              prev.filter((a) => a.seriesId !== seriesId),
            );
            setWorkerAssignments((prev) =>
              prev.filter((a) => a.seriesId !== seriesId),
            );
          }}
          onWorkerCreated={(a) =>
            setWorkerAssignments((prev) => [
              ...prev.filter((x) => x.id !== a.id),
              a,
            ])
          }
          onWorkerSeriesCreated={(created) =>
            setWorkerAssignments((prev) => [
              ...prev.filter((x) => !created.some((a) => a.id === x.id)),
              ...created,
            ])
          }
          onWorkerDeleted={(id) =>
            setWorkerAssignments((prev) => prev.filter((a) => a.id !== id))
          }
          onWorkerUpdated={(a) =>
            setWorkerAssignments((prev) =>
              prev.map((x) => (x.id === a.id ? a : x)),
            )
          }
          onCoCreated={(a) => {
            void finishRestoreRemoval({
              changeOrderId: a.changeOrderId,
              dateKey: a.dateKey,
            });
            setCoDayAssignments((prev) => [
              ...prev.filter((x) => x.id !== a.id),
              a,
            ]);
            if (a.supervisorUserId)
              setCoSupervisorOverrides((o) => ({
                ...o,
                [a.changeOrderId]: a.supervisorUserId,
              }));
          }}
          onCoWorkerCreated={(a) =>
            setCoWorkerAssignments((prev) => [
              ...prev.filter((x) => x.id !== a.id),
              a,
            ])
          }
          onCoWorkerDeleted={(id) =>
            setCoWorkerAssignments((prev) => prev.filter((a) => a.id !== id))
          }
        />
      ) : null}
      <RemoveDayModal
        open={pendingRemoval !== null}
        title={pendingRemoval?.title ?? ""}
        dateLabel={pendingRemoval ? dayCellLabel(pendingRemoval.dateKey) : ""}
        onClose={() => setPendingRemoval(null)}
        onRemove={(reason, note) => {
          if (pendingRemoval)
            handleDeleteAssignment(pendingRemoval.assignmentId, reason, note);
          setPendingRemoval(null);
        }}
        onVoidJob={
          pendingRemoval &&
          !projectById.get(
            dayAssignments.find((x) => x.id === pendingRemoval.assignmentId)
              ?.projectId ?? "",
          )?.voidReason
            ? (reason) => {
                const projectId = dayAssignments.find(
                  (x) => x.id === pendingRemoval.assignmentId,
                )?.projectId;
                if (projectId) void handleVoidJob(projectId, reason);
                setPendingRemoval(null);
              }
            : undefined
        }
      />
    </div>
  );
}
