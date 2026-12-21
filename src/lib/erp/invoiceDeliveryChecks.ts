import type { ResendEmailRecord } from "@/lib/email";

const ACCOUNTING_ADDRESS = "accounting@sueep.com";

export function invoiceSenderConfig(fromValue: string | undefined, replyToValue: string | undefined) {
  const from = fromValue?.trim();
  const fromAddress = from?.match(/<([^>]+)>/)?.[1]?.trim() ?? from;
  if (!from || !fromAddress || fromAddress.toLowerCase() !== ACCOUNTING_ADDRESS) {
    return { error: "Invoice sending is not configured. Set INVOICE_RESEND_FROM to an authorized accounting@sueep.com sender." } as const;
  }
  const replyTo = replyToValue?.trim() || ACCOUNTING_ADDRESS;
  const replyAddress = replyTo.match(/<([^>]+)>/)?.[1]?.trim() ?? replyTo;
  if (replyAddress.toLowerCase() !== ACCOUNTING_ADDRESS) {
    return { error: "Invoice replies must be directed to accounting@sueep.com. Update INVOICE_REPLY_TO." } as const;
  }
  return { from, replyTo } as const;
}

export function invoiceEmailSubject(number: string | null, title: string, preview = false): string {
  return `${preview ? "[Sandbox test] " : ""}Invoice ${number ?? ""} | ${title}`.replace(/\s+/g, " ");
}

export function invoiceNumbersMatch(expected: string | null, actual: string | null): boolean {
  return !!expected?.trim() && !!actual?.trim() && expected.trim() === actual.trim();
}

export function invoiceTotalMatches(expectedCents: number, actualDollars: number | null | undefined): boolean {
  return Number.isFinite(actualDollars) && Math.round(actualDollars! * 100) === expectedCents;
}

export function invoiceLinesMatch(
  expected: { name: string; description: string; amountCents: number }[],
  actual: { name: string | null | undefined; description: string | null | undefined; amount: string | number | null | undefined; quantity: string | number | null | undefined }[],
): boolean {
  if (expected.length !== actual.length) return false;
  const normalize = (line: { name: string; description: string; amountCents: number }) =>
    JSON.stringify([line.name, line.description, line.amountCents, 1]);
  const actualLines = actual.map((line) => {
    const amount = line.amount == null || line.amount === "" ? Number.NaN : Number(line.amount);
    const quantity = line.quantity == null || line.quantity === "" ? Number.NaN : Number(line.quantity);
    return JSON.stringify([
      line.name ?? "",
      line.description ?? "",
      Number.isFinite(amount) ? Math.round(amount * 100) : null,
      Number.isFinite(quantity) ? quantity : null,
    ]);
  }).sort();
  return expected.map(normalize).sort().every((line, index) => line === actualLines[index]);
}

export function qboInvoiceLinesMatch(
  expected: { name: string; description: string; amountCents: number }[],
  actual: { Description?: string | null; Amount?: number | null; SalesItemLineDetail?: { Qty?: number | null } }[] | null | undefined,
): boolean {
  if (!actual || expected.length !== actual.length) return false;
  const expectedLines = expected.map((line) => JSON.stringify([
    `${line.name} - ${line.description}`.slice(0, 4000),
    line.amountCents,
    1,
  ])).sort();
  const actualLines = actual.map((line) => JSON.stringify([
    line.Description ?? "",
    Number.isFinite(line.Amount) ? Math.round(line.Amount! * 100) : null,
    line.SalesItemLineDetail?.Qty ?? null,
  ])).sort();
  return expectedLines.every((line, index) => line === actualLines[index]);
}

function emailAddress(value: string): string {
  return (value.match(/<([^>]+)>/)?.[1] ?? value).trim().toLowerCase();
}

function normalizedAddresses(values: string[] | null | undefined): string[] {
  return (values ?? []).map((value) => value.trim().toLowerCase()).sort();
}

function sameAddressSet(actual: string[] | null | undefined, expected: string[]): boolean {
  const left = normalizedAddresses(actual);
  const right = normalizedAddresses(expected);
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

export function matchesInvoiceProviderMessage(
  message: ResendEmailRecord,
  expected: {
    senderAddress: string | null;
    to: string[];
    cc: string[];
    replyTo: string;
    subject: string;
  },
): boolean {
  return (
    !!expected.senderAddress &&
    emailAddress(message.from) === emailAddress(expected.senderAddress) &&
    sameAddressSet(message.to, expected.to) &&
    sameAddressSet(message.cc, expected.cc) &&
    sameAddressSet(message.replyTo, [expected.replyTo]) &&
    message.subject === expected.subject
  );
}
