import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import ts from "typescript";

const root = new URL("../", import.meta.url);
const read = (path) => fs.readFileSync(new URL(path, root), "utf8");

function loadChangeOrderStatus() {
  const js = ts.transpileModule(read("src/lib/erp/changeOrderStatus.ts"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const loaded = { exports: {} };
  new Function("module", "exports", js)(loaded, loaded.exports);
  return loaded.exports;
}

function loadItemInvoiceDrafts({ quickBooks = false } = {}) {
  const projectQueries = [];
  const sovQueries = [];
  const changeOrderQueries = [];
  const excludedQboKeys = new Set();
  const qboDrafts = [];
  const project = (id, unitNumber, approvedPriceCents, services) => ({
    id: `project-${id}`,
    jobTitle: `Project ${id}`,
    hubspotDealId: null,
    building: { id: "building-1", name: "J Centra", hubspotDealId: "deal-1" },
    billingStatus: "NOT_BILLED",
    contractValueCents: null,
    turnoverCompletedAt: new Date("2026-05-04T12:00:00Z"),
    projectEndDate: null,
    turnoverRequest: {
      id: `turn-${id}`,
      unitNumber,
      billingStatus: "NOT_BILLED",
      approvedPriceCents,
      priceCents: 0,
      requestType: "REGULAR",
      bedrooms: 1,
      bathrooms: 1,
      fullPaint: !!services.paint,
      touchUpPaint: null,
      fullClean: !!services.clean,
      carpetCleaning: !!services.carpet,
      materialsAdditional: false,
      ceilingPaint: false,
      compounding: null,
      isPartialTurn: false,
      partialTurnLayout: null,
      selectedCustomLineItemIds: [],
      nextDayUpcharge: false,
      otherWork: !!services.other,
      otherDescription: "Extra work",
      otherCents: services.other ?? null,
      building: { id: "building-1", name: "J Centra", hubspotDealId: "deal-1", pricingPackage: null },
    },
  });
  const firstTurn = project("a", "101", 16_500, { paint: true, clean: true, carpet: true, other: 2_000 });
  const secondTurn = project("b", "202", 5_000, { clean: true });
  const sovProject = {
    id: "project-sov",
    jobTitle: "Project SOV",
    hubspotDealId: "deal-2",
    building: null,
    turnoverRequest: null,
  };
  const prisma = {
    project: {
      findMany: async (query) => {
        projectQueries.push(query);
        return [firstTurn, secondTurn];
      },
    },
    projectSOVItem: {
      findMany: async (query) => {
        sovQueries.push(query);
        return [{
          id: "sov-1",
          description: "SOV demolition",
          scheduledValueCents: 42_500,
          completedAt: new Date("2026-05-06T12:00:00Z"),
          updatedAt: new Date("2026-05-06T12:00:00Z"),
          sov: { project: sovProject },
        }];
      },
    },
    projectChangeOrder: {
      findMany: async (query) => {
        changeOrderQueries.push(query);
        return [
          {
            id: "co-1",
            title: "Approved additional work",
            billingStatus: "NOT_BILLED",
            contractValueCents: 12_300,
            completedAt: new Date("2026-05-08T12:00:00Z"),
            updatedAt: new Date("2026-05-08T12:00:00Z"),
            project: sovProject,
          },
          {
            id: "co-billed",
            title: "Already billed",
            billingStatus: "BILLED",
            contractValueCents: 9_900,
            completedAt: new Date("2026-05-08T12:00:00Z"),
            updatedAt: new Date("2026-05-08T12:00:00Z"),
            project: sovProject,
          },
        ];
      },
    },
  };
  const stubs = {
    "@/lib/prisma": { prisma },
    "@/lib/turnoverPricing": {
      computeTurnoverPricing: (input) => ({
        lines: [
          ...(input.fullPaint ? [{ name: "Paint", cents: 6_000 }] : []),
          ...(input.fullClean ? [{ name: "Clean", cents: 5_000 }] : []),
          ...(input.carpetCleaning ? [{ name: "Carpet Clean", cents: 3_500 }] : []),
        ],
      }),
    },
    "@/lib/pricingSettingsServer": { loadPricingSettings: async () => ({ nextDayPct: 0, turnoverPackage: {} }) },
    "./billingStatus": { normalizeBillingStatus: (value) => value ?? "NOT_BILLED" },
    "./dashboardMoney": { BILLING_DATA_START: "2020-01-01" },
    "./dates": {
      todayEasternKey: (value = new Date()) => value.toISOString().slice(0, 10),
      utcDateKey: (value) => value.toISOString().slice(0, 10),
    },
    "./manualHoursRepeat": { addDaysKey: (value) => value },
    "./invoiceDestination": {
      draftRecipients: () => ({}),
      loadBuildingInvoiceDestination: async () => quickBooks ? { company: { id: "company-1" } } : null,
      loadProjectInvoiceDestination: async () => quickBooks ? { company: { id: "company-1" } } : null,
    },
    "./invoiceDelivery": { deliverApprovedInvoice: async () => "", invoiceLinesFor: async () => ({ lines: [], dueDate: null }) },
    "@/lib/sovSync": { syncProjectBillingFromRequest: async () => {}, syncProjectBillingFromSOV: async () => {}, syncSovPercentDone: async () => {} },
    "./qboInvoiceDrafts": {
      createItemsDraft: async (group, lines, email) => qboDrafts.push({ group, lines, email }),
      draftsGoToQuickBooks: async () => quickBooks,
      itemKeysOnQboDrafts: async () => excludedQboKeys,
    },
    "@/lib/hubspot/invoiceDrafts": {
      associateDefault: async () => {},
      createDraftInvoice: async () => "",
      deleteDraftInvoice: async () => {},
      fetchInvoiceSnapshot: async () => ({}),
      findBillingParties: async () => ({}),
      openInvoice: async () => {},
      replaceInvoiceLines: async () => {},
      setInvoiceDates: async () => {},
      snapshotColumns: () => ({}),
    },
  };
  const js = ts.transpileModule(read("src/lib/erp/itemInvoiceDrafts.ts"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const loaded = { exports: {} };
  new Function("require", "module", "exports", js)(
    (id) => {
      if (id in stubs) return stubs[id];
      throw new Error(`Unexpected item invoice test import: ${id}`);
    },
    loaded,
    loaded.exports,
  );
  return { ...loaded.exports, projectQueries, sovQueries, changeOrderQueries, excludedQboKeys, qboDrafts };
}

test("Ready-to-bill keeps separate service, SOV, Change Order, unit, date, and duplicate protections", async () => {
  const { loadBillableGroups, itemLines, itemLineDescription, projectQueries, sovQueries, changeOrderQueries } = loadItemInvoiceDrafts();
  const groups = await loadBillableGroups();
  const building = groups.find((group) => group.type === "BUILDING");
  const project = groups.find((group) => group.type === "PROJECT");

  assert.ok(building);
  assert.deepEqual(building.items.map((item) => item.key), ["TURN:turn-a", "TURN:turn-b"]);
  const turnA = building.items[0];
  const turnB = building.items[1];
  assert.deepEqual(itemLines(turnA, turnA.cents), [
    { name: "Paint", amountCents: 6_000 },
    { name: "Clean", amountCents: 5_000 },
    { name: "Carpet Clean", amountCents: 3_500 },
    { name: "Extra work", amountCents: 2_000 },
  ]);
  assert.deepEqual(itemLines(turnB, turnB.cents), [{ name: "Clean", amountCents: 5_000 }]);
  assert.equal(itemLineDescription(turnA), "J Centra - Unit 101 · Work date 2026-05-04");
  assert.equal(itemLineDescription(turnB), "J Centra - Unit 202 · Work date 2026-05-04");
  assert.throws(() => itemLines(turnA, turnA.cents - 1), /saved approved total/);
  assert.deepEqual(project.items.map((item) => item.key), ["SOV:sov-1", "CO:co-1"]);
  assert.deepEqual(itemLines(project.items[0], project.items[0].cents), [{ name: "SOV demolition", amountCents: 42_500 }]);
  assert.deepEqual(itemLines(project.items[1], project.items[1].cents), [{ name: "Approved additional work", amountCents: 12_300 }]);
  assert.ok(changeOrderQueries[0].where.status.in.includes("COMPLETED"));
  assert.ok(changeOrderQueries[0].where.status.in.includes("BILLING"));
  assert.deepEqual(projectQueries[0].where.turnoverRequest.hubspotUnitInvoices, { none: { status: { not: "voided" } } });
  assert.deepEqual(sovQueries[0].where.hubspotSovInvoices, { none: { status: { not: "voided" } } });
});

test("an item already in a QuickBooks draft is not exposed as ready to bill", async () => {
  const billing = loadItemInvoiceDrafts();
  billing.excludedQboKeys.add("TURN:turn-a");
  const groups = await billing.loadBillableGroups();
  assert.equal(groups.flatMap((group) => group.items).some((item) => item.key === "TURN:turn-a"), false);
  assert.equal(groups.flatMap((group) => group.items).some((item) => item.key === "TURN:turn-b"), true);
});

test("QuickBooks drafts retain separate service lines, unit descriptions, and service dates", async () => {
  const billing = loadItemInvoiceDrafts({ quickBooks: true });
  const groups = await billing.loadBillableGroups();
  const picks = groups.flatMap((group) => group.items.map((item) => ({ key: item.key, amountCents: item.cents })));

  const results = await billing.draftItems(picks, "accounting@example.test");

  assert.equal(results.length, 2);
  assert.ok(results.every((result) => result.ok));
  assert.equal(billing.qboDrafts.length, 2);
  const building = billing.qboDrafts.find((draft) => draft.group.type === "BUILDING");
  assert.deepEqual(building.lines.map(({ name, description, amountCents, serviceDateKey }) => ({
    name,
    description,
    amountCents,
    serviceDateKey,
  })), [
    { name: "Paint", description: "J Centra - Unit 101 · Work date 2026-05-04", amountCents: 6_000, serviceDateKey: "2026-05-04" },
    { name: "Clean", description: "J Centra - Unit 101 · Work date 2026-05-04", amountCents: 5_000, serviceDateKey: "2026-05-04" },
    { name: "Carpet Clean", description: "J Centra - Unit 101 · Work date 2026-05-04", amountCents: 3_500, serviceDateKey: "2026-05-04" },
    { name: "Extra work", description: "J Centra - Unit 101 · Work date 2026-05-04", amountCents: 2_000, serviceDateKey: "2026-05-04" },
    { name: "Clean", description: "J Centra - Unit 202 · Work date 2026-05-04", amountCents: 5_000, serviceDateKey: "2026-05-04" },
  ]);
  const project = billing.qboDrafts.find((draft) => draft.group.type === "PROJECT");
  assert.deepEqual(project.lines.map(({ name, amountCents }) => ({ name, amountCents })), [
    { name: "SOV demolition", amountCents: 42_500 },
    { name: "Approved additional work", amountCents: 12_300 },
  ]);
});

test("change orders cannot be completed or billed before approval", () => {
  const { canCompleteChangeOrder } = loadChangeOrderStatus();
  const route = read("src/app/api/erp/projects/[id]/change-orders/[changeOrderId]/route.ts");
  assert.equal(canCompleteChangeOrder("DRAFT"), false);
  assert.equal(canCompleteChangeOrder("SUBMITTED"), false);
  assert.equal(canCompleteChangeOrder("REJECTED"), false);
  assert.equal(canCompleteChangeOrder("VOID"), false);
  assert.equal(canCompleteChangeOrder("APPROVED"), true);
  assert.equal(canCompleteChangeOrder("BILLING"), true);
  assert.equal(canCompleteChangeOrder("COMPLETED"), true);
  assert.match(route, /canCompleteChangeOrder\(existing\.status\)/);
  assert.match(route, /Approve this change order before marking it complete or ready to bill/);
});
