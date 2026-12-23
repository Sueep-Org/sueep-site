import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { randomUUID } from "node:crypto";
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

function loadItemInvoiceDrafts({ quickBooks = false, withUnapprovedTurn = false, withReservedClaim = false } = {}) {
  const projectQueries = [];
  const sovQueries = [];
  const changeOrderQueries = [];
  const excludedQboKeys = new Set();
  const qboDrafts = [];
  const hubspotDrafts = [];
  const reservedKeys = new Set();
  const activeClaims = withReservedClaim ? [{
    sourceItemKey: "TURN:turn-a",
    status: "RECONCILIATION_REQUIRED",
    provider: "HUBSPOT",
    environment: "production",
    createdAt: new Date("2026-05-10T12:00:00Z"),
    reason: "Verify the provider invoice before releasing this work.",
  }] : [];
  let nextHubspotInvoiceId = 0;
  const project = (id, unitNumber, approvedPriceCents, services, priceCents = 0) => ({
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
      priceCents,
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
  const unapprovedTurn = project("c", "303", null, { clean: true }, 5_000);
  const sovProject = {
    id: "project-sov",
    jobTitle: "Project SOV",
    hubspotDealId: "deal-2",
    building: null,
    turnoverRequest: null,
  };
  const prisma = {
    $transaction: async (work) => work({
      turnoverRequest: {
        findUniqueOrThrow: async ({ where }) => ({ buildingId: "building-1", unitNumber: where.id === "turn-a" ? "101" : "202" }),
      },
      hubSpotUnitInvoice: { create: async () => ({}) },
      hubSpotSovInvoice: { create: async () => ({}) },
      itemInvoiceDraft: { create: async ({ data }) => ({ id: `item-draft-${data.hubspotInvoiceId}` }) },
      billableItemClaim: { updateMany: async () => ({ count: 2 }) },
    }),
    project: {
      findMany: async (query) => {
        projectQueries.push(query);
        return withUnapprovedTurn ? [firstTurn, secondTurn, unapprovedTurn] : [firstTurn, secondTurn];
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
    "./billableItemClaims": {
      activeBillableItemClaims: async () => activeClaims,
      claimBillableItems: async ({ keys }) => {
        if (keys.some((key) => reservedKeys.has(key))) return { error: "Some selected work is already reserved." };
        keys.forEach((key) => reservedKeys.add(key));
        return { batchId: `batch-${reservedKeys.size}` };
      },
      updateBillableClaims: async (batchId, status) => {
        if (status === "RELEASED") reservedKeys.clear();
        return { batchId };
      },
    },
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
    "./qboClient": { qboEnvironment: () => "production" },
    "./qboInvoiceDrafts": {
      createItemsDraft: async (group, lines, email) => qboDrafts.push({ group, lines, email }),
      draftsGoToQuickBooks: async () => quickBooks,
      itemKeysOnQboDrafts: async () => excludedQboKeys,
    },
    "@/lib/hubspot/invoiceDrafts": {
      associateDefault: async () => {},
      createDraftInvoice: async () => {
        const id = `hubspot-${++nextHubspotInvoiceId}`;
        hubspotDrafts.push(id);
        return id;
      },
      deleteDraftInvoice: async () => {},
      fetchInvoiceSnapshot: async () => ({ number: "INV-1", invoiceDate: null, dueDate: null, totalCents: 16_500, balanceDueCents: null, viewUrl: null, pdfUrl: null }),
      findBillingParties: async () => ({ contactId: null, companyId: null }),
      openInvoice: async () => {},
      replaceInvoiceLines: async () => {},
      setInvoiceDates: async () => {},
      snapshotColumns: () => ({}),
    },
    "@/lib/prisma": { prisma },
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
  return { ...loaded.exports, projectQueries, sovQueries, changeOrderQueries, excludedQboKeys, qboDrafts, hubspotDrafts, reservedKeys };
}

test("database claim helper admits only one concurrent reservation for the same source item", async () => {
  const active = new Set();
  class KnownRequestError extends Error {
    constructor(code) { super(code); this.code = code; }
  }
  const prisma = {
    $transaction: async (work) => work({
      billableItemClaim: {
        createMany: async ({ data }) => {
          if (data.some((claim) => active.has(claim.sourceItemKey))) throw new KnownRequestError("P2002");
          data.forEach((claim) => active.add(claim.sourceItemKey));
          return { count: data.length };
        },
      },
    }),
  };
  const js = ts.transpileModule(read("src/lib/erp/billableItemClaims.ts"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const loaded = { exports: {} };
  new Function("require", "module", "exports", js)(
    (id) => {
      if (id === "@/lib/prisma") return { prisma };
      if (id === "@prisma/client") return { Prisma: { PrismaClientKnownRequestError: KnownRequestError } };
      if (id === "node:crypto") return { randomUUID };
      throw new Error(`Unexpected claim-helper test import: ${id}`);
    },
    loaded,
    loaded.exports,
  );
  const input = {
    keys: ["TURN:turn-a"],
    environment: "production",
    provider: "QUICKBOOKS",
    group: { type: "BUILDING", id: "building-1", name: "J Centra" },
    createdByEmail: "accounting@example.test",
  };
  const results = await Promise.all([
    loaded.exports.claimBillableItems(input),
    loaded.exports.claimBillableItems(input),
  ]);
  assert.equal(results.filter((result) => "batchId" in result).length, 1);
  assert.equal(results.filter((result) => "error" in result).length, 1);
  assert.equal(active.size, 1);
});

test("Ready-to-bill keeps separate service, SOV, Change Order, unit, date, and duplicate protections", async () => {
  const { loadBillableGroups, itemLines, itemLineDescription, projectQueries, sovQueries, changeOrderQueries } = loadItemInvoiceDrafts({ withUnapprovedTurn: true });
  const groups = await loadBillableGroups();
  const building = groups.find((group) => group.type === "BUILDING");
  const project = groups.find((group) => group.type === "PROJECT");

  assert.ok(building);
  assert.deepEqual(building.items.map((item) => item.key), ["TURN:turn-a", "TURN:turn-b", "TURN:turn-c"]);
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
  const unapproved = building.items.find((item) => item.key === "TURN:turn-c");
  assert.match(unapproved.billingIssue, /No approved billable amount/);
  assert.throws(() => itemLines(unapproved, unapproved.cents), /calculated price is not used/);
  assert.deepEqual(project.items.map((item) => item.key), ["SOV:sov-1", "CO:co-1"]);
  assert.deepEqual(itemLines(project.items[0], project.items[0].cents), [{ name: "SOV demolition", amountCents: 42_500 }]);
  assert.deepEqual(itemLines(project.items[1], project.items[1].cents), [{ name: "Approved additional work", amountCents: 12_300 }]);
  assert.ok(changeOrderQueries[0].where.status.in.includes("COMPLETED"));
  assert.ok(changeOrderQueries[0].where.status.in.includes("BILLING"));
  assert.deepEqual(projectQueries[0].where.turnoverRequest.hubspotUnitInvoices, { none: { status: { not: "voided" } } });
  assert.deepEqual(sovQueries[0].where.hubspotSovInvoices, { none: { status: { not: "voided" } } });
});

test("an item already in a QuickBooks draft remains visible with a billing blocker", async () => {
  const billing = loadItemInvoiceDrafts();
  billing.excludedQboKeys.add("TURN:turn-a");
  const groups = await billing.loadBillableGroups();
  const item = groups.flatMap((group) => group.items).find((candidate) => candidate.key === "TURN:turn-a");
  assert.match(item.billingIssue, /already present on a QuickBooks draft/);
  assert.equal(groups.flatMap((group) => group.items).some((item) => item.key === "TURN:turn-b"), true);
});

test("active invoice claims are visible as billing blockers", async () => {
  const billing = loadItemInvoiceDrafts({ withReservedClaim: true });
  const groups = await billing.loadBillableGroups();
  const item = groups.flatMap((group) => group.items).find((candidate) => candidate.key === "TURN:turn-a");
  assert.match(item.billingIssue, /Verify the provider invoice/);
  assert.match(read("prisma/migrations/20261221090000_billable_item_claims/migration.sql"), /CREATE UNIQUE INDEX "BillableItemClaim_one_active_per_source_key_environment"/);
  assert.match(read("prisma/migrations/20261221090000_billable_item_claims/migration.sql"), /'CLAIMED', 'DRAFT', 'RECONCILIATION_REQUIRED'/);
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

test("simultaneous draft requests for the same work create only one QuickBooks draft", async () => {
  const billing = loadItemInvoiceDrafts({ quickBooks: true });
  const groups = await billing.loadBillableGroups();
  const building = groups.find((group) => group.type === "BUILDING");
  const picks = building.items.map((item) => ({ key: item.key, amountCents: item.cents }));

  const [first, second] = await Promise.all([
    billing.draftItems(picks, "first@example.test"),
    billing.draftItems(picks, "second@example.test"),
  ]);

  assert.equal(billing.qboDrafts.length, 1);
  assert.equal([first, second].flat().filter((result) => result.ok).length, 1);
  assert.equal([first, second].flat().filter((result) => !result.ok).length, 1);
  assert.equal(billing.reservedKeys.size, picks.length);
});

test("simultaneous HubSpot draft requests reserve source work before provider invoice creation", async () => {
  const billing = loadItemInvoiceDrafts();
  const groups = await billing.loadBillableGroups();
  const building = groups.find((group) => group.type === "BUILDING");
  const picks = building.items.map((item) => ({ key: item.key, amountCents: item.cents }));

  const [first, second] = await Promise.all([
    billing.draftItems(picks, "first@example.test"),
    billing.draftItems(picks, "second@example.test"),
  ]);

  assert.equal(billing.hubspotDrafts.length, 1);
  assert.equal([first, second].flat().filter((result) => result.ok).length, 1);
  assert.equal([first, second].flat().filter((result) => !result.ok).length, 1);
  assert.equal(billing.reservedKeys.size, picks.length);
});

test("change orders cannot be completed or billed before approval", () => {
  const { canCompleteChangeOrder } = loadChangeOrderStatus();
  const route = read("src/app/api/erp/projects/[id]/change-orders/[changeOrderId]/route.ts");
  const editor = read("src/app/erp/(shell)/projects/[id]/change-orders/[changeOrderId]/ChangeOrderDetailEditor.tsx");
  const schedulePopover = read("src/app/erp/(shell)/schedule/CoDayPopover.tsx");
  assert.equal(canCompleteChangeOrder("DRAFT"), false);
  assert.equal(canCompleteChangeOrder("SUBMITTED"), false);
  assert.equal(canCompleteChangeOrder("REJECTED"), false);
  assert.equal(canCompleteChangeOrder("VOID"), false);
  assert.equal(canCompleteChangeOrder("APPROVED"), true);
  assert.equal(canCompleteChangeOrder("BILLING"), true);
  assert.equal(canCompleteChangeOrder("COMPLETED"), true);
  assert.match(route, /canCompleteChangeOrder\(existing\.status\)/);
  assert.match(route, /Approve this change order before marking it complete or ready to bill/);
  assert.match(route, /where: \{ id: changeOrderId, projectId: id \}/);
  assert.match(editor, /STATUS_COLORS\[data\.status\][\s\S]*?\{data\.status\}/);
  assert.match(editor, /This change is not saved yet/);
  assert.match(editor, /router\.refresh\(\)/);
  assert.match(schedulePopover, /Approve this change order on its details page and save the status/);
  assert.match(schedulePopover, /disabled=\{completing \|\| !canCompleteChangeOrder\(co\.status\)\}/);
});
