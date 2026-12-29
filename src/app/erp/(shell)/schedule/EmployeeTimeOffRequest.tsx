"use client";

import { useState } from "react";

type Entry = {
  id: string;
  startDate: string;
  endDate: string;
  type: string;
  notes: string | null;
  status: string;
};

const typeLabels: Record<string, string> = {
  VACATION: "Vacation",
  SICK: "Sick",
  HALF_DAY: "Half day",
  UNPAID: "Unpaid",
  OTHER: "Other",
};

function dateLabel(value: string) {
  return new Date(value).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  });
}

export function EmployeeTimeOffRequest({
  employeeId,
  initialEntries,
  profileActive,
}: {
  employeeId: string | null;
  initialEntries: Entry[];
  profileActive: boolean;
}) {
  const [entries, setEntries] = useState(initialEntries);
  const [startDate, setStartDate] = useState("");
  const [endDate, setEndDate] = useState("");
  const [type, setType] = useState("VACATION");
  const [notes, setNotes] = useState("");
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    if (!employeeId || !profileActive) return;
    if (endDate < startDate) {
      setError("End date must be on or after start date.");
      return;
    }

    setSubmitting(true);
    try {
      const response = await fetch(
        `/api/erp/employees/${employeeId}/time-off`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            startDate,
            endDate,
            type,
            notes: notes.trim() || undefined,
          }),
        },
      );
      const result = await response.json();
      if (!response.ok) {
        setError(result.error || "Could not submit the request.");
        return;
      }
      setEntries((current) => [result, ...current]);
      setStartDate("");
      setEndDate("");
      setType("VACATION");
      setNotes("");
    } catch {
      setError("Network error. Please try again.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <section
      className="space-y-4 rounded-md border border-gray-200 bg-white p-4"
      aria-labelledby="my-time-off-heading"
    >
      <div>
        <h2
          id="my-time-off-heading"
          className="text-base font-semibold text-gray-900"
        >
          My time off
        </h2>
        {!employeeId || !profileActive ? (
          <p className="mt-1 text-sm text-amber-800">
            An active employee profile linked to your ERP email is required to
            request time off. Contact your manager.
          </p>
        ) : null}
      </div>

      {employeeId && profileActive ? (
        <form
          onSubmit={submit}
          className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5"
        >
          <label className="grid gap-1 text-sm text-gray-700">
            Start date
            <input
              required
              type="date"
              value={startDate}
              onChange={(event) => setStartDate(event.target.value)}
              className="rounded border border-gray-300 px-2 py-1.5"
            />
          </label>
          <label className="grid gap-1 text-sm text-gray-700">
            End date
            <input
              required
              type="date"
              value={endDate}
              onChange={(event) => setEndDate(event.target.value)}
              className="rounded border border-gray-300 px-2 py-1.5"
            />
          </label>
          <label className="grid gap-1 text-sm text-gray-700">
            Type
            <select
              value={type}
              onChange={(event) => setType(event.target.value)}
              className="rounded border border-gray-300 px-2 py-1.5"
            >
              {Object.entries(typeLabels).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <label className="grid gap-1 text-sm text-gray-700 lg:col-span-1">
            Notes (optional)
            <input
              value={notes}
              onChange={(event) => setNotes(event.target.value)}
              className="rounded border border-gray-300 px-2 py-1.5"
            />
          </label>
          <div className="flex items-end">
            <button
              type="submit"
              disabled={submitting || !startDate || !endDate}
              className="w-full rounded bg-pink-700 px-3 py-2 text-sm font-medium text-white hover:bg-pink-800 disabled:opacity-50"
            >
              {submitting ? "Submitting…" : "Submit request"}
            </button>
          </div>
          {error ? (
            <p
              role="alert"
              className="text-sm text-red-700 sm:col-span-2 lg:col-span-5"
            >
              {error}
            </p>
          ) : null}
        </form>
      ) : null}

      <ul className="divide-y divide-gray-100 border-t border-gray-100">
        {entries.length === 0 ? (
          <li className="py-3 text-sm text-gray-500">
            No time-off requests yet.
          </li>
        ) : null}
        {entries.map((entry) => (
          <li
            key={entry.id}
            className="flex flex-wrap items-start justify-between gap-2 py-3 text-sm"
          >
            <div>
              <p className="font-medium text-gray-900">
                {typeLabels[entry.type] ?? "Time off"} ·{" "}
                {dateLabel(entry.startDate)}
                {entry.startDate === entry.endDate
                  ? ""
                  : ` – ${dateLabel(entry.endDate)}`}
              </p>
              {entry.notes ? (
                <p className="mt-1 text-gray-600">{entry.notes}</p>
              ) : null}
            </div>
            <span
              className={`rounded border px-2 py-0.5 text-xs ${entry.status === "APPROVED" ? "border-green-200 bg-green-50 text-green-800" : entry.status === "DENIED" ? "border-red-200 bg-red-50 text-red-800" : "border-amber-200 bg-amber-50 text-amber-800"}`}
            >
              {entry.status === "PENDING"
                ? "Pending approval"
                : entry.status === "APPROVED"
                  ? "Approved"
                  : "Denied"}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}
