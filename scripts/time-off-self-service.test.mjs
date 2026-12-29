import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import ts from "typescript";

const root = new URL("../", import.meta.url);
const read = (path) => fs.readFileSync(new URL(path, root), "utf8");

function loadAccessPolicy() {
  const source = read("src/lib/erp/employeeTimeOffAccess.ts");
  const js = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const testModule = { exports: {} };
  new Function("module", "exports", js)(testModule, testModule.exports);
  return testModule.exports;
}

test("employee self-service is limited to the matching active employee account", () => {
  const { canRequestOwnEmployeeTimeOff } = loadAccessPolicy();
  const employee = { email: "david@example.com", status: "ACTIVE" };

  assert.equal(canRequestOwnEmployeeTimeOff({ role: "EMPLOYEE", email: "DAVID@example.com" }, employee), true);
  assert.equal(canRequestOwnEmployeeTimeOff({ role: "EMPLOYEE", email: "other@example.com" }, employee), false);
  assert.equal(canRequestOwnEmployeeTimeOff({ role: "EMPLOYEE", email: "david@example.com" }, { ...employee, status: "INACTIVE" }), false);
  assert.equal(canRequestOwnEmployeeTimeOff({ role: "EMPLOYEE", email: "david@example.com" }, { ...employee, email: null }), false);
  assert.equal(canRequestOwnEmployeeTimeOff({ role: "ADMIN", email: "david@example.com" }, employee), false);
});

test("employee request UI loads only the signed-in employee's own requests", () => {
  const page = read("src/app/erp/(shell)/schedule/page.tsx");
  const route = read("src/app/api/erp/employees/[id]/time-off/route.ts");
  const review = read("src/lib/erp/timeOffReview.ts");
  const policy = read("src/lib/erp/timeOff.ts");

  assert.match(page, /auth\?\.role === "EMPLOYEE"[\s\S]*?where: \{ email: \{ equals: auth\.email, mode: "insensitive" \} \}/);
  assert.match(page, /<EmployeeTimeOffRequest[\s\S]*?initialEntries=/);
  assert.match(route, /auth\.role === "EMPLOYEE" && !canRequestOwnEmployeeTimeOff\(auth, employee\)/);
  assert.match(route, /status: "PENDING"/);
  assert.match(review, /timeOffReviewBlock\(auth/);
  assert.match(policy, /You can't approve your own time off/);
});