import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const root = new URL("../", import.meta.url);
const read = (path) => fs.readFileSync(new URL(path, root), "utf8");

test("schedule note migration is additive and preserves existing rows/comments", () => {
  const sql = read("prisma/migrations/20261211120000_add_schedule_notes/migration.sql");
  assert.match(sql, /ALTER TABLE "ProjectDayAssignment"/);
  assert.match(sql, /ALTER TABLE "ChangeOrderDayAssignment"/);
  const executableSql = sql.replace(/^--.*$/gm, "");
  assert.doesNotMatch(executableSql, /\b(UPDATE|DELETE|DROP|TRUNCATE|INSERT)\b/i);
  assert.doesNotMatch(sql, /SET\s+"?(dayNote|comment|internalNote|externalNote)"?\s*=/i);
  assert.match(sql, /"dayNote" TEXT/);
  const internalMigration = read("prisma/migrations/20261021200000_day_internal_note/migration.sql");
  assert.match(internalMigration, /ADD COLUMN "internalNote" TEXT/);
  assert.match(sql, /"externalNote" TEXT/);
  assert.match(sql, /"noteUpdatedAt" TIMESTAMP\(3\)/);
});

test("both assignment upsert routes handle and authorize note fields", () => {
  const project = read("src/app/api/erp/schedule/day-assignments/route.ts");
  const changeOrder = read("src/app/api/erp/schedule/co-day-assignments/route.ts");
  for (const source of [project, changeOrder]) {
    assert.match(source, /const hasNoteFields/);
    assert.match(source, /canEditScheduleNotes/);
    assert.match(source, /status: 403/);
    assert.match(source, /dayNote/);
    assert.match(source, /internalNote/);
    assert.match(source, /externalNote/);
  }
});

test("dedicated note endpoints require server authorization and stamp attribution", () => {
  for (const path of [
    "src/app/api/erp/schedule/day-notes/route.ts",
    "src/app/api/erp/schedule/co-day-notes/route.ts",
  ]) {
    const source = read(path);
    assert.match(source, /canEditScheduleNotes/);
    assert.match(source, /status: 403/);
    assert.match(source, /noteUpdatedAt/);
    assert.match(source, /noteUpdatedByUserId/);
  }
});

test("external PM view selects externalNote only and project synchronization reads assignment rows", () => {
  const pmCalendarLoader = read("src/lib/erp/propertyManagerCalendar.ts");
  assert.match(pmCalendarLoader, /externalNote: true/);
  assert.doesNotMatch(pmCalendarLoader, /select:\s*\{[^}]*internalNote|select:\s*\{[^}]*comment/i);

  const projectPage = read("src/app/erp/(shell)/projects/[id]/page.tsx");
  assert.match(projectPage, /prisma\.projectDayAssignment\.findMany/);
  assert.match(projectPage, /prisma\.changeOrderDayAssignment\.findMany/);

  const coPage = read("src/app/erp/(shell)/projects/[id]/change-orders/[changeOrderId]/page.tsx");
  assert.match(coPage, /prisma\.changeOrderDayAssignment\.findMany/);

  const externalRequest = read("src/app/api/external/project-requests/route.ts");
  assert.match(externalRequest, /externalNote/);
});

test("legacy comment is not rewritten by schedule note endpoints", () => {
  const projectNotes = read("src/app/api/erp/schedule/day-notes/route.ts");
  const coNotes = read("src/app/api/erp/schedule/co-day-notes/route.ts");
  assert.doesNotMatch(projectNotes, /comment:/);
  assert.doesNotMatch(coNotes, /comment:/);
});

test("removed schedule days restore legacy, day, internal, and external notes separately", () => {
  const migration = read(
    "prisma/migrations/20261213220000_removed_day_external_notes/migration.sql",
  );
  assert.match(migration, /ADD COLUMN "dayNote" TEXT/);
  assert.match(migration, /ADD COLUMN "dayExternalNote" TEXT/);
  assert.doesNotMatch(migration, /\b(UPDATE|DELETE|DROP|TRUNCATE|INSERT)\b/i);

  const projectRemoval = read("src/lib/erp/scheduleDayRemove.ts");
  const coRemoval = read("src/app/api/erp/schedule/co-day-removals/route.ts");
  const planner = read("src/app/erp/(shell)/schedule/SchedulePlanner.tsx");
  const modal = read("src/app/erp/(shell)/schedule/DayAssignmentModal.tsx");
  for (const source of [projectRemoval, coRemoval, planner]) {
    assert.match(source, /dayNote/);
    assert.match(source, /dayExternalNote/);
  }
  assert.match(planner, /initialDayNote=\{restoringRemoval\?\.dayNote/);
  assert.match(planner, /initialExternalNote=\{\s*restoringRemoval\?\.dayExternalNote/s);
  assert.match(modal, /initialDayNote,\s*initialInternalNote,\s*initialExternalNote/s);
  assert.match(modal, /useState\(initialExternalNote \?\? ""\)/);
});
