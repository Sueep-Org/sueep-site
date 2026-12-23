import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import ts from "typescript";

const source = fs.readFileSync(new URL("../src/lib/erp/commissionReporting.ts", import.meta.url), "utf8");
const js = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const loaded = { exports: {} };
new Function("module", "exports", js)(loaded, loaded.exports);
const { includeEligibleCommissionReps, summarizeCommissionPeople } = loaded.exports;

const representatives = [
  { id: "nick", name: "Nick Wehr" },
  { id: "jeremy", name: "Jeremy Curry" },
  { id: "jerrel", name: "Jerrel Miller" },
  { id: "brandon", name: "Brandon Odonnell" },
];

test("commission report includes every eligible representative without duplicating activity", () => {
  const nickDeal = { projectId: "project-1" };
  const jeremyDeal = { projectId: "project-2" };
  const groups = includeEligibleCommissionReps([
    {
      ownerId: "nick",
      ownerName: "Nick Wehr",
      yearRevenueCents: 100_000,
      totalCommissionCents: 5_000,
      paidCommissionCents: 2_000,
      deals: [nickDeal],
      recurringRows: [],
    },
    {
      ownerId: "jeremy",
      ownerName: "Jeremy Curry",
      yearRevenueCents: 50_000,
      totalCommissionCents: 3_000,
      paidCommissionCents: 0,
      deals: [jeremyDeal],
      recurringRows: [],
    },
  ], representatives);

  assert.equal(groups.length, 4);
  assert.deepEqual(new Set(groups.map((group) => group.ownerId)), new Set(["nick", "jeremy", "jerrel", "brandon"]));
  assert.equal(groups.find((group) => group.ownerId === "nick")?.deals[0], nickDeal);
  assert.equal(groups.find((group) => group.ownerId === "jeremy")?.deals[0], jeremyDeal);
  assert.deepEqual(
    groups.filter((group) => group.ownerId === "jerrel" || group.ownerId === "brandon").map(({ yearRevenueCents, totalCommissionCents, paidCommissionCents, deals, recurringRows }) =>
      ({ yearRevenueCents, totalCommissionCents, paidCommissionCents, deals, recurringRows })),
    [
      { yearRevenueCents: 0, totalCommissionCents: 0, paidCommissionCents: 0, deals: [], recurringRows: [] },
      { yearRevenueCents: 0, totalCommissionCents: 0, paidCommissionCents: 0, deals: [], recurringRows: [] },
    ],
  );
  assert.equal(groups.reduce((sum, group) => sum + group.totalCommissionCents, 0), 8_000);
});

test("finance commission report lists eligible reps and retains independent totals", () => {
  const rows = summarizeCommissionPeople(
    [{ personId: "nick", personName: "Nick Wehr", cents: 5_000 }],
    [{ personId: "nick", personName: "Nick Wehr", cents: 2_000 }],
    [{ personId: "nick", personName: "Nick Wehr", cents: 3_000 }],
    representatives,
  );

  assert.equal(rows.length, 4);
  assert.deepEqual(
    { name: rows[0].name, earned: rows[0].earned, paid: rows[0].paid, owed: rows[0].owed },
    { name: "Nick Wehr", earned: 5_000, paid: 2_000, owed: 3_000 },
  );
  assert.deepEqual(
    rows.filter((row) => row.key !== "nick").map(({ name, earned, paid, owed }) => ({ name, earned, paid, owed })),
    [
      { name: "Jeremy Curry", earned: 0, paid: 0, owed: 0 },
      { name: "Jerrel Miller", earned: 0, paid: 0, owed: 0 },
      { name: "Brandon Odonnell", earned: 0, paid: 0, owed: 0 },
    ],
  );
  assert.equal(rows.reduce((sum, row) => sum + row.earned, 0), 5_000);
});
