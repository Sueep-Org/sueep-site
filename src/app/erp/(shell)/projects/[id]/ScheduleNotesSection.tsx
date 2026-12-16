"use client";

import { useState } from "react";

export type ScheduleNoteRow = {
  id: string;
  ownerType: "project" | "changeOrder";
  ownerId: string;
  dateKey: string;
  label: string;
  dayNote: string | null;
  legacyComment: string | null;
  internalNote: string | null;
  externalNote: string | null;
};

export function ScheduleNotesSection({
  rows,
  canEdit,
  canViewInternal,
}: {
  rows: ScheduleNoteRow[];
  canEdit: boolean;
  canViewInternal: boolean;
}) {
  const [drafts, setDrafts] = useState(rows);
  const [savingId, setSavingId] = useState<string | null>(null);
  const [savedId, setSavedId] = useState<string | null>(null);
  const [error, setError] = useState("");

  async function save(row: ScheduleNoteRow) {
    setSavingId(row.id);
    setError("");
    setSavedId(null);
    try {
      const isChangeOrder = row.ownerType === "changeOrder";
      const endpoint = isChangeOrder
        ? "/api/erp/schedule/co-day-notes"
        : "/api/erp/schedule/day-notes";
      const res = await fetch(endpoint, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(
          isChangeOrder
            ? {
                changeOrderId: row.ownerId,
                assignmentId: row.id,
                date: row.dateKey,
                dayNote: row.dayNote,
                ...(canViewInternal ? { internalNote: row.internalNote } : {}),
                externalNote: row.externalNote,
              }
            : {
                projectId: row.ownerId,
                assignmentId: row.id,
                date: row.dateKey,
                dayNote: row.dayNote,
                ...(canViewInternal ? { internalNote: row.internalNote } : {}),
                externalNote: row.externalNote,
              },
        ),
      });
      const data = (await res.json().catch(() => ({}))) as {
        error?: string;
        assignment?: {
          id?: string;
          projectId?: string;
          changeOrderId?: string;
          date?: string;
          dayNote?: string | null;
          internalNote?: string | null;
          externalNote?: string | null;
        };
      };
      if (!res.ok)
        throw new Error(data.error || "Failed to save schedule notes");
      const persisted = data.assignment;
      const ownerMatches = isChangeOrder
        ? persisted?.changeOrderId === row.ownerId
        : persisted?.projectId === row.ownerId;
      if (
        persisted?.id !== row.id ||
        !ownerMatches ||
        persisted.date?.slice(0, 10) !== row.dateKey ||
        persisted.dayNote !== row.dayNote ||
        persisted.externalNote !== row.externalNote ||
        (canViewInternal && persisted.internalNote !== row.internalNote)
      ) {
        throw new Error("Saved notes could not be verified. Please try again.");
      }
      setSavedId(row.id);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to save schedule notes",
      );
    } finally {
      setSavingId(null);
    }
  }

  function update(
    id: string,
    field: "dayNote" | "internalNote" | "externalNote",
    value: string,
  ) {
    setDrafts((prev) =>
      prev.map((row) =>
        row.id === id ? { ...row, [field]: value || null } : row,
      ),
    );
    setSavedId(null);
  }

  return (
    <div className="mb-4 rounded-md border border-gray-200 bg-white p-3">
      <p className="text-[10px] uppercase text-gray-500">Schedule notes</p>
      {error ? <p className="mt-2 text-xs text-red-500">{error}</p> : null}
      {drafts.length === 0 ? (
        <p className="mt-2 text-xs text-gray-400">
          No schedule notes for this project.
        </p>
      ) : (
        <div className="mt-2 space-y-3">
          {drafts.map((row) => (
            <div key={row.id} className="rounded border border-gray-100 p-2">
              <p className="text-xs font-medium text-gray-800">
                {row.label} · {row.dateKey}
              </p>
              {row.legacyComment ? (
                <p className="mt-1 text-xs text-gray-500">
                  Legacy schedule comment: {row.legacyComment}
                </p>
              ) : null}
              {canEdit ? (
                <div className="mt-2 space-y-2">
                  <label className="block text-[10px] text-gray-500">
                    Day note
                    <textarea
                      value={row.dayNote ?? ""}
                      onChange={(e) =>
                        update(row.id, "dayNote", e.target.value)
                      }
                      rows={2}
                      className="mt-1 w-full rounded border border-gray-300 px-2 py-1 text-xs text-gray-900"
                    />
                  </label>
                  {canViewInternal ? (
                    <label className="block text-[10px] text-pink-600">
                      Internal note
                      <textarea
                        value={row.internalNote ?? ""}
                        onChange={(e) =>
                          update(row.id, "internalNote", e.target.value)
                        }
                        rows={2}
                        className="mt-1 w-full rounded border border-gray-300 px-2 py-1 text-xs text-gray-900"
                      />
                    </label>
                  ) : null}
                  <label className="block text-[10px] text-amber-600">
                    External note
                    <textarea
                      value={row.externalNote ?? ""}
                      onChange={(e) =>
                        update(row.id, "externalNote", e.target.value)
                      }
                      rows={2}
                      className="mt-1 w-full rounded border border-gray-300 px-2 py-1 text-xs text-gray-900"
                    />
                  </label>
                  <button
                    type="button"
                    onClick={() => void save(row)}
                    disabled={savingId === row.id}
                    className="rounded bg-pink-600 px-2 py-1 text-xs font-medium text-white disabled:opacity-50"
                  >
                    {savingId === row.id ? "Saving…" : "Save notes"}
                  </button>
                  {savedId === row.id ? (
                    <span className="ml-2 text-xs text-green-700">Saved</span>
                  ) : null}
                </div>
              ) : (
                <div className="mt-1 space-y-1 text-xs text-gray-600">
                  {row.dayNote ? <p>Day note: {row.dayNote}</p> : null}
                  {row.legacyComment ? (
                    <p className="text-gray-500">
                      Legacy schedule comment: {row.legacyComment}
                    </p>
                  ) : null}
                  {canViewInternal && row.internalNote ? (
                    <p className="text-pink-600">
                      Internal note: {row.internalNote}
                    </p>
                  ) : null}
                  {row.externalNote ? (
                    <p className="text-amber-600">
                      External note: {row.externalNote}
                    </p>
                  ) : null}
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
