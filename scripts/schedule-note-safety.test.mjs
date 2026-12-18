import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import ts from "typescript";

const root = new URL("../", import.meta.url);
const read = (path) => fs.readFileSync(new URL(path, root), "utf8");

function loadErpAuth() {
  const rolesSource = read("src/lib/erpRoles.ts");
  const rolesJs = ts.transpileModule(rolesSource, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const rolesModule = { exports: {} };
  new Function("require", "module", "exports", rolesJs)(
    () => ({}),
    rolesModule,
    rolesModule.exports,
  );

  const authSource = read("src/lib/erpAuth.ts");
  const authJs = ts.transpileModule(authSource, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const authModule = { exports: {} };
  new Function("require", "module", "exports", authJs)(
    (id) => {
      if (id === "next/headers") return { headers: async () => new Headers() };
      if (id === "./erpRoles") return rolesModule.exports;
      throw new Error(`Unexpected ERP auth test import: ${id}`);
    },
    authModule,
    authModule.exports,
  );
  return authModule.exports;
}

function loadScheduleNoteChanges() {
  const source = read("src/lib/erp/scheduleNoteChanges.ts");
  const js = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const testModule = { exports: {} };
  new Function("module", "exports", js)(testModule, testModule.exports);
  return testModule.exports;
}

function loadProjectDayCrew() {
  const source = read("src/lib/erp/projectDayCrew.ts");
  const js = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const testModule = { exports: {} };
  new Function("module", "exports", js)(testModule, testModule.exports);
  return testModule.exports;
}

function loadSchedule() {
  const source = read("src/lib/erp/schedule.ts");
  const js = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const testModule = { exports: {} };
  new Function("require", "module", "exports", js)(
    () => ({}),
    testModule,
    testModule.exports,
  );
  return testModule.exports;
}

test("PM-level schedule roles can save pay and notes while employee access stays restricted", () => {
  const { canAssignSchedule, canSeeFinancials, canEditScheduleNotes, canViewInternalScheduleNotes, canEditPricing } =
    loadErpAuth();

  assert.equal(canAssignSchedule("ADMIN"), true);
  assert.equal(canSeeFinancials("ADMIN"), true);
  assert.equal(canEditScheduleNotes("ADMIN"), true);
  assert.equal(canViewInternalScheduleNotes("ADMIN"), true);
  assert.equal(canEditPricing("ADMIN"), true);

  assert.equal(canAssignSchedule("BUSINESS_MANAGER"), true);
  assert.equal(canSeeFinancials("BUSINESS_MANAGER"), true);
  assert.equal(canEditScheduleNotes("BUSINESS_MANAGER"), true);
  assert.equal(canViewInternalScheduleNotes("BUSINESS_MANAGER"), true);
  assert.equal(canEditPricing("BUSINESS_MANAGER"), true);

  for (const role of ["EMPLOYEE"]) {
    assert.equal(canAssignSchedule(role), false);
    assert.equal(canSeeFinancials(role), false);
    assert.equal(canEditScheduleNotes(role), false);
    assert.equal(canViewInternalScheduleNotes(role), false);
    assert.equal(canEditPricing(role), false);
  }
});

test("unchanged schedule notes are omitted and note clears are explicit changes", () => {
  const { changedScheduleNoteValues } = loadScheduleNoteChanges();
  const existing = {
    dayNote: "Crew access at the rear",
    internalNote: "Call the site manager",
    externalNote: "Please use the rear entrance",
  };

  assert.deepEqual(
    changedScheduleNoteValues(
      { dayNote: existing.dayNote, internalNote: existing.internalNote, externalNote: existing.externalNote },
      existing,
    ),
    {},
  );
  assert.deepEqual(
    changedScheduleNoteValues(
      { internalNote: existing.internalNote, externalNote: "Use the side entrance" },
      existing,
    ),
    { externalNote: "Use the side entrance" },
  );
  assert.deepEqual(
    changedScheduleNoteValues({ internalNote: null }, existing),
    { internalNote: null },
  );
  assert.deepEqual(changedScheduleNoteValues({ internalNote: null }, null), {});
});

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
    assert.match(source, /changedScheduleNoteValues/);
    assert.match(source, /canEditScheduleNotes/);
    assert.match(source, /status: 403/);
    assert.match(source, /dayNote/);
    assert.match(source, /internalNote/);
    assert.match(source, /externalNote/);
  }
  assert.match(project, /Object\.keys\(noteChanges\)\.length > 0/);
  assert.match(project, /\.\.\.notesForDate\(d\)/);
  assert.match(project, /\.\.\.notesForDate\(date\)/);
  assert.match(changeOrder, /Object\.keys\(noteChanges\)\.length > 0/);
  assert.match(changeOrder, /\.\.\.noteChanges/);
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

test("schedule note saves target and verify the exact assignment row", () => {
  const editor = read("src/app/erp/(shell)/projects/[id]/ScheduleNotesSection.tsx");
  assert.match(editor, /assignmentId: row\.id/);
  assert.match(editor, /canViewInternal \? \{ internalNote: row\.internalNote \}/);
  assert.match(editor, /Saved notes could not be verified/);

  for (const path of [
    "src/app/api/erp/schedule/day-notes/route.ts",
    "src/app/api/erp/schedule/co-day-notes/route.ts",
  ]) {
    const source = read(path);
    assert.match(source, /assignmentId/);
    assert.match(source, /findFirst\(\{\s*where: \{ id: assignmentId/s);
    assert.match(source, /findUnique\(\{\s*where: \{ id: existing\.id \}/s);
    assert.match(source, /could not be verified after saving/);
    assert.match(source, /canViewInternalScheduleNotes/);
    assert.match(source, /select: \{ id: true, (projectId|changeOrderId): true, date: true/);
  }
});

test("project assignments allow multiple jobs per date without changing stored rows", () => {
  const schema = read("prisma/schema.prisma");
  const migration = read(
    "prisma/migrations/20261216150000_allow_project_day_assignments_same_date/migration.sql",
  );
  const forwardMigration = read(
    "prisma/migrations/20261218130500_reassert_project_day_assignment_index/migration.sql",
  );
  const route = read("src/app/api/erp/schedule/day-assignments/route.ts");
  const planner = read("src/app/erp/(shell)/schedule/SchedulePlanner.tsx");
  const modal = read("src/app/erp/(shell)/schedule/DayAssignmentModal.tsx");
  const schedulePage = read("src/app/erp/(shell)/schedule/page.tsx");

  assert.match(schema, /model ProjectDayAssignment[\s\S]*?@@index\(\[projectId, date\]\)/);
  assert.doesNotMatch(schema, /@@unique\(\[projectId, date\]\)/);
  assert.match(schema, /dayAssignmentId String\?/);
  assert.match(schema, /@@unique\(\[projectId, employeeId, date\]\)/);
  assert.match(schema, /@@unique\(\[projectId, contractorId, date\]\)/);
  assert.match(migration, /DROP INDEX IF EXISTS "ProjectDayAssignment_projectId_date_key"/);
  assert.match(migration, /CREATE INDEX IF NOT EXISTS "ProjectDayAssignment_projectId_date_idx"/);
  assert.match(forwardMigration, /DROP CONSTRAINT IF EXISTS "ProjectDayAssignment_projectId_date_key"/);
  assert.match(forwardMigration, /DROP INDEX IF EXISTS "ProjectDayAssignment_projectId_date_key"/);
  assert.match(forwardMigration, /CREATE INDEX IF NOT EXISTS "ProjectDayAssignment_projectId_date_idx"/);
  assert.match(migration, /ADD COLUMN "dayAssignmentId" TEXT/);
  assert.match(migration, /SET "dayAssignmentId" = assignment\.id/);
  assert.match(migration, /HAVING COUNT\(\*\) = 1/);
  assert.match(migration, /ON DELETE CASCADE ON UPDATE CASCADE/);
  assert.doesNotMatch(migration, /SET "(?!dayAssignmentId")[^"]+"\s*=/);
  assert.doesNotMatch(migration, /\bDELETE\s+FROM\b|\bTRUNCATE\b|\bDROP\s+TABLE\b/i);
  assert.match(route, /projectDayAssignment\.create\(/);
  assert.match(route, /where: \{ id: existingAssignment\.id \}/);
  assert.match(route, /where: \{ dayAssignmentId: existingAssignment!\.id \}/);
  assert.match(route, /dayAssignmentId: saved\.id/);
  assert.match(planner, /setDayAssignments\(\(prev\) => \[\.\.\.prev, \.\.\.createdDays\]\)/);
  assert.match(planner, /assignmentId: existing\.id/);
  assert.match(planner, /renderEventPopover\(k, project, assignment\)/);
  assert.match(planner, /const dayPlanned = dayPlannedRaw\s*\.map\(/);
  assert.match(planner, /projectsWithoutPlannedAssignments\(\s*dayProjects,\s*dayPlanned\.map\(\(\{ assignment \}\) => assignment\)/);
  assert.match(planner, /dayPlannedUngrouped\.map\(\(\{ assignment, project \}\) =>[\s\S]{0,100}renderPlannedChip\(assignment, project\)/);
  assert.match(route, /status: 503/);
  assert.match(route, /The database still enforces one scheduled assignment per project and date/);
  assert.match(modal, /if \(!res\.ok\) throw new Error\(data\.error \|\| "Failed to assign"\)/);
  assert.match(schedulePage, /dayAssignmentRows\.map\([\s\S]*?id: a\.id/);
});

test("planned assignment chips replace duplicate logged-work chips but preserve all assignment IDs", () => {
  const { projectsWithoutPlannedAssignments } = loadSchedule();
  const projects = [
    { id: "unit-7105", jobTitle: "Unit 7105" },
    { id: "unit-22307", jobTitle: "Unit 22307" },
    { id: "unit-5205", jobTitle: "Unit 5205" },
    { id: "unplanned-unit", jobTitle: "Unit 1001" },
  ];
  const assignments = [
    { id: "assignment-7105-a", projectId: "unit-7105" },
    { id: "assignment-7105-b", projectId: "unit-7105" },
    { id: "assignment-22307", projectId: "unit-22307" },
    { id: "assignment-5205", projectId: "unit-5205" },
  ];

  assert.deepEqual(
    projectsWithoutPlannedAssignments(projects, assignments).map((project) => project.id),
    ["unplanned-unit"],
  );
  assert.deepEqual(assignments.map((assignment) => assignment.id), [
    "assignment-7105-a",
    "assignment-7105-b",
    "assignment-22307",
    "assignment-5205",
  ]);
});

test("same-day jobs keep separate crews through edit, move, delete, and conflict checks", () => {
  const {
    workersForDayAssignment,
    moveDayAssignmentWorkers,
    removeDayAssignmentWorkers,
    replaceDayAssignmentById,
    workerAssignmentConflicts,
    isSameScheduledWorker,
  } = loadProjectDayCrew();
  const day = "2026-12-18";
  const workers = [
    { id: "wa", projectId: "p1", dayAssignmentId: "job-a", dateKey: day, seriesId: null, employeeId: "e1" },
    { id: "wb", projectId: "p1", dayAssignmentId: "job-b", dateKey: day, seriesId: null, employeeId: "e2" },
    { id: "wc", projectId: "p2", dayAssignmentId: "job-c", dateKey: day, seriesId: null, employeeId: "e3" },
  ];

  assert.deepEqual(workersForDayAssignment(workers, "p1", day, "job-a").map((w) => w.id), ["wa"]);
  assert.deepEqual(workersForDayAssignment(workers, "p1", day, "job-b").map((w) => w.id), ["wb"]);
  assert.deepEqual(workersForDayAssignment(workers, "p2", day, "job-c").map((w) => w.id), ["wc"]);

  const editedJobA = workers.map((worker) =>
    worker.dayAssignmentId === "job-a" ? { ...worker, employeeId: "e3" } : worker,
  );
  assert.equal(editedJobA.find((w) => w.id === "wb").employeeId, "e2");
  assert.equal(editedJobA.find((w) => w.id === "wc").employeeId, "e3");
  const assignmentRows = [
    { id: "job-a", projectId: "p1", dateKey: day, internalNote: "keep A" },
    { id: "job-b", projectId: "p1", dateKey: day, internalNote: "keep B" },
    { id: "job-c", projectId: "p2", dateKey: day, internalNote: "keep C" },
  ];
  const editedAssignments = replaceDayAssignmentById(assignmentRows, {
    id: "job-a",
    projectId: "p1",
    dateKey: day,
    internalNote: "updated A",
  });
  assert.equal(editedAssignments.find((row) => row.id === "job-a").internalNote, "updated A");
  assert.equal(editedAssignments.find((row) => row.id === "job-b").internalNote, "keep B");
  assert.equal(editedAssignments.find((row) => row.id === "job-c").internalNote, "keep C");

  const movedJobA = moveDayAssignmentWorkers(workers, "job-a", "2026-12-19");
  assert.equal(movedJobA.find((w) => w.id === "wa").dateKey, "2026-12-19");
  assert.equal(movedJobA.find((w) => w.id === "wb").dateKey, day);
  assert.equal(movedJobA.find((w) => w.id === "wc").dateKey, day);

  const afterDeleteJobA = removeDayAssignmentWorkers(movedJobA, "p1", "2026-12-19", "job-a", true);
  assert.deepEqual(afterDeleteJobA.map((w) => w.id), ["wb", "wc"]);
  const afterDeleteAssignment = editedAssignments.filter((row) => row.id !== "job-a");
  assert.deepEqual(afterDeleteAssignment.map((row) => row.id), ["job-b", "job-c"]);
  assert.equal(afterDeleteAssignment.find((row) => row.id === "job-b").internalNote, "keep B");
  assert.equal(afterDeleteAssignment.find((row) => row.id === "job-c").internalNote, "keep C");
  assert.equal(new Set(assignmentRows.map((row) => row.id)).size, 3);
  assert.equal(assignmentRows.filter((row) => row.projectId === "p1" && row.dateKey === day).length, 2);
  assert.equal(assignmentRows.filter((row) => row.projectId === "p2" && row.dateKey === day).length, 1);

  assert.equal(workerAssignmentConflicts("job-a", "job-a"), false);
  assert.equal(workerAssignmentConflicts("job-a", "job-b"), true);
  assert.equal(workerAssignmentConflicts(null, "job-a"), true);
  assert.equal(isSameScheduledWorker(workers[0], "e1", null), true);
  assert.equal(isSameScheduledWorker(workers[0], "e2", null), false);

  const workerRoute = read("src/app/api/erp/schedule/worker-assignments/route.ts");
  assert.match(workerRoute, /workerAssignmentConflicts\(existingWorker\.dayAssignmentId, assignmentId\)/);
  const planner = read("src/app/erp/(shell)/schedule/SchedulePlanner.tsx");
  assert.match(planner, /dayData\.id !== assignmentId/);
  assert.match(planner, /workersForDayAssignment\(/);
  assert.match(planner, /plannedGroupKey\(x\) === groupKey/);
});

test("change-order detail includes historical project-day notes tagged to that CO", () => {
  const coPage = read("src/app/erp/(shell)/projects/[id]/change-orders/[changeOrderId]/page.tsx");
  const notesSection = read("src/app/erp/(shell)/projects/[id]/ScheduleNotesSection.tsx");

  assert.match(coPage, /projectDayAssignment\.findMany\([\s\S]*?changeOrders: \{ some: \{ id: changeOrderId \} \}/);
  assert.match(coPage, /projectScheduleAssignments\.map/);
  assert.match(coPage, /ownerType: "project"/);
  assert.match(coPage, /ownerType: "changeOrder"/);
  assert.match(notesSection, /row\.ownerType === "changeOrder"/);
  assert.match(coPage, /canViewInternal \? row\.internalNote : null/);
  assert.match(coPage, /canEditScheduleNotes\(auth\.role\)/);

  const modal = read("src/app/erp/(shell)/schedule/DayAssignmentModal.tsx");
  const coPopover = read("src/app/erp/(shell)/schedule/CoDayPopover.tsx");
  for (const source of [modal, coPopover]) {
    assert.match(source, /changeOrderId\?: string/);
    assert.match(source, /date\?: string/);
    assert.match(source, /could not be verified after saving/);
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
  assert.match(externalRequest, /const existingAssignment = requester\.requesterEmail/);
  assert.match(externalRequest, /where: \{ projectId, date, requesterEmail: requester\.requesterEmail \}/);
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

test("completed schedule popovers retain separate notes and unit room counts", () => {
  const planner = read("src/app/erp/(shell)/schedule/SchedulePlanner.tsx");
  const coPopover = read("src/app/erp/(shell)/schedule/CoDayPopover.tsx");
  const schedulePage = read("src/app/erp/(shell)/schedule/page.tsx");
  const scheduleTypes = read("src/lib/erp/schedule.ts");

  assert.match(planner, /existingAssignment\?\.dayNote/);
  assert.match(planner, /existingAssignment\?\.externalNote/);
  assert.match(planner, /canViewInternalNotes && existingAssignment\?\.internalNote/);
  assert.match(planner, /Legacy schedule comment/);
  assert.match(coPopover, /assignment\.dayNote/);
  assert.match(coPopover, /assignment\.externalNote/);
  assert.match(coPopover, /canViewInternalNotes && assignment\.internalNote/);
  assert.match(schedulePage, /bedrooms: true,\s*bathrooms: true/);
  assert.match(schedulePage, /bedrooms: r\.turnoverRequest\?\.bedrooms/);
  assert.match(schedulePage, /bathrooms: r\.turnoverRequest\?\.bathrooms/);
  assert.match(scheduleTypes, /bedrooms: number \| null/);
  assert.match(scheduleTypes, /bathrooms: number \| null/);
  assert.match(planner, /unitRoomSummary\(p\)/);
  assert.match(planner, /parentProjectRoomSummary/);
});

test("project and Change Order schedule notes remain separately editable", () => {
  const notesSection = read("src/app/erp/(shell)/projects/[id]/ScheduleNotesSection.tsx");
  const projectPage = read("src/app/erp/(shell)/projects/[id]/page.tsx");
  const changeOrderPage = read("src/app/erp/(shell)/projects/[id]/change-orders/[changeOrderId]/page.tsx");
  const projectNotes = read("src/app/api/erp/schedule/day-notes/route.ts");
  const coNotes = read("src/app/api/erp/schedule/co-day-notes/route.ts");
  const planner = read("src/app/erp/(shell)/schedule/SchedulePlanner.tsx");
  const schedulePage = read("src/app/erp/(shell)/schedule/page.tsx");

  assert.match(notesSection, /canEdit \? \(/);
  assert.match(notesSection, /"dayNote"/);
  assert.match(notesSection, /"internalNote"/);
  assert.match(notesSection, /"externalNote"/);
  assert.match(projectPage, /<ScheduleNotesSection/);
  assert.match(changeOrderPage, /<ScheduleNotesSection/);
  assert.match(projectPage, /canEditNotes \|\|/);
  assert.match(changeOrderPage, /canEditNotes \|\|/);
  for (const route of [projectNotes, coNotes]) {
    assert.match(route, /canEditScheduleNotes/);
    assert.match(route, /noteUpdatedAt/);
    assert.doesNotMatch(route, /subPayCents|contractValueCents|supervisorContractorId/);
  }
  assert.match(schedulePage, /changeOrders: \{ select: \{ id: true \} \}/);
  assert.match(schedulePage, /plannedDaysByChangeOrder/);
  assert.match(schedulePage, /changeOrders: changeOrdersByProject\.get/);
});
