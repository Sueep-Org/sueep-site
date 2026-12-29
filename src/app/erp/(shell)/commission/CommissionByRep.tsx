"use client";

import Link from "next/link";
import { Fragment, createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { centsToDollars } from "@/lib/erp/money";
import { DEFAULT_PAYROLL_RULES, marginTierOn, recurringRateOn, type PayrollRules } from "@/lib/erp/payrollRules";
import { valueOn } from "@/lib/erp/datedSettings";
import { calendarSegmentGroup, type CalendarSegmentGroup } from "@/lib/erp/projectSegments";
import { DetailTabs } from "@/app/erp/components/DetailTabs";
import { Button, InfoTip, Modal } from "@/app/erp/components/ui";
import { UnitInvoiceChips, type UnitInvoiceChip } from "@/app/erp/components/UnitInvoiceChips";
import { todayEasternKey } from "@/lib/erp/dates";
import { payPeriodForDay, TWO_WEEKS_MS } from "@/lib/erp/payPeriods";
import type { CommissionRepGroup } from "@/lib/erp/commissionReporting";

export type CommissionDealRow = {
  projectId: string;
  jobTitle: string;
  segment: string;
  ownerName: string | null;
  buildingId: string | null;
  buildingName: string | null;
  contractValueCents: number;
  marginCents: number | null;
  commissionCents: number;
  commissionRateBps: number | null;
  paidAt: string | null;
  /** HubSpot invoices linked to this row's lines (unit turn, SOV items, change orders). */
  invoices: UnitInvoiceChip[];
  /** Lines of this row with no invoice linked, by name. Empty = fully covered. */
  uninvoicedLines: string[];
  /** Unit turns are linked on the building's Invoices & Quotes tab, everything else on the project's. */
  isUnitTurn: boolean;
  completedAt: string;
  /** Change orders rolled into this row's contract value/margin above, every one is
   * already completed + paid by the time it shows up here, purely informational. */
  includedChangeOrders: { id: string; title: string; contractValueCents: number }[];
};

// Same calendar-style grouping the Schedule page uses — painting/cleaning
// folded into one "Post-construction" bucket rather than shown separately.
// (Shared with the calendar's own grouping via calendarSegmentGroup, rather
// than a locally duplicated copy of the same segment->group map.)
type ProjectTypeGroup = CalendarSegmentGroup;

const PROJECT_TYPE_OPTIONS: { value: ProjectTypeGroup; label: string }[] = [
  { value: "POST_CONSTRUCTION", label: "Post-construction" },
  { value: "JANITORIAL_TURNOVER_REQUESTS", label: "Janitorial" },
  { value: "REAL_ESTATE", label: "Real estate" },
  { value: "OTHER", label: "Other" },
];

const ALL_PROJECT_TYPES = PROJECT_TYPE_OPTIONS.map((o) => o.value);

function projectTypeGroup(segment: string): ProjectTypeGroup {
  return calendarSegmentGroup(segment);
}

export type RecurringCommissionRow = {
  contractId: string;
  buildingId: string;
  periodId: string;
  buildingName: string;
  periodStart: string;
  monthlyRateCents: number;
  /** 0-based month index of the contract this period falls in — drives the 5% / 2% / $0 tier. */
  monthIndex: number;
  commissionCents: number;
  commissionRateBps: number | null;
  paidAt: string | null;
  /** HubSpot invoices linked to this month on the building's Invoices & Quotes tab. */
  invoices: UnitInvoiceChip[];
};

export type RepGroup = CommissionRepGroup<CommissionDealRow, RecurringCommissionRow>;

type PaidFilter = "all" | "paid" | "unpaid";
type SortKey = "date" | "margin" | "commission";
type SortState = { key: SortKey; dir: "asc" | "desc" };

function marginPercentOf(row: { marginCents: number | null; contractValueCents: number }): number | null {
  if (row.marginCents == null || row.contractValueCents === 0) return null;
  return (row.marginCents / row.contractValueCents) * 100;
}

function formatDate(iso: string): string {
  return new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
}

function formatMonth(iso: string): string {
  return new Date(iso).toLocaleDateString("en-US", { month: "short", year: "numeric", timeZone: "UTC" });
}

/** Commission rules from Settings, with their start dates, for the labels below. */
const RulesContext = createContext<{ rules: PayrollRules; yearEndKey: string }>({ rules: DEFAULT_PAYROLL_RULES, yearEndKey: "" });

function recurringTierLabel(monthIndex: number, periodStart: string, rules: PayrollRules, commissionRateBps: number | null): string {
  if (commissionRateBps !== null) return `${(commissionRateBps / 100).toFixed(commissionRateBps % 100 ? 2 : 0)}% employee rate`;
  const rate = recurringRateOn(rules, periodStart.slice(0, 10), monthIndex);
  const yearLabel = monthIndex < 12 ? "Year 1" : monthIndex < 24 ? "Year 2" : "Year 3+";
  return `${yearLabel} · ${rate > 0 ? `${(rate * 100).toFixed(0)}%` : "$0"}`;
}

type CombinedRow =
  | { kind: "deal"; deal: CommissionDealRow }
  | { kind: "recurring"; recurring: RecurringCommissionRow };

function combinedDateIso(row: CombinedRow): string {
  if (row.kind === "deal") return row.deal.completedAt;
  return row.recurring.periodStart;
}
function combinedPaidAt(row: CombinedRow): string | null {
  if (row.kind === "deal") return row.deal.paidAt;
  return row.recurring.paidAt;
}
function combinedTypeGroup(row: CombinedRow): ProjectTypeGroup {
  if (row.kind === "deal") return projectTypeGroup(row.deal.segment);
  return "JANITORIAL_TURNOVER_REQUESTS";
}
function combinedSearchText(row: CombinedRow): string {
  if (row.kind === "deal") return row.deal.jobTitle;
  return row.recurring.buildingName;
}
function combinedSortValue(row: CombinedRow, key: SortKey): number {
  if (key === "date") return new Date(combinedDateIso(row)).getTime();
  if (key === "margin") {
    if (row.kind === "deal") return row.deal.marginCents ?? -Infinity;
    return -Infinity;
  }
  if (row.kind === "deal") return row.deal.commissionCents;
  return row.recurring.commissionCents;
}

function combinedRowKey(row: CombinedRow): string {
  if (row.kind === "deal") return row.deal.projectId;
  return row.recurring.periodId;
}

// Janitorial turnovers are one project per unit, so a single building can
// have a dozen+ rows in a given month. Same treatment as the Project Billing
// page's janitorial table: fold same-building rows together and only print
// the building name on the first one — no separate header row or collapse.
function janitorialBuildingKey(row: CombinedRow): string | null {
  return row.kind === "deal" && projectTypeGroup(row.deal.segment) === "JANITORIAL_TURNOVER_REQUESTS" && row.deal.buildingId
    ? row.deal.buildingId
    : null;
}

type DisplayRow =
  | { kind: "single"; row: CombinedRow }
  | { kind: "group"; buildingId: string; buildingName: string; rows: CombinedRow[] };

function groupJanitorialByBuilding(rows: CombinedRow[]): DisplayRow[] {
  const consumed = new Set<string>();
  const out: DisplayRow[] = [];
  for (const row of rows) {
    const key = combinedRowKey(row);
    if (consumed.has(key)) continue;
    const buildingId = janitorialBuildingKey(row);
    if (!buildingId) {
      out.push({ kind: "single", row });
      continue;
    }
    const members = rows.filter((r) => janitorialBuildingKey(r) === buildingId && !consumed.has(combinedRowKey(r)));
    members.forEach((m) => consumed.add(combinedRowKey(m)));
    if (members.length === 1) {
      out.push({ kind: "single", row: members[0] });
      continue;
    }
    const buildingName = (members[0].kind === "deal" && members[0].deal.buildingName) || "Unknown building";
    out.push({ kind: "group", buildingId, buildingName, rows: members });
  }
  return out;
}

const SORT_OPTIONS: { value: SortState; label: string }[] = [
  { value: { key: "commission", dir: "desc" }, label: "Commission: High to low" },
  { value: { key: "commission", dir: "asc" }, label: "Commission: Low to high" },
  { value: { key: "margin", dir: "desc" }, label: "Margin: High to low" },
  { value: { key: "margin", dir: "asc" }, label: "Margin: Low to high" },
  { value: { key: "date", dir: "desc" }, label: "Date: Newest first" },
  { value: { key: "date", dir: "asc" }, label: "Date: Oldest first" },
];

function SortPopover({ sort, onChange }: { sort: SortState; onChange: (v: SortState) => void }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    function onMouseDown(e: MouseEvent) {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    }
    document.addEventListener("mousedown", onMouseDown);
    return () => document.removeEventListener("mousedown", onMouseDown);
  }, [open]);

  return (
    <div className="relative" ref={ref}>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-label="Sort"
        className="flex h-8 w-8 items-center justify-center rounded-md border border-gray-200 bg-white text-gray-500 transition-colors hover:border-gray-300"
      >
        <svg xmlns="http://www.w3.org/2000/svg" className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
          <path strokeLinecap="round" strokeLinejoin="round" d="M3 7.5h11M3 12h7.5M3 16.5h4M16.5 6v12m0 0l-3.5-3.5M16.5 18l3.5-3.5" />
        </svg>
      </button>
      {open ? (
        <div className="absolute right-0 z-20 mt-2 w-52 rounded-lg border border-gray-200 bg-white p-3 shadow-lg">
          <p className="text-[10px] font-semibold uppercase tracking-wide text-gray-400">Sort by</p>
          <div className="mt-1.5 space-y-1">
            {SORT_OPTIONS.map((opt) => (
              <label key={opt.label} className="flex items-center gap-2 text-xs text-gray-700">
                <input
                  type="radio"
                  name="commission-sort"
                  checked={sort.key === opt.value.key && sort.dir === opt.value.dir}
                  onChange={() => {
                    onChange(opt.value);
                    setOpen(false);
                  }}
                  className="h-3.5 w-3.5 border-gray-300 text-pink-600 focus:ring-pink-400"
                />
                {opt.label}
              </label>
            ))}
          </div>
        </div>
      ) : null}
    </div>
  );
}

function YearTabs({ years, selectedYear }: { years: number[]; selectedYear: number }) {
  if (years.length <= 1) return null;
  return (
    <div className="flex gap-1">
      {years.map((y) => (
        <Link
          key={y}
          href={`/erp/payroll?view=Commission&year=${y}`}
          className={`rounded-md px-3 py-1.5 text-sm font-medium ${
            y === selectedYear ? "bg-pink-600 text-white" : "bg-gray-100 text-gray-600 hover:bg-gray-200"
          }`}
        >
          {y}
        </Link>
      ))}
    </div>
  );
}

function FilterPopover({
  paidFilter,
  onPaidFilterChange,
  selectedTypes,
  onToggleType,
  onClear,
}: {
  paidFilter: PaidFilter;
  onPaidFilterChange: (v: PaidFilter) => void;
  selectedTypes: Set<ProjectTypeGroup>;
  onToggleType: (t: ProjectTypeGroup) => void;
  onClear: () => void;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const filtersActive = paidFilter !== "all" || selectedTypes.size < ALL_PROJECT_TYPES.length;

  useEffect(() => {
    if (!open) return;
    function onMouseDown(e: MouseEvent) {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    }
    document.addEventListener("mousedown", onMouseDown);
    return () => document.removeEventListener("mousedown", onMouseDown);
  }, [open]);

  return (
    <div className="relative" ref={ref}>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-label="Filter"
        className={`flex h-8 w-8 items-center justify-center rounded-md border transition-colors ${
          filtersActive ? "border-pink-300 bg-pink-50 text-pink-600" : "border-gray-200 bg-white text-gray-500 hover:border-gray-300"
        }`}
      >
        <svg xmlns="http://www.w3.org/2000/svg" className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
          <path strokeLinecap="round" strokeLinejoin="round" d="M3 4.5h18M6.75 12h10.5M10.5 19.5h3" />
        </svg>
      </button>
      {open ? (
        <div className="absolute right-0 z-20 mt-2 w-56 rounded-lg border border-gray-200 bg-white p-3 shadow-lg">
          <p className="text-[10px] font-semibold uppercase tracking-wide text-gray-400">Paid status</p>
          <div className="mt-1.5 space-y-1">
            {([
              { value: "all", label: "All" },
              { value: "unpaid", label: "Unpaid" },
              { value: "paid", label: "Paid" },
            ] as const).map((opt) => (
              <label key={opt.value} className="flex items-center gap-2 text-xs text-gray-700">
                <input
                  type="radio"
                  name="commission-paid-filter"
                  checked={paidFilter === opt.value}
                  onChange={() => onPaidFilterChange(opt.value)}
                  className="h-3.5 w-3.5 border-gray-300 text-pink-600 focus:ring-pink-400"
                />
                {opt.label}
              </label>
            ))}
          </div>

          <div className="my-3 border-t border-gray-100" />

          <p className="text-[10px] font-semibold uppercase tracking-wide text-gray-400">Project type</p>
          <div className="mt-1.5 space-y-1">
            {PROJECT_TYPE_OPTIONS.map((opt) => (
              <label key={opt.value} className="flex items-center gap-2 text-xs text-gray-700">
                <input
                  type="checkbox"
                  checked={selectedTypes.has(opt.value)}
                  onChange={() => onToggleType(opt.value)}
                  className="h-3.5 w-3.5 rounded border-gray-300 text-pink-600 focus:ring-pink-400"
                />
                {opt.label}
              </label>
            ))}
          </div>

          {filtersActive ? (
            <button
              type="button"
              onClick={onClear}
              className="mt-3 w-full rounded border border-gray-200 py-1 text-[11px] font-medium text-gray-500 hover:bg-gray-50"
            >
              Clear filters
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function RevenueLine({ revenueCents }: { revenueCents: number }) {
  const { rules, yearEndKey } = useContext(RulesContext);
  const thresholdCents = valueOn(rules.acceleratorCents, yearEndKey);
  const overThreshold = revenueCents > thresholdCents;
  const pct = thresholdCents > 0 ? Math.min(100, (revenueCents / thresholdCents) * 100) : 100;
  return (
    <div>
      <div className="flex items-baseline justify-between">
        <span className="text-xs font-semibold tabular-nums text-gray-700">{centsToDollars(revenueCents)}</span>
        {overThreshold ? (
          <span className="text-xs font-semibold text-pink-600">Accelerator active</span>
        ) : (
          <span className="text-xs tabular-nums text-gray-400">of {centsToDollars(thresholdCents)}</span>
        )}
      </div>
      <div className={`mt-1.5 h-2.5 w-full overflow-hidden rounded-full ${overThreshold ? "bg-pink-100" : "bg-gray-100"}`}>
        <div className={`h-full rounded-full ${overThreshold ? "bg-pink-600" : "bg-gray-400"}`} style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}

function formatShortDate(iso: string): string {
  return new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
}

function PaidBadge({ paidAt, disabled, onClick }: { paidAt: string | null; disabled: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      title={paidAt ? "Change paid date or mark not paid" : "Mark paid"}
      className={`whitespace-nowrap rounded-full border px-2.5 py-0.5 text-xs font-semibold disabled:opacity-50 ${
        paidAt
          ? "border-emerald-300 bg-emerald-100 text-emerald-800"
          : "border-gray-300 bg-gray-100 text-gray-600"
      }`}
    >
      {paidAt ? `Paid ${formatShortDate(paidAt)}` : "Not paid"}
    </button>
  );
}

const INVOICES_TAB = `?tab=${encodeURIComponent("Invoices & Quotes")}`;

/** The row's linked HubSpot invoices, plus a link to where the missing ones get linked. */
function InvoiceCell({ invoices, uninvoicedLines, linkHref }: { invoices: UnitInvoiceChip[]; uninvoicedLines: string[]; linkHref: string }) {
  return (
    <div className="space-y-1">
      <UnitInvoiceChips invoices={invoices} compact />
      {uninvoicedLines.length > 0 ? (
        <Link
          href={linkHref}
          title={`No invoice linked: ${uninvoicedLines.join(", ")}`}
          className="inline-block whitespace-nowrap rounded-full border border-amber-300 bg-amber-50 px-2.5 py-0.5 text-xs font-semibold text-amber-800 hover:underline"
        >
          {invoices.length === 0 ? "No invoice" : `${uninvoicedLines.length} not linked`}
        </Link>
      ) : null}
    </div>
  );
}

type PaidTarget =
  | { kind: "deal"; ownerKey: string; row: CommissionDealRow }
  | { kind: "recurring"; ownerKey: string; row: RecurringCommissionRow };

function periodLabel(p: { start: Date; end: Date }): string {
  return `${formatShortDate(p.start.toISOString())} to ${formatDate(p.end.toISOString())}`;
}

/**
 * Marking commission paid asks when it was actually paid. Payroll puts a
 * payout in whichever pay period its paid date falls in, so commission that
 * went out on last period's check but is only being marked now can be
 * dated back to that period instead of landing on the next payroll.
 */
function PaidDateModal({
  target,
  payrollAnchor,
  onClose,
  onSave,
}: {
  target: PaidTarget | null;
  payrollAnchor: string;
  onClose: () => void;
  onSave: (paidOn: string | null) => void;
}) {
  const today = todayEasternKey();
  const [day, setDay] = useState(today);

  useEffect(() => {
    if (target) setDay(target.row.paidAt ? target.row.paidAt.slice(0, 10) : todayEasternKey());
  }, [target]);

  const thisPeriod = payPeriodForDay(today, payrollAnchor);
  const lastPeriod = {
    start: new Date(thisPeriod.start.getTime() - TWO_WEEKS_MS),
    end: new Date(thisPeriod.start.getTime() - 1),
  };
  const lastPeriodDay = lastPeriod.end.toISOString().slice(0, 10);
  const validDay = /^\d{4}-\d{2}-\d{2}$/.test(day);
  const chosenPeriod = validDay ? payPeriodForDay(day, payrollAnchor) : null;
  const chosenStart = chosenPeriod ? chosenPeriod.start.toISOString().slice(0, 10) : null;
  const inThis = chosenStart === thisPeriod.start.toISOString().slice(0, 10);
  const inLast = chosenStart === lastPeriod.start.toISOString().slice(0, 10);

  const label = !target ? "" : target.kind === "deal" ? target.row.jobTitle : `${target.row.buildingName}, ${formatMonth(target.row.periodStart)}`;
  const quickClass = (active: boolean) =>
    `w-full rounded-md border px-3 py-2 text-left text-sm ${
      active ? "border-pink-500 bg-pink-50 text-pink-800" : "border-gray-200 bg-white text-gray-700 hover:border-gray-300"
    }`;

  return (
    <Modal open={target != null} onClose={onClose} size="md">
      {target ? (
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (validDay) onSave(day);
          }}
        >
          <div>
            <h2 className="text-base font-semibold text-gray-900">When was this commission paid?</h2>
            <p className="mt-1 text-xs text-gray-500">
              {label} · {centsToDollars(target.row.commissionCents)}. It shows on the payroll for the pay period this date falls in.
            </p>
          </div>
          <div className="space-y-2">
            <button type="button" onClick={() => setDay(today)} className={quickClass(inThis)}>
              <span className="font-medium">This pay period</span>
              <span className="ml-2 text-xs text-gray-500">{periodLabel(thisPeriod)}</span>
            </button>
            <button type="button" onClick={() => setDay(lastPeriodDay)} className={quickClass(inLast)}>
              <span className="font-medium">Last pay period</span>
              <span className="ml-2 text-xs text-gray-500">{periodLabel(lastPeriod)}</span>
            </button>
          </div>
          <label className="block text-xs font-medium text-gray-600">
            Paid on
            <input
              type="date"
              required
              value={day}
              onChange={(e) => setDay(e.target.value)}
              className="mt-1 w-full rounded-md border border-gray-300 bg-white px-3 py-2 text-sm text-gray-900 focus:border-pink-500 focus:outline-none focus:ring-1 focus:ring-pink-500"
            />
          </label>
          {chosenPeriod ? (
            <p className="text-xs text-gray-600">
              Goes on payroll for <span className="font-semibold">{periodLabel(chosenPeriod)}</span>.
            </p>
          ) : null}
          <div className="flex items-center justify-between gap-2">
            {target.row.paidAt ? (
              <button
                type="button"
                onClick={() => onSave(null)}
                className="rounded-md px-3 py-1.5 text-sm text-red-600 hover:bg-red-50"
              >
                Mark not paid
              </button>
            ) : <span />}
            <div className="flex gap-2">
              <button type="button" onClick={onClose} className="rounded-md px-3 py-1.5 text-sm text-gray-600 hover:bg-gray-100">
                Cancel
              </button>
              <Button size="sm" type="submit"
                disabled={!validDay}>
                {target.row.paidAt ? "Save date" : "Mark paid"}
              </Button>
            </div>
          </div>
        </form>
      ) : null}
    </Modal>
  );
}

function CombinedRowTr({
  row,
  buildingCell,
  showPaid,
  onTogglePaid,
  savingId,
  onToggleRecurringPaid,
  savingRecurringId,
}: {
  row: CombinedRow;
  buildingCell: ReactNode;
  /** False in the Not eligible table: there's nothing to pay out on a $0 row. */
  showPaid: boolean;
  onTogglePaid: (row: CommissionDealRow) => void;
  savingId: string | null;
  onToggleRecurringPaid: (row: RecurringCommissionRow) => void;
  savingRecurringId: string | null;
}) {
  const { rules } = useContext(RulesContext);
  if (row.kind === "deal") {
    const d = row.deal;
    const marginPct = marginPercentOf(d);
    const tier = marginPct == null ? null : marginTierOn(rules, d.completedAt.slice(0, 10), marginPct);
    return (
      <tr key={d.projectId} className="border-t border-gray-100 hover:bg-gray-50">
        <td className="px-3 py-2">{buildingCell}</td>
        <td className="max-w-xs truncate px-3 py-2" title={d.jobTitle}>
          <Link href={`/erp/projects/${d.projectId}`} className="text-pink-600 hover:underline">
            {d.jobTitle}
          </Link>
          {d.includedChangeOrders.length > 0 ? (
            <details className="mt-0.5">
              <summary className="cursor-pointer text-[10px] font-medium text-blue-600 hover:underline">
                +{d.includedChangeOrders.length} change order{d.includedChangeOrders.length === 1 ? "" : "s"}
              </summary>
              <ul className="mt-1 space-y-0.5 pl-2 text-[10px] text-gray-500">
                {d.includedChangeOrders.map((co) => (
                  <li key={co.id} className="flex justify-between gap-2">
                    <span className="truncate">{co.title}</span>
                    <span className="tabular-nums">{centsToDollars(co.contractValueCents)}</span>
                  </li>
                ))}
              </ul>
            </details>
          ) : null}
        </td>
        <td className="px-3 py-2 text-right tabular-nums text-gray-500">{formatDate(d.completedAt)}</td>
        <td className="px-3 py-2 text-right tabular-nums text-gray-700">{centsToDollars(d.contractValueCents)}</td>
        <td className={`px-3 py-2 text-right tabular-nums ${d.marginCents != null && d.marginCents < 0 ? "text-red-600" : "text-gray-700"}`}>
          {d.marginCents == null ? "-" : centsToDollars(d.marginCents)}
        </td>
        <td className="px-3 py-2 text-right tabular-nums text-gray-500">
          {d.commissionRateBps !== null
            ? `${(d.commissionRateBps / 100).toFixed(d.commissionRateBps % 100 ? 2 : 0)}% employee rate`
            : marginPct == null || tier == null ? "-" : `${marginPct.toFixed(0)}% → ${(tier.baseRate * 100).toFixed(0)}%`}
        </td>
        <td className="px-3 py-2 text-right tabular-nums font-medium text-gray-900">{centsToDollars(d.commissionCents)}</td>
        {showPaid && (
          <td className="px-3 py-2">
            <PaidBadge paidAt={d.paidAt} disabled={savingId === d.projectId} onClick={() => onTogglePaid(d)} />
          </td>
        )}
        <td className="px-3 py-2">
          <InvoiceCell
            invoices={d.invoices}
            uninvoicedLines={d.uninvoicedLines}
            linkHref={d.isUnitTurn && d.buildingId ? `/erp/buildings/${d.buildingId}${INVOICES_TAB}` : `/erp/projects/${d.projectId}${INVOICES_TAB}`}
          />
        </td>
      </tr>
    );
  }

  const r = row.recurring;
  return (
    <tr key={r.periodId} className="border-t border-gray-100 bg-violet-50/50 hover:bg-violet-100/60">
      <td className="px-3 py-2">{buildingCell}</td>
      <td className="max-w-xs truncate px-3 py-2" title={r.buildingName}>
        <Link href={`/erp/buildings/${r.buildingId}`} className="text-pink-600 hover:underline">
          {r.buildingName}
        </Link>
        <span className="ml-1.5 rounded bg-violet-100 px-1.5 py-0.5 text-[10px] font-semibold text-violet-700">Recurring</span>
      </td>
      <td className="px-3 py-2 text-right tabular-nums text-gray-500">{formatMonth(r.periodStart)}</td>
      <td className="px-3 py-2 text-right tabular-nums text-gray-700">{centsToDollars(r.monthlyRateCents)}</td>
      <td className="px-3 py-2 text-right tabular-nums text-gray-400">-</td>
      <td className="px-3 py-2 text-right tabular-nums text-gray-500">{recurringTierLabel(r.monthIndex, r.periodStart, rules, r.commissionRateBps)}</td>
      <td className="px-3 py-2 text-right tabular-nums font-medium text-gray-900">{centsToDollars(r.commissionCents)}</td>
      {showPaid && (
        <td className="px-3 py-2">
          <PaidBadge paidAt={r.paidAt} disabled={savingRecurringId === r.periodId} onClick={() => onToggleRecurringPaid(r)} />
        </td>
      )}
      <td className="px-3 py-2">
        <InvoiceCell
          invoices={r.invoices}
          uninvoicedLines={r.invoices.length === 0 ? ["Contract month"] : []}
          linkHref={`/erp/buildings/${r.buildingId}${INVOICES_TAB}`}
        />
      </td>
    </tr>
  );
}

function RepPanel({
  yearRevenueCents,
  deals,
  onTogglePaid,
  savingId,
  recurringRows,
  onToggleRecurringPaid,
  savingRecurringId,
}: {
  yearRevenueCents: number;
  deals: CommissionDealRow[];
  onTogglePaid: (row: CommissionDealRow) => void;
  savingId: string | null;
  recurringRows: RecurringCommissionRow[];
  onToggleRecurringPaid: (row: RecurringCommissionRow) => void;
  savingRecurringId: string | null;
}) {
  const [search, setSearch] = useState("");
  const [paidFilter, setPaidFilter] = useState<PaidFilter>("all");
  const [selectedTypes, setSelectedTypes] = useState<Set<ProjectTypeGroup>>(() => new Set(ALL_PROJECT_TYPES));
  const [sort, setSort] = useState<SortState>({ key: "commission", dir: "desc" });

  function toggleType(t: ProjectTypeGroup) {
    setSelectedTypes((prev) => {
      const next = new Set(prev);
      if (next.has(t)) next.delete(t);
      else next.add(t);
      return next;
    });
  }

  const combined: CombinedRow[] = [
    ...deals.map((d) => ({ kind: "deal" as const, deal: d })),
    ...recurringRows.map((r) => ({ kind: "recurring" as const, recurring: r })),
  ];

  const query = search.trim().toLowerCase();
  const visibleRows = combined
    .filter((row) => !query || combinedSearchText(row).toLowerCase().includes(query))
    .filter((row) => paidFilter === "all" || (paidFilter === "paid" ? !!combinedPaidAt(row) : !combinedPaidAt(row)))
    .filter((row) => selectedTypes.has(combinedTypeGroup(row)))
    .sort((a, b) =>
      sort.dir === "desc"
        ? combinedSortValue(b, sort.key) - combinedSortValue(a, sort.key)
        : combinedSortValue(a, sort.key) - combinedSortValue(b, sort.key)
    );

  // Rows that earn nothing sit in their own table underneath.
  const eligibleRows = visibleRows.filter((row) => combinedSortValue(row, "commission") !== 0);
  const notEligibleRows = visibleRows.filter((row) => combinedSortValue(row, "commission") === 0);

  const renderTable = (rows: CombinedRow[], showPaid: boolean) => (
    <div className="overflow-x-auto">
      <table className="min-w-full text-sm">
        <thead className="border-b border-gray-300 bg-gray-200 text-xs font-semibold uppercase text-gray-700">
          <tr>
            <th className="px-3 py-2 text-left">Building</th>
            <th className="px-3 py-2 text-left">Project</th>
            <th className="px-3 py-2 text-right">Date</th>
            <th className="px-3 py-2 text-right">Contract</th>
            <th className="px-3 py-2 text-right">Margin</th>
            <th className="px-3 py-2 text-right">Rate</th>
            <th className="px-3 py-2 text-right">Commission</th>
            {showPaid && <th className="px-3 py-2 text-left">Paid</th>}
            <th className="min-w-[12rem] px-3 py-2 text-left">
              <span className="flex items-center gap-1">
                Invoice
                <InfoTip align="right" text="HubSpot invoices linked to this row. An amber tag means part of it has no invoice linked. Click it to link one on the Invoices & Quotes tab." />
              </span>
            </th>
          </tr>
        </thead>
        <tbody>
          {groupJanitorialByBuilding(rows).map((entry) => {
            if (entry.kind === "single") {
              const buildingCell =
                entry.row.kind === "deal" && janitorialBuildingKey(entry.row)
                  ? <span className="font-medium text-gray-900">{entry.row.deal.buildingName}</span>
                  : <span className="text-gray-300 select-none">-</span>;
              return (
                <CombinedRowTr
                  key={combinedRowKey(entry.row)}
                  row={entry.row}
                  buildingCell={buildingCell}
                  showPaid={showPaid}
                  onTogglePaid={onTogglePaid}
                  savingId={savingId}
                  onToggleRecurringPaid={onToggleRecurringPaid}
                  savingRecurringId={savingRecurringId}
                />
              );
            }

            return (
              <Fragment key={entry.buildingId}>
                {entry.rows.map((row, idx) => (
                  <CombinedRowTr
                    key={combinedRowKey(row)}
                    row={row}
                    buildingCell={
                      idx === 0 ? (
                        <span className="font-medium text-gray-900">{entry.buildingName}</span>
                      ) : (
                        <span className="text-gray-300 select-none">↳</span>
                      )
                    }
                    showPaid={showPaid}
                    onTogglePaid={onTogglePaid}
                    savingId={savingId}
                    onToggleRecurringPaid={onToggleRecurringPaid}
                    savingRecurringId={savingRecurringId}
                  />
                ))}
              </Fragment>
            );
          })}
        </tbody>
      </table>
    </div>
  );

  return (
    <div className="space-y-4">
      <div className="rounded-lg border border-gray-200 bg-gray-50 px-4 py-3">
        <RevenueLine revenueCents={yearRevenueCents} />
      </div>

      {combined.length === 0 ? (
        <p className="text-sm text-gray-400">No deals.</p>
      ) : (
        <div className="rounded-lg border border-gray-200 bg-white">
          <div className="flex items-center gap-3 border-b border-gray-100 px-3 py-2">
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search projects…"
              className="w-52 rounded-md border border-gray-300 px-2.5 py-1 text-sm focus:border-pink-500 focus:outline-none focus:ring-1 focus:ring-pink-500"
            />
            <div className="ml-auto flex items-center gap-2">
              <SortPopover sort={sort} onChange={setSort} />
              <FilterPopover
                paidFilter={paidFilter}
                onPaidFilterChange={setPaidFilter}
                selectedTypes={selectedTypes}
                onToggleType={toggleType}
                onClear={() => {
                  setPaidFilter("all");
                  setSelectedTypes(new Set(ALL_PROJECT_TYPES));
                }}
              />
            </div>
          </div>

          {visibleRows.length === 0 ? (
            <p className="p-4 text-center text-sm text-gray-400">No deals match the current filters.</p>
          ) : (
            <>
              {eligibleRows.length > 0 && renderTable(eligibleRows, true)}
              {notEligibleRows.length > 0 && (
                <>
                  <div className="flex items-center gap-1 border-y border-gray-200 bg-gray-50 px-3 py-2 text-sm font-semibold text-gray-700">
                    Not eligible
                    <span className="font-normal text-gray-500">({notEligibleRows.length})</span>
                    <InfoTip text="Rows that earn $0 commission: a margin under 10%, no sales rep assigned, or a janitorial contract month past its second year." />
                  </div>
                  {renderTable(notEligibleRows, false)}
                </>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}

export function CommissionByRep({
  years,
  selectedYear,
  reps,
  payrollAnchor,
  rules,
}: {
  years: number[];
  selectedYear: number;
  reps: RepGroup[];
  payrollAnchor: string;
  /** Commission rules from Settings (loadPayrollRules) */
  rules: PayrollRules;
}) {
  const [dealsByOwner, setDealsByOwner] = useState<Record<string, CommissionDealRow[]>>(() =>
    Object.fromEntries(reps.map((g) => [g.ownerId ?? "unassigned", g.deals]))
  );
  const [savingId, setSavingId] = useState<string | null>(null);

  const [recurringByOwner, setRecurringByOwner] = useState<Record<string, RecurringCommissionRow[]>>(() =>
    Object.fromEntries(reps.map((g) => [g.ownerId ?? "unassigned", g.recurringRows]))
  );
  const [savingRecurringId, setSavingRecurringId] = useState<string | null>(null);
  const [paidTarget, setPaidTarget] = useState<PaidTarget | null>(null);

  // Marking a combined row paid marks the project AND every change order
  // rolled into it together, in one action, they're always toggled in
  // lockstep now rather than separately (see includedChangeOrders).
  // paidOn is the "YYYY-MM-DD" it was paid, or null to mark it not paid.
  async function setPaid(row: CommissionDealRow, ownerKey: string, paidOn: string | null) {
    const paid = paidOn != null;
    setSavingId(row.projectId);
    setDealsByOwner((prev) => ({
      ...prev,
      [ownerKey]: prev[ownerKey].map((d) =>
        d.projectId === row.projectId ? { ...d, paidAt: paid ? `${paidOn}T12:00:00.000Z` : null } : d
      ),
    }));
    try {
      const results = await Promise.all([
        fetch(`/api/erp/projects/${row.projectId}`, {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ commissionPaid: paid, commissionPaidOn: paidOn, commissionCents: row.commissionCents }),
        }),
        ...row.includedChangeOrders.map((co) =>
          fetch(`/api/erp/projects/${row.projectId}/change-orders/${co.id}`, {
            method: "PATCH",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ commissionPaid: paid, commissionPaidOn: paidOn }),
          })
        ),
      ]);
      if (results.some((r) => !r.ok)) throw new Error("Failed to update");
    } catch {
      setDealsByOwner((prev) => ({
        ...prev,
        [ownerKey]: prev[ownerKey].map((d) => (d.projectId === row.projectId ? { ...d, paidAt: row.paidAt } : d)),
      }));
    } finally {
      setSavingId(null);
    }
  }

  async function setRecurringPaid(row: RecurringCommissionRow, ownerKey: string, paidOn: string | null) {
    const paid = paidOn != null;
    setSavingRecurringId(row.periodId);
    setRecurringByOwner((prev) => ({
      ...prev,
      [ownerKey]: prev[ownerKey].map((r) =>
        r.periodId === row.periodId ? { ...r, paidAt: paid ? `${paidOn}T12:00:00.000Z` : null } : r
      ),
    }));
    try {
      const res = await fetch(`/api/erp/buildings/${row.buildingId}/recurring-contract/periods/${row.periodId}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ commissionPaid: paid, commissionPaidOn: paidOn, commissionCents: row.commissionCents }),
      });
      if (!res.ok) throw new Error("Failed to update");
    } catch {
      setRecurringByOwner((prev) => ({
        ...prev,
        [ownerKey]: prev[ownerKey].map((r) => (r.periodId === row.periodId ? { ...r, paidAt: row.paidAt } : r)),
      }));
    } finally {
      setSavingRecurringId(null);
    }
  }

  const totalCommission = reps.reduce((s, r) => s + r.totalCommissionCents, 0);
  const totalPaid = reps.reduce((s, r) => s + r.paidCommissionCents, 0);

  const yearEndKey = `${selectedYear}-12-31` < todayEasternKey() ? `${selectedYear}-12-31` : todayEasternKey();
  return (
    <RulesContext.Provider value={{ rules, yearEndKey }}>
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap gap-4 text-sm text-gray-600">
          <p>Total commission ({selectedYear}): <span className="font-semibold text-gray-900">{centsToDollars(totalCommission)}</span></p>
          <p>Paid: <span className="font-semibold text-gray-900">{centsToDollars(totalPaid)}</span></p>
        </div>
        <YearTabs years={years} selectedYear={selectedYear} />
      </div>

      {reps.length === 0 ? (
        <p className="rounded-lg border border-gray-200 bg-white p-4 text-center text-sm text-gray-400">
          No deals with a contract value in {selectedYear}.
        </p>
      ) : (
        <DetailTabs
          tabs={reps.map((group) => {
            const key = group.ownerId ?? "unassigned";
            return {
              label: group.ownerName,
              content: (
                <RepPanel
                  yearRevenueCents={group.yearRevenueCents}
                  deals={dealsByOwner[key] ?? []}
                  savingId={savingId}
                  onTogglePaid={(row) => setPaidTarget({ kind: "deal", ownerKey: key, row })}
                  recurringRows={recurringByOwner[key] ?? []}
                  savingRecurringId={savingRecurringId}
                  onToggleRecurringPaid={(row) => setPaidTarget({ kind: "recurring", ownerKey: key, row })}
                />
              ),
            };
          })}
        />
      )}

      <PaidDateModal
        target={paidTarget}
        payrollAnchor={payrollAnchor}
        onClose={() => setPaidTarget(null)}
        onSave={(paidOn) => {
          const t = paidTarget;
          setPaidTarget(null);
          if (!t) return;
          if (t.kind === "deal") setPaid(t.row, t.ownerKey, paidOn);
          else setRecurringPaid(t.row, t.ownerKey, paidOn);
        }}
      />
    </div>
    </RulesContext.Provider>
  );
}
