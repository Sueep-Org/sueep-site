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
