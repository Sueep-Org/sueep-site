export const SCHEDULE_NOTE_FIELDS = ["dayNote", "internalNote", "externalNote"] as const;

export type ScheduleNoteField = (typeof SCHEDULE_NOTE_FIELDS)[number];
export type ScheduleNoteValues = Partial<Record<ScheduleNoteField, string | null>>;

export function changedScheduleNoteValues(
  requested: ScheduleNoteValues,
  existing: ScheduleNoteValues | null | undefined,
): ScheduleNoteValues {
  const changes: ScheduleNoteValues = {};
  for (const field of SCHEDULE_NOTE_FIELDS) {
    if (Object.hasOwn(requested, field) && requested[field] !== (existing?.[field] ?? null)) {
      changes[field] = requested[field] ?? null;
    }
  }
  return changes;
}
