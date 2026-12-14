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
  assert.match(project, /noteChangesByDate\.size > 0/);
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
