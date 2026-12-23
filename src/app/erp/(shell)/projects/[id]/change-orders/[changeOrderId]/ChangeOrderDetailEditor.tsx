"use client";

import { canCompleteChangeOrder, changeOrderStatusLabel } from "@/lib/erp/changeOrderStatus";
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { DetailTabs } from "@/app/erp/components/DetailTabs";
import { ChangeOrderLaborersSection } from "./ChangeOrderLaborersSection";
import { ChangeOrderMaterialsSection, type CoMaterialRow } from "./ChangeOrderMaterialsSection";
import { ChangeOrderContractorsSection, type ContractorRow, type ContractorOption } from "./ChangeOrderContractorsSection";
import { ProjectSafetySection } from "../../ProjectSafetySection";
import type { SafetyCheck } from "../../ProjectSafetySection";
import { StatusNoteLine } from "../../ProjectChangeOrdersSection";
import { HolidayHint } from "@/app/erp/components/HolidayHint";
import { centsToDollars } from "@/lib/erp/money";
import { Button, inputClass, labelClass } from "@/app/erp/components/ui";
import { computeChangeOrderLaborEstimate, deriveChangeOrderSupervisorCount, getChangeOrderLaborRates } from "@/lib/changeOrderLaborRates";
import { usePricingSettings } from "@/app/components/PricingSettingsProvider";

const input = inputClass.md;
const label = labelClass.default;

const STATUSES = ["DRAFT", "SUBMITTED", "APPROVED", "REJECTED", "VOID", "BILLING", "COMPLETED"] as const;
type Status = (typeof STATUSES)[number];

const STATUS_COLORS: Record<Status, string> = {
  DRAFT: "bg-gray-200 text-gray-700",
  SUBMITTED: "bg-blue-100 text-blue-700",
  APPROVED: "bg-green-100 text-green-700",
  REJECTED: "bg-red-100 text-red-700",
  VOID: "bg-amber-100 text-amber-700",
  BILLING: "bg-emerald-100 text-emerald-700",
  COMPLETED: "bg-emerald-100 text-emerald-700",
};

export type ChangeOrderDetailData = {
  id: string;
  createdAt: string;
  requestedDate: string | null;
  startDate: string | null;
  endDate: string | null;
  completedAt: string | null;
  title: string;
  description: string | null;
  requestedBy: string | null;
  supervisor: string | null;
  status: Status;
  billingStatus: string | null;
  /** Why it was rejected or voided, who wrote it (email), and when (ISO). */
  statusNote: string | null;
  statusNoteBy: string | null;
  statusNoteAt: string | null;
  percentInvoiced: number;
  estimatedCostCents: number | null;
  estimatedDays: number | null;
  contractValueCents: number | null;
  estMaterialCents: number | null;
  estTravelCents: number | null;
  estLaborCents: number | null;
  actualLaborCents: number | null;
  actualMaterialCents: number | null;
  actualTravelCents: number | null;
  estHours: number | null;
  actualHours: number | null;
  estLaborers: number | null;
  estSupervisors: number | null;
  noCrewRequired: boolean;
  computedLaborCents: number;
  computedMaterialCents: number;
  materialEntries: CoMaterialRow[];
  laborers: { id: string; employeeId: string | null; name: string; role: string | null; workDate: string; hours: number; clockIn: string | null; regHours: number; otHours: number; hourlyRateCents: number; taskDescription: string | null; qualityRating: string | null; qualityNotes: string | null; completed: boolean }[];
};

export type EmployeeOption = {
  id: string;
  firstName: string;
  lastName: string;
  email?: string | null;
  status: string;
  hourlyPayCents: number | null;
  role: string | null;
};

function LaborerMultiSelect({
  employees,
  selectedIds,
  onChange,
}: {
  employees: EmployeeOption[];
  selectedIds: string[];
  onChange: (ids: string[]) => void;
}) {
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    function handleClickOutside(e: MouseEvent) {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
        setQuery("");
      }
    }
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, []);

  const filtered = employees.filter((e) =>
    `${e.firstName} ${e.lastName}`.toLowerCase().includes(query.toLowerCase()),
  );

  function toggle(id: string) {
    onChange(selectedIds.includes(id) ? selectedIds.filter((x) => x !== id) : [...selectedIds, id]);
  }

  function remove(id: string) {
    onChange(selectedIds.filter((x) => x !== id));
  }

  const selectedEmployees = employees.filter((e) => selectedIds.includes(e.id));

  return (
    <div ref={containerRef} className="relative mt-1">
      <div
        className="min-h-[38px] w-full cursor-text rounded-md border border-gray-300 bg-white px-2 py-1.5 focus-within:border-pink-500 focus-within:ring-1 focus-within:ring-pink-500"
        onClick={() => setOpen(true)}
      >
        <div className="flex flex-wrap gap-1.5">
          {selectedEmployees.map((e) => {
            const name = `${e.firstName} ${e.lastName}`.trim();
            return (
              <span
                key={e.id}
                className="flex items-center gap-1 rounded bg-pink-100 px-2 py-0.5 text-xs font-medium text-pink-800"
              >
                {name}
                <button
                  type="button"
                  onMouseDown={(ev) => { ev.stopPropagation(); remove(e.id); }}
                  className="ml-0.5 text-pink-500 hover:text-pink-700"
                  aria-label={`Remove ${name}`}
                >
                  ×
                </button>
              </span>
            );
          })}
          <input
            type="text"
            className="min-w-[120px] flex-1 bg-transparent text-sm text-gray-900 placeholder-gray-400 outline-none"
            placeholder={selectedIds.length === 0 ? "Search laborers…" : ""}
            value={query}
            onChange={(e) => { setQuery(e.target.value); setOpen(true); }}
            onFocus={() => setOpen(true)}
          />
        </div>
      </div>
      {open && (
        <ul className="absolute z-10 mt-1 max-h-52 w-full overflow-auto rounded-md border border-gray-200 bg-white py-1 shadow-lg">
          {filtered.length === 0 ? (
            <li className="px-3 py-2 text-sm text-gray-400">No results</li>
          ) : (
            filtered.map((e) => {
              const name = `${e.firstName} ${e.lastName}`.trim();
              const selected = selectedIds.includes(e.id);
              return (
                <li
                  key={e.id}
                  onMouseDown={(ev) => { ev.preventDefault(); toggle(e.id); setQuery(""); }}
                  className={`flex cursor-pointer items-center gap-2 px-3 py-2 text-sm hover:bg-pink-50 ${selected ? "font-medium text-pink-700" : "text-gray-800"}`}
                >
                  <span className={`flex h-4 w-4 shrink-0 items-center justify-center rounded border ${selected ? "border-pink-500 bg-pink-500 text-white" : "border-gray-300"}`}>
                    {selected && (
                      <svg viewBox="0 0 12 12" fill="currentColor" className="h-2.5 w-2.5">
                        <path d="M10 3L5 8.5 2 5.5" stroke="currentColor" strokeWidth="1.5" fill="none" strokeLinecap="round" strokeLinejoin="round" />
                      </svg>
                    )}
                  </span>
                  {name}
                </li>
              );
            })
          )}
        </ul>
      )}
    </div>
  );
}

function PmCombobox({
  employees,
  value,
  onChange,
}: {
  employees: EmployeeOption[];
  value: string;
  onChange: (name: string) => void;
}) {
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const blurRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const filtered = query.trim()
    ? employees.filter((e) => `${e.firstName} ${e.lastName}`.toLowerCase().includes(query.toLowerCase()))
    : employees;

  return (
    <div className="relative mt-1">
      <input
        type="text"
        autoComplete="off"
        className="w-full rounded-md border border-gray-300 bg-white px-3 py-2 text-sm text-gray-900 focus:border-pink-500 focus:outline-none focus:ring-1 focus:ring-pink-500"
        placeholder="Search employees…"
        value={open ? query : value}
        onFocus={() => { setQuery(""); setOpen(true); }}
        onChange={(e) => { setQuery(e.target.value); setOpen(true); if (value) onChange(""); }}
        onBlur={() => { blurRef.current = setTimeout(() => setOpen(false), 150); }}
      />
      {open && filtered.length > 0 && (
        <ul className="absolute z-20 mt-1 max-h-52 w-full overflow-auto rounded-md border border-gray-200 bg-white py-1 shadow-lg text-sm">
          {filtered.map((e) => {
            const name = `${e.firstName} ${e.lastName}`.trim();
            return (
              <li
                key={e.id}
                onMouseDown={(ev) => {
                  ev.preventDefault();
                  if (blurRef.current) clearTimeout(blurRef.current);
                  onChange(name);
                  setQuery(name);
                  setOpen(false);
                }}
                className="cursor-pointer px-3 py-2 text-gray-900 hover:bg-pink-50 hover:text-pink-700"
              >
                {name}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

export function ChangeOrderDetailEditor({
  projectId,
  projectTitle,
  laborRateCard,
  data,
  employees,
  signingContent,
  isSupervisor,
  isEmployee,
  safetyChecks = [],
  safetyPassedKeys = [],
  hasApprovedCheckToday,
  contractors = [],
  contractorRows = [],
}: {
  projectId: string;
  projectTitle: string;
  /** This project's Labor rates override (see Project.laborRateCard) — falls
   * back to the Settings page rate via getChangeOrderLaborRates. */
  laborRateCard?: unknown;
  data: ChangeOrderDetailData;
  employees: EmployeeOption[];
  signingContent?: React.ReactNode;
  isSupervisor?: boolean;
  isEmployee?: boolean;
  safetyChecks?: SafetyCheck[];
  safetyPassedKeys?: string[];
  hasApprovedCheckToday?: boolean;
  contractors?: ContractorOption[];
  contractorRows?: ContractorRow[];
}) {
  const router = useRouter();
  const pricingSettings = usePricingSettings();
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [error, setError] = useState("");

  const [title, setTitle] = useState(data.title);
  const [status, setStatus] = useState<Status>(data.status);
  // Rejecting or voiding asks why; the API refuses the change without it.
  const [statusNote, setStatusNote] = useState("");
  const needsNote = (status === "REJECTED" || status === "VOID") && status !== data.status;
  const [requestedDate, setRequestedDate] = useState(
    data.requestedDate ? data.requestedDate.slice(0, 10) : "",
  );
  const [startDate, setStartDate] = useState(
    data.startDate ? data.startDate.slice(0, 10) : "",
  );
  // endDate doubles as the CO's completed date — the two aren't a
  // meaningfully distinct concept for a CO, so there's only one field on
  // screen (see the merged "End date" block below and the server-side
  // sync in the PATCH route). Falls back to data.completedAt so a CO
  // completed before this merge still shows its date here.
  const [endDate, setEndDate] = useState(
    (data.endDate ?? data.completedAt) ? (data.endDate ?? data.completedAt)!.slice(0, 10) : "",
  );
  const [requestedBy, setRequestedBy] = useState(data.requestedBy || "");
  const [supervisor, setSupervisor] = useState(data.supervisor || "");
  const [comments, setComments] = useState(data.description || "");
  const [estimatedCost, setEstimatedCost] = useState(
    data.estimatedCostCents != null ? (data.estimatedCostCents / 100).toFixed(2) : "",
  );
  const [estimatedDays, setEstimatedDays] = useState(
    data.estimatedDays != null ? String(data.estimatedDays) : "",
  );
  const [contractValue, setContractValue] = useState(
    data.contractValueCents != null ? (data.contractValueCents / 100).toFixed(2) : "",
  );
  const [estMaterial, setEstMaterial] = useState(
    data.estMaterialCents != null ? (data.estMaterialCents / 100).toFixed(2) : "",
  );
  const [estTravel, setEstTravel] = useState(
    data.estTravelCents != null ? (data.estTravelCents / 100).toFixed(2) : "",
  );
  const [estLabor, setEstLabor] = useState(
    data.estLaborCents != null ? (data.estLaborCents / 100).toFixed(2) : "",
  );
  const [actualTravel, setActualTravel] = useState(
    data.actualTravelCents != null ? (data.actualTravelCents / 100).toFixed(2) : "",
  );
  // No longer editable (see PricingSettings.coDayHours) — kept as a
  // plain value, not state, so saving this CO round-trips whatever was
  // already stored instead of silently resetting older records to 8.
  const estHours = data.estHours != null ? String(data.estHours) : "";
  const [actualHours, setActualHours] = useState(data.actualHours != null ? String(data.actualHours) : "");
  const [estLaborers, setEstLaborers] = useState(data.estLaborers != null ? String(data.estLaborers) : "");
  const [estSupervisors, setEstSupervisors] = useState(data.estSupervisors != null ? String(data.estSupervisors) : "");
  const [noCrewRequired, setNoCrewRequired] = useState(data.noCrewRequired);
  function handleNoCrewRequiredChange(checked: boolean) {
    setNoCrewRequired(checked);
    if (checked) {
      setEstLaborers("");
      setEstSupervisors("");
    }
  }
  // Auto-fills # of supervisors from # of laborers (a crew always needs at
  // least one — see deriveChangeOrderSupervisorCount), same as the create
  // forms' ChangeOrderLaborEstimator. Starts "touched" if this CO already had
  // a real saved value, so opening an existing CO and tweaking crew size
  // doesn't silently overwrite a supervisor count someone set on purpose.
  const estSupervisorsTouchedRef = useRef(data.estSupervisors != null);
  useEffect(() => {
    if (estSupervisorsTouchedRef.current) return;
    const derived = deriveChangeOrderSupervisorCount(Number(estLaborers) || 0);
    const derivedStr = derived > 0 ? String(derived) : "";
    if (estSupervisors !== derivedStr) setEstSupervisors(derivedStr);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [estLaborers]);
  function handleEstSupervisorsChange(v: string) {
    estSupervisorsTouchedRef.current = true;
    setEstSupervisors(v);
  }
  const actualLaborers = data.laborers.filter((l) => !l.role?.toLowerCase().includes("supervisor")).length;
  const actualSupervisors = data.laborers.filter((l) => l.role?.toLowerCase().includes("supervisor")).length;

  // Two calculated numbers from the crew estimate above — see
  // ChangeOrderLaborEstimator for the same math on the create forms. No
  // hours input here either — a flat day per person (Settings, Pricing)
  // is always assumed. Price uses this project's Labor rates
  // (billing rate, has margin); labor cost uses the fixed actual pay rate.
  // Purely a suggestion: "Use this price" is the only thing that writes into
  // contractValue/estLabor below.
  const crewCounts = { cleanerCount: Number(estLaborers) || 0, supervisorCount: Number(estSupervisors) || 0, hours: pricingSettings.coDayHours };
  const priceEstimate = computeChangeOrderLaborEstimate(crewCounts, getChangeOrderLaborRates(laborRateCard, pricingSettings.coPriceRates));
  const costEstimate = computeChangeOrderLaborEstimate(crewCounts, pricingSettings.coCostRates);
  function useCalculatedPrice() {
    setContractValue((priceEstimate.totalCents / 100).toFixed(2));
    setEstLabor((costEstimate.totalCents / 100).toFixed(2));
  }
  const [liveMaterialCents, setLiveMaterialCents] = useState(data.computedMaterialCents);
  const [notifyEmployeeIds, setNotifyEmployeeIds] = useState<string[]>([]);
  const [notifyLoading, setNotifyLoading] = useState(false);
  const [notifyResult, setNotifyResult] = useState<{ ok: boolean; msg: string } | null>(null);
  const notifiableEmployees = employees.filter((e) => e.email);

  async function handleSave() {
    if (!title.trim()) { setError("Title is required."); return; }
    if (needsNote && !statusNote.trim()) { setError(`Write why this change order is being ${status === "VOID" ? "voided" : "rejected"}.`); return; }
    setSaving(true);
    setError("");
    try {
      const res = await fetch(`/api/erp/projects/${projectId}/change-orders/${data.id}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          title: title.trim(),
          status,
          ...(needsNote ? { statusNote: statusNote.trim() } : {}),
          requestedDate: requestedDate || null,
          startDate: startDate || null,
          endDate: endDate || null,
          requestedBy: requestedBy.trim() || null,
          supervisor: supervisor.trim() || null,
          description: comments.trim() || null,
          estimatedCost: estimatedCost.trim() || null,
          estimatedDays: estimatedDays.trim() || null,
          contractValue: contractValue.trim() || null,
          estMaterial: estMaterial.trim() || null,
          estTravel: estTravel.trim() || null,
          estLabor: estLabor.trim() || null,
          // Actual labor/material aren't hand-entered (see the read-only "from
          // laborers/materials log" display below) — send the live computed
          // totals, not a value captured once at mount, so a material entry
          // added earlier in this session doesn't get silently reverted on save.
          actualLabor: (data.computedLaborCents / 100).toFixed(2),
          actualMaterial: (liveMaterialCents / 100).toFixed(2),
          actualTravel: actualTravel.trim() || null,
          estHours: estHours.trim() || null,
          actualHours: actualHours.trim() || null,
          estLaborers: estLaborers.trim() || null,
          estSupervisors: estSupervisors.trim() || null,
          noCrewRequired,
        }),
      });
      const json = (await res.json()) as { error?: string };
      if (!res.ok) { setError(json.error || "Failed to save"); return; }
      router.refresh();
    } catch {
      setError("Network error");
    } finally {
      setSaving(false);
    }
  }

  async function handleDelete() {
    setDeleting(true);
    setError("");
    try {
      const res = await fetch(`/api/erp/projects/${projectId}/change-orders/${data.id}`, {
        method: "DELETE",
      });
      if (!res.ok) {
        const json = (await res.json().catch(() => ({}))) as { error?: string };
        setError(json.error || "Failed to delete");
        setDeleting(false);
        return;
      }
      router.push(`/erp/projects/${projectId}`);
    } catch {
      setError("Network error");
      setDeleting(false);
    }
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <Link
            href={`/erp/projects/${projectId}`}
            className="flex items-center gap-1 text-xs text-pink-600 hover:underline"
          >
            ← Project details
          </Link>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <h1 className="text-xl font-semibold text-gray-900">{title}</h1>
            <span className={`shrink-0 rounded px-2 py-0.5 text-[10px] font-semibold uppercase ${STATUS_COLORS[data.status]}`}>
              {data.status}
            </span>
          </div>
          <div className="mt-1">
            <a
              href={`/erp/projects/${projectId}`}
              className="text-xs text-gray-500 hover:text-gray-700 hover:underline"
            >
              {projectTitle}
            </a>
          </div>
        </div>
        <CoForDate startIso={data.startDate ?? data.requestedDate} endIso={data.endDate} />
      </div>

      {isSupervisor ? (
        <ChangeOrderLaborersSection
          projectId={projectId}
          changeOrderId={data.id}
          initialLaborers={data.laborers}
          employees={employees}
          safetyPassedKeys={safetyPassedKeys}
          hasApprovedCheckToday={hasApprovedCheckToday}
        />
      ) : isEmployee ? (
        <ChangeOrderLaborersSection
          projectId={projectId}
          changeOrderId={data.id}
          initialLaborers={data.laborers}
          employees={employees}
          canEdit={false}
          showFinancials={false}
        />
      ) : (
      <DetailTabs tabs={[
        {
          label: "Details",
          content: (
            <>
              <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                <div className="sm:col-span-2">
                  <label className={label} htmlFor="co-title">Title *</label>
                  <input id="co-title" required className={input} value={title} onChange={(e) => setTitle(e.target.value)} />
                </div>
                <div>
                  <label className={label} htmlFor="co-status">Status</label>
                  <select id="co-status" className={input} value={status} onChange={(e) => setStatus(e.target.value as Status)}>
                    {STATUSES.map((s) => (
                      <option key={s} value={s} disabled={(s === "BILLING" || s === "COMPLETED") && !canCompleteChangeOrder(data.status)}>
                        {changeOrderStatusLabel(s)}
                      </option>
                    ))}
                  </select>
                  {status !== data.status ? (
                    <p className="mt-1 text-xs text-amber-700" role="status">
                      This change is not saved yet. Click Save changes to persist the {changeOrderStatusLabel(status)} status.
                    </p>
                  ) : null}
                </div>
                {needsNote ? (
                  <div className="sm:col-span-2 lg:col-span-3">
                    <label className={label} htmlFor="co-status-note">Why is it being {status === "VOID" ? "voided" : "rejected"}? *</label>
                    <textarea
                      id="co-status-note"
                      className={input}
                      rows={2}
                      maxLength={1000}
                      autoFocus
                      value={statusNote}
                      placeholder={status === "VOID" ? "Entered twice, replaced by another change order…" : "Customer declined the price…"}
                      onChange={(e) => setStatusNote(e.target.value)}
                    />
                  </div>
                ) : data.statusNote && (data.status === "REJECTED" || data.status === "VOID") && status === data.status ? (
                  <div className="sm:col-span-2 lg:col-span-3">
                    <StatusNoteLine status={data.status} note={data.statusNote} by={data.statusNoteBy} at={data.statusNoteAt} />
                  </div>
                ) : null}
                <div>
                  <label className={label} htmlFor="co-requested-date">Requested date</label>
                  <input
                    id="co-requested-date"
                    type="date"
                    className={input}
                    value={requestedDate}
                    onChange={(e) => setRequestedDate(e.target.value)}
                  />
                </div>
                <div>
                  <label className={label} htmlFor="co-start-date">
                    Start date
                  </label>
                  <input
                    id="co-start-date"
                    type="date"
                    className={input}
                    value={startDate}
                    onChange={(e) => setStartDate(e.target.value)}
                  />
                  <HolidayHint value={startDate} />
                </div>
                <div className="flex flex-col gap-2">
                  <label className={label} htmlFor="co-end-date">
                    End date
                  </label>
                  <div className="flex items-center gap-2">
                    <input
                      id="co-end-date"
                      type="date"
                      className={`${input} mt-0`}
                      value={endDate}
                      onChange={(e) => setEndDate(e.target.value)}
                    />
                    {status === "APPROVED" && canCompleteChangeOrder(data.status) && (
                      <button
                        type="button"
                        disabled={saving}
                        onClick={async () => {
                          const date = endDate || new Date().toISOString().slice(0, 10);
                          setStatus("COMPLETED");
                          setEndDate(date);
                          setSaving(true);
                          setError("");
                          try {
                            const res = await fetch(`/api/erp/projects/${projectId}/change-orders/${data.id}`, {
                              method: "PATCH",
                              headers: { "content-type": "application/json" },
                              body: JSON.stringify({ status: "COMPLETED", endDate: date }),
                            });
                            const json = (await res.json()) as { error?: string };
                            if (!res.ok) { setError(json.error || "Failed to save"); setStatus(data.status); return; }
                            router.refresh();
                          } catch {
                            setError("Network error");
                            setStatus(data.status);
                          } finally {
                            setSaving(false);
                          }
                        }}
                        className="shrink-0 rounded-md bg-emerald-600 px-3 py-2 text-xs font-medium text-white hover:bg-emerald-500 disabled:opacity-50"
                      >
                        {saving ? "Saving…" : "Mark complete"}
                      </button>
                    )}
                    {(status === "COMPLETED" || status === "BILLING") && (
                      <span className="shrink-0 rounded-full bg-emerald-100 px-2.5 py-1 text-xs font-semibold text-emerald-700">
                        Complete ✓
                      </span>
                    )}
                  </div>
                  <HolidayHint value={endDate} />
                </div>
                <div>
                  <label className={label} htmlFor="co-requested-by">Requested by</label>
                  <input id="co-requested-by" className={input} value={requestedBy} onChange={(e) => setRequestedBy(e.target.value)} />
                </div>
                <div>
                  <label className={label}>Sueep PM</label>
                  <PmCombobox employees={employees} value={supervisor} onChange={setSupervisor} />
                </div>
                <div>
                  <label className={label} htmlFor="co-est-cost">Estimated cost (USD)</label>
                  <div className="relative">
                    <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-sm text-gray-400">$</span>
                    <input id="co-est-cost" type="number" min={0} step="0.01" inputMode="decimal" className={`${input} pl-7`} placeholder="1250.00" value={estimatedCost} onChange={(e) => setEstimatedCost(e.target.value)} />
                  </div>
                </div>
                <div>
                  <label className={label} htmlFor="co-est-days">Schedule impact (days)</label>
                  <input id="co-est-days" type="number" min={0} step={1} className={input} value={estimatedDays} onChange={(e) => setEstimatedDays(e.target.value)} />
                </div>
                <div className="sm:col-span-2 lg:col-span-3">
                  <label className={label} htmlFor="co-comments">Comments</label>
                  <textarea id="co-comments" rows={4} className={input} value={comments} onChange={(e) => setComments(e.target.value)} />
                </div>
              </div>

              {error ? <p className="mt-3 text-sm text-red-600" role="alert">{error}</p> : null}

              <div className="mt-4 flex flex-wrap items-center gap-3">
                <Button size="md" type="button"
                  disabled={saving}
                  onClick={handleSave}>
                  {saving ? "Saving…" : "Save changes"}
                </Button>
                {confirmDelete ? (
                  <span className="inline-flex items-center gap-2">
                    <span className="text-sm text-gray-600">Delete this change order?</span>
                    <button
                      type="button"
                      disabled={deleting}
                      onClick={handleDelete}
                      className="rounded-md bg-red-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-red-500 disabled:opacity-50"
                    >
                      {deleting ? "Deleting…" : "Yes, delete"}
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmDelete(false)}
                      className="rounded-md border border-gray-300 px-3 py-1.5 text-sm text-gray-700 hover:bg-gray-100"
                    >
                      Cancel
                    </button>
                  </span>
                ) : (
                  <button
                    type="button"
                    onClick={() => setConfirmDelete(true)}
                    className="rounded-md border border-red-200 px-3 py-1.5 text-sm text-red-600 hover:bg-red-50"
                  >
                    Delete
                  </button>
                )}
              </div>
            </>
          ),
        },
        {
          label: "Financials",
          content: (
            <>
              {/* Contract value — standalone at top */}
              <div className="mb-6">
                <h3 className="text-xs font-semibold uppercase tracking-wide text-gray-500">Contract value (USD)</h3>
                <div className="mt-3 max-w-xs">
                  <label className={label} htmlFor="co-contract-value">Contract value</label>
                  <div className="relative">
                    <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-sm text-gray-400">$</span>
                    <input id="co-contract-value" type="number" min={0} step="0.01" inputMode="decimal" className={`${input} pl-7`} placeholder="0.00" value={contractValue} onChange={(e) => setContractValue(e.target.value)} />
                  </div>
                </div>
              </div>

              {/* Estimated vs Actual columns */}
              <div className="grid grid-cols-2 gap-6">
                <div>
                  <h3 className="text-xs font-semibold uppercase tracking-wide text-gray-500 mb-3">Estimated</h3>
                  <div className="space-y-3">
                    <div>
                      <label className={label} htmlFor="co-est-labor">Labor ($)</label>
                      <input id="co-est-labor" type="number" min={0} step="0.01" inputMode="decimal" className={input} placeholder="0.00" value={estLabor} onChange={(e) => setEstLabor(e.target.value)} />
                    </div>
                    <div>
                      <label className={label} htmlFor="co-est-material">Material ($)</label>
                      <input id="co-est-material" type="number" min={0} step="0.01" inputMode="decimal" className={input} placeholder="0.00" value={estMaterial} onChange={(e) => setEstMaterial(e.target.value)} />
                    </div>
                    <div>
                      <label className={label} htmlFor="co-est-travel">Travel ($)</label>
                      <input id="co-est-travel" type="number" min={0} step="0.01" inputMode="decimal" className={input} placeholder="0.00" value={estTravel} onChange={(e) => setEstTravel(e.target.value)} />
                    </div>
                    <label className="flex items-center gap-2 text-xs text-gray-600">
                      <input
                        type="checkbox"
                        checked={noCrewRequired}
                        onChange={(e) => handleNoCrewRequiredChange(e.target.checked)}
                        className="h-3.5 w-3.5 rounded border-gray-300 text-pink-600 focus:ring-pink-500"
                      />
                      No crew required (material-only, price adjustment, subcontracted, etc.)
                    </label>
                    <div>
                      <label className={label} htmlFor="co-est-laborers"># of laborers</label>
                      <input id="co-est-laborers" type="number" min={0} step={1} className={input} placeholder="0" value={estLaborers} disabled={noCrewRequired} onChange={(e) => setEstLaborers(e.target.value)} />
                    </div>
                    <div>
                      <label className={label} htmlFor="co-est-supervisors"># of supervisors</label>
                      <input id="co-est-supervisors" type="number" min={0} step={1} className={input} placeholder="0" value={estSupervisors} disabled={noCrewRequired} onChange={(e) => handleEstSupervisorsChange(e.target.value)} />
                      <p className="mt-1 text-[11px] text-gray-400">Auto-filled from crew size, adjust if needed.</p>
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-2 rounded-md bg-gray-50 px-3 py-2 text-xs">
                      <span className="text-gray-700">
                        Price: <span className="font-semibold text-gray-900">{centsToDollars(priceEstimate.totalCents)}</span>
                        {" · "}
                        Labor cost: <span className="font-semibold text-gray-900">{centsToDollars(costEstimate.totalCents)}</span>
                      </span>
                      <button
                        type="button"
                        disabled={priceEstimate.totalCents === 0 && costEstimate.totalCents === 0}
                        onClick={useCalculatedPrice}
                        className="rounded-md border border-pink-300 bg-white px-2.5 py-1 text-xs font-semibold text-pink-700 hover:bg-pink-50 disabled:cursor-not-allowed disabled:opacity-40"
                      >
                        Use this price
                      </button>
                    </div>
                  </div>
                </div>

                <div>
                  <h3 className="text-xs font-semibold uppercase tracking-wide text-gray-500 mb-3">Actual</h3>
                  <div className="space-y-3">
                    <div>
                      <p className={label}>Labor ($)</p>
                      <p className="mt-1 rounded-md border border-gray-200 bg-gray-100 px-3 py-2 text-sm text-gray-800">
                        {centsToDollars(data.computedLaborCents)}
                        <span className="ml-2 text-xs text-gray-400">from laborers log</span>
                      </p>
                    </div>
                    <div>
                      <p className={label}>Material ($)</p>
                      <p className="mt-1 rounded-md border border-gray-200 bg-gray-100 px-3 py-2 text-sm text-gray-800">
                        {centsToDollars(liveMaterialCents)}
                        <span className="ml-2 text-xs text-gray-400">from materials log</span>
                      </p>
                    </div>
                    <div>
                      <label className={label} htmlFor="co-actual-travel">Travel ($)</label>
                      <input id="co-actual-travel" type="number" min={0} step="0.01" inputMode="decimal" className={input} placeholder="0.00" value={actualTravel} onChange={(e) => setActualTravel(e.target.value)} />
                    </div>
                    <div>
                      <label className={label} htmlFor="co-actual-hours">Hours</label>
                      <input id="co-actual-hours" type="number" min={0} step="0.5" className={input} placeholder="0" value={actualHours} onChange={(e) => setActualHours(e.target.value)} />
                    </div>
                    <div>
                      <p className={label}># of laborers</p>
                      <p className="mt-1 rounded-md border border-gray-200 bg-gray-100 px-3 py-2 text-sm text-gray-800">
                        {actualLaborers}
                        <span className="ml-2 text-xs text-gray-400">from laborers log</span>
                      </p>
                    </div>
                    <div>
                      <p className={label}># of supervisors</p>
                      <p className="mt-1 rounded-md border border-gray-200 bg-gray-100 px-3 py-2 text-sm text-gray-800">
                        {actualSupervisors}
                        <span className="ml-2 text-xs text-gray-400">from laborers log</span>
                      </p>
                    </div>
                  </div>
                </div>
              </div>

              {error ? <p className="mt-3 text-sm text-red-600" role="alert">{error}</p> : null}

              <div className="mt-6">
                <Button size="md" type="button"
                  disabled={saving}
                  onClick={handleSave}>
                  {saving ? "Saving…" : "Save changes"}
                </Button>
              </div>
            </>
          ),
        },
        {
          label: "Labor",
          content: (
            <ChangeOrderLaborersSection
              projectId={projectId}
              changeOrderId={data.id}
              initialLaborers={data.laborers}
              employees={employees}
              safetyPassedKeys={safetyPassedKeys}
              hasApprovedCheckToday={hasApprovedCheckToday}
            />
          ),
        },
        {
          label: "Contractors",
          content: (
            <ChangeOrderContractorsSection
              projectId={projectId}
              changeOrderId={data.id}
              initialAssignments={contractorRows}
              contractors={contractors}
            />
          ),
        },
        {
          label: "Materials",
          content: (
            <ChangeOrderMaterialsSection
              projectId={projectId}
              changeOrderId={data.id}
              initialEntries={data.materialEntries}
              onTotalChange={setLiveMaterialCents}
            />
          ),
        },
        {
          label: "Safety Checklist",
          content: (
            <ProjectSafetySection
              projectId={projectId}
              initialChecks={safetyChecks}
              defaultSupervisorName=""
              employees={employees.map((e) => ({ id: e.id, firstName: e.firstName, lastName: e.lastName }))}
            />
          ),
        },
        ...(notifiableEmployees.length > 0
          ? [{
              label: "Notify",
              content: (
                <>
                  <LaborerMultiSelect
                    employees={notifiableEmployees}
                    selectedIds={notifyEmployeeIds}
                    onChange={(ids) => { setNotifyEmployeeIds(ids); setNotifyResult(null); }}
                  />
                  <div className="mt-4 flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      disabled={notifyEmployeeIds.length === 0 || notifyLoading}
                      onClick={async () => {
                        setNotifyLoading(true);
                        setNotifyResult(null);
                        try {
                          const res = await fetch(
                            `/api/erp/projects/${projectId}/change-orders/${data.id}/notify`,
                            {
                              method: "POST",
                              headers: { "content-type": "application/json" },
                              body: JSON.stringify({ employeeIds: notifyEmployeeIds }),
                            },
                          );
                          const json = (await res.json().catch(() => ({}))) as { ok?: boolean; sentTo?: string[]; error?: string };
                          if (res.ok) {
                            const sent = Array.isArray(json.sentTo) ? json.sentTo.join(", ") : (json.sentTo ?? "recipients");
                            setNotifyResult({ ok: true, msg: `Email sent to ${sent}` });
                            setNotifyEmployeeIds([]);
                          } else {
                            setNotifyResult({ ok: false, msg: json.error || "Failed to send email" });
                          }
                        } catch {
                          setNotifyResult({ ok: false, msg: "Network error" });
                        } finally {
                          setNotifyLoading(false);
                        }
                      }}
                      className="rounded-md bg-pink-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-pink-500 disabled:opacity-50"
                    >
                      {notifyLoading ? "Sending…" : "Send notification"}
                    </button>
                    {notifyResult && (
                      <span className={`text-xs ${notifyResult.ok ? "text-green-600" : "text-red-500"}`}>
                        {notifyResult.msg}
                      </span>
                    )}
                  </div>
                </>
              ),
            }]
          : []),
        ...(signingContent ? [{ label: "Signing", content: signingContent }] : []),
      ]} />
      )}
    </div>
  );
}

/** The day (or days) the change order is for, big at the top of the page. */
function CoForDate({ startIso, endIso }: { startIso: string | null; endIso: string | null }) {
  if (!startIso) {
    return (
      <div className="rounded-lg border border-dashed border-gray-300 px-4 py-2 text-sm text-gray-500">No date set yet</div>
    );
  }
  const fmt = (iso: string) =>
    new Date(`${iso.slice(0, 10)}T00:00:00Z`).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
  const start = startIso.slice(0, 10);
  const end = endIso && endIso.slice(0, 10) > start ? endIso.slice(0, 10) : null;
  return (
    <div className="rounded-lg border border-pink-200 bg-pink-50 px-4 py-2 text-right">
      <div className="text-[10px] font-semibold uppercase tracking-wide text-pink-700">For</div>
      <div className="text-lg font-bold text-gray-900">
        {fmt(start)}
        {end ? <span className="font-semibold text-gray-600"> to {fmt(end)}</span> : null}
      </div>
    </div>
  );
}
