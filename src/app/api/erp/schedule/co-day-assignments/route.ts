import { NextResponse } from "next/server";
import { scheduleEditForbidden } from "@/lib/erp/scheduleAccess";
import { prisma } from "@/lib/prisma";
import { dayKey } from "@/lib/erp/schedule";
import { notifyCoDayRequester } from "@/lib/erp/scheduleRequester";
import { appUrl, notifyChangeOrderCrew, sendDayInvite, sendSubLeadInvite } from "@/lib/erp/scheduleInvites";
import { joinCoSubPayVisit, saveCoSubPay, subPayFromBody, syncCoScheduleSubPay } from "@/lib/erp/subPay";
import { canEditScheduleNotes, canSeeFinancials, getErpAuth } from "@/lib/erpAuth";
import { changedScheduleNoteValues, type ScheduleNoteValues } from "@/lib/erp/scheduleNoteChanges";

const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

// Change orders in these statuses never happened (or won't) — same list the
// schedule page itself uses to keep them off the calendar entirely.
const CO_STATUS_EXCLUDED = ["REJECTED", "VOID"];

// Plans (or updates) a supervisor/PM/time/comment for a change order on one
// specific day — same idea as /api/erp/schedule/day-assignments but scoped
// to a ProjectChangeOrder instead of the parent Project. No series/repeat
// and no SOV/scope pickers, unlike the project route — COs are assigned one
// day at a time for now.
export async function POST(req: Request) {
  const forbidden = await scheduleEditForbidden();
  if (forbidden) return forbidden;
  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const changeOrderId = String(body.changeOrderId || "").trim();
  const supervisorUserId = String(body.supervisorUserId || "").trim() || null;
  // Rare case: only the PM covers a day, no supervisor. Not synced onto
  // ProjectChangeOrder (unlike supervisorUserId), calendar/day-assignment
  // concept only, no calendar-invite email goes out for it.
  const projectManagerUserId = String(body.projectManagerUserId || "").trim() || null;
  // Same idea, but an outside Contractor covered the day instead of a
  // supervisor, see /api/erp/schedule/day-assignments's supervisorContractorId.
  const supervisorContractorId = String(body.supervisorContractorId || "").trim() || null;
  const dateRaw = String(body.date || "").trim();
  const comment = typeof body.comment === "string" && body.comment.trim() ? body.comment.trim() : null;
  // Staff-only note, never sent in invites. Left as is when not sent, so
  // callers that only move or copy a day don't wipe it.
  const dayNote = "dayNote" in body ? (typeof body.dayNote === "string" && body.dayNote.trim() ? body.dayNote.trim() : null) : undefined;
  const internalNote = "internalNote" in body ? (typeof body.internalNote === "string" && body.internalNote.trim() ? body.internalNote.trim() : null) : undefined;
  const externalNote = "externalNote" in body ? (typeof body.externalNote === "string" && body.externalNote.trim() ? body.externalNote.trim() : null) : undefined;
  const requestedNotes: ScheduleNoteValues = {
    ...(dayNote !== undefined ? { dayNote } : {}),
    ...(internalNote !== undefined ? { internalNote } : {}),
    ...(externalNote !== undefined ? { externalNote } : {}),
  };
  let noteAttribution: { noteUpdatedAt: Date; noteUpdatedByUserId: string | null; noteUpdatedByName: string } | null = null;
  // The sub's pay for this visit (see subPay.ts); only roles that see prices can set it
  const subPayCents = subPayFromBody(body);
  // A drag sends the day it's moving from, so the moved day keeps that visit's pay
  const moveFromId = typeof body.moveFromId === "string" && body.moveFromId ? body.moveFromId : null;
  if (subPayCents !== undefined) {
    const auth = await getErpAuth();
    if (!auth || !canSeeFinancials(auth.role)) return NextResponse.json({ error: "Not allowed to set contractor pay" }, { status: 403 });
  }
  if (!changeOrderId) return NextResponse.json({ error: "changeOrderId is required" }, { status: 400 });
  if (!dateRaw) return NextResponse.json({ error: "date is required" }, { status: 400 });
  const date = new Date(`${dateRaw}T00:00:00.000Z`);
  if (Number.isNaN(date.getTime())) return NextResponse.json({ error: "Invalid date" }, { status: 400 });

  let startTime: string | null = null;
  let endTime: string | null = null;
  if (body.startTime || body.endTime) {
    startTime = String(body.startTime || "").trim();
    endTime = String(body.endTime || "").trim();
    if (!TIME_RE.test(startTime) || !TIME_RE.test(endTime)) {
      return NextResponse.json({ error: "startTime and endTime must both be HH:MM" }, { status: 400 });
    }
    if (endTime <= startTime) {
      return NextResponse.json({ error: "endTime must be after startTime" }, { status: 400 });
    }
  }

  const [changeOrder, supervisor, projectManager, supervisorContractor] = await Promise.all([
    prisma.projectChangeOrder.findUnique({
      where: { id: changeOrderId },
      select: {
        id: true,
        title: true,
        status: true,
        projectId: true,
        project: {
          select: {
            jobTitle: true,
            building: { select: { address: true } },
            workOrderRecord: { select: { siteAddress: true } },
          },
        },
      },
    }),
    supervisorUserId ? prisma.erpUser.findUnique({ where: { id: supervisorUserId }, select: { id: true, email: true } }) : null,
    projectManagerUserId ? prisma.erpUser.findUnique({ where: { id: projectManagerUserId }, select: { id: true, email: true } }) : null,
    supervisorContractorId ? prisma.contractor.findUnique({ where: { id: supervisorContractorId }, select: { id: true } }) : null,
  ]);
  if (!changeOrder) return NextResponse.json({ error: "Change order not found" }, { status: 404 });
  if (CO_STATUS_EXCLUDED.includes(changeOrder.status)) {
    return NextResponse.json({ error: "This change order can't be scheduled" }, { status: 400 });
  }
  if (supervisorUserId && !supervisor) return NextResponse.json({ error: "Supervisor not found" }, { status: 404 });
  if (projectManagerUserId && !projectManager) return NextResponse.json({ error: "PM not found" }, { status: 404 });
  if (supervisorContractorId && !supervisorContractor) return NextResponse.json({ error: "Contractor not found" }, { status: 404 });

  const location =
    changeOrder.project.building?.address || changeOrder.project.workOrderRecord?.siteAddress || undefined;

  // Who ran this day before the save, so a sub who's replaced gets a cancellation.
  const previousAssignment = await prisma.changeOrderDayAssignment.findUnique({
    where: { changeOrderId_date: { changeOrderId, date } },
    select: {
      supervisorContractorId: true,
      dayNote: true,
      internalNote: true,
      externalNote: true,
    },
  });
  const noteChanges = changedScheduleNoteValues(requestedNotes, previousAssignment);
  if (Object.keys(noteChanges).length > 0) {
    const auth = await getErpAuth();
    if (!auth || !canEditScheduleNotes(auth.role)) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 403 });
    }
    const [currentUser, employee] = await Promise.all([
      prisma.erpUser.findUnique({ where: { firebaseUid: auth.uid }, select: { id: true } }),
      prisma.employee.findFirst({ where: { email: { equals: auth.email, mode: "insensitive" } }, select: { firstName: true, lastName: true } }),
    ]);
    noteAttribution = {
      noteUpdatedAt: new Date(),
      noteUpdatedByUserId: currentUser?.id ?? null,
      noteUpdatedByName: employee ? `${employee.firstName} ${employee.lastName}`.trim() : auth.email,
    };
  }
  const prevSub = previousAssignment?.supervisorContractorId ?? null;

  const writeAssignment = prisma.changeOrderDayAssignment.upsert({
    where: { changeOrderId_date: { changeOrderId, date } },
    create: { changeOrderId, date, supervisorUserId, projectManagerUserId, supervisorContractorId, startTime, endTime, comment, ...noteChanges, ...(noteAttribution ?? {}) },
    update: { supervisorUserId, projectManagerUserId, supervisorContractorId, startTime, endTime, comment, ...noteChanges, ...(noteAttribution ?? {}) },
  });
  // Assigning a supervisor here also makes them the CO's current supervisor
  // (ProjectChangeOrder.supervisorUserId), same "last assignment wins" rule
  // the project day-assignment route uses for Project.supervisorUserId —
  // this is what the calendar's "needs a supervisor" check reads.
  const assignment = supervisorUserId
    ? (
        await prisma.$transaction([
          writeAssignment,
          prisma.projectChangeOrder.update({ where: { id: changeOrderId }, data: { supervisorUserId } }),
        ])
      )[0]
    : await writeAssignment;

  // Before any invite goes out, so the sub's invite shows the visit's pay.
  let subPay: "saved" | "set-elsewhere" | null = null;
  if (supervisorContractorId) {
    if (subPayCents !== undefined) subPay = await saveCoSubPay(changeOrderId, supervisorContractorId, subPayCents, [date]);
    else {
      const movedFromLineId = moveFromId
        ? ((await prisma.changeOrderDayAssignment.findFirst({ where: { id: moveFromId, changeOrderId }, select: { subPayAssignmentId: true } }))?.subPayAssignmentId ?? null)
        : null;
      await joinCoSubPayVisit(changeOrderId, supervisorContractorId, [date], movedFromLineId);
    }
  }
  await syncCoScheduleSubPay(changeOrderId);

  const title = `${changeOrder.title} (${changeOrder.project.jobTitle})`;
  const url = appUrl() ? `${appUrl()}/erp/projects/${changeOrder.projectId}/change-orders/${changeOrderId}` : undefined;

  // Send a calendar invite (.ics) for the assignment, same UID-reuse
  // behavior as the project route so a reassign (or just an edited time)
  // updates rather than duplicates the calendar event. No invite for a
  // PM-only day, see projectManagerUserId above.
  if (supervisorUserId && supervisor) {
    await sendDayInvite({
      uid: `co-day-assignment-${assignment.id}@sueep.com`,
      to: supervisor.email,
      role: "Supervising",
      title,
      dateKey: dayKey(assignment.date),
      startTime: assignment.startTime,
      endTime: assignment.endTime,
      location,
      url,
    });
  }

  // A sub running the day gets the same calendar invite as a supervisor.
  const subInvite = { kind: "co-day" as const, assignmentId: assignment.id, title, dateKey: dayKey(assignment.date), startTime: assignment.startTime, endTime: assignment.endTime, location, url };
  if (prevSub && prevSub !== supervisorContractorId) await sendSubLeadInvite({ ...subInvite, contractorId: prevSub, cancelled: true });
  if (supervisorContractorId) await sendSubLeadInvite({ ...subInvite, contractorId: supervisorContractorId });

  // Refreshes every crew member already planned on this CO/day too — their
  // time may have just changed even though their own row wasn't touched.
  await notifyChangeOrderCrew({
    changeOrderId,
    dates: [date],
    title,
    location,
    startTime: assignment.startTime,
    endTime: assignment.endTime,
    url,
  });

  // A sub on the day, or a day already fully confirmed, tells the client who asked for it
  await notifyCoDayRequester(assignment.id).catch((e) => console.error("Requester confirmed email failed", { coDayId: assignment.id }, e));

  return NextResponse.json({ ...assignment, subPay }, { status: 201 });
}
