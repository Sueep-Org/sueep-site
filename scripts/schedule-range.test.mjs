import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import ts from "typescript";

const root = new URL("../", import.meta.url);

function loadSchedule() {
  const source = fs.readFileSync(new URL("src/lib/erp/schedule.ts", root), "utf8");
  const js = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const scheduleModule = { exports: {} };
  new Function("require", "module", "exports", js)(
    () => ({}),
    scheduleModule,
    scheduleModule.exports,
  );
  return scheduleModule.exports;
}

function project(id, start, end, overrides = {}) {
  return {
    id,
    jobTitle: id,
    voidReason: null,
    segment: "POST_CONSTRUCTION",
    status: "ACTIVE",
    projectDate: start ? `${start}T00:00:00.000Z` : null,
    projectEndDate: end ? `${end}T00:00:00.000Z` : null,
    createdAt: "2026-01-01T00:00:00.000Z",
    percentDone: 0,
    supervisorUserId: "supervisor-1",
    hasActiveChangeOrder: false,
    changeOrderSpans: [],
    workDayKeys: [],
    laborByDay: {},
    workRows: [],
    plannedDayKeys: [],
    ...overrides,
  };
}

const { projectSpanDayKeys, computeProjectSpanMarkersByDay } = loadSchedule();

test("January 5-8 includes every declared calendar day", () => {
  assert.deepEqual(
    projectSpanDayKeys("2027-01-05", "2027-01-08"),
    ["2027-01-05", "2027-01-06", "2027-01-07", "2027-01-08"],
  );

  const markers = computeProjectSpanMarkersByDay(
    [project("p1", "2027-01-05", "2027-01-08")],
    [],
    {},
  );
  assert.deepEqual(
    Array.from(markers.keys()).sort(),
    ["2027-01-05", "2027-01-06", "2027-01-07", "2027-01-08"],
  );
});

test("single-day and two-day project ranges remain inclusive", () => {
  assert.deepEqual(projectSpanDayKeys("2027-02-10", null), ["2027-02-10"]);
  assert.deepEqual(projectSpanDayKeys("2027-02-10", "2027-02-10"), ["2027-02-10"]);
  assert.deepEqual(projectSpanDayKeys("2027-02-10", "2027-02-11"), ["2027-02-10", "2027-02-11"]);
});

test("ranges spanning month and year boundaries expand in UTC", () => {
  assert.deepEqual(
    projectSpanDayKeys("2027-01-30", "2027-02-02"),
    ["2027-01-30", "2027-01-31", "2027-02-01", "2027-02-02"],
  );
  assert.deepEqual(
    projectSpanDayKeys("2026-12-30", "2027-01-02"),
    ["2026-12-30", "2026-12-31", "2027-01-01", "2027-01-02"],
  );
});

test("overlapping projects each render once per project on shared dates", () => {
  const projects = [
    project("p1", "2027-03-10", "2027-03-12"),
    project("p2", "2027-03-11", "2027-03-13"),
  ];
  const markers = computeProjectSpanMarkersByDay(projects, [], {});

  assert.deepEqual(markers.get("2027-03-10")?.map((entry) => entry.project.id), ["p1"]);
  assert.deepEqual(markers.get("2027-03-11")?.map((entry) => entry.project.id), ["p1", "p2"]);
  assert.deepEqual(markers.get("2027-03-12")?.map((entry) => entry.project.id), ["p1", "p2"]);
  assert.deepEqual(markers.get("2027-03-13")?.map((entry) => entry.project.id), ["p2"]);
});

test("logged work and planned assignments continue to suppress duplicate span markers", () => {
  const p = project("p1", "2027-04-05", "2027-04-08", {
    workDayKeys: ["2027-04-06"],
  });
  const markers = computeProjectSpanMarkersByDay(
    [p],
    [{ projectId: "p1", dateKey: "2027-04-07" }],
    {},
  );

  assert.deepEqual(markers.get("2027-04-06"), undefined);
  assert.deepEqual(markers.get("2027-04-07"), undefined);
  assert.equal(markers.get("2027-04-05")?.length, 1);
  assert.equal(markers.get("2027-04-08")?.length, 1);
});
