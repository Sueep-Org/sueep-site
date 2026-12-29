import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import ts from "typescript";

const source = fs.readFileSync(new URL("../src/lib/erp/employeeCommission.ts", import.meta.url), "utf8");
const js = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const loaded = { exports: {} };
new Function("module", "exports", js)(loaded, loaded.exports);
const { parseCommissionRateBps, commissionSettingOn, commissionAtEmployeeRate, commissionAmountForDisplay, compensationTypeOf } = loaded.exports;

function loadCommissionEngine() {
  const commissionSource = fs.readFileSync(new URL("../src/lib/erp/commission.ts", import.meta.url), "utf8");
  const commissionJs = ts.transpileModule(commissionSource, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const valueOn = (history, dateKey) => {
    let active = history[0]?.value;
    for (const entry of history) {
      if (entry.from === null || entry.from <= dateKey) active = entry.value;
      else break;
    }
    return active;
  };
  const engineModule = { exports: {} };
  new Function("require", "module", "exports", commissionJs)(
    (id) => {
      if (id === "./dates") return { utcDateKey: (date) => date.toISOString().slice(0, 10) };
      if (id === "./datedSettings") return { valueOn };
      if (id === "./payrollRules") return {
        marginTierOn: (rules, dateKey, margin) => valueOn(rules.commissionTiers, dateKey).find((tier) => margin >= tier.minMarginPercent) ?? { baseRate: 0, acceleratorRate: 0 },
        recurringRateOn: (rules, dateKey, monthIndex) => valueOn(monthIndex < 12 ? rules.recurringYear1Rate : rules.recurringYear2Rate, dateKey),
      };
      if (id === "./employeeCommission") return loaded.exports;
      throw new Error(`Unexpected commission test import: ${id}`);
    },
    engineModule,
    engineModule.exports,
  );
  return engineModule.exports;
}

function loadCompensationAuthorization() {
  const authSource = fs.readFileSync(new URL("../src/lib/erpAuth.ts", import.meta.url), "utf8");
  const authJs = ts.transpileModule(authSource, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const authModule = { exports: {} };
  new Function("require", "module", "exports", authJs)(
    (id) => {
      if (id === "next/headers") return { headers: async () => new Headers() };
      if (id === "./erpRoles") return { isPmLevel: (role) => ["ADMIN", "PROJECT_MANAGER", "BUSINESS_MANAGER"].includes(role), PM_LEVEL_ROLES: ["ADMIN", "PROJECT_MANAGER", "BUSINESS_MANAGER"] };
      throw new Error(`Unexpected compensation auth test import: ${id}`);
    },
    authModule,
    authModule.exports,
  );
  return authModule.exports;
}

test("commission rate accepts zero through 100 percent at hundredth-percent precision", () => {
  assert.equal(parseCommissionRateBps("50"), 5000);
  assert.equal(parseCommissionRateBps("0.25"), 25);
  assert.equal(parseCommissionRateBps("0.29"), 29);
  assert.equal(parseCommissionRateBps("0"), 0);
  assert.equal(parseCommissionRateBps(""), null);
  assert.equal(parseCommissionRateBps("100.01"), undefined);
  assert.equal(parseCommissionRateBps("1.001"), undefined);
});

test("dated settings leave earlier commission under legacy rules and use custom rates from their start date", () => {
  const history = [
    { effectiveFrom: "2020-01-01", commissionEligible: false, commissionRateBps: null },
    { effectiveFrom: "2026-12-29", commissionEligible: true, commissionRateBps: 5000 },
  ];
  assert.deepEqual(commissionSettingOn(history, "2026-12-28"), { commissionEligible: false, commissionRateBps: null });
  assert.deepEqual(commissionSettingOn(history, "2026-12-29"), { commissionEligible: true, commissionRateBps: 5000 });
  assert.equal(commissionAtEmployeeRate(100_000, 5000), 50_000);
  assert.equal(commissionAtEmployeeRate(100_000, null), null);
});

test("salary-only, commission-only, and salary plus commission are derived without changing hourly modes", () => {
  const base = { isOffshore: false, isJanitorialContract: false };
  assert.equal(compensationTypeOf({ ...base, payType: "SALARY", annualSalaryCents: 8_000_000, commissionEligible: false }), "SALARY_ONLY");
  assert.equal(compensationTypeOf({ ...base, payType: "SALARY", annualSalaryCents: 0, commissionEligible: true }), "COMMISSION_ONLY");
  assert.equal(compensationTypeOf({ ...base, payType: "SALARY", annualSalaryCents: 8_000_000, commissionEligible: true }), "SALARY_AND_COMMISSION");
  assert.equal(compensationTypeOf({ ...base, payType: "HOURLY", annualSalaryCents: null, commissionEligible: false }), "HOURLY");
});

test("paid commission keeps its recorded payout when a current rate changes", () => {
  assert.equal(commissionAmountForDisplay(50_000, { amountCents: 5_000 }), 5_000);
  assert.equal(commissionAmountForDisplay(50_000, null), 50_000);
});

test("50 percent employee rate is used by project and recurring commission calculations", () => {
  const { computeCommissionCentsByDeal, computeRecurringCommissionCents } = loadCommissionEngine();
  const rules = {
    commissionTiers: [{ from: null, value: [{ minMarginPercent: 0, baseRate: 0.05, acceleratorRate: 0.1 }] }],
    acceleratorCents: [{ from: null, value: 1_000_000_000 }],
    recurringYear1Rate: [{ from: null, value: 0.05 }],
    recurringYear2Rate: [{ from: null, value: 0.02 }],
  };
  const deal = {
    id: "nick-deal",
    contractValueCents: 100_000,
    marginPercent: 40,
    ownerId: "nick",
    date: new Date("2026-12-29T00:00:00.000Z"),
  };

  assert.equal(computeCommissionCentsByDeal([{ ...deal, commissionRateBps: 5000 }], [], rules).get(deal.id), 50_000);
  assert.equal(computeCommissionCentsByDeal([deal], [], rules).get(deal.id), 5_000);
  assert.equal(computeCommissionCentsByDeal([{ ...deal, commissionRateBps: 0 }], [], rules).get(deal.id), 0);
  assert.equal(computeRecurringCommissionCents(100_000, 0, "2026-12-01", rules, 5000), 50_000);
  assert.equal(computeRecurringCommissionCents(100_000, 0, "2026-12-01", rules, null), 5_000);
});

test("only Admin may change compensation settings", () => {
  const { canEditEmployeeCompensation } = loadCompensationAuthorization();
  assert.equal(canEditEmployeeCompensation("ADMIN"), true);
  for (const role of ["PROJECT_MANAGER", "BUSINESS_MANAGER", "SALES", "EMPLOYEE"]) {
    assert.equal(canEditEmployeeCompensation(role), false);
  }
});

test("compensation updates are audited and do not rewrite paid commissions or closed payroll snapshots", () => {
  const api = fs.readFileSync(new URL("../src/app/api/erp/employees/[id]/route.ts", import.meta.url), "utf8");
  const createApi = fs.readFileSync(new URL("../src/app/api/erp/employees/route.ts", import.meta.url), "utf8");
  const editor = fs.readFileSync(new URL("../src/app/erp/(shell)/employees/[id]/EmployeeProfileEditor.tsx", import.meta.url), "utf8");
  const schema = fs.readFileSync(new URL("../prisma/schema.prisma", import.meta.url), "utf8");
  const migration = fs.readFileSync(new URL("../prisma/migrations/20261229090000_employee_commission_settings/migration.sql", import.meta.url), "utf8");

  assert.match(api, /canEditEmployeeCompensation\(auth\.role\)/);
  assert.match(api, /Only an Admin can change employee compensation/);
  assert.match(api, /commissionEffectiveFrom !== today/);
  assert.match(api, /employeeCommissionSetting\.upsert/);
  assert.match(api, /changedBy: auth\?\.email/);
  assert.match(createApi, /canSetInitialCompensation = canEditEmployeeCompensation\(auth\.role\)/);
  assert.match(createApi, /canSetInitialCompensation \? parseHourlyPayCents/);
  assert.match(createApi, /canSetInitialCompensation && Boolean\(body\.isOffshore\)/);
  assert.match(editor, /name="commissionEligible"/);
  assert.match(editor, /name="commissionRatePercent"/);
  assert.doesNotMatch(api, /commissionPayout\.(?:update|upsert|delete)/);
  assert.match(schema, /model PayrollPeriodClose \{[\s\S]*?rows\s+Json/);
  assert.match(schema, /model CommissionPayout \{[\s\S]*?amountCents Int/);
  assert.match(migration, /commissionEligible/);
  assert.match(migration, /NULL\s*,\s*NULL/);
  assert.doesNotMatch(migration, /UPDATE\s+"(?:PayrollPeriodClose|CommissionPayout)"/i);
});