import test, { after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import ts from "typescript";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const root = new URL("../", import.meta.url);
const read = (path) => fs.readFileSync(new URL(path, root), "utf8");
const originalResendApiKey = process.env.RESEND_API_KEY;
const originalResendFrom = process.env.RESEND_FROM;

after(() => {
  if (originalResendApiKey === undefined) delete process.env.RESEND_API_KEY;
  else process.env.RESEND_API_KEY = originalResendApiKey;
  if (originalResendFrom === undefined) delete process.env.RESEND_FROM;
  else process.env.RESEND_FROM = originalResendFrom;
});

function loadTypeScript(path, requireModule = require) {
  const js = ts.transpileModule(read(path), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const loaded = { exports: {} };
  new Function("require", "module", "exports", js)(requireModule, loaded, loaded.exports);
  return loaded.exports;
}

function loadEmail(mockSend, mockGet = async () => ({ data: null, error: null })) {
  const logged = [];
  const payloads = [];
  class ResendMock {
    emails = {
      send: async (payload) => {
        payloads.push(payload);
        return mockSend(payload);
      },
      get: mockGet,
    };
  }
  const imports = {
    resend: { Resend: ResendMock },
    "@/lib/prisma": { prisma: { emailLog: { create: async ({ data }) => logged.push(data) } } },
    "@/lib/notificationTypes": {
      NOTIFICATIONS: {
        INVOICE_TO_CLIENT: { sender: "erp", layout: false, toMode: "recipients" },
        OTHER: { sender: "erp", layout: false, toMode: "recipients" },
      },
    },
    "@/lib/notificationSettings": { getNotificationSetting: async () => ({ enabled: true, to: [], cc: ["global-copy@example.test"] }) },
    "@/lib/erpAuth": { getErpAuth: async () => null },
  };
  const email = loadTypeScript("src/lib/email.ts", (id) => {
    if (id in imports) return imports[id];
    throw new Error(`Unexpected email test import: ${id}`);
  });
  return { email, logged, payloads };
}

test("invoice sender and reply-to are restricted to Sueep accounting", () => {
  const { invoiceSenderConfig } = loadTypeScript("src/lib/erp/invoiceDeliveryChecks.ts");
  assert.deepEqual(invoiceSenderConfig("Sueep Accounting <accounting@sueep.com>", undefined), {
    from: "Sueep Accounting <accounting@sueep.com>",
    replyTo: "accounting@sueep.com",
  });
  assert.match(invoiceSenderConfig("invoices@example.test", undefined).error, /authorized accounting/);
  assert.match(invoiceSenderConfig("accounting@sueep.com", "other@example.test").error, /replies must be directed/);
});

test("JAG billing recipient follows configured company settings unless a narrower override is set", () => {
  const destination = loadTypeScript("src/lib/erp/invoiceDestination.ts", (id) => {
    if (id === "@/lib/prisma") return { prisma: {} };
    if (id === "./clientCompanies") {
      return {
        isBillingFrequency: (value) => ["MONTHLY", "PER_JOB"].includes(value),
        isBillingMethod: (value) => ["EMAIL", "REALPAGE_EMAIL", "PROCORE", "COUPA", "VENDOR_PORTAL", "OTHER"].includes(value),
        overrideFromColumns: (row) => ({
          method: row.billingOverrideMethod,
          portalUrl: row.billingOverridePortalUrl,
          sendTo: row.billingOverrideSendTo,
          cc: row.billingOverrideCc,
          note: row.billingOverrideNote,
        }),
      };
    }
    throw new Error(`Unexpected destination test import: ${id}`);
  });
  const company = {
    id: "jag",
    name: "JAG Management",
    billingMethod: "EMAIL",
    billingPortalUrl: null,
    billingSendTo: ["jcentrainvoices@jagmgt.com"],
    billingCc: ["accounting@example.test"],
    billingInstructions: null,
    billingCutoffDay: null,
    billingCutoffNote: null,
    billingFrequency: "MONTHLY",
    paymentTermsDays: null,
  };
  const noOverride = {
    method: null,
    portalUrl: null,
    sendTo: [],
    cc: [],
    note: null,
  };
  const companyDestination = destination.resolveInvoiceDestination({
    project: { name: "JAG project", override: noOverride },
    building: { name: "JAG building", override: noOverride },
    company,
    companyVia: "building",
  });
  assert.deepEqual(companyDestination.sendTo, {
    value: ["jcentrainvoices@jagmgt.com"],
    source: "company",
    sourceName: "JAG Management",
  });
  assert.equal(companyDestination.frequency, "MONTHLY");

  const overridden = destination.resolveInvoiceDestination({
    project: {
      name: "JAG project",
      override: { ...noOverride, sendTo: ["project-ap@example.test"] },
    },
    building: {
      name: "JAG building",
      override: { ...noOverride, sendTo: ["building-ap@example.test"] },
    },
    company,
    companyVia: "building",
  });
  assert.equal(overridden.sendTo.source, "project");
  assert.deepEqual(overridden.sendTo.value, ["project-ap@example.test"]);
  const draft = destination.withDraftRecipients(overridden, {
    to: ["invoice-specific@example.test"],
    cc: [],
  });
  assert.equal(draft.sendTo.source, "draft");
  assert.deepEqual(draft.sendTo.value, ["invoice-specific@example.test"]);
});

test("provider reconciliation requires exact sender, recipients, reply-to, and invoice subject", () => {
  const { invoiceEmailSubject, invoiceNumbersMatch, matchesInvoiceProviderMessage } = loadTypeScript("src/lib/erp/invoiceDeliveryChecks.ts");
  const expected = {
    senderAddress: "Sueep Accounting <accounting@sueep.com>",
    to: ["billing@example.test"],
    cc: ["ap@example.test"],
    replyTo: "accounting@sueep.com",
    subject: invoiceEmailSubject("INV-1", "Property A"),
  };
  const message = {
    id: "re_123",
    from: "Sueep Accounting <accounting@sueep.com>",
    to: ["billing@example.test"],
    cc: ["ap@example.test"],
    replyTo: ["accounting@sueep.com"],
    subject: "Invoice INV-1 | Property A",
  };
  assert.equal(matchesInvoiceProviderMessage(message, expected), true);
  assert.equal(matchesInvoiceProviderMessage({ ...message, to: ["wrong@example.test"] }, expected), false);
  assert.equal(matchesInvoiceProviderMessage({ ...message, subject: "Invoice INV-2 | Property A" }, expected), false);
  assert.equal(matchesInvoiceProviderMessage({ ...message, replyTo: null }, expected), false);
  assert.equal(invoiceEmailSubject(null, "Property A"), "Invoice | Property A");
  assert.equal(invoiceNumbersMatch("INV-1", "INV-1"), true);
  assert.equal(invoiceNumbersMatch("INV-1", "INV-2"), false);
  assert.equal(invoiceNumbersMatch("INV-1", null), false);
});

test("invoice PDF validator accepts a parseable PDF and rejects invalid or empty files", async () => {
  const { PDFDocument } = await import("pdf-lib");
  const { validateInvoicePdf } = loadTypeScript("src/lib/erp/invoicePdfValidation.ts");
  const document = await PDFDocument.create();
  document.addPage();
  const validPdf = Buffer.from(await document.save());
  assert.equal((await validateInvoicePdf(validPdf)).pdf.equals(validPdf), true);
  assert.equal((await validateInvoicePdf(Buffer.from("not pdf"))).error, "The invoice file is not a PDF.");

  assert.equal((await validateInvoicePdf(Buffer.from("%PDF- broken"))).error, "The invoice PDF is damaged or unreadable.");
});

test("Resend message ID is required before an invoice email is considered sent", async () => {
  const { email, logged } = loadEmail(async () => ({ data: null, error: null }));
  process.env.RESEND_API_KEY = "test-only";
  await assert.rejects(
    email.deliverEmail({
      type: "INVOICE_TO_CLIENT",
      to: ["billing@example.test"],
      cc: [],
      bcc: [],
      subject: "Invoice INV-1 | Property A",
      html: "<p>Test</p>",
      invoiceDeliveryId: "delivery-1",
    }),
    (error) => error.name === "EmailSendError" && error.outcomeUncertain === true,
  );
  assert.equal(logged.at(-1).status, "FAILED");
  assert.match(logged.at(-1).error, /no message ID/);
});

test("explicit Resend rejection is retryable, but transport failure is ambiguous", async () => {
  const rejected = loadEmail(async () => ({ data: null, error: { message: "Invalid recipient" } }));
  process.env.RESEND_API_KEY = "test-only";
  await assert.rejects(
    rejected.email.deliverEmail({
      type: "INVOICE_TO_CLIENT",
      to: ["billing@example.test"],
      cc: [],
      bcc: [],
      subject: "Invoice INV-1 | Property A",
      html: "<p>Test</p>",
    }),
    (error) => error.name === "EmailSendError" && error.outcomeUncertain === false,
  );

  const failed = loadEmail(async () => {
    throw new Error("connection reset");
  });
  await assert.rejects(
    failed.email.deliverEmail({
      type: "INVOICE_TO_CLIENT",
      to: ["billing@example.test"],
      cc: [],
      bcc: [],
      subject: "Invoice INV-1 | Property A",
      html: "<p>Test</p>",
    }),
    (error) => error.name === "EmailSendError" && error.outcomeUncertain === true,
  );
});

test("invoice sender override is isolated; non-invoice emails keep the global sender", async () => {
  const oldFrom = process.env.RESEND_FROM;
  process.env.RESEND_FROM = "Sueep ERP <global@example.test>";
  process.env.RESEND_API_KEY = "test-only";
  const sent = loadEmail(async () => ({ data: { id: "re_123" }, error: null }));
  await sent.email.deliverEmail({
    type: "INVOICE_TO_CLIENT",
    to: ["billing@example.test"],
    cc: [],
    bcc: [],
    subject: "Invoice INV-1 | Property A",
    html: "<p>Test</p>",
    fromAddress: "Sueep Accounting <accounting@sueep.com>",
  });
  await sent.email.deliverEmail({
    type: "OTHER",
    to: ["staff@example.test"],
    cc: [],
    bcc: [],
    subject: "ERP notice",
    html: "<p>Test</p>",
  });
  assert.equal(sent.payloads[0].from, "Sueep Accounting <accounting@sueep.com>");
  assert.equal(sent.payloads[1].from, "Sueep ERP <global@example.test>");
  if (oldFrom === undefined) delete process.env.RESEND_FROM;
  else process.env.RESEND_FROM = oldFrom;
});

test("invoice email CC uses customer settings only, while other email types retain notification CC", async () => {
  process.env.RESEND_API_KEY = "test-only";
  const sent = loadEmail(async () => ({ data: { id: "re_123" }, error: null }));
  await sent.email.sendEmailWithResult({
    type: "INVOICE_TO_CLIENT",
    to: ["billing@example.test"],
    cc: ["accounts@example.test"],
    subject: "Invoice INV-1 | Property A",
    html: "<p>Invoice</p>",
  });
  await sent.email.sendEmailWithResult({
    type: "OTHER",
    to: ["staff@example.test"],
    subject: "ERP notice",
    html: "<p>Notice</p>",
  });
  assert.deepEqual(sent.payloads[0].cc, ["accounts@example.test"]);
  assert.deepEqual(sent.payloads[1].cc, ["global-copy@example.test"]);
});

test("Resend lookup returns provider fields used for explicit invoice reconciliation", async () => {
  const sent = loadEmail(
    async () => ({ data: { id: "re_123" }, error: null }),
    async () => ({
      data: {
        id: "re_123",
        from: "Sueep Accounting <accounting@sueep.com>",
        to: ["billing@example.test"],
        cc: ["accounts@example.test"],
        reply_to: ["accounting@sueep.com"],
        subject: "Invoice INV-1 | Property A",
      },
      error: null,
    }),
  );
  process.env.RESEND_API_KEY = "test-only";
  assert.deepEqual(await sent.email.getResendEmail("re_123"), {
    id: "re_123",
    from: "Sueep Accounting <accounting@sueep.com>",
    to: ["billing@example.test"],
    cc: ["accounts@example.test"],
    replyTo: ["accounting@sueep.com"],
    subject: "Invoice INV-1 | Property A",
  });
});

async function loadDeliveryHarness(
  send,
  hubspotSnapshot = { number: "INV-1", pdfUrl: "https://hubspot.example.test/invoice.pdf" },
  getResendEmail = async () => { throw new Error("Not used in the delivery test"); },
) {
  const { PDFDocument } = await import("pdf-lib");
  const document = await PDFDocument.create();
  document.addPage();
  const pdf = Buffer.from(await document.save());
  const row = {
    id: "delivery-1",
    status: "NEEDS_SENDING",
    reason: "Ready to send.",
    senderAddress: null,
    providerMessageId: null,
    sentTo: [],
    cc: [],
    invoiceNumber: "INV-1",
    title: "Property A",
  };
  const statusChanges = [];
  const prisma = {
    invoiceDelivery: {
      updateMany: async ({ where, data }) => {
        if (row.id !== where.id || row.status !== where.status) return { count: 0 };
        Object.assign(row, data);
        return { count: 1 };
      },
      findUnique: async () => ({ ...row }),
    },
    $transaction: async (operation) =>
      operation({
        invoiceDelivery: { updateMany: prisma.invoiceDelivery.updateMany },
        invoiceDeliveryStatusChange: {
          create: async ({ data }) => {
            statusChanges.push(data);
            return data;
          },
        },
      }),
  };
  class EmailSendError extends Error {
    constructor(message, outcomeUncertain) {
      super(message);
      this.outcomeUncertain = outcomeUncertain;
    }
  }
  const checks = loadTypeScript("src/lib/erp/invoiceDeliveryChecks.ts");
  const pdfValidation = loadTypeScript("src/lib/erp/invoicePdfValidation.ts", (id) => {
    if (id === "pdf-lib") return require("pdf-lib");
    throw new Error(`Unexpected PDF test import: ${id}`);
  });
  const imports = {
    "@/lib/prisma": { prisma },
    "@/lib/email": {
      EmailSendError,
      buildInvoiceSentBackEmail: () => "",
      escapeHtml: (value) => String(value),
      getResendEmail,
      sendEmail: async () => "SENT",
      sendEmailWithResult: send,
    },
    "./emailQuota": { DAILY_EMAIL_LIMIT: 100, loadEmailQuota: async () => ({ used: 0 }) },
    "./money": { centsToDollars: (cents) => String(cents / 100) },
    "./clientCompanies": { BILLING_METHOD_LABELS: {}, PORTAL_METHODS: [] },
    "./invoiceDestination": {
      loadBuildingInvoiceDestination: async () => null,
      loadProjectInvoiceDestination: async () => null,
      withDraftRecipients: (destination) => destination,
    },
    "./qboClient": { qboGetPdf: async () => pdf },
    "./janitorialQualityChecks": { namesByEmail: async () => new Map() },
    "./portalStatus": { PORTAL_PICKABLE: [], isPortalStatus: () => false },
    "@/lib/hubspot/invoiceDrafts": { fetchInvoiceSnapshot: async () => hubspotSnapshot },
    "./invoiceDeliveryChecks": checks,
    "./invoicePdfValidation": pdfValidation,
  };
  const js = ts.transpileModule(read("src/lib/erp/invoiceDelivery.ts"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const loaded = { exports: {} };
  new Function("require", "module", "exports", js)(
    (id) => {
      if (id in imports) return imports[id];
      throw new Error(`Unexpected invoice delivery test import: ${id}`);
    },
    loaded,
    loaded.exports,
  );
  return {
    delivery: loaded.exports,
    row,
    statusChanges,
    pdf,
    invoice: {
      hubspotInvoiceId: null,
      qboInvoiceId: "qbo-1",
      number: "INV-1",
      title: "Property A",
      totalCents: 1_000,
      dueDate: null,
      viewUrl: null,
      pdfUrl: null,
      lines: [{ name: "Paint", description: "Unit 101 · Work date 2026-05-04", amountCents: 1_000 }],
      destType: "BUILDING",
      destId: "building-1",
      link: "/erp/buildings/building-1",
    },
    EmailSendError,
  };
}

test("HubSpot PDF lookup is bound to the approved invoice number and blocks mismatches", async () => {
  process.env.INVOICE_RESEND_FROM = "accounting@sueep.com";
  process.env.INVOICE_REPLY_TO = "accounting@sueep.com";
  process.env.RESEND_API_KEY = "test-only";
  const pdfDocument = await (await import("pdf-lib")).PDFDocument.create();
  pdfDocument.addPage();
  const pdfForHubspot = Buffer.from(await pdfDocument.save());
  const originalFetch = globalThis.fetch;
  let fetchCount = 0;
  globalThis.fetch = async () => {
    fetchCount += 1;
    return new Response(pdfForHubspot, { status: 200, headers: { "content-type": "application/pdf" } });
  };
  const sentMessages = [];
  const matching = await loadDeliveryHarness(async (options) => {
    sentMessages.push(options);
    return { status: "SENT", providerId: "re_hubspot", to: options.to, cc: options.cc };
  });
  const hubspotInvoice = { ...matching.invoice, qboInvoiceId: null, hubspotInvoiceId: "hs-1" };
  try {
    const sent = await matching.delivery.sendInvoiceDelivery(
      "delivery-1",
      hubspotInvoice,
      { kind: "EMAIL", to: ["billing@example.test"], cc: [] },
      "accounting@example.test",
    );
    assert.equal(sent.ok, true);
    assert.equal(fetchCount, 1);
    assert.equal(sentMessages[0].attachments[0].content.equals(pdfForHubspot), true);

    const mismatched = await loadDeliveryHarness(
      async () => {
        throw new Error("A mismatched invoice must not reach the email provider.");
      },
      { number: "INV-2", pdfUrl: "https://hubspot.example.test/wrong-invoice.pdf" },
    );
    const blocked = await mismatched.delivery.sendInvoiceDelivery(
      "delivery-1",
      { ...mismatched.invoice, qboInvoiceId: null, hubspotInvoiceId: "hs-1" },
      { kind: "EMAIL", to: ["billing@example.test"], cc: [] },
      "accounting@example.test",
    );
    assert.equal(blocked.ok, false);
    assert.equal(mismatched.row.status, "NEEDS_SENDING");
    assert.match(mismatched.row.reason, /does not match the approved invoice/);
    assert.equal(fetchCount, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("concurrent delivery claims send one PDF email and persist provider history", async () => {
  process.env.INVOICE_RESEND_FROM = "Sueep Accounting <accounting@sueep.com>";
  process.env.INVOICE_REPLY_TO = "accounting@sueep.com";
  process.env.RESEND_API_KEY = "test-only";
  const messages = [];
  const harness = await loadDeliveryHarness(async (options) => {
    messages.push(options);
    await new Promise((resolve) => setTimeout(resolve, 10));
    return { status: "SENT", providerId: "re_accepted", to: options.to, cc: options.cc };
  });
  const plan = { kind: "EMAIL", to: ["billing@example.test"], cc: ["accounts@example.test"] };
  const results = await Promise.all([
    harness.delivery.sendInvoiceDelivery("delivery-1", harness.invoice, plan, "accounting@example.test"),
    harness.delivery.sendInvoiceDelivery("delivery-1", harness.invoice, plan, "accounting@example.test"),
  ]);
  assert.equal(messages.length, 1);
  assert.equal(harness.row.status, "EMAILED");
  assert.equal(harness.row.providerMessageId, "re_accepted");
  assert.equal(harness.row.senderAddress, "Sueep Accounting <accounting@sueep.com>");
  assert.deepEqual(messages[0].to, ["billing@example.test"]);
  assert.deepEqual(messages[0].cc, ["accounts@example.test"]);
  assert.equal(messages[0].subject, "Invoice INV-1 | Property A");
  assert.equal(messages[0].attachments[0].mimeType, "application/pdf");
  assert.equal(messages[0].attachments[0].content.equals(harness.pdf), true);
  const html = harness.delivery.invoiceEmailHtml(harness.invoice, true);
  assert.match(html, /Unit 101 · Work date 2026-05-04/);
  assert.doesNotMatch(html, /quantities/);
  assert.equal(results.filter((result) => result.ok).length, 1);
});

test("QuickBooks sandbox invoice email uses invoice sender and only the signed-in test recipient", async () => {
  process.env.INVOICE_RESEND_FROM = "Sueep Accounting <accounting@sueep.com>";
  process.env.INVOICE_REPLY_TO = "accounting@sueep.com";
  process.env.RESEND_API_KEY = "test-only";
  const messages = [];
  const harness = await loadDeliveryHarness(async (options) => {
    messages.push(options);
    return { status: "SENT", providerId: "re_sandbox_test", to: options.to, cc: options.cc };
  });
  const result = await harness.delivery.emailSandboxTest(harness.invoice, "approver@example.test");
  assert.equal(result, "Test copy emailed to you.");
  assert.equal(messages.length, 1);
  assert.deepEqual(messages[0].to, ["approver@example.test"]);
  assert.deepEqual(messages[0].cc, []);
  assert.equal(messages[0].from, "Sueep Accounting <accounting@sueep.com>");
  assert.equal(messages[0].replyTo, "accounting@sueep.com");
  assert.equal(messages[0].attachments[0].content.equals(harness.pdf), true);
  assert.match(messages[0].html, /Sandbox test/);
});

test("explicit provider failures can retry, while ambiguous outcomes stay locked", async () => {
  process.env.INVOICE_RESEND_FROM = "accounting@sueep.com";
  process.env.INVOICE_REPLY_TO = "accounting@sueep.com";
  process.env.RESEND_API_KEY = "test-only";
  let attempts = 0;
  const retryable = await loadDeliveryHarness(async (options) => {
    attempts += 1;
    if (attempts === 1) throw new retryable.EmailSendError("Resend rejected the message", false);
    return { status: "SENT", providerId: "re_after_retry", to: options.to, cc: options.cc };
  });
  const plan = { kind: "EMAIL", to: ["billing@example.test"], cc: [] };
  const failed = await retryable.delivery.sendInvoiceDelivery("delivery-1", retryable.invoice, plan, "accounting@example.test");
  assert.equal(failed.ok, false);
  assert.equal(retryable.row.status, "NEEDS_SENDING");
  const retried = await retryable.delivery.sendInvoiceDelivery("delivery-1", retryable.invoice, plan, "accounting@example.test");
  assert.equal(retried.ok, true);
  assert.equal(attempts, 2);

  let ambiguousAttempts = 0;
  const ambiguous = await loadDeliveryHarness(async () => {
    ambiguousAttempts += 1;
    throw new ambiguous.EmailSendError("Connection timed out", true);
  });
  const unknown = await ambiguous.delivery.sendInvoiceDelivery("delivery-1", ambiguous.invoice, plan, "accounting@example.test");
  const duplicate = await ambiguous.delivery.sendInvoiceDelivery("delivery-1", ambiguous.invoice, plan, "accounting@example.test");
  assert.equal(unknown.ok, false);
  assert.equal(ambiguous.row.status, "SENDING");
  assert.match(ambiguous.row.reason, /do not retry/);
  assert.equal(duplicate.ok, false);
  assert.equal(ambiguousAttempts, 1);
});

test("delivery reconciliation records provider confirmation or an explicit safe retry decision", async () => {
  process.env.INVOICE_RESEND_FROM = "accounting@sueep.com";
  process.env.INVOICE_REPLY_TO = "accounting@sueep.com";
  process.env.RESEND_API_KEY = "test-only";
  const providerMessage = {
    id: "re_existing",
    from: "Sueep Accounting <accounting@sueep.com>",
    to: ["billing@example.test"],
    cc: ["accounts@example.test"],
    replyTo: ["accounting@sueep.com"],
    subject: "Invoice INV-1 | Property A",
  };
  const reconciled = await loadDeliveryHarness(
    async () => { throw new Error("Reconciliation must never send."); },
    undefined,
    async () => providerMessage,
  );
  Object.assign(reconciled.row, {
    status: "SENDING",
    senderAddress: "Sueep Accounting <accounting@sueep.com>",
    sentTo: ["billing@example.test"],
    cc: ["accounts@example.test"],
  });
  assert.deepEqual(
    await reconciled.delivery.reconcileInvoiceDelivery("delivery-1", "re_existing", "accounting@example.test"),
    { ok: true },
  );
  assert.equal(reconciled.row.status, "EMAILED");
  assert.equal(reconciled.row.providerMessageId, "re_existing");
  assert.equal(reconciled.statusChanges[0].toStatus, "EMAILED");

  const mismatch = await loadDeliveryHarness(
    async () => { throw new Error("A mismatch must never send."); },
    undefined,
    async () => ({ ...providerMessage, to: ["other@example.test"] }),
  );
  Object.assign(mismatch.row, {
    status: "SENDING",
    senderAddress: "Sueep Accounting <accounting@sueep.com>",
    sentTo: ["billing@example.test"],
    cc: ["accounts@example.test"],
  });
  const rejected = await mismatch.delivery.reconcileInvoiceDelivery("delivery-1", "re_wrong", "accounting@example.test");
  assert.equal("error" in rejected, true);
  assert.equal(mismatch.row.status, "SENDING");
  assert.equal(mismatch.statusChanges.length, 0);

  const notAccepted = await loadDeliveryHarness(async () => {
    throw new Error("Unlocking must not send automatically.");
  });
  notAccepted.row.status = "SENDING";
  const released = await notAccepted.delivery.confirmInvoiceDeliveryNotAccepted("delivery-1", "accounting@example.test");
  assert.deepEqual(released, { ok: true });
  assert.equal(notAccepted.row.status, "NEEDS_SENDING");
  assert.match(notAccepted.row.reason, /confirmed Resend did not accept/);
  assert.equal(notAccepted.statusChanges[0].toStatus, "NEEDS_SENDING");
});
