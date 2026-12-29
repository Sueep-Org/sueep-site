"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button, InfoTip, inputClass, labelClass, useConfirm, useToast } from "@/app/erp/components/ui";
import { LANGUAGE_OPTIONS } from "@/lib/erp/language";
import { WEEKDAY_SHORT, formatTime12, shiftHours } from "@/lib/erp/janitorialSchedule";
import { formatHours, formatShortDate } from "@/lib/erp/schedule";
import { todayEasternKey } from "@/lib/erp/dates";

const input = inputClass.md;
const label = labelClass.default;

export type PayHistoryRow = {
  /** "YYYY-MM-DD" */
  effectiveFrom: string;
  payType: string;
  hourlyPayCents: number | null;
  annualSalaryCents: number | null;
  isOffshore: boolean;
  offshoreMonthlyRateCents: number | null;
};

function money(cents: number | null): string {
  return ((cents ?? 0) / 100).toLocaleString("en-US", { style: "currency", currency: "USD" });
}

function describePay(r: PayHistoryRow): string {
  if (r.isOffshore) return `Offshore, ${money(r.offshoreMonthlyRateCents)}/month`;
  if (r.payType === "SALARY") return `Salary, ${money(r.annualSalaryCents)}/year`;
  return `Hourly, ${money(r.hourlyPayCents)}/hr`;
}

type Props = {
  employeeId: string;
  canSeePay?: boolean;
  canEditCompensation?: boolean;
  /** Hours in a work year today (Settings, Payroll), for the salary hourly cost note */
  yearHours: number;
  /** Pay over time, newest first (see lib/erp/payRates.ts). */
  payHistory?: PayHistoryRow[];
  /** Their weekly janitorial shifts (read-only; edited on the calendar). */
  janitorialSchedule?: {
    id: string;
    contractId: string;
    buildingName: string;
    daysOfWeek: number[];
    startTime: string;
    endTime: string;
    startsOn: string | null;
  }[];
  initial: {
    firstName: string;
    lastName: string;
    email: string | null;
    phone: string | null;
    language: string;
    address: string | null;
    dateOfBirth: string | null;
    role: string | null;
    payType: string;
    hourlyPayCents: number | null;
    annualSalaryCents: number | null;
    status: string;
    /// MANUAL | AUTO — whether the cron auto-flagged Inactive (see
    /// employeeInactivity.ts) or a person set the current status.
    statusSource: string;
    statusChangedAt: string | null;
    hireDate: string | null;
    notes: string | null;
    isOffshore: boolean;
    offshoreMonthlyRateCents: number | null;
    isJanitorialContract: boolean;
    onAdpPayroll: boolean;
    commissionEligible: boolean;
    commissionRateBps: number | null;
  };
};

export function EmployeeProfileEditor({ employeeId, canSeePay = true, canEditCompensation = false, yearHours, payHistory = [], janitorialSchedule = [], initial }: Props) {
  const router = useRouter();
  const todayKey = todayEasternKey();
  const confirm = useConfirm();
  const toast = useToast();
  const [loading, setLoading] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState("");
  const [ok, setOk] = useState("");
  // UI-only grouping: Offshore/Janitorial Contract are shown as extra Pay
  // Type options, but under the hood they're the separate isOffshore/
  // isJanitorialContract flags. payType/hourlyPay/annualSalary are left
  // completely untouched (omitted from the PATCH payload) whenever Offshore
  // is selected, so switching into/out of it never overwrites whatever
  // those fields already held. Janitorial Contract stays payType HOURLY.
  const [payMode, setPayMode] = useState<"HOURLY" | "SALARY" | "OFFSHORE" | "JANITORIAL">(
    initial.isOffshore
      ? "OFFSHORE"
      : initial.isJanitorialContract
        ? "JANITORIAL"
        : initial.payType === "SALARY"
          ? "SALARY"
          : "HOURLY"
  );

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setLoading(true);
    setError("");
    setOk("");
    const fd = new FormData(e.currentTarget);

    const payload: Record<string, unknown> = {
      firstName: fd.get("firstName"),
      lastName: fd.get("lastName"),
      email: fd.get("email") || null,
      phone: fd.get("phone") || null,
      language: fd.get("language"),
      address: fd.get("address") || null,
      dateOfBirth: fd.get("dateOfBirth") || null,
      role: fd.get("role") || null,
      status: fd.get("status"),
      hireDate: fd.get("hireDate") || null,
      notes: fd.get("notes") || null,
    };
    // payType/hourlyPay/annualSalary are only sent for Hourly/Salary/
    // Janitorial. For Offshore they're left out of the payload entirely so
    // the PATCH endpoint (which skips any field not present in the body)
    // leaves whatever those already held untouched.
    if (canEditCompensation) {
      payload.isOffshore = payMode === "OFFSHORE";
      payload.offshoreMonthlyRate = payMode === "OFFSHORE" ? (fd.get("offshoreMonthlyRate") || null) : null;
      payload.isJanitorialContract = payMode === "JANITORIAL";
      payload.onAdpPayroll = payMode !== "OFFSHORE" && fd.get("onAdpPayroll") === "on";
      payload.commissionEligible = fd.get("commissionEligible") === "on";
      payload.commissionRatePercent = fd.get("commissionRatePercent") || null;
      payload.commissionEffectiveFrom = fd.get("commissionEffectiveFrom");
    }
    if (canEditCompensation && payMode !== "OFFSHORE") {
      payload.payType = payMode === "JANITORIAL" ? "HOURLY" : payMode;
      // A salaried person's job cost comes from their salary (salary / 2,080),
      // so their hourly field is left as it was rather than cleared.
      if (payMode !== "SALARY") payload.hourlyPay = fd.get("hourlyPay") || null;
      payload.annualSalary = payMode === "SALARY" ? (fd.get("annualSalary") || null) : null;
    }
    // Only used when pay actually changed: the day the new pay starts.
    if (canEditCompensation && fd.get("payEffectiveFrom")) payload.payEffectiveFrom = fd.get("payEffectiveFrom");


    try {
      const res = await fetch(`/api/erp/employees/${employeeId}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        setError(data.error || "Update failed");
        setLoading(false);
        return;
      }
      setOk("Profile updated.");
      router.refresh();
    } catch {
      setError("Network error");
    } finally {
      setLoading(false);
    }
  }

  async function handleDelete() {
    if (!(await confirm({ message: "Permanently delete this employee? This cannot be undone." }))) return;
    setDeleting(true);
    try {
      const res = await fetch(`/api/erp/employees/${employeeId}`, { method: "DELETE" });
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as { error?: string };
        toast(data.error ?? "Delete failed", "error");
        setDeleting(false);
        return;
      }
      router.push("/erp/employees");
    } catch {
      toast("Network error", "error");
      setDeleting(false);
    }
  }

  const hireDate = initial.hireDate ? initial.hireDate.slice(0, 10) : "";
  const hourlyPay = initial.hourlyPayCents != null ? (initial.hourlyPayCents / 100).toFixed(2) : "";
  const annualSalary = initial.annualSalaryCents != null ? (initial.annualSalaryCents / 100).toFixed(2) : "";
  const offshoreMonthlyRate = initial.offshoreMonthlyRateCents != null ? (initial.offshoreMonthlyRateCents / 100).toFixed(2) : "";
  const commissionRatePercent = initial.commissionRateBps != null ? (initial.commissionRateBps / 100).toFixed(2) : "";

  return (
    <section className="rounded-lg border border-gray-200 bg-gray-50 p-4">
      <h2 className="text-sm font-semibold text-gray-800">General information</h2>
      <form onSubmit={onSubmit} className="mt-4 space-y-4">
        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label className={label} htmlFor="firstName">
              First name
            </label>
            <input id="firstName" name="firstName" required defaultValue={initial.firstName} className={input} />
          </div>
          <div>
            <label className={label} htmlFor="lastName">
              Last name
            </label>
            <input id="lastName" name="lastName" required defaultValue={initial.lastName} className={input} />
          </div>
          <div>
            <label className={label} htmlFor="email">
              Email
            </label>
            <input id="email" name="email" type="email" defaultValue={initial.email ?? ""} className={input} />
          </div>
          <div>
            <label className={label} htmlFor="phone">
              Phone
            </label>
            <input id="phone" name="phone" defaultValue={initial.phone ?? ""} className={input} />
          </div>
          <div>
            <label className={`${label} flex items-center gap-1`} htmlFor="language">
              Language
              <InfoTip text="Emails we send them, and the pages those emails open, use this language. Anything typed by staff (notes, job names) stays as typed." />
            </label>
            <select id="language" name="language" defaultValue={initial.language} className={input}>
              {LANGUAGE_OPTIONS.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className={label} htmlFor="dateOfBirth">
              Date of birth
            </label>
            <input id="dateOfBirth" name="dateOfBirth" type="date" defaultValue={initial.dateOfBirth ?? ""} className={input} />
          </div>
          <div className="sm:col-span-2">
            <label className={label} htmlFor="address">
              Address
            </label>
            <input id="address" name="address" defaultValue={initial.address ?? ""} placeholder="Street, City, State, ZIP" className={input} />
          </div>
          <div>
            <label className={label} htmlFor="role">
              Role
            </label>
            <input id="role" name="role" defaultValue={initial.role ?? ""} className={input} />
          </div>
          {canSeePay && (
            <div>
              <label className={label}>Compensation type</label>
              <div className="mt-1 flex rounded-md border border-gray-300 overflow-hidden text-sm">
                <button
                  type="button"
                  disabled={!canEditCompensation}
                  onClick={() => setPayMode("HOURLY")}
                  className={`flex-1 py-2 text-center font-medium transition-colors ${payMode === "HOURLY" ? "bg-pink-600 text-white" : "bg-white text-gray-700 hover:bg-gray-50"}`}
                >
                  Hourly
                </button>
                <button
                  type="button"
                  disabled={!canEditCompensation}
                  onClick={() => setPayMode("SALARY")}
                  className={`flex-1 py-2 text-center font-medium transition-colors ${payMode === "SALARY" ? "bg-pink-600 text-white" : "bg-white text-gray-700 hover:bg-gray-50"}`}
                >
                  Salary
                </button>
                <button
                  type="button"
                  disabled={!canEditCompensation}
                  onClick={() => setPayMode("OFFSHORE")}
                  className={`flex-1 py-2 text-center font-medium transition-colors ${payMode === "OFFSHORE" ? "bg-pink-600 text-white" : "bg-white text-gray-700 hover:bg-gray-50"}`}
                >
                  Offshore
                </button>
                <button
                  type="button"
                  disabled={!canEditCompensation}
                  onClick={() => setPayMode("JANITORIAL")}
                  className={`flex-1 py-2 text-center font-medium transition-colors ${payMode === "JANITORIAL" ? "bg-pink-600 text-white" : "bg-white text-gray-700 hover:bg-gray-50"}`}
                >
                  Janitorial
                </button>
              </div>
            </div>
          )}
          {canSeePay && (
            <div>
              {payMode === "HOURLY" || payMode === "JANITORIAL" ? (
                <>
                  <label className={label} htmlFor="hourlyPay">Hourly pay</label>
                  <input id="hourlyPay" name="hourlyPay" type="number" min="0" step="0.01" defaultValue={hourlyPay} className={input} placeholder="e.g. 18.75" disabled={!canEditCompensation} />
                </>
              ) : payMode === "SALARY" ? (
                <>
                  <label className={label} htmlFor="annualSalary">Annual salary</label>
                  <input id="annualSalary" name="annualSalary" type="number" min="0" step="0.01" defaultValue={annualSalary} className={input} placeholder="e.g. 50000" disabled={!canEditCompensation} />
                </>
              ) : (
                <>
                  <label className={label} htmlFor="offshoreMonthlyRate">Fixed monthly rate</label>
                  <input id="offshoreMonthlyRate" name="offshoreMonthlyRate" type="number" min="0" step="0.01" defaultValue={offshoreMonthlyRate} className={input} placeholder="e.g. 1200.00" disabled={!canEditCompensation} />
                </>
              )}
            </div>
          )}
          {canSeePay && (
            <div>
              <label className={label} htmlFor="payEffectiveFrom">Pay change starts</label>
              <input id="payEffectiveFrom" name="payEffectiveFrom" type="date" max={todayKey} defaultValue={todayKey} className={input} disabled={!canEditCompensation} />
              <p className="mt-1 text-xs text-gray-500">Only used if you change pay. Earlier pay periods keep the old rate.</p>
            </div>
          )}
          {canSeePay && payMode !== "OFFSHORE" && (
            <label className="sm:col-span-2 flex items-center gap-2 text-sm text-gray-700">
              <input type="checkbox" name="onAdpPayroll" defaultChecked={initial.onAdpPayroll} className="h-4 w-4 rounded border-gray-300 text-pink-600 focus:ring-pink-500" disabled={!canEditCompensation} />
              Paid through ADP (W2)
              <InfoTip text="Turn on for people on the ADP payroll. Employer payroll taxes (Social Security, Medicare, unemployment) are added to their pay as company cost." />
            </label>
          )}
          {canSeePay && (
            <div className="sm:col-span-2 grid gap-3 rounded-md border border-gray-200 bg-white p-3 sm:grid-cols-3">
              <label className="flex items-center gap-2 text-sm text-gray-700 sm:col-span-3">
                <input type="checkbox" name="commissionEligible" defaultChecked={initial.commissionEligible} className="h-4 w-4 rounded border-gray-300 text-pink-600 focus:ring-pink-500" disabled={!canEditCompensation} />
                Eligible for commission
                <InfoTip text="Only eligible employees can receive commission attribution. Eligibility is saved with a start date; disabling it does not rewrite paid commissions." />
              </label>
              <label className="grid gap-1 text-sm text-gray-700" htmlFor="commissionRatePercent">
                Commission rate (%)
                <input id="commissionRatePercent" name="commissionRatePercent" type="number" min="0" max="100" step="0.01" defaultValue={commissionRatePercent} className={input} disabled={!canEditCompensation} />
                <span className="text-xs text-gray-500">Blank uses the shared Commission settings rate.</span>
              </label>
              <label className="grid gap-1 text-sm text-gray-700" htmlFor="commissionEffectiveFrom">
                Commission starts
                <input id="commissionEffectiveFrom" name="commissionEffectiveFrom" type="date" min={todayKey} max={todayKey} defaultValue={todayKey} className={input} disabled={!canEditCompensation} />
                <span className="text-xs text-gray-500">Starts today; prior earned and paid commissions are not re-rated.</span>
              </label>
            </div>
          )}
          {canSeePay && payMode === "SALARY" && (
            <p className="sm:col-span-2 -mt-2 text-xs text-gray-500">
              Hours they log on jobs cost their salary divided by {yearHours.toLocaleString("en-US")} (hours in a work year, set under Settings)
              {initial.annualSalaryCents ? `, currently ${((initial.annualSalaryCents / yearHours) / 100).toLocaleString("en-US", { style: "currency", currency: "USD" })}/hr` : ""}.
            </p>
          )}
          {canSeePay && payHistory.length > 0 && (
            <div className="sm:col-span-2 rounded-md border border-gray-200 bg-white p-3 text-sm">
              <p className={label}>Pay history</p>
              <ul className="mt-1 divide-y divide-gray-100">
                {payHistory.map((r) => (
                  <li key={r.effectiveFrom} className="flex flex-wrap items-baseline justify-between gap-2 py-1.5">
                    <span className="text-gray-700">
                      From {new Date(`${r.effectiveFrom}T00:00:00.000Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" })}
                    </span>
                    <span className="tabular-nums text-gray-900">{describePay(r)}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {canSeePay && payMode === "OFFSHORE" && (
            <p className="sm:col-span-2 -mt-2 text-xs text-gray-500">
              Paid a fixed amount every month via the Offshore Payroll tab, not tied to logged hours.
            </p>
          )}
          {canSeePay && payMode === "JANITORIAL" && (
            <div className="sm:col-span-2 -mt-1 rounded-md border border-gray-200 bg-gray-50 p-3 text-sm">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className={label}>Janitorial schedule</span>
                <Link
                  href={`/erp/schedule?calendar=janitorial${janitorialSchedule[0] ? `&contract=${janitorialSchedule[0].contractId}` : ""}`}
                  className="text-xs font-medium text-pink-600 hover:underline"
                >
                  {janitorialSchedule.length ? "Edit on calendar" : "Schedule them on the calendar"}
                </Link>
              </div>
              {janitorialSchedule.length === 0 ? (
                <p className="mt-1 text-amber-700">
                  No shifts scheduled. They&apos;ll show as $0 with a warning in Payroll until they&apos;re on the calendar.
                </p>
              ) : (
                <>
                  <ul className="mt-1 space-y-0.5 text-gray-700">
                    {janitorialSchedule.map((p) => (
                      <li key={p.id}>
                        {p.daysOfWeek.slice().sort().map((d) => WEEKDAY_SHORT[d]).join(", ")}, {formatTime12(p.startTime)} to{" "}
                        {formatTime12(p.endTime)} at {p.buildingName}
                        {p.startsOn ? <span className="text-gray-400"> (starts {formatShortDate(p.startsOn)})</span> : null}
                      </li>
                    ))}
                  </ul>
                  <p className="mt-1 text-xs text-gray-500">
                    {formatHours(
                      Math.round(
                        janitorialSchedule.filter((p) => !p.startsOn).reduce((s, p) => s + p.daysOfWeek.length * shiftHours(p.startTime, p.endTime), 0) * 100
                      ) / 100
                    )}{" "}
                    scheduled per week.
                  </p>
                </>
              )}
              <p className="mt-2 text-xs text-gray-500">
                Paid at the hourly rate above for the hours they clock on these shifts, or the scheduled hours if they don&apos;t clock
                in, minus unpaid breaks and time off. The schedule on the calendar is the only source for their janitorial pay.
              </p>
            </div>
          )}
          <div>
            <label className={label} htmlFor="status">
              Status
            </label>
            <select id="status" name="status" defaultValue={initial.status} className={input}>
              <option value="ACTIVE">Active</option>
              <option value="INACTIVE">Inactive</option>
            </select>
            {initial.status === "INACTIVE" && initial.statusSource === "AUTO" && (
              <p className="mt-1 text-[11px] text-amber-600">
                Auto-flagged inactive{initial.statusChangedAt ? ` on ${new Date(initial.statusChangedAt).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })}` : ""}
                {" "}(no logged work in 6+ months). Will switch back to Active automatically once they log labor
                again, or change it here yourself.
              </p>
            )}
          </div>
          <div>
            <label className={label} htmlFor="hireDate">
              Hire date
            </label>
            <input id="hireDate" name="hireDate" type="date" defaultValue={hireDate} className={input} />
          </div>
        </div>
        <div>
          <label className={label} htmlFor="notes">
            Notes
          </label>
          <textarea id="notes" name="notes" rows={3} defaultValue={initial.notes ?? ""} className={input} />
        </div>
        {error ? <p className="text-xs text-red-500">{error}</p> : null}
        {ok ? <p className="text-xs text-emerald-600">{ok}</p> : null}
        <div className="flex items-center gap-3">
          <Button size="md" type="submit"
            disabled={loading || deleting}>
            {loading ? "Saving…" : "Save profile"}
          </Button>
          <button
            type="button"
            onClick={() => void handleDelete()}
            disabled={loading || deleting}
            className="rounded-md border border-red-300 px-4 py-2 text-sm font-medium text-red-600 hover:bg-red-50 disabled:opacity-50"
          >
            {deleting ? "Deleting…" : "Delete employee"}
          </button>
        </div>
      </form>
    </section>
  );
}