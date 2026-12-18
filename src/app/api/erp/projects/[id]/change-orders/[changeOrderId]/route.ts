import { NextResponse } from "next/server";
import { normalizeBillingStatus, parseBillingStatus, voidReasonFor } from "@/lib/erp/billingStatus";
import { prisma } from "@/lib/prisma";
import { inputToCents } from "@/lib/erp/money";
import { sendEmail, buildChangeOrderNotificationEmail } from "@/lib/email";
import { centsToDollars } from "@/lib/erp/money";
import { notifyProjectRescheduled } from "@/lib/erp/notifyReschedule";
import { notifyReadyToBill } from "@/lib/erp/notifyReadyToBill";
import { paidDayToTimestamp } from "@/lib/erp/payPeriods";
import { getErpAuth, canEditLabor } from "@/lib/erpAuth";
import { canCompleteChangeOrder } from "@/lib/erp/changeOrderStatus";

type Ctx = { params: Promise<{ id: string; changeOrderId: string }> };

const STATUSES = ["DRAFT", "SUBMITTED", "APPROVED", "REJECTED", "VOID", "BILLING", "COMPLETED"] as const;
// billingStatus uses the standard NOT_BILLED/BILLED/PAID words (see lib/erp/billingStatus.ts).

export async function PATCH(req: Request, ctx: Ctx) {
  const { id, changeOrderId } = await ctx.params;
  const existing = await prisma.projectChangeOrder.findFirst({
    where: { id: changeOrderId, projectId: id },
  });
  if (!existing) return NextResponse.json({ error: "Not found" }, { status: 404 });

  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const data: Record<string, unknown> = {};
  if (body.title !== undefined) {
    const title = String(body.title || "").trim();
    if (!title) return NextResponse.json({ error: "title is required" }, { status: 400 });
    data.title = title;
  }
  if (body.description !== undefined) data.description = body.description != null ? String(body.description).trim() || null : null;
  if (body.requestedBy !== undefined) data.requestedBy = body.requestedBy != null ? String(body.requestedBy).trim() || null : null;
  if (body.supervisor !== undefined) data.supervisor = body.supervisor != null ? String(body.supervisor).trim() || null : null;
  if (body.reason !== undefined) data.reason = body.reason != null ? String(body.reason).trim() || null : null;
  if (body.resolutionNotes !== undefined) {
    data.resolutionNotes = body.resolutionNotes != null ? String(body.resolutionNotes).trim() || null : null;
  }
  if (body.status !== undefined) {
    const statusRaw = String(body.status || "").toUpperCase();
    if (!STATUSES.includes(statusRaw as (typeof STATUSES)[number])) {
      return NextResponse.json({ error: "Invalid status" }, { status: 400 });
    }
    if ((statusRaw === "BILLING" || statusRaw === "COMPLETED") && !canCompleteChangeOrder(existing.status)) {
      return NextResponse.json({ error: "Approve this change order before marking it complete or ready to bill." }, { status: 400 });
    }
    data.status = statusRaw;
    // Rejecting or voiding needs a reason, so the team knows why later.
    const needsNote = (statusRaw === "REJECTED" || statusRaw === "VOID") && existing.status !== statusRaw;
    const note = typeof body.statusNote === "string" ? body.statusNote.trim().slice(0, 1000) : "";
    if (needsNote && !note) {
      return NextResponse.json({ error: `Write why this change order is being ${statusRaw === "REJECTED" ? "rejected" : "voided"}.` }, { status: 400 });
    }
    // Auto-set completedAt when marking as complete for the first time —
    // skipped when this same request already supplies endDate too (the
    // editor's "Mark complete" button sends one explicitly; the sync block
    // below mirrors it onto completedAt), so a caller-chosen date doesn't
    // get silently overwritten with "now". endDate and completedAt are
    // treated as the same concept for a CO (see that sync block) — this
    // only needs to guard against being clobbered by that mirroring, not
    // duplicate its logic.
    if (
      (statusRaw === "BILLING" || statusRaw === "COMPLETED") &&
      !(existing as Record<string, unknown>).completedAt &&
      (body.completedAt === undefined || body.completedAt === null || body.completedAt === "") &&
      (body.endDate === undefined || body.endDate === null || body.endDate === "")
    ) {
      data.completedAt = new Date();
    }
  }
  // The reason for a rejection or void: set with the status change, or
  // corrected later while it's still rejected or voided.
  if (typeof body.statusNote === "string" && body.statusNote.trim()) {
    const finalStatus = (data.status as string | undefined) ?? existing.status;
    if (finalStatus === "REJECTED" || finalStatus === "VOID") {
      const auth = await getErpAuth();
      data.statusNote = body.statusNote.trim().slice(0, 1000);
      data.statusNoteBy = auth?.email ?? null;
      data.statusNoteAt = new Date();
    }
  }
  if (body.completedAt !== undefined) {
    if (body.completedAt === null || body.completedAt === "") {
      data.completedAt = null;
    } else {
      const d = new Date(String(body.completedAt));
      if (!isNaN(d.getTime())) data.completedAt = d;
    }
  }
  if (body.billingStatus !== undefined) {
    {
      // Old spellings are still accepted, but only the standard words are saved.
      const bs = parseBillingStatus(body.billingStatus);
      if (!bs) {
        return NextResponse.json({ error: "Invalid billingStatus" }, { status: 400 });
      }
      const v = voidReasonFor(bs, body.voidReason);
      if ("error" in v) return NextResponse.json({ error: v.error }, { status: 400 });
      data.billingStatus = bs;
      data.voidReason = v.voidReason;
      // Paid date for the Finance tab: stamped when it becomes paid, left
      // alone when it's saved as paid again, cleared when it's moved back.
      if (bs === "PAID") {
        if (normalizeBillingStatus(existing.billingStatus) !== "PAID") data.paidAt = new Date();
      } else {
        data.paidAt = null;
      }
      // Being marked paid is a strong enough signal that the work itself is
      // done too, auto-complete the CO's own status so it doesn't drift
      // (billingStatus=PAID with status stuck at an earlier stage used to
      // require a separate manual "Mark complete" step and silently missed
      // it, which also meant it could never count toward commission, see
      // payroll/page.tsx's isFullyPaidCo). Only kicks in when this same
      // request isn't already managing status itself.
      if (bs === "PAID" && body.status === undefined && existing.status !== "COMPLETED") {
        data.status = "COMPLETED";
        if (!existing.completedAt) data.completedAt = new Date();
      }
    }
  }
  if (body.percentInvoiced !== undefined) {
    const n = Number(body.percentInvoiced);
    data.percentInvoiced = Number.isFinite(n) ? Math.max(0, Math.min(100, Math.round(n))) : 0;
  }
  if (body.estimatedCost !== undefined) data.estimatedCostCents = inputToCents(body.estimatedCost);
  if (body.contractValue !== undefined) data.contractValueCents = inputToCents(body.contractValue);
  if (body.estMaterial !== undefined) data.estMaterialCents = inputToCents(body.estMaterial);
  if (body.estTravel !== undefined) data.estTravelCents = inputToCents(body.estTravel);
  if (body.estLabor !== undefined) data.estLaborCents = inputToCents(body.estLabor);
  if (body.actualLabor !== undefined) data.actualLaborCents = inputToCents(body.actualLabor);
  if (body.actualMaterial !== undefined) data.actualMaterialCents = inputToCents(body.actualMaterial);
  if (body.actualTravel !== undefined) data.actualTravelCents = inputToCents(body.actualTravel);
  if (body.estHours !== undefined) {
    data.estHours = body.estHours === null || body.estHours === "" ? null : Number(body.estHours);
  }
  if (body.actualHours !== undefined) {
    data.actualHours = body.actualHours === null || body.actualHours === "" ? null : Number(body.actualHours);
  }
  if (body.estLaborers !== undefined) {
    data.estLaborers = body.estLaborers === null || body.estLaborers === "" ? null : Math.max(0, Math.round(Number(body.estLaborers)));
  }
  if (body.estSupervisors !== undefined) {
    data.estSupervisors = body.estSupervisors === null || body.estSupervisors === "" ? null : Math.max(0, Math.round(Number(body.estSupervisors)));
  }
  if (body.requestedDate !== undefined) {
    if (body.requestedDate === null || body.requestedDate === "") {
      data.requestedDate = null;
    } else {
      const d = new Date(String(body.requestedDate));
      if (!isNaN(d.getTime())) data.requestedDate = d;
    }
  }
  if (body.startDate !== undefined) {
    if (body.startDate === null || body.startDate === "") {
      data.startDate = null;
    } else {
      const d = new Date(String(body.startDate));
      if (!isNaN(d.getTime())) data.startDate = d;
    }
  }
  if (body.endDate !== undefined) {
    if (body.endDate === null || body.endDate === "") {
      data.endDate = null;
    } else {
      const d = new Date(String(body.endDate));
      if (!isNaN(d.getTime())) data.endDate = d;
    }
  }
  if (body.estimatedDays !== undefined) {
    if (body.estimatedDays === null || body.estimatedDays === "") {
      data.estimatedDays = null;
    } else {
      const n = Number(body.estimatedDays);
      if (!Number.isFinite(n) || n < 0) {
        return NextResponse.json({ error: "estimatedDays must be a non-negative number" }, { status: 400 });
      }
      data.estimatedDays = Math.round(n);
    }
  }
  if (body.commissionPaid !== undefined) {
    // commissionPaidOn (YYYY-MM-DD) lets Finance record when it was actually
    // paid, which decides the payroll period it lands in. Defaults to now.
    data.commissionPaidAt = body.commissionPaid ? (paidDayToTimestamp(body.commissionPaidOn) ?? new Date()) : null;
  }
  if (body.noCrewRequired !== undefined) data.noCrewRequired = body.noCrewRequired === true;

  // endDate and completedAt are the same concept for a CO — there's no
  // meaningfully distinct "target end" vs. "when it actually got done" — so
  // whichever one this request actually touched (the editor's End date
  // field, the Mark complete button, or the billingStatus=PAID auto-complete
  // branch above) gets mirrored onto the other, regardless of which code
  // path set it. Only fires when exactly one of the two was set this
  // request — if a caller ever sends both explicitly, that's respected as-is.
  if (data.endDate !== undefined && data.completedAt === undefined) {
    data.completedAt = data.endDate;
  } else if (data.completedAt !== undefined && data.endDate === undefined) {
    data.endDate = data.completedAt;
  }

  if (Array.isArray(body.laborers)) {
    const laborAuth = await getErpAuth();
    if (!laborAuth || !canEditLabor(laborAuth.role)) return NextResponse.json({ error: "You can't change labor entries." }, { status: 403 });
  }
  const laborersRaw = Array.isArray(body.laborers)
    ? (body.laborers as unknown[]).flatMap((l) => {
        if (typeof l !== "object" || l === null) return [];
        const lo = l as Record<string, unknown>;
        const name = String(lo.name || "").trim();
        if (!name) return [];
        return [{ name, employeeId: lo.employeeId ? String(lo.employeeId) : null, role: lo.role ? String(lo.role).trim() || null : null }];
      })
    : null;

  const becomingApproved = data.status === "APPROVED" && existing.status !== "APPROVED";

  try {
    const updated = await prisma.$transaction(async (tx) => {
      if (laborersRaw !== null) {
        await tx.projectChangeOrderLaborer.deleteMany({ where: { changeOrderId } });
        if (laborersRaw.length) {
          await tx.projectChangeOrderLaborer.createMany({
            data: laborersRaw.map(({ name, employeeId, role }) => ({ changeOrderId, name, employeeId, role })),
          });
        }
      }
      return tx.projectChangeOrder.update({
        where: { id: changeOrderId },
        data,
        include: { laborers: { orderBy: { createdAt: "asc" } } },
      });
    });

    // Moving into Billing or Completed means it's ready to invoice, unless
    // it got there by being marked billed or paid.
    const DONE = ["BILLING", "COMPLETED"];
    if (DONE.includes(updated.status) && !DONE.includes(existing.status) && normalizeBillingStatus(updated.billingStatus) === "NOT_BILLED") {
      await notifyReadyToBill(id, [{ kind: "Change order", title: updated.title, amountCents: updated.contractValueCents }]);
    }

    // Fire approval notification to the project's PM — non-blocking, best effort
    if (becomingApproved) {
      try {
        const project = await prisma.project.findUnique({
          where: { id },
          select: { jobTitle: true, supervisor: true },
        });
        const supervisorName = project?.supervisor?.trim() || "";
        if (supervisorName) {
          const [firstName, ...rest] = supervisorName.split(" ");
          const lastName = rest.join(" ");
          const pmEmployee = await prisma.employee.findFirst({
            where: {
              firstName: { equals: firstName, mode: "insensitive" },
              lastName: { equals: lastName, mode: "insensitive" },
              email: { not: null },
            },
            select: { firstName: true, lastName: true, email: true },
          });
          if (pmEmployee?.email) {
            const appUrl = process.env.NEXT_PUBLIC_APP_URL?.trim() || "";
            const changeOrderUrl = appUrl
              ? `${appUrl}/erp/projects/${id}/change-orders/${changeOrderId}`
              : null;
            const html = buildChangeOrderNotificationEmail({
              recipientName: `${pmEmployee.firstName} ${pmEmployee.lastName}`.trim(),
              projectTitle: project?.jobTitle ?? "",
              coTitle: updated.title,
              coStatus: updated.status,
              estimatedCost: centsToDollars(updated.estimatedCostCents),
              estimatedDays: updated.estimatedDays,
              description: updated.description,
              reason: updated.reason,
              requestedBy: updated.requestedBy,
              changeOrderUrl,
            });
            await sendEmail({
              type: "CHANGE_ORDER_APPROVED",
              link: `/erp/projects/${id}`,
              to: pmEmployee.email,
              subject: `Change order approved: ${updated.title}${project?.jobTitle ? ` (${project.jobTitle})` : ""}`,
              html,
            });
          }
        }
      } catch (emailErr) {
        console.error("approval notification email failed", emailErr);
      }
    }

    // Notify the project's PM/supervisor when this change order's own
    // schedule moves — same reschedule email a base-project date edit
    // sends, previously missing entirely for change orders.
    const oldStartTime = existing.startDate ? existing.startDate.getTime() : null;
    const newStartTime = updated.startDate ? updated.startDate.getTime() : null;
    if (data.startDate !== undefined && oldStartTime !== newStartTime && updated.startDate) {
      try {
        const project = await prisma.project.findUnique({
          where: { id },
          select: { jobTitle: true, supervisor: true, supervisorUserId: true, description: true },
        });
        if (project) {
          await notifyProjectRescheduled({
            projectId: id,
            jobTitle: `${project.jobTitle} - ${updated.title}`,
            oldDateKey: existing.startDate ? existing.startDate.toISOString().slice(0, 10) : null,
            newDateKey: updated.startDate.toISOString().slice(0, 10),
            supervisorUserId: project.supervisorUserId,
            projectManagerName: project.supervisor,
            projectDescription: project.description,
          });
        }
      } catch (e) {
        console.error("Failed to notify change-order reschedule", e);
      }
    }

    return NextResponse.json(updated);
  } catch (e) {
    console.error("PATCH project change order", e);
    return NextResponse.json({ error: "Update failed" }, { status: 500 });
  }
}

export async function DELETE(_req: Request, ctx: Ctx) {
  const { id, changeOrderId } = await ctx.params;
  const existing = await prisma.projectChangeOrder.findFirst({
    where: { id: changeOrderId, projectId: id },
  });
  if (!existing) return NextResponse.json({ error: "Not found" }, { status: 404 });

  try {
    await prisma.projectChangeOrder.delete({ where: { id: changeOrderId } });
    return new NextResponse(null, { status: 204 });
  } catch (e) {
    console.error("DELETE project change order", e);
    return NextResponse.json({ error: "Delete failed" }, { status: 500 });
  }
}