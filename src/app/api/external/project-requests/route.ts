import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getNotificationSetting } from "@/lib/notificationSettings";
import { sendEmail, buildProjectRequestEmail, buildProjectRequestConfirmationEmail } from "@/lib/email";
import {
  changeOrderDayCount,
  clientChangeOrderPrice,
  deriveChangeOrderSupervisorCount,
  getChangeOrderLaborRates,
  hasCustomChangeOrderLaborRate,
} from "@/lib/changeOrderLaborRates";
import { loadPricingSettings } from "@/lib/pricingSettingsServer";
import { generateChangeOrderContractPdf } from "@/lib/contracts/buildChangeOrderContractPdf";
import { embedChangeOrderSignature } from "@/lib/contracts/fillChangeOrderPdf";
import { isNextDayStart } from "@/lib/nextDayUpcharge";
import { applyNextDaySurcharge } from "@/lib/erp/nextDaySurcharge";

export const runtime = "nodejs";

const MAX_SIGNATURE_IMAGE_BYTES = 2 * 1024 * 1024; // 2 MB — a drawn canvas signature, not a scanned file

type Body = {
  type: "change-order" | "sov-schedule";
  projectId: string;
  requesterName: string;
  requesterEmail: string;
  // CO fields
  coTitle?: string;
  coDescription?: string;
  coEstimatedStartDate?: string;
  // Optional — when set, the CO gets its own end-day chip on the calendar
  // (via ProjectChangeOrder.endDate) the same way an internally-created CO
  // does, in addition to the day it's requested for.
  coEstimatedEndDate?: string;
  // Crew size — cleaners only. The required supervisor(s) are always
  // derived server-side (deriveChangeOrderSupervisorCount), never accepted
  // from the client (see ProjectManagerForm — no supervisor input exists).
  coCleanerCount?: string;
  // Set when the requester marked this CO as not needing a crew at all
  // (material-only, price adjustment, subcontracted work, etc.) — see
  // ProjectChangeOrder.noCrewRequired.
  coNoCrewRequired?: boolean;
  // Priced-CO signing fields — sent together once the requester draws their
  // signature on the "Sign Contract" step (see ProjectManagerForm +
  // SignaturePadInput). clientCompany/clientAddress feed the contract PDF
  // the same way they do for the unsigned preview
  // (/api/co-request-contract-pdf). signaturePngDataUrl is a canvas-drawn
  // image, never typed text, so the PDF's "signature" field can't just be
  // filled in with plain text (see embedChangeOrderSignature).
  clientCompany?: string;
  clientAddress?: string;
  signaturePngDataUrl?: string;
  signaturePrintedName?: string;
  // SOV fields
  sovItemIds?: string[];
  /** Older single pick, still accepted */
  sovItemId?: string;
  desiredDate?: string;
  /** Last day of a multi-day SOV request; left out for one day */
  desiredEndDate?: string;
  comments?: string;
};

export async function POST(req: Request) {
  let body: Body;
  try {
    body = (await req.json()) as Body;
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const { type, projectId, requesterEmail, requesterName } = body;
  if (!type || !projectId || !requesterEmail?.trim() || !requesterName?.trim()) {
    return NextResponse.json({ error: "type, projectId, requesterName and requesterEmail are required" }, { status: 400 });
  }
  if (type === "change-order" && !body.coTitle?.trim()) {
    return NextResponse.json({ error: "coTitle is required for change order requests" }, { status: 400 });
  }
  if (type === "change-order" && !body.coEstimatedStartDate) {
    return NextResponse.json({ error: "coEstimatedStartDate is required for change order requests" }, { status: 400 });
  }
  if (
    type === "change-order" &&
    body.coEstimatedEndDate &&
    body.coEstimatedStartDate &&
    body.coEstimatedEndDate < body.coEstimatedStartDate
  ) {
    return NextResponse.json({ error: "coEstimatedEndDate must be on or after coEstimatedStartDate" }, { status: 400 });
  }
  if (type === "change-order" && changeOrderDayCount(body.coEstimatedStartDate!, body.coEstimatedEndDate || body.coEstimatedStartDate!) > 62) {
    return NextResponse.json({ error: "Pick a range of 62 days or fewer" }, { status: 400 });
  }
  // What they need goes in the notes now: project managers no longer pick SOV
  // lines (picking the same line twice used up its budget). The office
  // attaches the SOV line when scheduling.
  if (type === "sov-schedule" && !body.comments?.trim()) {
    return NextResponse.json({ error: "Tell us what you need done in the notes." }, { status: 400 });
  }
  if (type === "sov-schedule" && !body.desiredDate) {
    return NextResponse.json({ error: "desiredDate is required for SOV scheduling" }, { status: 400 });
  }
  // Every day from the start date through the end date (one day when there's no end date).
  const sovDays: Date[] = [];
  if (type === "sov-schedule") {
    const DAY = /^\d{4}-\d{2}-\d{2}$/;
    const endRaw = body.desiredEndDate || body.desiredDate!;
    if (!DAY.test(body.desiredDate!) || !DAY.test(endRaw)) return NextResponse.json({ error: "Dates must be YYYY-MM-DD" }, { status: 400 });
    const start = Date.parse(`${body.desiredDate}T00:00:00Z`);
    const end = Date.parse(`${endRaw}T00:00:00Z`);
    if (!Number.isFinite(start) || !Number.isFinite(end)) return NextResponse.json({ error: "Invalid date" }, { status: 400 });
    if (end < start) return NextResponse.json({ error: "The end date can't be before the start date" }, { status: 400 });
    if ((end - start) / 86_400_000 > 61) return NextResponse.json({ error: "Pick a range of 62 days or fewer" }, { status: 400 });
    for (let t = start; t <= end; t += 86_400_000) sovDays.push(new Date(t));
  }
  if (type === "change-order" && body.signaturePngDataUrl) {
    if (!body.signaturePngDataUrl.startsWith("data:image/png;base64,")) {
      return NextResponse.json({ error: "Signature must be a PNG image" }, { status: 400 });
    }
    if (body.signaturePngDataUrl.length > MAX_SIGNATURE_IMAGE_BYTES) {
      return NextResponse.json({ error: "Signature image is too large" }, { status: 413 });
    }
    if (!body.signaturePrintedName?.trim()) {
      return NextResponse.json({ error: "Printed name is required to sign" }, { status: 400 });
    }
    if (!body.clientCompany?.trim() || !body.clientAddress?.trim()) {
      return NextResponse.json({ error: "Client company and address are required to sign" }, { status: 400 });
    }
  }

  const project = await prisma.project.findUnique({
    where: { id: projectId },
    select: {
      id: true,
      jobTitle: true,
      supervisor: true,
      supervisorUser: { select: { email: true } },
      laborRateCard: true,
    },
  });

  if (!project) return NextResponse.json({ error: "Project not found" }, { status: 404 });

  // Create a change order record when type is change-order
  let changeOrderId: string | null = null;
  // Set below once the signed contract PDF is generated, so the requester's
  // confirmation email can attach it — the whole reason they went through
  // the "review, then sign" flow was to see and keep this document.
  let signedContractAttachment: { filename: string; content: Buffer } | null = null;
  // Recomputed server-side against the project's real rate — never trust a
  // client-sent total. Stays null (no price stored at all) for any project
  // that hasn't had a real Labor rate set (see hasCustomChangeOrderLaborRate),
  // same "don't surface the internal default as if it were reviewed" rule
  // the price-estimate endpoint follows.
  let quotedPriceCents: number | null = null;
  const cleanerCount = Math.max(0, Math.round(Number(body.coCleanerCount) || 0));
  const supervisorCount = deriveChangeOrderSupervisorCount(cleanerCount);
  if (type === "change-order") {
    const estimatedStartDate = body.coEstimatedStartDate
      ? new Date(`${body.coEstimatedStartDate}T00:00:00Z`)
      : null;
    const estimatedEndDate = body.coEstimatedEndDate
      ? new Date(`${body.coEstimatedEndDate}T00:00:00Z`)
      : null;
    const priced = hasCustomChangeOrderLaborRate(project.laborRateCard) && (cleanerCount > 0 || supervisorCount > 0);
    // Same price as the form and the contract they signed: one day of labor
    // per day of the range, next day upcharge only on today/tomorrow days.
    const pricing = await loadPricingSettings();
    const rates = getChangeOrderLaborRates(project.laborRateCard, pricing.coPriceRates);
    const price = clientChangeOrderPrice({ cleanerCount, supervisorCount }, rates, {
      startKey: body.coEstimatedStartDate,
      endKey: body.coEstimatedEndDate,
      coDayHours: pricing.coDayHours,
      nextDayPct: pricing.nextDayPct,
    });
    const nextDayUpcharge = price.upchargeDays > 0;
    if (priced) quotedPriceCents = price.totalCents;
    const co = await prisma.projectChangeOrder.create({
      data: {
        projectId,
        title: body.coTitle!.trim(),
        description: body.coDescription?.trim() || null,
        requestedBy: `${requesterName.trim()} <${requesterEmail.trim()}>`,
        status: "SUBMITTED",
        requestedDate: estimatedStartDate ?? new Date(),
        // Optional — lets this CO show up on the schedule calendar on its
        // end day too, exactly like a CO scheduled internally (see the
        // ProjectChangeOrder.endDate doc comment).
        endDate: estimatedEndDate,
        estLaborers: cleanerCount > 0 ? cleanerCount : null,
        estSupervisors: supervisorCount > 0 ? supervisorCount : null,
        noCrewRequired: body.coNoCrewRequired === true,
        estHours: priced ? pricing.coDayHours * price.days : null,
        contractValueCents: quotedPriceCents,
        nextDayUpcharge,
      },
      select: { id: true },
    });
    changeOrderId = co.id;

    // The requester drew their signature in the browser (see
    // SignaturePadInput + ProjectManagerForm's "Sign Contract" step) rather
    // than typing into a PDF form field. Regenerate the same contract PDF
    // (mirrors /api/co-request-contract-pdf) and stamp that signature image
    // onto it server-side. Store it the same way the ERP's own "Already
    // signed? Upload it here" path does, as a base64 data URL, non-fatal on
    // failure since the CO itself is already created and notified regardless.
    if (body.signaturePngDataUrl) {
      try {
        const contract = await generateChangeOrderContractPdf({
          projectId,
          coTitle: body.coTitle!.trim(),
          coDescription: body.coDescription?.trim() || undefined,
          coEstimatedStartDate: body.coEstimatedStartDate,
          coEstimatedEndDate: body.coEstimatedEndDate,
          coCleanerCount: body.coCleanerCount,
          clientCompany: body.clientCompany!.trim(),
          clientAddress: body.clientAddress!.trim(),
          requesterName: requesterName.trim(),
          requesterEmail: requesterEmail.trim(),
        });
        if (!contract.ok) throw new Error(contract.error);
        const signedBytes = await embedChangeOrderSignature(contract.pdfBytes, {
          signaturePngDataUrl: body.signaturePngDataUrl,
          printedName: body.signaturePrintedName!.trim(),
          signatureDate: new Date().toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" }),
        });
        const signedDocumentUrl = `data:application/pdf;base64,${Buffer.from(signedBytes).toString("base64")}`;
        const contractFilename = `${body.coTitle!.trim().replace(/[^\w\- ]+/g, "").trim() || "change-order"}.pdf`;
        await prisma.changeOrderContract.create({
          data: {
            changeOrderId,
            contractPdfFilename: contractFilename,
            signingStatus: "SIGNED",
            customerEmail: requesterEmail.trim(),
            signedAt: new Date(),
            signedDocumentUrl,
          },
        });
        signedContractAttachment = { filename: contractFilename, content: Buffer.from(signedBytes) };
      } catch (err) {
        console.error("Failed to generate/store signed ChangeOrderContract (non-fatal):", err);
      }
    }
  }

  // A "Schedule SOV Work" request always lands as a real ProjectDayAssignment
  // (no supervisor/PM), the same row shape a Sueep staffer creates when
  // scheduling manually via the "+" button, with the SOV item attached if
  // one was picked. That's deliberate: it means this shows up on the
  // calendar exactly like an internally-scheduled assignment (same chip,
  // same click-to-open coverage editor, same delete button), not a separate
  // lightweight "request" chip that only looks similar. Kept out of
  // ProjectChangeOrder entirely, see that model's own comment for why.
  // SOV lines sent by older copies of the form are ignored on purpose.
  const sovDescriptions: string[] | undefined = undefined;
  // Days asked for today or tomorrow carry the next day upcharge; it's added
  // when the office assigns an SOV line or change order (nextDaySurcharge.ts).
  const nextDayKeys = new Set(sovDays.filter((d) => isNextDayStart(d.toISOString().slice(0, 10))).map((d) => d.toISOString().slice(0, 10)));
  if (type === "sov-schedule") {

    // Preserved here (not just in the notification email) so "who asked for
    // this" stays visible on the calendar chip itself, not just in an inbox.
    // Merged into the day's existing comment rather than overwriting it, in
    // case a supervisor already noted something for that day.
    const requesterLine = `Requested by ${requesterName.trim()} via project portal${
      body.comments?.trim() ? `: ${body.comments.trim()}` : ""
    }`;
    for (const date of sovDays) {
      // Repeated submissions update this requester's row only. A different
      // job already scheduled for the project/date must remain untouched.
      const requester = { requesterName: requesterName.trim(), requesterEmail: requesterEmail.trim() };
      const existingAssignment = requester.requesterEmail
        ? await prisma.projectDayAssignment.findFirst({
        where: { projectId, date, requesterEmail: requester.requesterEmail },
        orderBy: { createdAt: "asc" },
        select: { id: true, comment: true, externalNote: true, requesterEmail: true },
      })
        : null;
      const mergedComment = existingAssignment?.comment ? `${existingAssignment.comment}\n${requesterLine}` : requesterLine;
      const mergedExternalNote = existingAssignment?.externalNote
        ? `${existingAssignment.externalNote}\n${requesterLine}`
        : requesterLine;
      // Who to email once everyone on the day confirms (latest request wins)
      const nextDay = nextDayKeys.has(date.toISOString().slice(0, 10));
      const saved = existingAssignment
        ? await prisma.projectDayAssignment.update({
            where: { id: existingAssignment.id },
            data: {
              comment: mergedComment,
              externalNote: mergedExternalNote,
              ...requester,
              ...(existingAssignment.requesterEmail !== requester.requesterEmail ? { requesterNotifiedFor: null } : {}),
              ...(nextDay ? { nextDayUpcharge: true } : {}),
            },
            select: { id: true },
          })
        : await prisma.projectDayAssignment.create({
            data: {
              projectId,
              date,
              comment: mergedComment,
              externalNote: mergedExternalNote,
              ...requester,
              nextDayUpcharge: nextDay,
            },
            select: { id: true },
        },
      );
      // A day that already had work assigned gets its surcharge right away.
      if (nextDay) await applyNextDaySurcharge(saved.id).catch((e) => console.error("Next day surcharge failed", { id: saved.id }, e));
    }
  }

  // Build notification recipients
  const appUrl = process.env.NEXT_PUBLIC_APP_URL?.trim() ?? "";
  const projectUrl = appUrl
    ? changeOrderId
      ? `${appUrl}/erp/projects/${project.id}/change-orders/${changeOrderId}`
      : `${appUrl}/erp/projects/${project.id}`
    : null;

  const recipients: string[] = [];

  // Supervisor (ERP user linked to the project)
  if (project.supervisorUser?.email) {
    recipients.push(project.supervisorUser.email);
  } else if (project.supervisor?.trim()) {
    // Try to find the supervisor by name in the Employee table
    const [firstName, ...rest] = project.supervisor.trim().split(" ");
    const lastName = rest.join(" ");
    const emp = await prisma.employee.findFirst({
      where: {
        firstName: { equals: firstName, mode: "insensitive" },
        lastName: { equals: lastName, mode: "insensitive" },
        email: { not: null },
      },
      select: { email: true },
    });
    if (emp?.email) recipients.push(emp.email);
  }

  // Plus everyone on the Notifications page's "Also send to" list (Sueep PMs and estimating to start).
  for (const email of (await getNotificationSetting("PROJECT_REQUEST_RECEIVED")).to) {
    if (!recipients.some((r) => r.toLowerCase() === email.toLowerCase())) recipients.push(email);
  }

  const typeLabel = type === "change-order" ? "Change Order Request" : "SOV Work Scheduling Request";
  const desiredDatesLabel = body.desiredEndDate && body.desiredEndDate !== body.desiredDate ? `${body.desiredDate} to ${body.desiredEndDate}` : body.desiredDate;
  const nextDayInfo =
    type === "sov-schedule" && nextDayKeys.size > 0
      ? {
          days: [...nextDayKeys].sort().map((k) => new Date(`${k}T00:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" })).join(", "),
          pct: (await loadPricingSettings()).nextDayPct,
        }
      : undefined;
  const html = buildProjectRequestEmail({
    nextDay: nextDayInfo,
    type,
    projectTitle: project.jobTitle,
    requesterName: requesterName.trim(),
    requesterEmail: requesterEmail.trim(),
    coTitle: body.coTitle,
    coDescription: body.coDescription,
    coEstimatedStartDate: body.coEstimatedStartDate,
    coEstimatedEndDate: body.coEstimatedEndDate,
    coCleanerCount: cleanerCount > 0 ? cleanerCount : undefined,
    coSupervisorCount: supervisorCount > 0 ? supervisorCount : undefined,
    coQuotedPriceCents: quotedPriceCents ?? undefined,
    sovDescriptions,
    desiredDate: desiredDatesLabel,
    comments: body.comments,
    projectUrl,
  });

  const confirmationHtml = buildProjectRequestConfirmationEmail({
    nextDay: nextDayInfo,
    type,
    projectTitle: project.jobTitle,
    requesterName: requesterName.trim(),
    coTitle: body.coTitle,
    coEstimatedStartDate: body.coEstimatedStartDate,
    coEstimatedEndDate: body.coEstimatedEndDate,
    coQuotedPriceCents: quotedPriceCents ?? undefined,
    sovDescriptions,
    desiredDate: desiredDatesLabel,
  });

  await Promise.all([
    // Internal notification to the supervisor and staff with the ERP link, one shared email
    sendEmail({
      type: "PROJECT_REQUEST_RECEIVED",
      link: `/erp/projects/${project.id}`,
      to: recipients,
      subject: `${typeLabel}: ${project.jobTitle}`,
      html,
      replyTo: requesterEmail.trim(),
    }).catch((err) => console.error("Failed to send client request notification:", err)),
    // Confirmation to the requester — no ERP link. Carries their own copy of
    // the signed contract when this request was signed (see
    // signedContractAttachment above) — otherwise they'd never get one.
    sendEmail({
      type: "PROJECT_REQUEST_CONFIRMATION",
      link: `/erp/projects/${project.id}`,
      to: requesterEmail.trim(),
      subject: `Your request was received: ${project.jobTitle}`,
      html: confirmationHtml,
      ...(signedContractAttachment ? { attachments: [signedContractAttachment] } : {}),
    }).catch((err) => console.error("Failed to send requester confirmation:", err)),
  ]);

  return NextResponse.json({ ok: true });
}
