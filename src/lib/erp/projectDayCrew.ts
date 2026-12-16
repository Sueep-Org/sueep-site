export type ProjectDayCrewRow = {
  id: string;
  projectId: string;
  dayAssignmentId: string | null;
  dateKey: string;
  seriesId: string | null;
};

export function replaceDayAssignmentById<T extends { id: string }>(
  rows: T[],
  updated: T,
): T[] {
  const index = rows.findIndex((row) => row.id === updated.id);
  if (index < 0) return [...rows, updated];
  return rows.map((row) => (row.id === updated.id ? updated : row));
}

export function workersForDayAssignment<T extends ProjectDayCrewRow>(
  rows: T[],
  projectId: string,
  dateKey: string,
  dayAssignmentId: string | null,
): T[] {
  return rows.filter(
    (row) =>
      row.projectId === projectId &&
      row.dateKey === dateKey &&
      row.dayAssignmentId === dayAssignmentId,
  );
}

export function moveDayAssignmentWorkers<T extends ProjectDayCrewRow>(
  rows: T[],
  dayAssignmentId: string,
  dateKey: string,
): T[] {
  return rows.map((row) =>
    row.dayAssignmentId === dayAssignmentId
      ? { ...row, dateKey, seriesId: null }
      : row,
  );
}

export function removeDayAssignmentWorkers<T extends ProjectDayCrewRow>(
  rows: T[],
  projectId: string,
  dateKey: string,
  dayAssignmentId: string,
  hasSiblingAssignment: boolean,
): T[] {
  return rows.filter(
    (row) =>
      row.dayAssignmentId !== dayAssignmentId &&
      (hasSiblingAssignment ||
        row.projectId !== projectId ||
        row.dateKey !== dateKey ||
        row.dayAssignmentId != null),
  );
}

export function workerAssignmentConflicts(
  existingDayAssignmentId: string | null,
  requestedDayAssignmentId: string | null,
): boolean {
  return existingDayAssignmentId !== requestedDayAssignmentId;
}

export function isSameScheduledWorker(
  worker: { employeeId: string | null; contractorId: string | null },
  employeeId: string | null,
  contractorId: string | null,
): boolean {
  return employeeId ? worker.employeeId === employeeId : worker.contractorId === contractorId;
}